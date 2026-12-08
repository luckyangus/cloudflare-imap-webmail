import PostalMime, { decodeWords, type Address, type Attachment } from 'postal-mime';
import type { AttachmentMeta, MessageDetailResponseData } from '../types';

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
const utf8LossyDecoder = new TextDecoder('utf-8');
const latin1Decoder = new TextDecoder('windows-1252');

let gbkDecoder: TextDecoder | null | undefined;
let japaneseDecoders: TextDecoder[] | undefined;

function getGbkDecoder(): TextDecoder | null {
  if (gbkDecoder !== undefined) return gbkDecoder;
  try {
    gbkDecoder = new TextDecoder('gb18030', { fatal: true, ignoreBOM: false });
  } catch {
    gbkDecoder = null;
  }
  return gbkDecoder;
}

/** Legacy Japanese charsets are extremely common in this app's target mailboxes. */
function getJapaneseDecoders(): TextDecoder[] {
  if (japaneseDecoders !== undefined) return japaneseDecoders;
  const decoders: TextDecoder[] = [];
  for (const label of ['iso-2022-jp', 'shift_jis', 'euc-jp']) {
    try {
      decoders.push(new TextDecoder(label, { fatal: true, ignoreBOM: false }));
    } catch {
      // Encoding unsupported by this runtime
    }
  }
  japaneseDecoders = decoders;
  return decoders;
}

export function decodeRawBytes(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return '';
  try {
    return utf8FatalDecoder.decode(bytes);
  } catch {
    for (const decoder of getJapaneseDecoders()) {
      try {
        return decoder.decode(bytes);
      } catch {
        // Try the next candidate charset
      }
    }
    const gbk = getGbkDecoder();
    if (gbk) {
      try {
        return gbk.decode(bytes);
      } catch {
        // Fallback to windows-1252 / lossy utf-8
      }
    }
    return latin1Decoder.decode(bytes);
  }
}

export function decodeAsciiOrUtf8(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return '';
  return utf8LossyDecoder.decode(bytes);
}

export function decodeMimeWords(input: string | null | undefined): string {
  if (!input) return '';
  try {
    return decodeWords(input);
  } catch {
    return input;
  }
}

export function formatMailbox(name: string | undefined, address: string | undefined): string {
  const cleanName = decodeMimeWords(name).trim();
  const cleanAddr = (address ?? '').trim();
  if (cleanName && cleanAddr) {
    return cleanName === cleanAddr ? cleanAddr : `${cleanName} <${cleanAddr}>`;
  }
  return cleanAddr || cleanName;
}

export function formatSingleAddress(addr: Address | undefined): string {
  if (!addr) return '';
  if ('address' in addr && typeof addr.address === 'string') {
    return formatMailbox(addr.name, addr.address);
  }
  if ('group' in addr && Array.isArray(addr.group)) {
    return addr.group.map((m) => formatMailbox(m.name, m.address)).filter(Boolean).join(', ');
  }
  return '';
}

export function formatAddressList(list: Address[] | undefined): string[] {
  if (!Array.isArray(list)) return [];
  const results: string[] = [];
  for (const item of list) {
    if ('group' in item && Array.isArray(item.group)) {
      for (const member of item.group) {
        const formatted = formatMailbox(member.name, member.address);
        if (formatted) results.push(formatted);
      }
    } else {
      const formatted = formatSingleAddress(item);
      if (formatted) results.push(formatted);
    }
  }
  return results;
}

export function normalizeDateString(rawDate: string | undefined | null): string {
  if (!rawDate) return '';
  const trimmed = rawDate.trim();
  if (!trimmed) return '';
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return trimmed;
  return new Date(parsed).toISOString();
}

function getAttachmentSize(content: Attachment['content']): number {
  if (content instanceof ArrayBuffer) {
    return content.byteLength;
  }
  if (ArrayBuffer.isView(content)) {
    return content.byteLength;
  }
  if (typeof content === 'string') {
    return new TextEncoder().encode(content).byteLength;
  }
  return 0;
}

function attachmentToUint8Array(content: Attachment['content']): Uint8Array | null {
  if (content instanceof ArrayBuffer) {
    return new Uint8Array(content);
  }
  if (ArrayBuffer.isView(content)) {
    return new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
  }
  return null;
}

export function toBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function bytesToBinaryString(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
    binary += String.fromCharCode(...sub);
  }
  return binary;
}

/** Decodes a part body according to its MIME Content-Transfer-Encoding. */
export function decodeTransferEncoding(bytes: Uint8Array, encoding: string): Uint8Array {
  const normalized = (encoding || '').toUpperCase();
  if (normalized === 'BASE64') {
    const cleaned = bytesToBinaryString(bytes).replace(/[^A-Za-z0-9+/=]/g, '');
    if (!cleaned) return new Uint8Array(0);
    try {
      const decoded = atob(cleaned);
      const out = new Uint8Array(decoded.length);
      for (let i = 0; i < decoded.length; i++) out[i] = decoded.charCodeAt(i);
      return out;
    } catch {
      return bytes;
    }
  }

  if (normalized === 'QUOTED-PRINTABLE') {
    const out: number[] = [];
    for (let i = 0; i < bytes.byteLength; i++) {
      const byte = bytes[i];
      if (byte !== 0x3d /* '=' */) {
        out.push(byte);
        continue;
      }
      const next = bytes[i + 1];
      const third = bytes[i + 2];
      // Soft line break: "=\r\n" or "=\n"
      if (next === 0x0d && third === 0x0a) {
        i += 2;
        continue;
      }
      if (next === 0x0a) {
        i += 1;
        continue;
      }
      const hex = String.fromCharCode(next ?? 0, third ?? 0);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        out.push(parseInt(hex, 16));
        i += 2;
        continue;
      }
      out.push(byte);
    }
    return new Uint8Array(out);
  }

  return bytes;
}

function replaceCidReferences(html: string, cidMap: Map<string, string>): string {
  if (!html || cidMap.size === 0) return html;
  return html.replace(/cid:([^"'\s)>]+)/gi, (fullMatch, cidToken: string) => {
    const clean = cidToken.trim().toLowerCase();
    return cidMap.get(clean) ?? fullMatch;
  });
}

function inlineCidImages(html: string, attachments: Attachment[]): string {
  if (!html || attachments.length === 0 || !html.includes('cid:')) return html;

  const cidMap = new Map<string, string>();
  let totalEmbeddedBytes = 0;
  const MAX_SINGLE_CID = 256 * 1024;
  const MAX_TOTAL_CID = 1024 * 1024;

  for (const att of attachments) {
    if (!att.contentId || !att.mimeType?.toLowerCase().startsWith('image/')) continue;
    const rawCid = att.contentId.trim().replace(/^<|>$/g, '');
    if (!rawCid) continue;
    const bytes = attachmentToUint8Array(att.content);
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_SINGLE_CID) continue;
    if (totalEmbeddedBytes + bytes.byteLength > MAX_TOTAL_CID) break;
    totalEmbeddedBytes += bytes.byteLength;
    cidMap.set(rawCid.toLowerCase(), `data:${att.mimeType};base64,${toBase64(bytes)}`);
  }

  return replaceCidReferences(html, cidMap);
}

/** Builds a cid: -> data: map from raw inline image parts fetched by part path. */
export function buildInlineImageMap(
  images: Array<{ contentId?: string; mimeType: string; bytes: Uint8Array }>,
): Map<string, string> {
  const cidMap = new Map<string, string>();
  for (const image of images) {
    const rawCid = (image.contentId ?? '').trim().replace(/^<|>$/g, '').toLowerCase();
    if (!rawCid || image.bytes.byteLength === 0) continue;
    cidMap.set(rawCid, `data:${image.mimeType};base64,${toBase64(image.bytes)}`);
  }
  return cidMap;
}

export function applyInlineImages(html: string, images: Array<{ contentId?: string; mimeType: string; bytes: Uint8Array }>): string {
  if (!html || !html.includes('cid:')) return html;
  return replaceCidReferences(html, buildInlineImageMap(images));
}

/**
 * Decodes one raw IMAP body part by wrapping it in a minimal MIME entity and reusing
 * postal-mime, so charset / transfer-encoding handling stays identical to the full-parse path.
 */
export async function decodeBodyPart(
  part: { type: string; subtype: string; params: Record<string, string>; encoding: string },
  bytes: Uint8Array,
): Promise<{ text: string; html: string }> {
  const contentTypeParams = Object.entries(part.params)
    .filter(([key]) => key && key !== 'name')
    .map(([key, value]) => `; ${key}="${value.replace(/"/g, '')}"`)
    .join('');

  const header =
    `Content-Type: ${part.type}/${part.subtype}${contentTypeParams}\r\n` +
    `Content-Transfer-Encoding: ${part.encoding || '7BIT'}\r\n\r\n`;

  const headerBytes = new TextEncoder().encode(header);
  const combined = new Uint8Array(headerBytes.byteLength + bytes.byteLength);
  combined.set(headerBytes, 0);
  combined.set(bytes, headerBytes.byteLength);

  const parsed = await PostalMime.parse(combined, { attachmentEncoding: 'arraybuffer' });
  return {
    text: parsed.text ?? '',
    html: parsed.html ?? '',
  };
}

export interface HeaderSummary {
  subject: string;
  from: string;
  to: string[];
  cc: string[];
  date: string;
}

/** Parses only the RFC 822 header block (BODY[HEADER]) of a message. */
export async function parseHeaderBlock(bytes: Uint8Array): Promise<HeaderSummary> {
  const crlf = new TextEncoder().encode('\r\n');
  const combined = new Uint8Array(bytes.byteLength + 2);
  combined.set(bytes, 0);
  combined.set(crlf, bytes.byteLength);

  const parsed = await PostalMime.parse(combined, { attachmentEncoding: 'arraybuffer' });
  return {
    subject: decodeMimeWords(parsed.subject),
    from: formatSingleAddress(parsed.from),
    to: formatAddressList(parsed.to),
    cc: formatAddressList(parsed.cc),
    date: normalizeDateString(parsed.date),
  };
}

export async function parseRawEmailMessage(
  rawBytes: Uint8Array,
  uid: number,
): Promise<MessageDetailResponseData> {
  const parsed = await PostalMime.parse(rawBytes);
  // Only real attachments (explicit disposition or filename), so this list matches the
  // BODYSTRUCTURE-derived list used by the part-based fetch path.
  const rawAttachments = (parsed.attachments ?? []).filter(
    (att) => att.disposition === 'attachment' || Boolean(att.filename),
  );

  const attachments: AttachmentMeta[] = rawAttachments.map((att, index) => ({
    filename: decodeMimeWords(att.filename) || '未命名附件',
    mimeType: att.mimeType || 'application/octet-stream',
    size: getAttachmentSize(att.content),
    part: '',
    inline: att.disposition === 'inline',
    index,
  }));

  const rawHtml = parsed.html ?? '';
  const html = inlineCidImages(rawHtml, rawAttachments);

  return {
    uid,
    subject: decodeMimeWords(parsed.subject),
    from: formatSingleAddress(parsed.from),
    to: formatAddressList(parsed.to),
    cc: formatAddressList(parsed.cc),
    date: normalizeDateString(parsed.date),
    text: parsed.text ?? '',
    html,
    attachments,
  };
}
