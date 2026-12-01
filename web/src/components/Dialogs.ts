import type { AccountItem, TlsMode } from '../../../src/types';
import { parseBatchImportText, type DuplicateStrategy, type ImportParseResult } from '../utils/importParser';
import { isValidImapHost, parseValidPort } from '../utils/validation';

let supportsDisplayTransition: boolean | undefined;

function canTransitionDisplay(): boolean {
  if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
  if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  supportsDisplayTransition = getComputedStyle(probe).display === 'block';
  probe.remove();
  return supportsDisplayTransition;
}

function supportsTopLayerExit(): boolean {
  return Boolean(window.CSS?.supports?.('overlay', 'auto')) && canTransitionDisplay();
}

async function closeTopLayerDialog(dialog: HTMLDialogElement, returnValue = ''): Promise<void> {
  if (!dialog.open) return;
  if (!supportsTopLayerExit()) {
    dialog.setAttribute('data-closing', '');
    const animations = dialog.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((r) => setTimeout(r, 400)),
      ]);
    }
    if (!dialog.hasAttribute('data-closing')) return;
    dialog.removeAttribute('data-closing');
  }
  dialog.close(returnValue);
}

export function installDialogLightDismissFallback(): void {
  if ('closedBy' in HTMLDialogElement.prototype) return;

  const outside = (e: PointerEvent, dialog: HTMLDialogElement): boolean => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  for (const dialog of document.querySelectorAll<HTMLDialogElement>('dialog[closedby="any"]')) {
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => {
      pressedOutside = outside(e, dialog);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e, dialog)) {
        void closeTopLayerDialog(dialog, '');
      }
      pressedOutside = false;
    });
  }
}

function attachAnimatedCancel(dialog: HTMLDialogElement): void {
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    void closeTopLayerDialog(dialog, '');
  });
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
}

export function createConfirmDialogController(dialog: HTMLDialogElement) {
  const titleEl = dialog.querySelector<HTMLElement>('#confirm-dialog-title')!;
  const messageEl = dialog.querySelector<HTMLElement>('#confirm-dialog-message')!;
  const confirmBtn = dialog.querySelector<HTMLButtonElement>('#confirm-dialog-accept')!;
  const cancelBtn = dialog.querySelector<HTMLButtonElement>('#confirm-dialog-cancel')!;

  let resolver: ((confirmed: boolean) => void) | null = null;

  attachAnimatedCancel(dialog);

  dialog.addEventListener('close', () => {
    dialog.removeAttribute('data-closing');
    const confirmed = dialog.returnValue === 'confirm';
    dialog.returnValue = '';
    const cb = resolver;
    resolver = null;
    cb?.(confirmed);
  });

  return {
    ask(opts: ConfirmOptions): Promise<boolean> {
      titleEl.textContent = opts.title;
      messageEl.textContent = opts.message;
      confirmBtn.textContent = opts.confirmLabel;
      cancelBtn.textContent = opts.cancelLabel ?? '取消';
      dialog.returnValue = '';
      dialog.showModal();
      cancelBtn.focus();
      return new Promise((resolve) => {
        resolver = resolve;
      });
    },
  };
}

export interface ImportSubmitPayload {
  result: ImportParseResult;
  strategy: DuplicateStrategy;
}

export function createImportDialogController(
  dialog: HTMLDialogElement,
  onImport: (payload: ImportSubmitPayload) => void,
) {
  const form = dialog.querySelector<HTMLFormElement>('#import-form')!;
  const textarea = dialog.querySelector<HTMLTextAreaElement>('#import-textarea')!;
  const fileInput = dialog.querySelector<HTMLInputElement>('#import-file-input')!;
  const fileStatus = dialog.querySelector<HTMLElement>('#import-file-status')!;
  const previewBox = dialog.querySelector<HTMLElement>('#import-preview-summary')!;
  const failureList = dialog.querySelector<HTMLUListElement>('#import-failure-list')!;
  const closeBtn = dialog.querySelector<HTMLButtonElement>('#import-cancel-btn')!;

  let lastParsed: ImportParseResult | null = null;

  attachAnimatedCancel(dialog);

  const renderPreview = () => {
    const text = textarea.value;
    if (!text.trim()) {
      lastParsed = null;
      previewBox.textContent =
        '支持粘贴多行账号，或上传 .txt / .csv 文件（支持 :、---、----、|、Tab、空格 及 host:port）。';
      failureList.replaceChildren();
      failureList.hidden = true;
      return;
    }

    const parsed = parseBatchImportText(text);
    lastParsed = parsed;

    previewBox.textContent = `已识别 ${parsed.entries.length} 条有效账号${
      parsed.failures.length > 0 ? `，${parsed.failures.length} 行解析失败` : ''
    }${parsed.ignoredLines > 0 ? `（已跳过 ${parsed.ignoredLines} 行空行/注释）` : ''}`;

    if (parsed.failures.length > 0) {
      const items = parsed.failures.slice(0, 20).map((f) => {
        const li = document.createElement('li');
        li.textContent = `第 ${f.lineNumber} 行: ${f.reason} — ${f.raw}`;
        return li;
      });
      if (parsed.failures.length > 20) {
        const more = document.createElement('li');
        more.textContent = `… 其余 ${parsed.failures.length - 20} 行错误未展开`;
        items.push(more);
      }
      failureList.replaceChildren(...items);
      failureList.hidden = false;
    } else {
      failureList.replaceChildren();
      failureList.hidden = true;
    }
  };

  textarea.addEventListener('input', renderPreview);

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      textarea.value = textarea.value.trim()
        ? `${textarea.value.trimEnd()}\n${content}`
        : content;
      fileStatus.textContent = `已加载文件: ${file.name}`;
      renderPreview();
    } catch {
      fileStatus.textContent = `读取文件 ${file.name} 失败`;
    } finally {
      fileInput.value = '';
    }
  });

  closeBtn.addEventListener('click', () => {
    void closeTopLayerDialog(dialog, 'cancel');
  });

  dialog.addEventListener('close', () => {
    dialog.removeAttribute('data-closing');
    dialog.returnValue = '';
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    renderPreview();
    if (!lastParsed || lastParsed.entries.length === 0) {
      previewBox.textContent = '没有可导入的有效账号行，请检查输入格式。';
      textarea.focus();
      return;
    }

    const checkedStrategy = form.querySelector<HTMLInputElement>('input[name="dup-strategy"]:checked')?.value;
    const strategy: DuplicateStrategy = checkedStrategy === 'skip' ? 'skip' : 'overwrite';
    onImport({ result: lastParsed, strategy });
    textarea.value = '';
    fileStatus.textContent = '';
    renderPreview();
    void closeTopLayerDialog(dialog, 'imported');
  });

  return {
    open() {
      fileStatus.textContent = '';
      renderPreview();
      dialog.returnValue = '';
      dialog.showModal();
      textarea.focus();
    },
  };
}

export interface EditImapPayload {
  accountId: string;
  host: string;
  port: number;
  tlsMode: TlsMode;
}

export function createEditImapDialogController(
  dialog: HTMLDialogElement,
  onSaveAndVerify: (payload: EditImapPayload) => void,
) {
  const form = dialog.querySelector<HTMLFormElement>('#edit-imap-form')!;
  const emailLabel = dialog.querySelector<HTMLElement>('#edit-imap-email')!;
  const hostInput = dialog.querySelector<HTMLInputElement>('#edit-imap-host')!;
  const hostError = dialog.querySelector<HTMLElement>('#edit-imap-host-error')!;
  const portInput = dialog.querySelector<HTMLInputElement>('#edit-imap-port')!;
  const portError = dialog.querySelector<HTMLElement>('#edit-imap-port-error')!;
  const tlsRadio = dialog.querySelector<HTMLInputElement>('#edit-tls-ssl')!;
  const starttlsRadio = dialog.querySelector<HTMLInputElement>('#edit-tls-starttls')!;
  const cancelBtn = dialog.querySelector<HTMLButtonElement>('#edit-imap-cancel')!;

  let currentAccountId = '';

  attachAnimatedCancel(dialog);

  const validateHost = (): boolean => {
    const val = hostInput.value.trim();
    if (!isValidImapHost(val)) {
      hostInput.setAttribute('aria-invalid', 'true');
      hostError.textContent = '请输入合法的 IMAP 域名或 IP 地址（例如 imap.example.com）';
      return false;
    }
    hostInput.removeAttribute('aria-invalid');
    hostError.textContent = '';
    return true;
  };

  const validatePort = (): boolean => {
    const validPort = parseValidPort(portInput.value, true);
    if (validPort === undefined) {
      portInput.setAttribute('aria-invalid', 'true');
      portError.textContent = '端口需为 1~65535 的整数（不支持 25 端口）';
      return false;
    }
    portInput.removeAttribute('aria-invalid');
    portError.textContent = '';
    return true;
  };

  hostInput.addEventListener('blur', () => {
    if (hostInput.value.trim()) validateHost();
  });
  hostInput.addEventListener('input', () => {
    if (hostInput.getAttribute('aria-invalid') === 'true') validateHost();
  });

  portInput.addEventListener('blur', () => {
    if (portInput.value.trim()) validatePort();
  });
  portInput.addEventListener('input', () => {
    if (portInput.getAttribute('aria-invalid') === 'true') validatePort();
  });

  tlsRadio.addEventListener('change', () => {
    if (tlsRadio.checked && portInput.value.trim() === '143') {
      portInput.value = '993';
      validatePort();
    }
  });
  starttlsRadio.addEventListener('change', () => {
    if (starttlsRadio.checked && portInput.value.trim() === '993') {
      portInput.value = '143';
      validatePort();
    }
  });

  cancelBtn.addEventListener('click', () => {
    void closeTopLayerDialog(dialog, 'cancel');
  });

  dialog.addEventListener('close', () => {
    dialog.removeAttribute('data-closing');
    dialog.returnValue = '';
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const okHost = validateHost();
    const okPort = validatePort();
    if (!okHost) {
      hostInput.focus();
      return;
    }
    if (!okPort) {
      portInput.focus();
      return;
    }
    const tlsMode: TlsMode = starttlsRadio.checked ? 'starttls' : 'tls';
    onSaveAndVerify({
      accountId: currentAccountId,
      host: hostInput.value.trim().toLowerCase(),
      port: Number(portInput.value.trim()),
      tlsMode,
    });
    void closeTopLayerDialog(dialog, 'saved');
  });

  return {
    open(account: AccountItem) {
      currentAccountId = account.id;
      emailLabel.textContent = account.email;
      const domain = account.email.split('@')[1] ?? '';
      hostInput.value = account.imapHost ?? (domain ? `imap.${domain}` : '');
      const tlsMode = account.tlsMode ?? (account.imapPort === 143 ? 'starttls' : 'tls');
      tlsRadio.checked = tlsMode === 'tls';
      starttlsRadio.checked = tlsMode === 'starttls';
      portInput.value = String(account.imapPort ?? (tlsMode === 'starttls' ? 143 : 993));
      hostInput.removeAttribute('aria-invalid');
      portInput.removeAttribute('aria-invalid');
      hostError.textContent = '';
      portError.textContent = '';
      dialog.returnValue = '';
      dialog.showModal();
      hostInput.focus();
    },
  };
}
