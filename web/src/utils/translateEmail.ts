import type { MessageDetailResponseData } from '../../../src/types';
import { translateInBrowserOrServer } from './browserTranslate';

export interface TranslatedEmailContent {
  subject: string;
  text: string;
  html: string;
}

interface HtmlTextSlot {
  node: Text;
  leading: string;
  trailing: string;
  segmentIndex: number;
}

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE', 'PRE', 'SVG', 'TITLE']);
const NON_TRANSLATABLE_RE = /^[\d\s\-_.:/\\|()[\]{}@#$%^&*+=<>~`'".,!?;]+$/;
const URL_OR_EMAIL_RE = /^(?:https?:\/\/\S+|mailto:\S+|\S+@\S+\.\S+)$/i;
const MAX_TRANSLATABLE_SEGMENTS = 350;

function isWorthTranslating(core: string): boolean {
  if (!core) return false;
  if (NON_TRANSLATABLE_RE.test(core)) return false;
  if (URL_OR_EMAIL_RE.test(core)) return false;
  // Require at least one letter (Latin, Cyrillic, Greek, Arabic, Kana/Hangul, CJK, etc.)
  return /\p{L}/u.test(core);
}

export async function translateEmailContent(
  detail: MessageDetailResponseData,
  signal?: AbortSignal,
): Promise<TranslatedEmailContent> {
  const uniqueSegments: string[] = [];
  const segmentMap = new Map<string, number>();

  const registerSegment = (core: string): number | null => {
    if (!isWorthTranslating(core)) return null;
    const existing = segmentMap.get(core);
    if (existing !== undefined) return existing;
    if (uniqueSegments.length >= MAX_TRANSLATABLE_SEGMENTS) return null;
    const idx = uniqueSegments.length;
    uniqueSegments.push(core);
    segmentMap.set(core, idx);
    return idx;
  };

  const subjectIdx = registerSegment(detail.subject.trim());

  // Plain-text paragraphs split by blank/line boundaries so line structure stays intact
  const textLines = detail.text ? detail.text.split(/(\r?\n)/) : [];
  const textSlotIndices: Array<number | null> = textLines.map((part) => {
    if (part === '\n' || part === '\r\n') return null;
    return registerSegment(part.trim());
  });

  // Rich HTML text-node extraction preserving DOM layout, inline links, images, and CSS
  let parsedDoc: Document | null = null;
  const htmlSlots: HtmlTextSlot[] = [];

  if (detail.html && detail.html.trim()) {
    parsedDoc = new DOMParser().parseFromString(detail.html, 'text/html');
    const root = parsedDoc.body;
    if (root) {
      const walker = parsedDoc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          let parent = node.parentElement;
          while (parent) {
            if (SKIP_TAGS.has(parent.tagName)) {
              return NodeFilter.FILTER_REJECT;
            }
            parent = parent.parentElement;
          }
          return NodeFilter.FILTER_ACCEPT;
        },
      });

      let current: Node | null;
      while ((current = walker.nextNode()) !== null) {
        const textNode = current as Text;
        const raw = textNode.nodeValue ?? '';
        const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw);
        if (!match) continue;
        const [, leading, core, trailing] = match;
        const segIdx = registerSegment(core);
        if (segIdx !== null) {
          htmlSlots.push({ node: textNode, leading, trailing, segmentIndex: segIdx });
        }
      }
    }
  }

  if (uniqueSegments.length === 0) {
    return {
      subject: detail.subject,
      text: detail.text,
      html: detail.html,
    };
  }

  const translated = await translateInBrowserOrServer(uniqueSegments, signal);

  const nextSubject =
    subjectIdx !== null && translated[subjectIdx] ? translated[subjectIdx] : detail.subject;

  const nextText = textLines
    .map((part, idx) => {
      const segIdx = textSlotIndices[idx];
      if (segIdx === null) return part;
      const tr = translated[segIdx];
      if (!tr) return part;
      const wsMatch = /^(\s*)([\s\S]*?)(\s*)$/.exec(part);
      return wsMatch ? `${wsMatch[1]}${tr}${wsMatch[3]}` : tr;
    })
    .join('');

  let nextHtml = detail.html;
  if (parsedDoc?.body) {
    for (const slot of htmlSlots) {
      const tr = translated[slot.segmentIndex];
      if (tr) {
        slot.node.nodeValue = `${slot.leading}${tr}${slot.trailing}`;
      }
    }
    // Keep the document head and body attributes: email templates commonly put
    // their layout styles in <head> and their background on <body>.
    nextHtml = parsedDoc.documentElement.outerHTML;
  }

  return {
    subject: nextSubject,
    text: nextText,
    html: nextHtml,
  };
}
