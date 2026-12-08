import type { AccountItem, MailboxInfo, MessageSummary } from '../../../src/types';
import { formatBytes, formatMailDate } from './formatters';

export interface MessageListHandlers {
  onRefresh: () => void;
  onToggleSelectAll: (checked: boolean) => void;
  onToggleMessageSelection: (uid: number, checked: boolean) => void;
  onOpenMessage: (uid: number) => void;
  onBatchDelete: () => void;
  onDeleteMessage: (uid: number) => void;
  onPageChange: (nextPage: number) => void;
  onUnreadOnlyChange: (unreadOnly: boolean) => void;
  onSearchChange: (query: string) => void;
  onAutoRefreshChange: (enabled: boolean) => void;
  onFolderChange: (mailbox: string) => void;
}

export interface MessageListState {
  account: AccountItem | null;
  messages: MessageSummary[];
  total: number;
  page: number;
  pageSize: number;
  loading: boolean;
  errorMessage: string | null;
  selectedUids: Set<number>;
  activeMessageUid: number | null;
  unreadOnly: boolean;
  searchQuery: string;
  autoRefresh: boolean;
  mailbox: string;
  mailboxes: MailboxInfo[];
}

export function filterVisibleMessages(
  messages: MessageSummary[],
  unreadOnly: boolean,
  searchQuery: string,
): MessageSummary[] {
  const q = searchQuery.trim().toLowerCase();
  return messages.filter((msg) => {
    if (unreadOnly && msg.seen) return false;
    if (q) {
      const subjectMatch = (msg.subject ?? '').toLowerCase().includes(q);
      const fromMatch = (msg.from ?? '').toLowerCase().includes(q);
      if (!subjectMatch && !fromMatch) return false;
    }
    return true;
  });
}

interface FolderSelectElement {
  value: string;
  disabled: boolean;
  options: ArrayLike<{ value: string }> & Iterable<{ value: string }>;
  replaceChildren: (...nodes: Node[]) => void;
  appendChild: (node: Node) => Node;
  addEventListener: (type: string, listener: () => void) => void;
}

function makeFolderOption(label: string, value: string): Node {
  const option = document.createElement('option');
  (option as unknown as { value: string }).value = value;
  option.textContent = label;
  return option;
}

export class MessageListPaneView {
  private accountTitleEl: HTMLElement;
  private accountServerEl: HTMLElement;
  private refreshBtn: HTMLButtonElement;
  private searchInput: HTMLInputElement;
  private selectAllCheckbox: HTMLInputElement;
  private unreadOnlyCheckbox: HTMLInputElement;
  private autoRefreshCheckbox: HTMLInputElement;
  private deleteBtn: HTMLButtonElement;
  private listEl: HTMLUListElement;
  private stateBannerEl: HTMLElement;
  private skeletonEl: HTMLElement;
  private prevBtn: HTMLButtonElement;
  private nextBtn: HTMLButtonElement;
  private pageInfoEl: HTMLElement;
  private folderSelect: FolderSelectElement | null;
  private folderSignature = '';
  private handlers: MessageListHandlers;
  private contextMenu: HTMLElement;
  private contextTrigger: HTMLElement | null = null;

  constructor(root: HTMLElement, handlers: MessageListHandlers) {
    this.handlers = handlers;
    this.contextMenu = document.createElement('div');
    this.contextMenu.className = 'message-context-menu';
    this.contextMenu.setAttribute('role', 'menu');
    this.contextMenu.setAttribute('aria-label', '邮件操作');
    this.contextMenu.hidden = true;
    root.appendChild(this.contextMenu);
    document.addEventListener('pointerdown', (event) => {
      if (!this.contextMenu.contains(event.target as Node)) this.closeContextMenu();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !this.contextMenu.hidden) {
        event.preventDefault();
        this.closeContextMenu(true);
      }
    });
    this.contextMenu.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const buttons = Array.from(this.contextMenu.querySelectorAll<HTMLButtonElement>('button'));
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const offset = event.key === 'ArrowDown' ? 1 : -1;
      buttons[(current + offset + buttons.length) % buttons.length]?.focus();
      event.preventDefault();
    });
    window.addEventListener('resize', () => this.closeContextMenu());
    root.addEventListener('scroll', () => this.closeContextMenu(), true);
    this.accountTitleEl = root.querySelector<HTMLElement>('#mailbox-account-title')!;
    this.accountServerEl = root.querySelector<HTMLElement>('#mailbox-server-subtitle')!;
    this.refreshBtn = root.querySelector<HTMLButtonElement>('#mailbox-refresh-btn')!;
    this.searchInput = root.querySelector<HTMLInputElement>('#message-search-input')!;
    this.selectAllCheckbox = root.querySelector<HTMLInputElement>('#mailbox-select-all')!;
    this.unreadOnlyCheckbox = root.querySelector<HTMLInputElement>('#mailbox-unread-only')!;
    this.autoRefreshCheckbox = root.querySelector<HTMLInputElement>('#mailbox-auto-refresh')!;
    this.deleteBtn = root.querySelector<HTMLButtonElement>('#mailbox-batch-delete-btn')!;
    this.listEl = root.querySelector<HTMLUListElement>('#message-list')!;
    this.stateBannerEl = root.querySelector<HTMLElement>('#message-list-state')!;
    this.skeletonEl = root.querySelector<HTMLElement>('#message-list-skeleton')!;
    this.prevBtn = root.querySelector<HTMLButtonElement>('#page-prev-btn')!;
    this.nextBtn = root.querySelector<HTMLButtonElement>('#page-next-btn')!;
    this.pageInfoEl = root.querySelector<HTMLElement>('#page-info-text')!;
    const folderEl = root.querySelector<HTMLElement>('#mailbox-folder-select');
    this.folderSelect = folderEl ? (folderEl as unknown as FolderSelectElement) : null;
    this.folderSelect?.addEventListener('change', () => {
      if (this.folderSelect) this.handlers.onFolderChange(this.folderSelect.value);
    });

    this.refreshBtn.addEventListener('click', () => this.handlers.onRefresh());
    this.searchInput.addEventListener('input', () => {
      this.handlers.onSearchChange(this.searchInput.value);
    });
    this.selectAllCheckbox.addEventListener('change', () => {
      this.handlers.onToggleSelectAll(this.selectAllCheckbox.checked);
    });
    this.unreadOnlyCheckbox.addEventListener('change', () => {
      this.handlers.onUnreadOnlyChange(this.unreadOnlyCheckbox.checked);
    });
    this.autoRefreshCheckbox.addEventListener('change', () => {
      this.handlers.onAutoRefreshChange(this.autoRefreshCheckbox.checked);
    });
    this.deleteBtn.addEventListener('click', () => this.handlers.onBatchDelete());

    this.prevBtn.addEventListener('click', () => {
      this.handlers.onPageChange(Number(this.prevBtn.dataset.targetPage || '1'));
    });
    this.nextBtn.addEventListener('click', () => {
      this.handlers.onPageChange(Number(this.nextBtn.dataset.targetPage || '1'));
    });

    // Keyboard arrow navigation across email rows
    this.listEl.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const target = e.target as HTMLElement | null;
      if (!target || !target.classList.contains('message-row-btn')) return;
      const buttons = Array.from(this.listEl.querySelectorAll<HTMLButtonElement>('.message-row-btn'));
      const idx = buttons.indexOf(target as HTMLButtonElement);
      if (idx === -1) return;
      e.preventDefault();
      const nextIdx = e.key === 'ArrowDown' ? Math.min(buttons.length - 1, idx + 1) : Math.max(0, idx - 1);
      buttons[nextIdx]?.focus();
    });
  }

  private describeFolder(folder: MailboxInfo): string {
    if (folder.name.toUpperCase() === 'INBOX') return '收件箱';
    const labels: Record<string, string> = {
      '\\SENT': '已发送',
      '\\DRAFTS': '草稿',
      '\\TRASH': '废纸篓',
      '\\JUNK': '垃圾邮件',
      '\\ARCHIVE': '归档',
      '\\FLAGGED': '星标',
      '\\ALL': '全部邮件',
      '\\IMPORTANT': '重要',
    };
    const label = folder.specialUse ? labels[folder.specialUse.toUpperCase()] : undefined;
    if (label) return `${label}（${folder.displayName}）`;
    return folder.displayName;
  }

  private renderFolderOptions(state: MessageListState): void {
    const select = this.folderSelect;
    if (!select) return;
    const folders =
      state.mailboxes.length > 0
        ? state.mailboxes
        : [
            {
              name: 'INBOX',
              displayName: '收件箱',
              delimiter: '/',
              flags: [],
              selectable: true,
            } as MailboxInfo,
          ];

    const signature = folders.map((f) => `${f.name}\u0000${f.displayName}`).join('\u0001');
    if (signature !== this.folderSignature) {
      const selectable = folders.filter((f) => f.selectable);
      const inboxFirst = selectable.slice().sort((a, b) => {
        const rank = (f: MailboxInfo): number =>
          f.name.toUpperCase() === 'INBOX' ? 0 : f.specialUse ? 1 : 2;
        return rank(a) - rank(b);
      });
      select.replaceChildren(
        ...inboxFirst.map((folder) => makeFolderOption(this.describeFolder(folder), folder.name)),
      );
      this.folderSignature = signature;
    }

    const target = state.mailbox || 'INBOX';
    if (select.value !== target) {
      const exists = Array.from(select.options).some((option) => option.value === target);
      if (!exists && target) {
        select.appendChild(makeFolderOption(target, target));
      }
      select.value = target;
    }
    select.disabled = state.loading || select.options.length === 0;
  }

  private closeContextMenu(restoreFocus = false): void {
    this.contextMenu.hidden = true;
    if (restoreFocus) this.contextTrigger?.focus();
    this.contextTrigger = null;
  }

  private openContextMenu(event: MouseEvent, uid: number, selected: boolean, trigger: HTMLElement): void {
    event.preventDefault();
    this.contextTrigger = trigger;
    const addAction = (label: string, action: () => void, danger = false) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'menuitem');
      button.textContent = label;
      if (danger) button.classList.add('is-danger');
      button.addEventListener('click', () => {
        this.closeContextMenu();
        action();
      });
      this.contextMenu.appendChild(button);
    };
    this.contextMenu.replaceChildren();
    addAction('打开邮件', () => this.handlers.onOpenMessage(uid));
    addAction(selected ? '取消选择' : '选择邮件', () => this.handlers.onToggleMessageSelection(uid, !selected));
    addAction('永久删除此邮件', () => this.handlers.onDeleteMessage(uid), true);
    this.contextMenu.hidden = false;
    // Keyboard-triggered context menus can have no pointer coordinates.
    const rect = trigger.getBoundingClientRect();
    const x = event.clientX || rect.left;
    const y = event.clientY || rect.bottom;
    const menuRect = this.contextMenu.getBoundingClientRect();
    this.contextMenu.style.left = `${Math.max(0, Math.min(x, window.innerWidth - menuRect.width))}px`;
    this.contextMenu.style.top = `${Math.max(0, Math.min(y, window.innerHeight - menuRect.height))}px`;
    this.contextMenu.querySelector<HTMLButtonElement>('button')?.focus();
  }

  render(state: MessageListState): void {
    this.closeContextMenu();
    this.unreadOnlyCheckbox.checked = state.unreadOnly;
    this.autoRefreshCheckbox.checked = state.autoRefresh;
    if (this.searchInput.value !== state.searchQuery) {
      this.searchInput.value = state.searchQuery;
    }

    if (!state.account) {
      this.accountTitleEl.textContent = '收件箱';
      this.accountServerEl.textContent = '请在左侧选择已导入的邮箱账号查看邮件';
      this.refreshBtn.disabled = true;
      this.searchInput.disabled = true;
      this.selectAllCheckbox.disabled = true;
      this.selectAllCheckbox.checked = false;
      this.selectAllCheckbox.indeterminate = false;
      this.unreadOnlyCheckbox.disabled = true;
      this.deleteBtn.disabled = true;
      this.deleteBtn.textContent = '批量删除';
      this.prevBtn.disabled = true;
      this.nextBtn.disabled = true;
      this.pageInfoEl.textContent = '-';
      if (this.folderSelect) {
        this.folderSelect.disabled = true;
        this.folderSelect.replaceChildren(makeFolderOption('收件箱', 'INBOX'));
      }
      this.skeletonEl.hidden = true;
      this.listEl.replaceChildren();
      this.stateBannerEl.hidden = false;
      this.stateBannerEl.className = 'pane-empty';
      this.stateBannerEl.textContent = '选择一个账号即可分页读取邮件列表。';
      return;
    }

    this.renderFolderOptions(state);

    this.accountTitleEl.textContent = state.account.email;
    this.accountServerEl.textContent = state.account.imapHost
      ? `${state.account.imapHost}:${state.account.imapPort ?? 993} (${
          (state.account.tlsMode ?? 'tls').toUpperCase()
        }) · 共 ${state.total} 封`
      : '将通过 5 级自动寻址连接 IMAP';

    this.refreshBtn.disabled = state.loading;
    this.searchInput.disabled = false;
    this.unreadOnlyCheckbox.disabled = state.loading;

    const displayedMessages = filterVisibleMessages(
      state.messages,
      state.unreadOnly,
      state.searchQuery,
    );

    const allChecked =
      displayedMessages.length > 0 && displayedMessages.every((m) => state.selectedUids.has(m.uid));
    const someChecked =
      displayedMessages.some((m) => state.selectedUids.has(m.uid)) && !allChecked;

    this.selectAllCheckbox.disabled = state.loading || displayedMessages.length === 0;
    this.selectAllCheckbox.checked = allChecked;
    this.selectAllCheckbox.indeterminate = someChecked;

    const selectedCount = state.selectedUids.size;
    this.deleteBtn.disabled = state.loading || selectedCount === 0;
    this.deleteBtn.textContent = selectedCount > 0 ? `批量删除 (${selectedCount})` : '批量删除';

    const totalPages = state.total > 0 ? Math.ceil(state.total / state.pageSize) : 0;
    this.prevBtn.disabled = state.loading || state.page <= 1;
    this.prevBtn.dataset.targetPage = String(Math.max(1, state.page - 1));
    this.nextBtn.disabled = state.loading || totalPages === 0 || state.page >= totalPages;
    this.nextBtn.dataset.targetPage = String(state.page + 1);
    this.pageInfoEl.textContent =
      totalPages > 0 ? `第 ${state.page} / ${totalPages} 页 · 共 ${state.total} 封` : '共 0 封';

    if (state.loading) {
      this.listEl.replaceChildren();
      this.stateBannerEl.hidden = true;
      this.skeletonEl.hidden = false;
      return;
    }

    this.skeletonEl.hidden = true;

    if (state.errorMessage) {
      this.listEl.replaceChildren();
      this.stateBannerEl.hidden = false;
      this.stateBannerEl.className = 'pane-error';
      this.stateBannerEl.textContent = state.errorMessage;
      return;
    }

    if (state.messages.length === 0) {
      this.listEl.replaceChildren();
      this.stateBannerEl.hidden = false;
      this.stateBannerEl.className = 'pane-empty';
      this.stateBannerEl.textContent = '该邮件夹当前没有邮件。';
      return;
    }

    if (displayedMessages.length === 0) {
      this.listEl.replaceChildren();
      this.stateBannerEl.hidden = false;
      this.stateBannerEl.className = 'pane-empty';
      this.stateBannerEl.textContent = state.searchQuery.trim()
        ? '没有匹配该关键词的邮件。'
        : '当前页没有未读邮件，可取消勾选「仅未读」查看全部。';
      return;
    }

    this.stateBannerEl.hidden = true;

    const items = displayedMessages.map((msg) => {
      const li = document.createElement('li');
      li.className = 'message-row';
      li.addEventListener('contextmenu', (event) => {
        this.openContextMenu(event, msg.uid, state.selectedUids.has(msg.uid), contentBtn);
      });
      if (!msg.seen) li.classList.add('is-unread');
      if (msg.uid === state.activeMessageUid) li.classList.add('is-active');

      const checkboxWrap = document.createElement('label');
      checkboxWrap.className = 'row-checkbox-wrap';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = state.selectedUids.has(msg.uid);
      checkbox.setAttribute('aria-label', `选择邮件 ${msg.subject || '(无主题)'}`);
      checkbox.addEventListener('change', () => {
        this.handlers.onToggleMessageSelection(msg.uid, checkbox.checked);
      });
      checkboxWrap.appendChild(checkbox);

      const contentBtn = document.createElement('button');
      contentBtn.type = 'button';
      contentBtn.className = 'message-row-btn';
      if (msg.uid === state.activeMessageUid) {
        contentBtn.setAttribute('aria-current', 'true');
      }
      contentBtn.addEventListener('click', () => this.handlers.onOpenMessage(msg.uid));

      const line1 = document.createElement('div');
      line1.className = 'message-row-top';

      const readIndicator = document.createElement('span');
      readIndicator.className = msg.seen ? 'read-dot is-seen' : 'read-dot is-unseen';
      readIndicator.setAttribute('aria-hidden', 'true');

      const readSr = document.createElement('span');
      readSr.className = 'visually-hidden';
      readSr.textContent = msg.seen ? '已读' : '未读';

      const fromEl = document.createElement('span');
      fromEl.className = 'message-from';
      fromEl.textContent = msg.from || '未知发件人';

      const dateEl = document.createElement('span');
      dateEl.className = 'message-date';
      dateEl.textContent = formatMailDate(msg.date);

      for (const element of [readIndicator, readSr, fromEl, dateEl]) line1.appendChild(element);

      const line2 = document.createElement('div');
      line2.className = 'message-row-bottom';

      const subjectEl = document.createElement('span');
      subjectEl.className = 'message-subject';
      subjectEl.textContent = msg.subject || '(无主题)';

      const sizeEl = document.createElement('span');
      sizeEl.className = 'message-size';
      sizeEl.textContent = formatBytes(msg.size);

      line2.appendChild(subjectEl);
      line2.appendChild(sizeEl);
      contentBtn.appendChild(line1);
      contentBtn.appendChild(line2);

      li.appendChild(checkboxWrap);
      li.appendChild(contentBtn);
      return li;
    });

    this.listEl.replaceChildren(...items);
  }
}
