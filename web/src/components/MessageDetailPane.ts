import type { AttachmentMeta, MessageDetailResponseData } from '../../../src/types';
import type { TranslatedEmailContent } from '../utils/translateEmail';
import { buildSandboxedEmailSrcdoc, formatBytes, formatMailDate } from './formatters';

export type BodyViewMode = 'html' | 'text';

export interface MessageDetailState {
  loading: boolean;
  errorMessage: string | null;
  detail: MessageDetailResponseData | null;
  viewMode: BodyViewMode;
  showTranslation: boolean;
  translating: boolean;
  translatedContent: TranslatedEmailContent | null;
}

export class MessageDetailPaneView {
  private emptyEl: HTMLElement;
  private skeletonEl: HTMLElement;
  private contentEl: HTMLElement;
  private subjectEl: HTMLElement;
  private fromEl: HTMLElement;
  private toEl: HTMLElement;
  private ccRowEl: HTMLElement;
  private ccEl: HTMLElement;
  private dateEl: HTMLElement;
  private attachmentsRowEl: HTMLElement;
  private attachmentsListEl: HTMLUListElement;
  private translatedBadgeEl: HTMLElement;
  private translateBtn: HTMLButtonElement;
  private htmlModeBtn: HTMLButtonElement;
  private textModeBtn: HTMLButtonElement;
  private copySubjectBtn: HTMLButtonElement;
  private renderBoxEl: HTMLElement;
  private textPreEl: HTMLPreElement;
  private activeIframe: HTMLIFrameElement | null = null;
  private activeSrcdoc = '';
  private onViewModeChange: (mode: BodyViewMode) => void;
  private onDownloadAttachment: (meta: AttachmentMeta, button: HTMLButtonElement) => void;

  constructor(
    root: HTMLElement,
    onViewModeChange: (mode: BodyViewMode) => void,
    onCopySubject: (subject: string) => void,
    onToggleTranslate: () => void,
    onDownloadAttachment: (meta: AttachmentMeta, button: HTMLButtonElement) => void,
  ) {
    this.onViewModeChange = onViewModeChange;
    this.onDownloadAttachment = onDownloadAttachment;
    this.emptyEl = root.querySelector<HTMLElement>('#detail-empty-state')!;
    this.skeletonEl = root.querySelector<HTMLElement>('#detail-skeleton')!;
    this.contentEl = root.querySelector<HTMLElement>('#detail-content-wrap')!;
    this.subjectEl = root.querySelector<HTMLElement>('#detail-subject')!;
    this.fromEl = root.querySelector<HTMLElement>('#detail-from')!;
    this.toEl = root.querySelector<HTMLElement>('#detail-to')!;
    this.ccRowEl = root.querySelector<HTMLElement>('#detail-cc-row')!;
    this.ccEl = root.querySelector<HTMLElement>('#detail-cc')!;
    this.dateEl = root.querySelector<HTMLElement>('#detail-date')!;
    this.attachmentsRowEl = root.querySelector<HTMLElement>('#detail-attachments-row')!;
    this.attachmentsListEl = root.querySelector<HTMLUListElement>('#detail-attachments-list')!;
    this.translatedBadgeEl = root.querySelector<HTMLElement>('#detail-translated-badge')!;
    this.translateBtn = root.querySelector<HTMLButtonElement>('#detail-translate-btn')!;
    this.htmlModeBtn = root.querySelector<HTMLButtonElement>('#view-mode-html')!;
    this.textModeBtn = root.querySelector<HTMLButtonElement>('#view-mode-text')!;
    this.copySubjectBtn = root.querySelector<HTMLButtonElement>('#detail-copy-subject-btn')!;
    this.renderBoxEl = root.querySelector<HTMLElement>('.detail-render-box')!;
    this.textPreEl = root.querySelector<HTMLPreElement>('#detail-text-pre')!;
    this.activeIframe = root.querySelector<HTMLIFrameElement>('#detail-html-iframe');

    this.translateBtn.addEventListener('click', () => onToggleTranslate());
    this.htmlModeBtn.addEventListener('click', () => this.onViewModeChange('html'));
    this.textModeBtn.addEventListener('click', () => this.onViewModeChange('text'));
    this.copySubjectBtn.addEventListener('click', () => {
      onCopySubject(this.subjectEl.textContent ?? '');
    });
  }

  private clearIframe(): void {
    if (this.activeIframe) {
      this.activeIframe.remove();
      this.activeIframe = null;
    }
    this.activeSrcdoc = '';
  }

  private resetActionButtons(): void {
    this.translatedBadgeEl.hidden = true;
    this.translateBtn.disabled = true;
    this.translateBtn.textContent = '译为中文';
    this.translateBtn.classList.remove('is-translated');
    this.translateBtn.setAttribute('aria-pressed', 'false');
    this.htmlModeBtn.disabled = true;
    this.textModeBtn.disabled = true;
    this.copySubjectBtn.disabled = true;
  }

  render(state: MessageDetailState): void {
    if (state.loading) {
      this.clearIframe();
      this.contentEl.hidden = true;
      this.emptyEl.hidden = true;
      this.skeletonEl.hidden = false;
      this.resetActionButtons();
      return;
    }

    this.skeletonEl.hidden = true;

    if (state.errorMessage) {
      this.clearIframe();
      this.contentEl.hidden = true;
      this.emptyEl.hidden = false;
      this.emptyEl.className = 'pane-error';
      this.emptyEl.textContent = state.errorMessage;
      this.resetActionButtons();
      return;
    }

    if (!state.detail) {
      this.clearIframe();
      this.contentEl.hidden = true;
      this.emptyEl.hidden = false;
      this.emptyEl.className = 'pane-empty';
      this.emptyEl.textContent = '点击中间列表中的任意邮件即可在此安全预览正文与附件信息。';
      this.resetActionButtons();
      return;
    }

    const d = state.detail;
    const isTranslated = Boolean(state.showTranslation && state.translatedContent);
    const activeSubject = isTranslated ? state.translatedContent!.subject : d.subject;
    const activeText = isTranslated ? state.translatedContent!.text : d.text;
    const activeHtml = isTranslated ? state.translatedContent!.html : d.html;

    this.emptyEl.hidden = true;
    this.contentEl.hidden = false;
    this.copySubjectBtn.disabled = false;

    this.translatedBadgeEl.hidden = !isTranslated;
    this.translateBtn.disabled = state.translating;
    this.translateBtn.textContent = state.translating
      ? '翻译中…'
      : isTranslated
        ? '显示原文'
        : '译为中文';
    this.translateBtn.classList.toggle('is-translated', isTranslated);
    this.translateBtn.setAttribute('aria-pressed', isTranslated || state.translating ? 'true' : 'false');

    this.subjectEl.textContent = activeSubject || '(无主题)';
    this.fromEl.textContent = d.from || '未知发件人';
    this.toEl.textContent = d.to.length > 0 ? d.to.join(', ') : '-';

    if (d.cc && d.cc.length > 0) {
      this.ccRowEl.hidden = false;
      this.ccEl.textContent = d.cc.join(', ');
    } else {
      this.ccRowEl.hidden = true;
      this.ccEl.textContent = '';
    }

    this.dateEl.textContent = formatMailDate(d.date, true);

    if (d.attachments.length > 0) {
      this.attachmentsRowEl.hidden = false;
      const chips = d.attachments.map((att) => {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'attachment-download-btn';
        btn.textContent = `📎 ${att.filename} (${att.mimeType}, ${formatBytes(att.size)})`;
        btn.title = '点击下载附件';
        btn.addEventListener('click', () => this.onDownloadAttachment(att, btn));
        li.appendChild(btn);
        return li;
      });
      this.attachmentsListEl.replaceChildren(...chips);
    } else {
      this.attachmentsRowEl.hidden = true;
      this.attachmentsListEl.replaceChildren();
    }

    const hasHtml = Boolean(activeHtml && activeHtml.trim());
    const effectiveMode: BodyViewMode = state.viewMode === 'html' && hasHtml ? 'html' : 'text';

    this.htmlModeBtn.disabled = !hasHtml;
    this.textModeBtn.disabled = false;
    this.htmlModeBtn.setAttribute('aria-pressed', effectiveMode === 'html' ? 'true' : 'false');
    this.htmlModeBtn.classList.toggle('is-active', effectiveMode === 'html');

    this.textModeBtn.setAttribute('aria-pressed', effectiveMode === 'text' ? 'true' : 'false');
    this.textModeBtn.classList.toggle('is-active', effectiveMode === 'text');

    if (effectiveMode === 'html') {
      const nextSrcdoc = buildSandboxedEmailSrcdoc(activeHtml);
      this.textPreEl.hidden = true;
      this.textPreEl.textContent = '';

      if (!this.activeIframe || this.activeSrcdoc !== nextSrcdoc || !this.activeIframe.isConnected) {
        const nextIframe = document.createElement('iframe');
        nextIframe.id = 'detail-html-iframe';
        nextIframe.title = '邮件正文安全沙箱预览';
        nextIframe.setAttribute('sandbox', '');
        nextIframe.referrerPolicy = 'no-referrer';
        nextIframe.srcdoc = nextSrcdoc;
        this.activeIframe = nextIframe;
        this.activeSrcdoc = nextSrcdoc;
        this.renderBoxEl.replaceChildren(nextIframe, this.textPreEl);
      }
    } else {
      this.clearIframe();
      this.textPreEl.hidden = false;
      this.textPreEl.textContent =
        activeText || (hasHtml ? '（该邮件未附带纯文本版本，请切换到 HTML 视图查看）' : '（邮件正文为空）');
    }
  }
}
