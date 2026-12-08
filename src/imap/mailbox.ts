import type { MailboxInfo } from '../types';
import type { ImapValue } from './parser';
import { imapValueToString } from './parser';

/** RFC 3501 §5.1.3 modified UTF-7, used by IMAP mailbox names. */
export function decodeModifiedUtf7(input: string): string {
  if (!input.includes('&')) return input;

  let out = '';
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch !== '&') {
      out += ch;
      i++;
      continue;
    }
    const end = input.indexOf('-', i + 1);
    if (end === -1) {
      out += input.slice(i);
      break;
    }
    if (end === i + 1) {
      out += '&';
      i = end + 1;
      continue;
    }
    const b64 = input.slice(i + 1, end).replace(/,/g, '/');
    try {
      const binary = atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, '='));
      let decoded = '';
      for (let p = 0; p + 1 < binary.length; p += 2) {
        decoded += String.fromCharCode((binary.charCodeAt(p) << 8) | binary.charCodeAt(p + 1));
      }
      out += decoded;
    } catch {
      out += input.slice(i, end + 1);
    }
    i = end + 1;
  }
  return out;
}

/** Encodes a mailbox name for IMAP commands (only needed when the caller supplies a display name). */
export function encodeModifiedUtf7(input: string): string {
  let out = '';
  let pending = '';

  const flush = (): void => {
    if (!pending) return;
    let binary = '';
    for (const ch of pending) {
      const code = ch.codePointAt(0) ?? 0;
      if (code > 0xffff) {
        // Encode as surrogate pair (UTF-16BE)
        const v = code - 0x10000;
        const high = 0xd800 + (v >> 10);
        const low = 0xdc00 + (v & 0x3ff);
        binary += String.fromCharCode(high >> 8, high & 0xff, low >> 8, low & 0xff);
      } else {
        binary += String.fromCharCode(code >> 8, code & 0xff);
      }
    }
    out += `&${btoa(binary).replace(/\//g, ',').replace(/=+$/, '')}-`;
    pending = '';
  };

  for (const ch of input) {
    if (ch === '&') {
      flush();
      out += '&-';
    } else if (ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) < 0x7f) {
      flush();
      out += ch;
    } else {
      pending += ch;
    }
  }
  flush();
  return out;
}

const SPECIAL_USE_FLAGS = new Set([
  '\\SENT',
  '\\DRAFTS',
  '\\TRASH',
  '\\JUNK',
  '\\ARCHIVE',
  '\\FLAGGED',
  '\\ALL',
  '\\IMPORTANT',
]);

export function parseListResponse(tokens: ImapValue[]): MailboxInfo | undefined {
  if (tokens.length < 5) return undefined;
  if (tokens[0] !== '*') return undefined;
  const keyword = typeof tokens[1] === 'string' ? tokens[1].toUpperCase() : '';
  if (keyword !== 'LIST' && keyword !== 'LSUB') return undefined;

  const flagsRaw = tokens[2];
  const flags = Array.isArray(flagsRaw)
    ? flagsRaw
        .map((flag) => (typeof flag === 'string' ? flag : ''))
        .filter((flag): flag is string => Boolean(flag))
    : [];

  const delimiter = imapValueToString(tokens[3]);
  const name = imapValueToString(tokens[4]);
  if (!name) return undefined;

  const upperFlags = flags.map((flag) => flag.toUpperCase());
  const specialUse = flags.find((flag) => SPECIAL_USE_FLAGS.has(flag.toUpperCase()));

  return {
    name,
    displayName: decodeModifiedUtf7(name),
    delimiter: delimiter || '/',
    flags,
    specialUse,
    selectable: !upperFlags.includes('\\NOSELECT') && !upperFlags.includes('\\NONEXISTENT'),
  };
}
