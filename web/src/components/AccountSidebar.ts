import type { AccountItem } from '../../../src/types';
import { getDiscoverSourceLabel } from './formatters';

export type AccountFilter = 'all' | 'ok' | 'error';

export interface AccountSidebarHandlers {
  onSelectAccount: (id: string) => void;
  onRetryAccount: (id: string) => void;
  onEditAccount: (id: string) => void;
  onCopyAccount: (id: string) => void;
  onDeleteAccount: (id: string) => void;
  onFilterChange: (filter: AccountFilter) => void;
  onSearchChange: (query: string) => void;
}

function getStatusText(status: AccountItem['status']): string {
  switch (status) {
    case 'checking':
      return '检测中';
    case 'ok':
      return '已连通';
    case 'error':
      return '失败';
    default:
      return '未检测';
  }
}

function getAccountMonogram(email: string): string {
  const domain = email.split('@')[1]?.trim().toUpperCase() ?? '';
  if (!domain) return '@';
  const rootLabel = domain.split('.')[0] ?? domain;
  return rootLabel.slice(0, 2);
}

export class AccountSidebarView {
  private listEl: HTMLUListElement;
  private emptyEl: HTMLElement;
  private countSummaryEl: HTMLElement;
  private filterButtons: NodeListOf<HTMLButtonElement>;
  private searchInput: HTMLInputElement;
  private handlers: AccountSidebarHandlers;

  constructor(root: HTMLElement, handlers: AccountSidebarHandlers) {
    this.handlers = handlers;
    this.listEl = root.querySelector<HTMLUListElement>('#account-list')!;
    this.emptyEl = root.querySelector<HTMLElement>('#account-empty-state')!;
    this.countSummaryEl = root.querySelector<HTMLElement>('#account-summary')!;
    this.filterButtons = root.querySelectorAll<HTMLButtonElement>('[data-account-filter]');
    this.searchInput = root.querySelector<HTMLInputElement>('#account-search-input')!;

    for (const btn of this.filterButtons) {
      btn.addEventListener('click', () => {
        const filter = (btn.dataset.accountFilter as AccountFilter) || 'all';
        this.handlers.onFilterChange(filter);
      });
    }

    this.searchInput.addEventListener('input', () => {
      this.handlers.onSearchChange(this.searchInput.value);
    });
  }

  render(
    accounts: AccountItem[],
    selectedAccountId: string | null,
    filter: AccountFilter,
    searchQuery: string,
  ): void {
    const okCount = accounts.filter((a) => a.status === 'ok').length;
    const errCount = accounts.filter((a) => a.status === 'error').length;
    const checkingCount = accounts.filter((a) => a.status === 'checking').length;

    this.countSummaryEl.textContent = `共 ${accounts.length} 个 · 可用 ${okCount} · 失败 ${errCount}${
      checkingCount > 0 ? ` · 检测中 ${checkingCount}` : ''
    }`;

    for (const btn of this.filterButtons) {
      const active = btn.dataset.accountFilter === filter;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.classList.toggle('is-active', active);
    }

    const q = searchQuery.trim().toLowerCase();
    const visible = accounts.filter((item) => {
      if (filter === 'ok' && item.status !== 'ok') return false;
      if (filter === 'error' && item.status !== 'error') return false;
      if (q && !item.email.toLowerCase().includes(q) && !(item.imapHost ?? '').toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    if (visible.length === 0) {
      this.listEl.replaceChildren();
      this.emptyEl.hidden = false;
      this.emptyEl.textContent =
        accounts.length === 0
          ? '尚未导入账号，点击上方「批量导入」添加邮箱。'
          : '当前筛选条件下没有匹配的账号。';
      return;
    }

    this.emptyEl.hidden = true;

    const nodes = visible.map((acc) => {
      const li = document.createElement('li');
      li.className = 'account-card';
      if (acc.id === selectedAccountId) {
        li.classList.add('is-selected');
      }

      const mainBtn = document.createElement('button');
      mainBtn.type = 'button';
      mainBtn.className = 'account-card-main';
      if (acc.id === selectedAccountId) {
        mainBtn.setAttribute('aria-current', 'true');
      }
      mainBtn.addEventListener('click', () => this.handlers.onSelectAccount(acc.id));

      const topRow = document.createElement('div');
      topRow.className = 'account-card-top';

      const avatar = document.createElement('span');
      avatar.className = `account-avatar status-${acc.status}`;
      avatar.setAttribute('aria-hidden', 'true');
      avatar.textContent = getAccountMonogram(acc.email);

      const emailWrap = document.createElement('div');
      emailWrap.className = 'account-email-wrap';

      const emailSpan = document.createElement('span');
      emailSpan.className = 'account-email';
      emailSpan.textContent = acc.email;

      const metaRow = document.createElement('div');
      metaRow.className = 'account-card-meta';

      const statusWrap = document.createElement('span');
      statusWrap.className = `status-pill status-${acc.status}`;

      const dot = document.createElement('span');
      dot.className = 'status-dot';
      dot.setAttribute('aria-hidden', 'true');

      const statusText = document.createElement('span');
      statusText.textContent = getStatusText(acc.status);
      statusWrap.append(dot, statusText);

      const sourceBadge = document.createElement('span');
      sourceBadge.className = 'meta-badge';
      sourceBadge.textContent = getDiscoverSourceLabel(acc.discoverSource);

      metaRow.append(statusWrap, sourceBadge);

      if (acc.imapHost) {
        const hostSpan = document.createElement('span');
        hostSpan.className = 'meta-host';
        hostSpan.textContent = `${acc.imapHost}:${acc.imapPort ?? (acc.tlsMode === 'starttls' ? 143 : 993)}`;
        metaRow.appendChild(hostSpan);
      }

      if (typeof acc.totalMessages === 'number') {
        const totalBadge = document.createElement('span');
        totalBadge.className = 'meta-count';
        totalBadge.textContent = `${acc.totalMessages} 封`;
        metaRow.appendChild(totalBadge);
      }

      emailWrap.append(emailSpan, metaRow);
      topRow.append(avatar, emailWrap);
      mainBtn.append(topRow);

      if (acc.status === 'error' && acc.errorMessage) {
        const errBox = document.createElement('p');
        errBox.className = 'account-error-msg';
        errBox.textContent = acc.errorCode ? `[${acc.errorCode}] ${acc.errorMessage}` : acc.errorMessage;
        mainBtn.appendChild(errBox);

        if (acc.errorDetail) {
          const detailBox = document.createElement('p');
          detailBox.className = 'account-error-detail';
          detailBox.textContent = `服务端返回: ${acc.errorDetail}`;
          mainBtn.appendChild(detailBox);
        }
      }

      const actionsBar = document.createElement('div');
      actionsBar.className = 'account-card-actions';

      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'icon-btn';
      retryBtn.textContent = '验活';
      retryBtn.setAttribute('aria-label', `重新验活 ${acc.email}`);
      retryBtn.disabled = acc.status === 'checking';
      retryBtn.addEventListener('click', () => this.handlers.onRetryAccount(acc.id));

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'icon-btn';
      editBtn.textContent = '配置';
      editBtn.setAttribute('aria-label', `配置 ${acc.email} 的 IMAP 服务器`);
      editBtn.addEventListener('click', () => this.handlers.onEditAccount(acc.id));

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'icon-btn';
      copyBtn.textContent = '复制';
      copyBtn.setAttribute('aria-label', `复制 ${acc.email} 邮箱地址`);
      copyBtn.addEventListener('click', () => this.handlers.onCopyAccount(acc.id));

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'icon-btn danger-subtle';
      deleteBtn.textContent = '移除';
      deleteBtn.setAttribute('aria-label', `从本地列表移除 ${acc.email}`);
      deleteBtn.addEventListener('click', () => this.handlers.onDeleteAccount(acc.id));

      actionsBar.append(retryBtn, editBtn, copyBtn, deleteBtn);
      li.append(mainBtn, actionsBar);
      return li;
    });

    this.listEl.replaceChildren(...nodes);
  }
}
