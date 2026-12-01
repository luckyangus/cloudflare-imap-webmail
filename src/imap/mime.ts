import PostalMime, { decodeWords, type Address, type Attachment } from 'postal-mime';
import type { AttachmentMeta, MessageDetailResponseData } from '../types';

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
const utf8LossyDecoder = new TextDecoder('utf-8');
const latin1Decoder = new TextDecoder('windows-1252');

let gbkDecoder: TextDecoder | null | undefined;

function getGbkDecoder(): TextDecoder | null {
  if (gbkDecoder !== undefined) return gbkDecoder;
  try {
    gbkDecoder = new TextDecoder('gb18030', { fatal: true, ignoreBOM: false });
  } catch {
    gbkDecoder = null;
  }
  return gbkDecoder;
}

export function decodeRawBytes(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return '';
  try {
    return utf8FatalDecoder.decode(bytes);
  } catch {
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

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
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
    cidMap.set(rawCid.toLowerCase(), `data:${att.mimeType};base64,${uint8ArrayToBase64(bytes)}`);
  }

  if (cidMap.size === 0) return html;

  return html.replace(/cid:([^"'\s)>]+)/gi, (fullMatch, cidToken: string) => {
    const clean = cidToken.trim().toLowerCase();
    return cidMap.get(clean) ?? fullMatch;
  });
}

export async function parseRawEmailMessage(
  rawBytes: Uint8Array,
  uid: number,
): Promise<MessageDetailResponseData> {
  const parsed = await PostalMime.parse(rawBytes);
  const rawAttachments = parsed.attachments ?? [];

  const attachments: AttachmentMeta[] = rawAttachments.map((att) => ({
    filename: decodeMimeWords(att.filename) || '未命名附件',
    mimeType: att.mimeType || 'application/octet-stream',
    size: getAttachmentSize(att.content),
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
