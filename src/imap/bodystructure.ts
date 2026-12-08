import type { ImapValue } from './parser';
import { imapValueToString } from './parser';
import { decodeMimeWords } from './mime';

export interface BodyPart {
  /** IMAP body part path used in BODY.PEEK[...] ("1", "1.2", ...). Empty for the root. */
  path: string;
  type: string;
  subtype: string;
  params: Record<string, string>;
  encoding: string;
  size: number;
  lines?: number;
  /** Content-ID without angle brackets. */
  contentId?: string;
  disposition?: string;
  filename?: string;
  children: BodyPart[];
  isMultipart: boolean;
}

export interface ParsedBodyStructure {
  root: BodyPart;
  /** Every non-multipart part, depth-first. */
  parts: BodyPart[];
  textHtml?: BodyPart;
  textPlain?: BodyPart;
  attachments: BodyPart[];
  /** True when the message is signed/encrypted, where part extraction would break verification. */
  protectedContent: boolean;
}

function readParams(val: ImapValue | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(val)) return out;
  for (let i = 0; i + 1 < val.length; i += 2) {
    const key = imapValueToString(val[i]).trim().toLowerCase();
    if (!key) continue;
    out[key] = imapValueToString(val[i + 1]);
  }
  return out;
}

function readDisposition(val: ImapValue | undefined): {
  disposition?: string;
  params: Record<string, string>;
} {
  if (!Array.isArray(val)) return { params: {} };
  const disposition = imapValueToString(val[0]).trim().toUpperCase() || undefined;
  return { disposition, params: readParams(val[1]) };
}

function isAttachmentPart(part: BodyPart): boolean {
  if (part.disposition === 'ATTACHMENT') return true;
  // Inline parts (e.g. cid: images) often carry a filename param but are not attachments.
  if (part.disposition === 'INLINE') return false;
  return Boolean(part.filename);
}

function readNumber(val: ImapValue | undefined): number {
  if (typeof val === 'number') return val as unknown as number;
  const parsed = Number(imapValueToString(val));
  return Number.isFinite(parsed) ? parsed : 0;
}

function buildSinglePart(list: ImapValue[], path: string): BodyPart {
  const type = imapValueToString(list[0]).trim().toUpperCase() || 'APPLICATION';
  const subtype = imapValueToString(list[1]).trim().toUpperCase() || 'OCTET-STREAM';
  const params = readParams(list[2]);
  const contentIdRaw = imapValueToString(list[3]).trim();
  const encoding = imapValueToString(list[5]).trim().toUpperCase() || '7BIT';
  const size = readNumber(list[6]);

  let extIndex = 7;
  let lines: number | undefined;
  if (type === 'TEXT' || type === 'MESSAGE') {
    const parsedLines = readNumber(list[7]);
    lines = parsedLines > 0 ? parsedLines : undefined;
    extIndex = 8;
  }

  const { disposition, params: dispositionParams } = readDisposition(list[extIndex + 1]);
  const filenameRaw = dispositionParams.filename || params.name || '';
  const contentId = contentIdRaw.replace(/^<|>$/g, '').trim() || undefined;

  return {
    path,
    type,
    subtype,
    params,
    encoding,
    size,
    lines,
    contentId,
    disposition,
    filename: filenameRaw ? decodeMimeWords(filenameRaw) : undefined,
    children: [],
    isMultipart: false,
  };
}

function buildNode(value: ImapValue, path: string): BodyPart | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;

  if (Array.isArray(value[0])) {
    // multipart: 1*body SP media-subtype [SP params ...]
    const children: BodyPart[] = [];
    let index = 0;
    while (index < value.length && Array.isArray(value[index])) {
      const childPath = path ? `${path}.${children.length + 1}` : `${children.length + 1}`;
      const child = buildNode(value[index] as ImapValue[], childPath);
      if (child) children.push(child);
      index++;
    }
    const subtype = imapValueToString(value[index]).trim().toUpperCase() || 'MIXED';
    const params = readParams(value[index + 1]);
    return {
      path,
      type: 'MULTIPART',
      subtype,
      params,
      encoding: '7BIT',
      size: 0,
      children,
      isMultipart: true,
    };
  }

  return buildSinglePart(value, path);
}

export function parseBodyStructure(value: ImapValue | undefined): ParsedBodyStructure | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  // RFC 3501: for a non-multipart message the whole body is part "1".
  const isMultipart = Array.isArray(value[0]);
  const root = buildNode(value as ImapValue, isMultipart ? '' : '1');
  if (!root) return undefined;

  const parts: BodyPart[] = [];
  const walk = (node: BodyPart): void => {
    if (!node.isMultipart) parts.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);

  const isInline = (part: BodyPart): boolean => !isAttachmentPart(part);

  const textHtml = parts.find((p) => p.type === 'TEXT' && p.subtype === 'HTML' && isInline(p));
  const textPlain = parts.find((p) => p.type === 'TEXT' && p.subtype === 'PLAIN' && isInline(p));
  const attachments = parts.filter((p) => isAttachmentPart(p) && p.path !== '');

  const subtype = root.isMultipart ? root.subtype : `${root.type}/${root.subtype}`;
  const protectedContent =
    root.isMultipart && (root.subtype === 'SIGNED' || root.subtype === 'ENCRYPTED');

  return {
    root,
    parts,
    textHtml,
    textPlain,
    attachments,
    protectedContent: protectedContent || subtype === 'MULTIPART/ENCRYPTED',
  };
}

/** Inline images referenced from HTML through cid:, small enough to embed in one response. */
export function collectInlineImageParts(
  structure: ParsedBodyStructure,
  maxSingleBytes: number,
  maxTotalBytes: number,
): BodyPart[] {
  const picked: BodyPart[] = [];
  let total = 0;
  for (const part of structure.parts) {
    if (part.type !== 'IMAGE') continue;
    if (!part.contentId) continue;
    if (isAttachmentPart(part)) continue;
    if (part.size <= 0 || part.size > maxSingleBytes) continue;
    if (total + part.size > maxTotalBytes) break;
    total += part.size;
    picked.push(part);
  }
  return picked;
}
