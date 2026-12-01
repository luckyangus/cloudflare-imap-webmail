import { ImapAppError } from '../imap/errors';

export interface TranslateRequest {
  segments: string[];
  targetLang?: string;
}

export interface TranslateResponseData {
  translations: string[];
  targetLang: string;
}

export interface TranslateOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

const GOOGLE_GTX_ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
const DEFAULT_TARGET_LANG = 'zh-CN';
const DEFAULT_TIMEOUT_MS = 8000;
const MAX_SEGMENTS = 400;
const MAX_TOTAL_CHARS = 80_000;
const CHUNK_CHAR_LIMIT = 2400;
const MAX_CHUNK_ITEMS = 25;
const BATCH_CONCURRENCY = 4;

interface IndexedSegment {
  index: number;
  text: string;
}

function parseGtxResponseText(payload: unknown): string {
  if (!Array.isArray(payload) || !Array.isArray(payload[0])) {
    throw new ImapAppError('IMAP_ERROR', '翻译服务返回格式异常');
  }
  let out = '';
  for (const part of payload[0]) {
    if (Array.isArray(part) && typeof part[0] === 'string') {
      out += part[0];
    }
  }
  return out;
}

async function callGtxRaw(
  queryText: string,
  targetLang: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<string> {
  const body = new URLSearchParams({
    client: 'gtx',
    sl: 'auto',
    tl: targetLang,
    dt: 't',
    q: queryText,
  });

  const response = await fetchFn(GOOGLE_GTX_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      Accept: 'application/json',
    },
    body: body.toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 429) {
      throw new ImapAppError('IMAP_ERROR', '免费翻译接口暂时限流，请稍后重试，或使用支持本地翻译的桌面版 Chrome / Edge');
    }
    throw new ImapAppError('IMAP_ERROR', `翻译服务请求失败 (HTTP ${response.status})`);
  }

  const data = await response.json();
  return parseGtxResponseText(data);
}

function parseMarkedTranslations(
  rawOutput: string,
  chunk: IndexedSegment[],
): Map<number, string> | null {
  const markerRe = /⟦\s*#\s*(\d+)\s*⟧/g;
  const matches: Array<{ idx: number; start: number; end: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = markerRe.exec(rawOutput)) !== null) {
    matches.push({
      idx: Number(match[1]),
      start: match.index,
      end: match.index + match[0].length,
    });
  }

  if (matches.length !== chunk.length) {
    return null;
  }

  const expectedSet = new Set(chunk.map((item) => item.index));
  const result = new Map<number, string>();
  for (let i = 0; i < matches.length; i++) {
    const current = matches[i];
    if (!expectedSet.has(current.idx) || result.has(current.idx)) {
      return null;
    }
    const nextStart = i + 1 < matches.length ? matches[i + 1].start : rawOutput.length;
    const translated = rawOutput.slice(current.end, nextStart).replace(/^\r?\n/, '').trim();
    result.set(current.idx, translated);
  }
  return result;
}

async function translateChunk(
  chunk: IndexedSegment[],
  targetLang: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<Map<number, string>> {
  if (chunk.length === 1) {
    const translated = await callGtxRaw(chunk[0].text, targetLang, fetchFn, timeoutMs);
    return new Map([[chunk[0].index, translated]]);
  }

  const joined = chunk.map((item) => `⟦#${item.index}⟧\n${item.text}`).join('\n\n');
  const rawOutput = await callGtxRaw(joined, targetLang, fetchFn, timeoutMs);
  const parsed = parseMarkedTranslations(rawOutput, chunk);
  if (parsed) {
    return parsed;
  }

  // Fallback: if Google Translate altered markers on a chunk, translate individually in bounded batches
  const individual = new Map<number, string>();
  for (let i = 0; i < chunk.length; i += BATCH_CONCURRENCY) {
    const sub = chunk.slice(i, i + BATCH_CONCURRENCY);
    const settled = await Promise.all(
      sub.map(async (item) => [item.index, await callGtxRaw(item.text, targetLang, fetchFn, timeoutMs)] as const),
    );
    for (const [index, text] of settled) {
      individual.set(index, text);
    }
  }
  return individual;
}

export async function translateSegments(
  segments: string[],
  targetLangInput?: string,
  options: TranslateOptions = {},
): Promise<TranslateResponseData> {
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new ImapAppError('INVALID_PARAMS', 'segments 必须是非空字符串数组');
  }
  if (segments.length > MAX_SEGMENTS) {
    throw new ImapAppError('INVALID_PARAMS', `单次最多翻译 ${MAX_SEGMENTS} 个文本片段`);
  }

  const targetLang =
    targetLangInput && /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(targetLangInput.trim())
      ? targetLangInput.trim()
      : DEFAULT_TARGET_LANG;

  const nonEmpty: IndexedSegment[] = [];
  let totalChars = 0;

  for (let i = 0; i < segments.length; i++) {
    const raw = segments[i];
    if (typeof raw !== 'string') {
      throw new ImapAppError('INVALID_PARAMS', 'segments 元素必须为字符串');
    }
    totalChars += raw.length;
    if (totalChars > MAX_TOTAL_CHARS) {
      throw new ImapAppError('MESSAGE_TOO_LARGE', '待翻译文本总长度超出限制');
    }
    if (raw.trim().length > 0) {
      nonEmpty.push({ index: i, text: raw });
    }
  }

  if (nonEmpty.length === 0) {
    return { translations: [...segments], targetLang };
  }

  const chunks: IndexedSegment[][] = [];
  let currentChunk: IndexedSegment[] = [];
  let currentLen = 0;

  for (const item of nonEmpty) {
    const estLen = item.text.length + 12;
    if (
      currentChunk.length > 0 &&
      (currentLen + estLen > CHUNK_CHAR_LIMIT || currentChunk.length >= MAX_CHUNK_ITEMS)
    ) {
      chunks.push(currentChunk);
      currentChunk = [];
      currentLen = 0;
    }
    currentChunk.push(item);
    currentLen += estLen;
  }
  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const results = [...segments];

  for (let i = 0; i < chunks.length; i += BATCH_CONCURRENCY) {
    const batch = chunks.slice(i, i + BATCH_CONCURRENCY);
    const maps = await Promise.all(
      batch.map((chunk) => translateChunk(chunk, targetLang, fetchFn, timeoutMs)),
    );
    for (const map of maps) {
      for (const [idx, translated] of map) {
        results[idx] = translated;
      }
    }
  }

  return { translations: results, targetLang };
}
