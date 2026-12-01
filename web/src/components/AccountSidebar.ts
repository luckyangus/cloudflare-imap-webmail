import type { AccountItem } from '../../../src/types';
import { getDiscoverSourceLabel } from './formatters';

export type AccountFilter = 'all' | 'ok' | 'error';

export interface AccountSidebarHandlers {
  onSelectAccount: (id: string) => void;
  onRetryAccount: (id: string) => void;
  onEditAccount: (id: string) => void;
  onCopyEmail: (id: string) => void;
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
      return '待验活';
  }
}

function createIconSvg(pathD: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', pathD);
  svg.appendChild(path);
  return svg;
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

    for (const btn of this.filterButtons) {
      const btnFilter = btn.dataset.accountFilter as AccountFilter;
      const active = btnFilter === filter;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.classList.toggle('is-active', active);
      if (btnFilter === 'all') btn.textContent = `全部 (${accounts.length})`;
      if (btnFilter === 'ok') btn.textContent = `可用 (${okCount})`;
      if (btnFilter === 'error') btn.textContent = `失败 (${errCount})`;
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

    this.countSummaryEl.textContent = `显示 ${visible.length} / ${accounts.length}`;

    if (visible.length === 0) {
      this.listEl.replaceChildren();
      this.emptyEl.hidden = false;
      this.emptyEl.textContent =
        accounts.length === 0
          ? '尚未导入账号，点击上方「批量导入」即可自动寻址并验活。'
          : '当前筛选条件下没有匹配的账号。';
      return;
    }

    this.emptyEl.hidden = true;

    const nodes = visible.map((acc) => {
      const li = document.createElement('li');
      li.className = `account-row status-row-${acc.status}`;
      if (acc.id === selectedAccountId) {
        li.classList.add('is-selected');
      }

      li.addEventListener('click', (e) => {
        const target = e.target as HTMLElement | null;
        if (!target) return;
        if (target.closest('button') || target.closest('.account-error-box')) return;
        this.handlers.onSelectAccount(acc.id);
      });

      const line1 = document.createElement('div');
      line1.className = 'account-line1';

      const statusDot = document.createElement('span');
      statusDot.className = `status-dot status-${acc.status}`;
      statusDot.setAttribute('aria-hidden', 'true');

      const statusSr = document.createElement('span');
      statusSr.className = 'visually-hidden';
      statusSr.textContent = getStatusText(acc.status);

      const emailBtn = document.createElement('button');
      emailBtn.type = 'button';
      emailBtn.className = 'account-email-btn';
      emailBtn.textContent = acc.email;
      emailBtn.title = '点击复制邮箱账号';
      if (acc.id === selectedAccountId) {
        emailBtn.setAttribute('aria-current', 'true');
      }
      emailBtn.addEventListener('click', () => {
        this.handlers.onCopyEmail(acc.id);
        this.handlers.onSelectAccount(acc.id);
      });

      line1.append(statusDot, statusSr, emailBtn);

      if (typeof acc.totalMessages === 'number') {
        const countPill = document.createElement('span');
        countPill.className = 'count-pill';
        countPill.textContent = `${acc.totalMessages}`;
        countPill.title = `${acc.totalMessages} 封邮件`;
        line1.appendChild(countPill);
      } else {
        const statusChip = document.createElement('span');
        statusChip.className = `status-chip status-${acc.status}`;
        statusChip.textContent = getStatusText(acc.status);
        line1.appendChild(statusChip);
      }

      const line2 = document.createElement('div');
      line2.className = 'account-line2';

      const hostTrigger = document.createElement('button');
      hostTrigger.type = 'button';
      hostTrigger.className = 'account-host-trigger';
      hostTrigger.title = '查看此邮箱收件箱';
      hostTrigger.addEventListener('click', () => this.handlers.onSelectAccount(acc.id));

      const sourceBadge = document.createElement('span');
      sourceBadge.className = 'source-chip';
      sourceBadge.textContent = getDiscoverSourceLabel(acc.discoverSource);
      hostTrigger.appendChild(sourceBadge);

      const hostSpan = document.createElement('span');
      hostSpan.className = 'meta-host';
      hostSpan.textContent = acc.imapHost
        ? `${acc.imapHost}:${acc.imapPort ?? (acc.tlsMode === 'starttls' ? 143 : 993)}`
        : '等待识别 IMAP';
      hostTrigger.appendChild(hostSpan);

      const actionsBar = document.createElement('div');
      actionsBar.className = 'account-row-actions';

      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'row-icon-btn';
      retryBtn.title = '重新验活';
      retryBtn.setAttribute('aria-label', `重新验活 ${acc.email}`);
      retryBtn.disabled = acc.status === 'checking';
      retryBtn.appendChild(createIconSvg('M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8M21 3v5h-5'));
      retryBtn.addEventListener('click', () => this.handlers.onRetryAccount(acc.id));

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'row-icon-btn';
      editBtn.title = '配置 IMAP';
      editBtn.setAttribute('aria-label', `配置 ${acc.email} 的 IMAP 服务器`);
      editBtn.appendChild(createIconSvg('M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z'));
      editBtn.addEventListener('click', () => this.handlers.onEditAccount(acc.id));

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'row-icon-btn';
      copyBtn.dataset.action = 'copy-credentials';
      copyBtn.title = '复制邮箱和密码';
      copyBtn.setAttribute('aria-label', `复制 ${acc.email} 的邮箱和密码`);
      copyBtn.appendChild(createIconSvg('M9 9h11v11H9zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1'));
      copyBtn.addEventListener('click', () => this.handlers.onCopyAccount(acc.id));

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'row-icon-btn row-icon-danger';
      deleteBtn.title = '移除账号';
      deleteBtn.setAttribute('aria-label', `从本地列表移除 ${acc.email}`);
      deleteBtn.appendChild(createIconSvg('M18 6 6 18M6 6l12 12'));
      deleteBtn.addEventListener('click', () => this.handlers.onDeleteAccount(acc.id));

      actionsBar.append(retryBtn, editBtn, copyBtn, deleteBtn);
      line2.append(hostTrigger, actionsBar);
      li.append(line1, line2);

      if (acc.status === 'error' && acc.errorMessage) {
        const errWrap = document.createElement('div');
        errWrap.className = 'account-error-box';

        const errMsg = document.createElement('p');
        errMsg.className = 'account-error-msg';
        errMsg.textContent = acc.errorCode ? `[${acc.errorCode}] ${acc.errorMessage}` : acc.errorMessage;
        errWrap.appendChild(errMsg);

        if (acc.errorDetail) {
          const detailBox = document.createElement('p');
          detailBox.className = 'account-error-detail';
          detailBox.textContent = acc.errorDetail;
          errWrap.appendChild(detailBox);
        }

        li.appendChild(errWrap);
      }

      return li;
    });

    this.listEl.replaceChildren(...nodes);
  }
}
