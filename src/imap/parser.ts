import type { MessageSummary } from '../types';
import {
  decodeAsciiOrUtf8,
  decodeMimeWords,
  decodeRawBytes,
  formatMailbox,
  normalizeDateString,
} from './mime';
import { ImapAppError } from './errors';

export type ImapSegment =
  | { type: 'text'; bytes: Uint8Array }
  | { type: 'literal'; bytes: Uint8Array };

export type ImapLiteral = {
  kind: 'literal';
  bytes: Uint8Array;
};

export type ImapValue = string | null | ImapLiteral | ImapValue[];

export interface ParsedImapResponse {
  segments: ImapSegment[];
  tokens: ImapValue[];
  textLine: string;
}

const MAX_LITERAL_BYTES = 16 * 1024 * 1024;
const MAX_LINE_BYTES = 2 * 1024 * 1024;

export function isImapLiteral(val: ImapValue | undefined): val is ImapLiteral {
  return typeof val === 'object' && val !== null && !Array.isArray(val) && val.kind === 'literal';
}

export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeoutError: () => Error,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(onTimeoutError()), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Checks if a CRLF-stripped line ends with an IMAP literal prefix `{N}` or `{N+}`.
 * Returns `{ literalSize, prefixEndIndex }` if found, otherwise `null`.
 */
export function matchTrailingLiteralMarker(lineBytes: Uint8Array): {
  literalSize: number;
  prefixEndIndex: number;
} | null {
  const len = lineBytes.byteLength;
  if (len < 3 || lineBytes[len - 1] !== 0x7d /* '}' */) {
    return null;
  }

  let idx = len - 2;
  if (lineBytes[idx] === 0x2b /* '+' */) {
    idx--;
  }

  const digitsEnd = idx + 1;
  while (idx >= 0 && lineBytes[idx] >= 0x30 && lineBytes[idx] <= 0x39) {
    idx--;
  }

  if (idx < 0 || lineBytes[idx] !== 0x7b /* '{' */ || idx + 1 >= digitsEnd) {
    return null;
  }

  let size = 0;
  for (let p = idx + 1; p < digitsEnd; p++) {
    size = size * 10 + (lineBytes[p] - 0x30);
    if (size > MAX_LITERAL_BYTES) {
      throw new ImapAppError('IMAP_ERROR', `IMAP Literal 块过大 (${size} 字节)`);
    }
  }

  return { literalSize: size, prefixEndIndex: idx };
}

export class ImapStreamReader {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private chunks: Uint8Array[] = [];
  private headOffset = 0;
  private totalBytes = 0;
  private eof = false;

  constructor(readable: ReadableStream<Uint8Array>) {
    this.reader = readable.getReader();
  }

  releaseLock(): void {
    try {
      this.reader.releaseLock();
    } catch {
      // Ignore if already unlocked
    }
  }

  async cancelAndClose(): Promise<void> {
    try {
      await this.reader.cancel();
    } catch {
      // Ignore cancel errors
    }
    this.releaseLock();
  }

  private async pullChunk(deadlineMs: number): Promise<boolean> {
    if (this.eof) return false;
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) {
      throw new ImapAppError('CONNECT_TIMEOUT', '读取 IMAP 服务器响应超时');
    }

    const result = await withTimeout(
      this.reader.read(),
      remaining,
      () => new ImapAppError('CONNECT_TIMEOUT', '读取 IMAP 服务器响应超时'),
    );

    if (result.done) {
      this.eof = true;
      return false;
    }

    if (result.value && result.value.byteLength > 0) {
      this.chunks.push(result.value);
      this.totalBytes += result.value.byteLength;
    }
    return true;
  }

  private consumeBytes(count: number): Uint8Array {
    if (count === 0) return new Uint8Array(0);

    const first = this.chunks[0];
    if (first && first.byteLength - this.headOffset >= count) {
      const slice = first.subarray(this.headOffset, this.headOffset + count);
      this.headOffset += count;
      this.totalBytes -= count;
      if (this.headOffset >= first.byteLength) {
        this.chunks.shift();
        this.headOffset = 0;
      }
      return slice;
    }

    const output = new Uint8Array(count);
    let written = 0;

    while (written < count) {
      const chunk = this.chunks[0];
      if (!chunk) break;
      const available = chunk.byteLength - this.headOffset;
      const toCopy = Math.min(available, count - written);
      output.set(chunk.subarray(this.headOffset, this.headOffset + toCopy), written);
      written += toCopy;
      this.headOffset += toCopy;
      this.totalBytes -= toCopy;
      if (this.headOffset >= chunk.byteLength) {
        this.chunks.shift();
        this.headOffset = 0;
      }
    }

    return output;
  }

  private async readLineBytes(deadlineMs: number): Promise<Uint8Array> {
    let scannedChunkIndex = 0;
    let scannedOffset = this.headOffset;
    let bytesBeforeScan = 0;

    while (true) {
      while (scannedChunkIndex < this.chunks.length) {
        const chunk = this.chunks[scannedChunkIndex];
        const lfPos = chunk.indexOf(0x0a, scannedOffset);
        if (lfPos !== -1) {
          const lineLenIncludingLf = bytesBeforeScan + (lfPos - scannedOffset) + 1;
          const rawLineWithLf = this.consumeBytes(lineLenIncludingLf);
          let end = rawLineWithLf.byteLength - 1; // exclude \n
          if (end > 0 && rawLineWithLf[end - 1] === 0x0d) {
            end--;
          }
          return rawLineWithLf.subarray(0, end);
        }

        bytesBeforeScan += chunk.byteLength - scannedOffset;
        if (bytesBeforeScan > MAX_LINE_BYTES) {
          throw new ImapAppError('IMAP_ERROR', 'IMAP 响应行过长');
        }
        scannedChunkIndex++;
        scannedOffset = 0;
      }

      const pulled = await this.pullChunk(deadlineMs);
      if (!pulled) {
        if (this.totalBytes === 0) {
          throw new ImapAppError('CONNECT_REFUSED', 'IMAP 连接被服务器关闭');
        }
        const tail = this.consumeBytes(this.totalBytes);
        if (tail.byteLength > 0 && tail[tail.byteLength - 1] === 0x0d) {
          return tail.subarray(0, tail.byteLength - 1);
        }
        return tail;
      }
    }
  }

  private async readExactBytes(
    count: number,
    deadlineMs: number,
    maxLiteralBytes: number,
  ): Promise<Uint8Array> {
    if (count > maxLiteralBytes) {
      throw new ImapAppError(
        'MESSAGE_TOO_LARGE',
        `邮件正文大小 (${(count / (1024 * 1024)).toFixed(2)} MB) 超过 ${(maxLiteralBytes / (1024 * 1024)).toFixed(0)} MB 解析上限`,
      );
    }

    while (this.totalBytes < count) {
      const pulled = await this.pullChunk(deadlineMs);
      if (!pulled) {
        throw new ImapAppError('IMAP_ERROR', '读取 IMAP Literal 数据时连接提前断开');
      }
    }

    return this.consumeBytes(count);
  }

  async readResponse(timeoutMs: number, maxLiteralBytes = MAX_LITERAL_BYTES): Promise<ParsedImapResponse> {
    const deadlineMs = Date.now() + timeoutMs;
    const segments: ImapSegment[] = [];

    while (true) {
      const lineBytes = await this.readLineBytes(deadlineMs);
      const literalMatch = matchTrailingLiteralMarker(lineBytes);

      if (!literalMatch) {
        segments.push({ type: 'text', bytes: lineBytes });
        break;
      }

      if (literalMatch.prefixEndIndex > 0) {
        segments.push({
          type: 'text',
          bytes: lineBytes.subarray(0, literalMatch.prefixEndIndex),
        });
      }

      const literalBytes = await this.readExactBytes(
        literalMatch.literalSize,
        deadlineMs,
        maxLiteralBytes,
      );
      segments.push({ type: 'literal', bytes: literalBytes });
    }

    const tokens = parseImapSegments(segments);
    const textLine = segments
      .map((seg) => (seg.type === 'text' ? decodeAsciiOrUtf8(seg.bytes) : `{${seg.bytes.byteLength}}`))
      .join('');

    return { segments, tokens, textLine };
  }
}

export function parseImapSegments(segments: ImapSegment[]): ImapValue[] {
  const stack: ImapValue[][] = [[]];

  for (const seg of segments) {
    if (seg.type === 'literal') {
      stack[stack.length - 1].push({ kind: 'literal', bytes: seg.bytes });
      continue;
    }

    const bytes = seg.bytes;
    const len = bytes.byteLength;
    let i = 0;

    while (i < len) {
      const b = bytes[i];
      if (b === 0x20 || b === 0x09) {
        i++;
        continue;
      }

      if (b === 0x28 /* '(' */) {
        const list: ImapValue[] = [];
        stack[stack.length - 1].push(list);
        stack.push(list);
        i++;
        continue;
      }

      if (b === 0x29 /* ')' */) {
        if (stack.length > 1) {
          stack.pop();
        }
        i++;
        continue;
      }

      if (b === 0x22 /* '"' */) {
        i++; // skip opening quote
        const out: number[] = [];
        while (i < len) {
          const ch = bytes[i];
          if (ch === 0x5c /* '\\' */ && i + 1 < len) {
            out.push(bytes[i + 1]);
            i += 2;
            continue;
          }
          if (ch === 0x22 /* '"' */) {
            i++;
            break;
          }
          out.push(ch);
          i++;
        }
        stack[stack.length - 1].push(decodeRawBytes(new Uint8Array(out)));
        continue;
      }

      // Atom (including bracketed forms such as BODY[], BODY[HEADER.FIELDS (...)], [CAPABILITY ...])
      const start = i;
      let bracketDepth = 0;
      let inQuote = false;
      while (i < len) {
        const ch = bytes[i];
        if (inQuote) {
          if (ch === 0x5c && i + 1 < len) {
            i += 2;
            continue;
          }
          if (ch === 0x22) {
            inQuote = false;
          }
          i++;
          continue;
        }

        if (ch === 0x5b /* '[' */) {
          bracketDepth++;
          i++;
          continue;
        }
        if (ch === 0x5d /* ']' */) {
          if (bracketDepth > 0) bracketDepth--;
          i++;
          if (bracketDepth === 0) {
            // Stop at end of standalone bracketed code or wait until delimiter if followed by more atom chars
            continue;
          }
          continue;
        }
        if (bracketDepth > 0) {
          if (ch === 0x22) {
            inQuote = true;
          }
          i++;
          continue;
        }
        if (ch === 0x20 || ch === 0x09 || ch === 0x28 || ch === 0x29 || ch === 0x22) {
          break;
        }
        i++;
      }

      const atom = decodeAsciiOrUtf8(bytes.subarray(start, i));
      if (atom.toUpperCase() === 'NIL') {
        stack[stack.length - 1].push(null);
      } else {
        stack[stack.length - 1].push(atom);
      }
    }
  }

  return stack[0];
}

export function imapValueToString(val: ImapValue | undefined): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val;
  if (isImapLiteral(val)) return decodeRawBytes(val.bytes);
  return '';
}

export function extractCapabilitiesFromResponse(tokens: ImapValue[]): string[] {
  const caps: string[] = [];
  if (tokens.length >= 2 && typeof tokens[0] === 'string' && tokens[0] === '*') {
    if (typeof tokens[1] === 'string' && tokens[1].toUpperCase() === 'CAPABILITY') {
      for (let i = 2; i < tokens.length; i++) {
        const tok = tokens[i];
        if (typeof tok === 'string') {
          caps.push(tok.toUpperCase());
        }
      }
      return caps;
    }
  }

  for (const token of tokens) {
    if (typeof token === 'string' && token.startsWith('[') && token.endsWith(']')) {
      const inner = token.slice(1, -1).trim();
      const parts = inner.split(/\s+/);
      if (parts[0]?.toUpperCase() === 'CAPABILITY') {
        for (let i = 1; i < parts.length; i++) {
          if (parts[i]) caps.push(parts[i].toUpperCase());
        }
      }
    }
  }
  return caps;
}

function parseEnvelopeAddresses(val: ImapValue | undefined): string[] {
  if (!Array.isArray(val)) return [];
  const formatted: string[] = [];
  for (const item of val) {
    if (!Array.isArray(item) || item.length < 4) continue;
    const personalName = imapValueToString(item[0]);
    const mailbox = imapValueToString(item[2]);
    const host = imapValueToString(item[3]);
    // Skip RFC 3501 group markers where host is NIL
    if (!host || !mailbox) continue;
    const addr = `${mailbox}@${host}`;
    formatted.push(formatMailbox(personalName, addr));
  }
  return formatted;
}

export function parseFetchListResponse(tokens: ImapValue[]): MessageSummary | undefined {
  if (tokens.length < 4 || tokens[0] !== '*') return undefined;
  const keyword = typeof tokens[2] === 'string' ? tokens[2].toUpperCase() : '';
  if (keyword !== 'FETCH') return undefined;
  const attrs = tokens[3];
  if (!Array.isArray(attrs)) return undefined;

  let uid = 0;
  let size = 0;
  let seen = false;
  let internalDate = '';
  let subject = '';
  let from = '';
  let envelopeDate = '';

  for (let i = 0; i < attrs.length - 1; i += 2) {
    const rawKey = attrs[i];
    const key = typeof rawKey === 'string' ? rawKey.toUpperCase() : '';
    const val = attrs[i + 1];

    switch (key) {
      case 'UID': {
        const parsed = Number(imapValueToString(val));
        if (Number.isFinite(parsed)) uid = parsed;
        break;
      }
      case 'RFC822.SIZE': {
        const parsed = Number(imapValueToString(val));
        if (Number.isFinite(parsed)) size = parsed;
        break;
      }
      case 'INTERNALDATE': {
        internalDate = imapValueToString(val);
        break;
      }
      case 'FLAGS': {
        if (Array.isArray(val)) {
          seen = val.some((flag) => typeof flag === 'string' && flag.toUpperCase() === '\\SEEN');
        }
        break;
      }
      case 'ENVELOPE': {
        if (Array.isArray(val)) {
          envelopeDate = imapValueToString(val[0]);
          subject = decodeMimeWords(imapValueToString(val[1]));
          const fromList = parseEnvelopeAddresses(val[2]);
          const senderList = fromList.length > 0 ? fromList : parseEnvelopeAddresses(val[3]);
          from = senderList[0] ?? '';
        }
        break;
      }
    }
  }

  if (uid <= 0) return undefined;

  return {
    uid,
    subject,
    from,
    date: normalizeDateString(envelopeDate || internalDate),
    size,
    seen,
  };
}

export function parseFetchDetailResponse(tokens: ImapValue[]): {
  uid?: number;
  size?: number;
  bodyBytes?: Uint8Array;
} | undefined {
  if (tokens.length < 4 || tokens[0] !== '*') return undefined;
  const keyword = typeof tokens[2] === 'string' ? tokens[2].toUpperCase() : '';
  if (keyword !== 'FETCH') return undefined;
  const attrs = tokens[3];
  if (!Array.isArray(attrs)) return undefined;

  let uid: number | undefined;
  let size: number | undefined;
  let bodyBytes: Uint8Array | undefined;

  for (let i = 0; i < attrs.length - 1; i += 2) {
    const rawKey = attrs[i];
    const key = typeof rawKey === 'string' ? rawKey.toUpperCase() : '';
    const val = attrs[i + 1];

    if (key === 'UID') {
      const parsed = Number(imapValueToString(val));
      if (Number.isFinite(parsed)) uid = parsed;
    } else if (key === 'RFC822.SIZE') {
      const parsed = Number(imapValueToString(val));
      if (Number.isFinite(parsed)) size = parsed;
    } else if (key === 'BODY[]' || key.startsWith('BODY[]<') || key === 'RFC822') {
      if (isImapLiteral(val)) {
        bodyBytes = val.bytes;
      } else if (typeof val === 'string') {
        bodyBytes = new TextEncoder().encode(val);
      }
    }
  }

  return { uid, size, bodyBytes };
}

export interface FetchPartResult {
  uid?: number;
  size?: number;
  bodyStructure?: ImapValue;
  /** section name (upper-cased, e.g. "HEADER", "1", "1.2") -> raw bytes */
  parts: Map<string, Uint8Array>;
}

/**
 * Parses a FETCH response that can carry BODYSTRUCTURE plus several BODY[...] sections at once.
 */
export function parseFetchPartMap(tokens: ImapValue[]): FetchPartResult | undefined {
  if (tokens.length < 4 || tokens[0] !== '*') return undefined;
  const keyword = typeof tokens[2] === 'string' ? tokens[2].toUpperCase() : '';
  if (keyword !== 'FETCH') return undefined;
  const attrs = tokens[3];
  if (!Array.isArray(attrs)) return undefined;

  const parts = new Map<string, Uint8Array>();
  let uid: number | undefined;
  let size: number | undefined;
  let bodyStructure: ImapValue | undefined;

  for (let i = 0; i + 1 < attrs.length; i += 2) {
    const rawKey = attrs[i];
    const key = typeof rawKey === 'string' ? rawKey : '';
    const upper = key.toUpperCase();
    const val = attrs[i + 1];

    if (upper === 'UID') {
      const parsed = Number(imapValueToString(val));
      if (Number.isFinite(parsed)) uid = parsed;
    } else if (upper === 'RFC822.SIZE') {
      const parsed = Number(imapValueToString(val));
      if (Number.isFinite(parsed)) size = parsed;
    } else if (upper === 'BODYSTRUCTURE') {
      bodyStructure = val;
    } else if (upper.startsWith('BODY[')) {
      const open = key.indexOf('[');
      const close = key.indexOf(']', open + 1);
      if (open === -1 || close === -1) continue;
      const section = key.slice(open + 1, close).trim().toUpperCase();
      if (isImapLiteral(val)) {
        parts.set(section, val.bytes);
      } else if (typeof val === 'string') {
        parts.set(section, new TextEncoder().encode(val));
      }
    }
  }

  return { uid, size, bodyStructure, parts };
}

export function compressUidSet(uids: number[]): { uidSet: string; uniqueUids: number[] } {
  const valid = new Set<number>();
  for (const uid of uids) {
    if (!Number.isInteger(uid) || uid <= 0) {
      throw new ImapAppError('INVALID_PARAMS', `非法的邮件 UID: ${uid}`);
    }
    valid.add(uid);
  }

  if (valid.size === 0) {
    throw new ImapAppError('INVALID_PARAMS', 'uids 不能为空');
  }

  const uniqueUids = Array.from(valid).toSorted((a, b) => a - b);
  const ranges: string[] = [];
  let rangeStart = uniqueUids[0];
  let rangeEnd = uniqueUids[0];

  for (let i = 1; i < uniqueUids.length; i++) {
    const current = uniqueUids[i];
    if (current === rangeEnd + 1) {
      rangeEnd = current;
    } else {
      ranges.push(rangeStart === rangeEnd ? `${rangeStart}` : `${rangeStart}:${rangeEnd}`);
      rangeStart = current;
      rangeEnd = current;
    }
  }
  ranges.push(rangeStart === rangeEnd ? `${rangeStart}` : `${rangeStart}:${rangeEnd}`);

  return { uidSet: ranges.join(','), uniqueUids };
}
