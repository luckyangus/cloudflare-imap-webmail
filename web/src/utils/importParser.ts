import type { AccountItem } from '../../../src/types';
import { isValidImapHost, parseValidPort } from './validation';

export interface ParsedAccountEntry {
  email: string;
  password: string;
  imapHost?: string;
  imapPort?: number;
}

export interface ImportParseFailure {
  lineNumber: number;
  raw: string;
  reason: string;
}

export interface ImportParseResult {
  entries: ParsedAccountEntry[];
  failures: ImportParseFailure[];
  totalLines: number;
  ignoredLines: number;
}

export type DuplicateStrategy = 'overwrite' | 'skip';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isCleanEmailToken(candidate: string): boolean {
  if (!EMAIL_REGEX.test(candidate)) return false;
  // An email token must not contain our non-whitespace delimiters
  return !/[|:\t]/.test(candidate) && !candidate.includes('---');
}

type DelimiterKind =
  | { type: 'literal'; sep: string }
  | { type: 'whitespace' };

const DELIMITER_PRIORITY: DelimiterKind[] = [
  { type: 'literal', sep: '----' },
  { type: 'literal', sep: '---' },
  { type: 'literal', sep: '|' },
  { type: 'literal', sep: '\t' },
  { type: 'literal', sep: ':' },
  { type: 'whitespace' },
  { type: 'literal', sep: ',' },
];

function splitWithDelimiter(line: string, delim: DelimiterKind): string[] | null {
  if (delim.type === 'whitespace') {
    const match = /\s+/.exec(line);
    if (!match) return null;
    const first = line.slice(0, match.index).trim();
    if (!isCleanEmailToken(first)) return null;
    return line.split(/\s+/);
  }

  const idx = line.indexOf(delim.sep);
  if (idx === -1) return null;
  const first = line.slice(0, idx).trim();
  if (!isCleanEmailToken(first)) return null;
  return line.split(delim.sep);
}

export function parseImportLine(rawLine: string): { entry?: ParsedAccountEntry; error?: string } {
  const line = rawLine.trim();

  for (const delim of DELIMITER_PRIORITY) {
    const parts = splitWithDelimiter(line, delim);
    if (!parts || parts.length < 2) continue;

    const email = parts[0].trim();
    const joiner = delim.type === 'whitespace' ? ' ' : delim.sep;

    if (parts.length === 2) {
      const password = parts[1];
      if (!password) {
        return { error: '密码字段为空' };
      }
      return { entry: { email, password } };
    }

    // Check trailing host + port only when >= 4 segments and last two segments are valid host + valid port
    if (parts.length >= 4) {
      const maybeHost = parts[parts.length - 2].trim();
      const maybePortStr = parts[parts.length - 1].trim();
      const maybePort = parseValidPort(maybePortStr);
      if (isValidImapHost(maybeHost) && maybePort !== undefined) {
        const password = parts.slice(1, -2).join(joiner);
        if (!password) {
          return { error: '密码字段为空' };
        }
        return {
          entry: {
            email,
            password,
            imapHost: maybeHost.toLowerCase(),
            imapPort: maybePort,
          },
        };
      }
    }

    // Protect passwords containing the delimiter (e.g. ':' inside password)
    const password = parts.slice(1).join(joiner);
    if (!password) {
      return { error: '密码字段为空' };
    }
    return { entry: { email, password } };
  }

  return { error: '未识别有效分隔符或首个字段不是合法邮箱格式' };
}

export function parseBatchImportText(text: string): ImportParseResult {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const entries: ParsedAccountEntry[] = [];
  const failures: ImportParseFailure[] = [];
  let ignoredLines = 0;

  for (let i = 0; i < lines.length; i++) {
    const lineNumber = i + 1;
    const trimmed = lines[i].trim();

    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) {
      ignoredLines++;
      continue;
    }

    const parsed = parseImportLine(trimmed);
    if (parsed.entry) {
      entries.push(parsed.entry);
    } else {
      failures.push({
        lineNumber,
        raw: trimmed,
        reason: parsed.error ?? '格式解析失败',
      });
    }
  }

  return {
    entries,
    failures,
    totalLines: lines.length,
    ignoredLines,
  };
}

export function mergeImportedAccounts(
  existing: AccountItem[],
  imported: ParsedAccountEntry[],
  strategy: DuplicateStrategy = 'overwrite',
): {
  accounts: AccountItem[];
  addedCount: number;
  updatedCount: number;
  skippedCount: number;
} {
  const byEmail = new Map<string, AccountItem>();
  const orderedIds: string[] = [];

  for (const item of existing) {
    const key = item.email.trim().toLowerCase();
    byEmail.set(key, item);
    orderedIds.push(key);
  }

  let addedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;

  for (const entry of imported) {
    const normalizedEmail = entry.email.trim();
    const key = normalizedEmail.toLowerCase();
    const existingItem = byEmail.get(key);

    if (existingItem) {
      if (strategy === 'skip') {
        skippedCount++;
        continue;
      }

      const updated: AccountItem = {
        ...existingItem,
        email: normalizedEmail,
        password: entry.password,
        imapHost: entry.imapHost ?? existingItem.imapHost,
        imapPort: entry.imapPort ?? existingItem.imapPort,
        tlsMode: entry.imapPort === 143 ? 'starttls' : entry.imapHost ? 'tls' : existingItem.tlsMode,
        discoverSource: entry.imapHost ? 'manual' : existingItem.discoverSource,
        status: 'idle',
        errorCode: undefined,
        errorMessage: undefined,
        totalMessages: undefined,
        lastCheckedAt: undefined,
      };
      byEmail.set(key, updated);
      updatedCount++;
      continue;
    }

    const newItem: AccountItem = {
      id: key,
      email: normalizedEmail,
      password: entry.password,
      imapHost: entry.imapHost,
      imapPort: entry.imapPort,
      tlsMode: entry.imapHost ? (entry.imapPort === 143 ? 'starttls' : 'tls') : undefined,
      discoverSource: entry.imapHost ? 'manual' : undefined,
      status: 'idle',
    };
    byEmail.set(key, newItem);
    orderedIds.push(key);
    addedCount++;
  }

  return {
    accounts: orderedIds.map((key) => byEmail.get(key)!),
    addedCount,
    updatedCount,
    skippedCount,
  };
}
