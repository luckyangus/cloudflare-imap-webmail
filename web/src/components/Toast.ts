export type ToastVariant = 'info' | 'success' | 'error';

interface ToastRecord {
  el: HTMLElement;
  timer?: ReturnType<typeof setTimeout>;
  paused: boolean;
  triggerEl: HTMLElement | null;
}

export class ToastManager {
  private container: HTMLElement;
  private announcer: HTMLElement;
  private activeToasts: ToastRecord[] = [];
  private pendingWhileModal: Array<{ message: string; variant: ToastVariant }> = [];
  private observer: MutationObserver;

  constructor(container: HTMLElement, announcer: HTMLElement) {
    this.container = container;
    this.announcer = announcer;

    // Surface queued background notifications once any open modal dialog closes
    this.observer = new MutationObserver(() => {
      if (!document.querySelector('dialog[open]') && this.pendingWhileModal.length > 0) {
        const queued = this.pendingWhileModal.splice(0);
        const latest = queued[queued.length - 1];
        if (latest) {
          this.show(latest.message, latest.variant);
        }
      }
    });
    this.observer.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    });
  }

  private announceScreenReader(message: string): void {
    const ariaNotify = (document as unknown as { ariaNotify?: (msg: string) => void }).ariaNotify;
    if (typeof ariaNotify === 'function') {
      ariaNotify.call(document, message);
      return;
    }
    this.announcer.textContent = '';
    requestAnimationFrame(() => {
      this.announcer.textContent = message;
    });
  }

  show(message: string, variant: ToastVariant = 'info', durationMs = 4200): void {
    this.announceScreenReader(message);

    // Per persistent-toast-notifications guidance: suppress background toasts while a modal dialog is open
    if (document.querySelector('dialog[open]')) {
      this.pendingWhileModal.push({ message, variant });
      return;
    }

    while (this.activeToasts.length >= 4) {
      const oldest = this.activeToasts[0];
      if (oldest) this.dismiss(oldest, false);
    }

    const toastEl = document.createElement('div');
    toastEl.className = `toast-item toast-${variant}`;
    toastEl.setAttribute('popover', 'manual');
    toastEl.setAttribute('role', 'status');

    const badge = document.createElement('span');
    badge.className = 'toast-indicator';
    badge.setAttribute('aria-hidden', 'true');
    badge.textContent = variant === 'success' ? '✓' : variant === 'error' ? '!' : 'i';

    const textEl = document.createElement('span');
    textEl.className = 'toast-text';
    textEl.textContent = message;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'toast-close';
    closeBtn.setAttribute('aria-label', '关闭通知');
    closeBtn.textContent = '×';

    toastEl.append(badge, textEl, closeBtn);
    this.container.appendChild(toastEl);

    const record: ToastRecord = {
      el: toastEl,
      paused: false,
      triggerEl: document.activeElement instanceof HTMLElement ? document.activeElement : null,
    };

    const scheduleDismiss = () => {
      if (record.timer) clearTimeout(record.timer);
      if (record.paused) return;
      record.timer = setTimeout(() => this.dismiss(record, false), durationMs);
    };

    toastEl.addEventListener('mouseenter', () => {
      record.paused = true;
      if (record.timer) clearTimeout(record.timer);
    });
    toastEl.addEventListener('mouseleave', () => {
      record.paused = false;
      scheduleDismiss();
    });
    toastEl.addEventListener('focusin', () => {
      record.paused = true;
      if (record.timer) clearTimeout(record.timer);
    });
    toastEl.addEventListener('focusout', () => {
      if (!toastEl.contains(document.activeElement)) {
        record.paused = false;
        scheduleDismiss();
      }
    });

    closeBtn.addEventListener('click', () => {
      this.dismiss(record, true);
    });

    this.activeToasts.push(record);
    if (typeof toastEl.showPopover === 'function') {
      try {
        toastEl.showPopover();
      } catch {
        toastEl.setAttribute('data-open', 'true');
      }
    } else {
      toastEl.setAttribute('data-open', 'true');
    }
    this.repositionStack();
    scheduleDismiss();
  }

  private repositionStack(): void {
    // Top-layer manual popovers ignore container layout; position each active toast cleanly from bottom-end
    let offset = 16;
    for (let i = this.activeToasts.length - 1; i >= 0; i--) {
      const el = this.activeToasts[i].el;
      el.style.setProperty('--toast-offset', `${offset}px`);
      const h = el.getBoundingClientRect().height || 48;
      offset += h + 10;
    }
  }

  private dismiss(record: ToastRecord, userInitiated: boolean): void {
    if (record.timer) clearTimeout(record.timer);
    const idx = this.activeToasts.indexOf(record);
    if (idx === -1) return;

    const wasFocused = record.el.contains(document.activeElement);
    this.activeToasts.splice(idx, 1);

    if (typeof record.el.hidePopover === 'function') {
      try {
        record.el.hidePopover();
      } catch {
        // Ignore
      }
    }
    record.el.remove();
    this.repositionStack();

    if (userInitiated && wasFocused) {
      const nextToast = this.activeToasts[idx] ?? this.activeToasts[idx - 1];
      if (nextToast) {
        nextToast.el.querySelector<HTMLButtonElement>('.toast-close')?.focus();
      } else if (record.triggerEl && record.triggerEl.isConnected) {
        record.triggerEl.focus();
      }
    }
  }
}
