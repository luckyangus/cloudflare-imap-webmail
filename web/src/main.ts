import type {
  AccountItem,
  AttachmentMeta,
  MailboxInfo,
  MessageDetailResponseData,
  MessageSummary,
} from '../../src/types';
import { AccountSidebarView, type AccountFilter } from './components/AccountSidebar';
import {
  createConfirmDialogController,
  createEditImapDialogController,
  createImportDialogController,
  installDialogLightDismissFallback,
} from './components/Dialogs';
import { MessageDetailPaneView, type BodyViewMode } from './components/MessageDetailPane';
import { filterVisibleMessages, MessageListPaneView } from './components/MessageListPane';
import { ToastManager } from './components/Toast';
import {
  ApiClientError,
  apiDeleteMessages,
  apiFetchAttachment,
  apiFetchMailboxes,
  apiFetchMessageDetail,
  apiFetchMessages,
} from './utils/api';
import { applyPresetDiscoveryLocally, runBatchVerification } from './utils/concurrency';
import { mergeImportedAccounts } from './utils/importParser';
import { compareMailboxSnapshots } from './utils/mailboxRefresh';
import {
  clearAllStoredData,
  formatAccountsForExport,
  loadStoredAccounts,
  loadStoredSettings,
  saveStoredAccounts,
  saveStoredSettings,
  type ThemePreference,
} from './utils/storage';
import { translateEmailContent, type TranslatedEmailContent } from './utils/translateEmail';

const PAGE_SIZE = 20;
const MAX_DETAIL_CACHE = 60;
const MAX_MAILBOX_CACHE = 40;
const AUTO_REFRESH_INTERVAL_MS = 15_000;

interface AppState {
  accounts: AccountItem[];
  selectedAccountId: string | null;
  accountFilter: AccountFilter;
  accountSearch: string;
  concurrency: number;
  theme: ThemePreference;
  isBatchVerifying: boolean;
  messages: MessageSummary[];
  totalMessages: number;
  page: number;
  messagesLoading: boolean;
  messagesError: string | null;
  selectedUids: Set<number>;
  activeMessageUid: number | null;
  unreadOnly: boolean;
  messageSearch: string;
  /** Debounced term actually sent to the server (server-side search). */
  serverSearch: string;
  mailbox: string;
  mailboxes: MailboxInfo[];
  autoRefresh: boolean;
  detailLoading: boolean;
  detailError: string | null;
  detail: MessageDetailResponseData | null;
  bodyViewMode: BodyViewMode;
  showTranslation: boolean;
  translating: boolean;
  translatedDetail: TranslatedEmailContent | null;
  collapsedPanes: {
    accounts: boolean;
    messages: boolean;
    detail: boolean;
  };
}

const initialSettings = loadStoredSettings();

const state: AppState = {
  accounts: applyPresetDiscoveryLocally(loadStoredAccounts()),
  selectedAccountId: null,
  accountFilter: 'all',
  accountSearch: '',
  concurrency: initialSettings.concurrency,
  theme: initialSettings.theme,
  isBatchVerifying: false,
  messages: [],
  totalMessages: 0,
  page: 1,
  messagesLoading: false,
  messagesError: null,
  selectedUids: new Set(),
  activeMessageUid: null,
  unreadOnly: false,
  messageSearch: '',
  serverSearch: '',
  mailbox: 'INBOX',
  mailboxes: [],
  autoRefresh: true,
  detailLoading: false,
  detailError: null,
  detail: null,
  bodyViewMode: 'html',
  showTranslation: false,
  translating: false,
  translatedDetail: null,
  collapsedPanes: {
    accounts: false,
    messages: false,
    detail: false,
  },
};

const detailCache = new Map<string, MessageDetailResponseData>();
const translationCache = new Map<string, TranslatedEmailContent>();
const mailboxCache = new Map<string, { total: number; page: number; messages: MessageSummary[] }>();
const latestMailboxState = new Map<string, { topUid: number | undefined; total: number }>();

let batchAbortController: AbortController | null = null;
let mailboxAbortController: AbortController | null = null;
let silentRefreshAbortController: AbortController | null = null;
let silentRefreshInFlight = false;
let autoRefreshTimer: number | null = null;
let searchTimer: number | null = null;
let detailAbortController: AbortController | null = null;
let translateAbortController: AbortController | null = null;

// DOM refs
const announcerEl = document.getElementById('live-announcer')!;
const toastRegionEl = document.getElementById('toast-region')!;
const globalStatsPillEl = document.getElementById('global-stats-pill')!;
const progressWrapEl = document.getElementById('batch-progress-wrap')!;
const progressTextEl = document.getElementById('batch-progress-text')!;
const progressEl = document.getElementById('batch-progress') as HTMLProgressElement;
const concurrencySelect = document.getElementById('concurrency-select') as HTMLSelectElement;
const themeToggleBtn = document.getElementById('btn-theme-toggle') as HTMLButtonElement;
const importBtn = document.getElementById('btn-open-import') as HTMLButtonElement;
const verifyAllBtn = document.getElementById('btn-verify-all') as HTMLButtonElement;
const verifyAllLabelEl = document.getElementById('verify-all-label')!;
const retryFailedBtn = document.getElementById('btn-retry-failed') as HTMLButtonElement;
const retryFailedBadgeEl = document.getElementById('retry-failed-badge')!;
const clearFailedBtn = document.getElementById('btn-clear-failed') as HTMLButtonElement;
const clearFailedBadgeEl = document.getElementById('clear-failed-badge')!;
const exportBtn = document.getElementById('btn-export-accounts') as HTMLButtonElement;
const clearLocalBtn = document.getElementById('btn-clear-local') as HTMLButtonElement;
const workspaceShellEl = document.getElementById('workspace-shell')!;
const accountsPaneEl = document.getElementById('pane-accounts')!;
const messagesPaneEl = document.getElementById('pane-messages')!;
const detailPaneEl = document.getElementById('pane-detail')!;
const collapseAccountsBtn = document.getElementById('collapse-pane-accounts') as HTMLButtonElement;
const collapseMessagesBtn = document.getElementById('collapse-pane-messages') as HTMLButtonElement;
const collapseDetailBtn = document.getElementById('collapse-pane-detail') as HTMLButtonElement;

const toast = new ToastManager(toastRegionEl, announcerEl);

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V, limit: number): void {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= limit) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

function invalidateAccountCaches(accountId: string): void {
  const prefix = `${accountId}:`;
  for (const key of Array.from(mailboxCache.keys())) {
    if (key.startsWith(prefix)) mailboxCache.delete(key);
  }
  for (const key of Array.from(detailCache.keys())) {
    if (key.startsWith(prefix)) detailCache.delete(key);
  }
  for (const key of Array.from(translationCache.keys())) {
    if (key.startsWith(prefix)) translationCache.delete(key);
  }
}

function applyTheme(theme: ThemePreference): void {
  const root = document.documentElement;
  if (theme === 'auto') {
    root.removeAttribute('data-theme');
    themeToggleBtn.textContent = '主题: 系统';
  } else if (theme === 'light') {
    root.setAttribute('data-theme', 'light');
    themeToggleBtn.textContent = '主题: 浅色';
  } else {
    root.setAttribute('data-theme', 'dark');
    themeToggleBtn.textContent = '主题: 深色';
  }
}

function scheduleServerSearch(query: string): void {
  if (searchTimer !== null) {
    window.clearTimeout(searchTimer);
    searchTimer = null;
  }
  const term = query.trim();
  searchTimer = window.setTimeout(() => {
    searchTimer = null;
    if (!state.selectedAccountId) return;
    if (term === state.serverSearch) return;
    state.serverSearch = term;
    void loadMailboxPage(1, true);
  }, 450);
}

function getSelectedAccount(): AccountItem | null {
  if (!state.selectedAccountId) return null;
  return state.accounts.find((a) => a.id === state.selectedAccountId) ?? null;
}

let persistTimer: number | null = null;

function persistAccounts(): void {
  if (persistTimer !== null) return;
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    saveStoredAccounts(state.accounts);
  }, 400);
}

function flushPersistAccounts(): void {
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
    persistTimer = null;
  }
  saveStoredAccounts(state.accounts);
}

function sameMessageWindow(a: MessageSummary[], b: MessageSummary[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (!x || !y) return false;
    if (x.uid !== y.uid || x.size !== y.size || x.seen !== y.seen) return false;
    if (x.subject !== y.subject || x.from !== y.from || x.date !== y.date) return false;
  }
  return true;
}

function updateAccountById(id: string, updater: (item: AccountItem) => AccountItem): void {
  state.accounts = state.accounts.map((acc) => (acc.id === id ? updater(acc) : acc));
  persistAccounts();
}

async function copyText(value: string, label: string): Promise<void> {
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    toast.show(`已复制${label}: ${value}`, 'success');
  } catch {
    toast.show('当前浏览器环境不允许剪贴板写入', 'error');
  }
}

const confirmDialog = createConfirmDialogController(
  document.getElementById('confirm-dialog') as HTMLDialogElement,
);

const sidebarView = new AccountSidebarView(document.getElementById('pane-accounts')!, {
  onSelectAccount: (id) => {
    void selectAccount(id);
  },
  onRetryAccount: (id) => {
    if (state.isBatchVerifying) {
      toast.show('当前正在批量验活，请先停止或等待完成', 'info');
      return;
    }
    const target = state.accounts.find((a) => a.id === id);
    if (target) {
      void runVerifyForList([target]);
    }
  },
  onEditAccount: (id) => {
    const target = state.accounts.find((a) => a.id === id);
    if (target) {
      editImapDialog.open(target);
    }
  },
  onCopyEmail: (id) => {
    const target = state.accounts.find((a) => a.id === id);
    if (target) {
      void copyText(target.email, '邮箱账号');
    }
  },
  onCopyAccount: (id) => {
    const target = state.accounts.find((a) => a.id === id);
    if (target) {
      void copyText(`${target.email}:${target.password}`, '邮箱和密码');
    }
  },
  onDeleteAccount: (id) => {
    const removed = state.accounts.find((a) => a.id === id);
    invalidateAccountCaches(id);
    state.accounts = state.accounts.filter((a) => a.id !== id);
    if (state.selectedAccountId === id) {
      state.selectedAccountId = null;
      resetMailboxAndDetail();
    }
    persistAccounts();
    renderAll();
    toast.show(`已移除账号 ${removed?.email ?? ''}`, 'info');
  },
  onFilterChange: (filter) => {
    state.accountFilter = filter;
    renderSidebar();
  },
  onSearchChange: (query) => {
    state.accountSearch = query;
    renderSidebar();
  },
});

const listView = new MessageListPaneView(document.getElementById('pane-messages')!, {
  onRefresh: () => {
    if (state.selectedAccountId) {
      invalidateAccountCaches(state.selectedAccountId);
    }
    void loadMailboxes();
    void loadMailboxPage(state.page, true);
  },
  onToggleSelectAll: (checked) => {
    const visible = filterVisibleMessages(state.messages, state.unreadOnly, state.messageSearch);
    if (checked) {
      for (const m of visible) state.selectedUids.add(m.uid);
    } else {
      for (const m of visible) state.selectedUids.delete(m.uid);
    }
    renderMessageList();
  },
  onToggleMessageSelection: (uid, checked) => {
    if (checked) {
      state.selectedUids.add(uid);
    } else {
      state.selectedUids.delete(uid);
    }
    renderMessageList();
  },
  onOpenMessage: (uid) => {
    void loadMessageDetail(uid);
  },
  onBatchDelete: () => {
    void handleBatchDelete();
  },
  onDeleteMessage: (uid) => {
    void handleBatchDelete([uid]);
  },
  onPageChange: (nextPage) => {
    void loadMailboxPage(nextPage);
  },
  onUnreadOnlyChange: (unreadOnly) => {
    state.unreadOnly = unreadOnly;
    renderMessageList();
  },
  onSearchChange: (query) => {
    state.messageSearch = query;
    if (!query.trim()) {
      // Clearing the box returns to the plain mailbox listing immediately.
      if (state.serverSearch) {
        state.serverSearch = '';
        void loadMailboxPage(1, true);
      } else {
        renderMessageList();
      }
      return;
    }
    renderMessageList();
    scheduleServerSearch(query);
  },
  onFolderChange: (mailbox) => {
    if (mailbox === state.mailbox) return;
    state.mailbox = mailbox;
    state.selectedUids.clear();
    state.activeMessageUid = null;
    state.detail = null;
    if (state.selectedAccountId) {
      invalidateAccountCaches(state.selectedAccountId);
    }
    void loadMailboxPage(1, true);
  },
  onAutoRefreshChange: (enabled) => {
    state.autoRefresh = enabled;
    if (!enabled) {
      silentRefreshAbortController?.abort();
      silentRefreshInFlight = false;
    }
    syncAutoRefreshTimer();
    if (enabled) requestSilentRefresh();
    renderMessageList();
    toast.show(enabled ? '已开启新邮件自动刷新 (每 15 秒)' : '已暂停自动刷新', 'info');
  },
});

const detailView = new MessageDetailPaneView(
  detailPaneEl,
  (mode) => {
    state.bodyViewMode = mode;
    renderDetail();
  },
  (subject) => {
    void copyText(subject, '主题');
  },
  () => {
    void handleToggleTranslate();
  },
  (meta, button) => {
    void handleDownloadAttachment(meta, button);
  },
);

const importDialog = createImportDialogController(
  document.getElementById('import-dialog') as HTMLDialogElement,
  ({ result, strategy }) => {
    const merged = mergeImportedAccounts(state.accounts, result.entries, strategy);
    state.accounts = applyPresetDiscoveryLocally(merged.accounts);
    for (const entry of result.entries) {
      invalidateAccountCaches(entry.email.trim().toLowerCase());
    }
    persistAccounts();

    if (!state.selectedAccountId && state.accounts.length > 0) {
      state.selectedAccountId = state.accounts[0].id;
    }

    renderAll();

    const importedEmailSet = new Set(result.entries.map((e) => e.email.trim().toLowerCase()));
    const toAutoCheck = state.accounts.filter(
      (acc) => importedEmailSet.has(acc.id) && acc.status === 'idle',
    );

    toast.show(
      `已导入 ${merged.addedCount} 个，更新 ${merged.updatedCount} 个${
        merged.skippedCount > 0 ? `，跳过 ${merged.skippedCount} 个` : ''
      }${toAutoCheck.length > 0 ? '，正在自动寻址并验活…' : ''}`,
      'success',
    );

    if (toAutoCheck.length > 0 && !state.isBatchVerifying) {
      void runVerifyForList(toAutoCheck);
    }
  },
);

const editImapDialog = createEditImapDialogController(
  document.getElementById('edit-imap-dialog') as HTMLDialogElement,
  ({ accountId, host, port, tlsMode }) => {
    invalidateAccountCaches(accountId);
    updateAccountById(accountId, (item) => ({
      ...item,
      imapHost: host,
      imapPort: port,
      tlsMode,
      discoverSource: 'manual',
      status: 'idle',
      errorCode: undefined,
      errorMessage: undefined,
      errorDetail: undefined,
    }));
    renderAll();
    if (state.isBatchVerifying) {
      toast.show('已保存 IMAP 配置，当前批量验活结束后可单独重试', 'info');
      return;
    }
    const updated = state.accounts.find((a) => a.id === accountId);
    if (updated) {
      void runVerifyForList([updated]);
    }
  },
);

function resetMailboxAndDetail(): void {
  mailboxAbortController?.abort();
  silentRefreshAbortController?.abort();
  silentRefreshInFlight = false;
  detailAbortController?.abort();
  translateAbortController?.abort();
  if (searchTimer !== null) {
    window.clearTimeout(searchTimer);
    searchTimer = null;
  }
  state.messages = [];
  state.totalMessages = 0;
  state.page = 1;
  state.messagesLoading = false;
  state.messagesError = null;
  state.selectedUids.clear();
  state.activeMessageUid = null;
  state.unreadOnly = false;
  state.messageSearch = '';
  state.serverSearch = '';
  state.mailbox = 'INBOX';
  state.mailboxes = [];
  state.detailLoading = false;
  state.detailError = null;
  state.detail = null;
  state.showTranslation = false;
  state.translating = false;
  state.translatedDetail = null;
  syncAutoRefreshTimer();
}

type PaneKey = 'accounts' | 'messages' | 'detail';

function applyPaneCollapseLayout(): void {
  const paneEntries: Array<[PaneKey, HTMLElement, HTMLButtonElement]> = [
    ['accounts', accountsPaneEl, collapseAccountsBtn],
    ['messages', messagesPaneEl, collapseMessagesBtn],
    ['detail', detailPaneEl, collapseDetailBtn],
  ];

  const openCount = paneEntries.filter(([key]) => !state.collapsedPanes[key]).length;
  workspaceShellEl.dataset.accCollapsed = String(state.collapsedPanes.accounts);
  workspaceShellEl.dataset.msgCollapsed = String(state.collapsedPanes.messages);
  workspaceShellEl.dataset.detCollapsed = String(state.collapsedPanes.detail);

  for (const [key, paneEl, collapseBtn] of paneEntries) {
    const collapsed = state.collapsedPanes[key];
    paneEl.classList.toggle('is-collapsed', collapsed);
    const rail = paneEl.querySelector<HTMLElement>('.pane-collapsed-rail');
    if (rail) {
      rail.hidden = !collapsed;
    }
    collapseBtn.disabled = !collapsed && openCount <= 1;
  }
}

function setPaneCollapsed(pane: PaneKey, collapsed: boolean): void {
  if (collapsed) {
    const openCount = (['accounts', 'messages', 'detail'] as PaneKey[]).filter(
      (k) => !state.collapsedPanes[k],
    ).length;
    if (openCount <= 1 && !state.collapsedPanes[pane]) {
      toast.show('至少保留一个展开的工作区域', 'info');
      return;
    }
  }
  state.collapsedPanes[pane] = collapsed;
  applyPaneCollapseLayout();
}

function renderSidebar(): void {
  sidebarView.render(
    state.accounts,
    state.selectedAccountId,
    state.accountFilter,
    state.accountSearch,
  );

  const totalCount = state.accounts.length;
  const okCount = state.accounts.filter((a) => a.status === 'ok').length;
  const failedCount = state.accounts.filter((a) => a.status === 'error').length;
  const abnormalCount = state.accounts.filter((a) => a.status === 'error' || a.status === 'idle').length;

  globalStatsPillEl.textContent =
    totalCount > 0 ? `总计 ${totalCount} · 可用 ${okCount} · 失败 ${failedCount}` : '0 账号';

  verifyAllLabelEl.textContent = state.isBatchVerifying ? '停止验活' : '全部验活';
  verifyAllBtn.classList.toggle('is-running', state.isBatchVerifying);
  verifyAllBtn.disabled = totalCount === 0 && !state.isBatchVerifying;

  retryFailedBtn.disabled = state.isBatchVerifying || abnormalCount === 0;
  retryFailedBadgeEl.hidden = abnormalCount === 0;
  retryFailedBadgeEl.textContent = String(abnormalCount);

  clearFailedBtn.disabled = state.isBatchVerifying || failedCount === 0;
  clearFailedBadgeEl.hidden = failedCount === 0;
  clearFailedBadgeEl.textContent = String(failedCount);

  exportBtn.disabled = totalCount === 0;
  clearLocalBtn.disabled = totalCount === 0;
}

function renderMessageList(): void {
  listView.render({
    account: getSelectedAccount(),
    messages: state.messages,
    total: state.totalMessages,
    page: state.page,
    pageSize: PAGE_SIZE,
    loading: state.messagesLoading,
    errorMessage: state.messagesError,
    selectedUids: state.selectedUids,
    activeMessageUid: state.activeMessageUid,
    unreadOnly: state.unreadOnly,
    searchQuery: state.serverSearch ? '' : state.messageSearch,
    autoRefresh: state.autoRefresh,
    mailbox: state.mailbox,
    mailboxes: state.mailboxes,
  });
}

function renderDetail(): void {
  detailView.render({
    loading: state.detailLoading,
    errorMessage: state.detailError,
    detail: state.detail,
    viewMode: state.bodyViewMode,
    showTranslation: state.showTranslation,
    translating: state.translating,
    translatedContent: state.translatedDetail,
  });
}

function renderAll(): void {
  renderSidebar();
  renderMessageList();
  renderDetail();
}

async function runVerifyForList(targets: AccountItem[]): Promise<void> {
  if (targets.length === 0) return;

  if (state.isBatchVerifying) {
    batchAbortController?.abort();
    return;
  }

  state.isBatchVerifying = true;
  batchAbortController = new AbortController();
  const signal = batchAbortController.signal;

  progressWrapEl.hidden = false;
  progressEl.max = targets.length;
  progressEl.value = 0;
  progressTextEl.textContent = `验活 0 / ${targets.length}`;
  renderSidebar();

  let okDelta = 0;
  let errDelta = 0;

  try {
    await runBatchVerification(
      targets,
      state.concurrency,
      {
        onAccountStart: (id) => {
          updateAccountById(id, (item) => ({
            ...item,
            status: 'checking',
            errorCode: undefined,
            errorMessage: undefined,
            errorDetail: undefined,
          }));
          renderSidebar();
        },
        onAccountSuccess: (id, res) => {
          okDelta++;
          updateAccountById(id, (item) => ({
            ...item,
            imapHost: res.host,
            imapPort: res.port,
            tlsMode: res.tlsMode,
            discoverSource: res.discoverSource,
            status: 'ok',
            errorCode: undefined,
            errorMessage: undefined,
            errorDetail: undefined,
            totalMessages: res.totalMessages,
            lastCheckedAt: Date.now(),
          }));
          if (state.selectedAccountId === id) {
            state.totalMessages = res.totalMessages;
            if (res.totalMessages === 0) {
              state.messages = [];
              state.messagesLoading = false;
              state.messagesError = null;
              setBoundedCache(
                mailboxCache,
                `${id}:1`,
                { total: 0, page: 1, messages: [] },
                MAX_MAILBOX_CACHE,
              );
              renderMessageList();
            } else if (state.messagesError || state.messages.length === 0) {
              state.messagesError = null;
              void loadMailboxPage(1, true);
            } else {
              renderMessageList();
            }
          }
          renderSidebar();
        },
        onAccountError: (id, code, message, detail) => {
          errDelta++;
          updateAccountById(id, (item) => ({
            ...item,
            status: 'error',
            errorCode: code,
            errorMessage: message,
            errorDetail: detail,
            lastCheckedAt: Date.now(),
          }));
          renderSidebar();
        },
        onProgress: (completed, total) => {
          progressEl.value = completed;
          progressTextEl.textContent = `验活 ${completed} / ${total}`;
        },
      },
      signal,
    );

    if (!signal.aborted) {
      toast.show(
        `验活完成：成功 ${okDelta} 个${errDelta > 0 ? `，失败 ${errDelta} 个` : ''}`,
        errDelta > 0 && okDelta === 0 ? 'error' : 'success',
      );
    }
  } finally {
    state.accounts = state.accounts.map((acc) =>
      acc.status === 'checking' ? { ...acc, status: 'idle' } : acc,
    );
    persistAccounts();
    state.isBatchVerifying = false;
    batchAbortController = null;
    progressWrapEl.hidden = true;
    renderSidebar();
    syncAutoRefreshTimer();
  }
}

async function selectAccount(id: string): Promise<void> {
  state.selectedAccountId = id;
  resetMailboxAndDetail();
  renderAll();
  void loadMailboxes();
  await loadMailboxPage(1);
}

async function loadMailboxes(): Promise<void> {
  const account = getSelectedAccount();
  if (!account?.imapHost) return;
  try {
    const res = await apiFetchMailboxes({
      email: account.email,
      password: account.password,
      host: account.imapHost,
      port: account.imapPort,
      tlsMode: account.tlsMode,
    });
    if (getSelectedAccount()?.id !== account.id) return;
    state.mailboxes = Array.isArray(res.mailboxes) ? res.mailboxes : [];
    renderMessageList();
  } catch {
    // The folder list is a convenience; fall back to INBOX-only on failure.
  }
}

function syncAutoRefreshTimer(): void {
  if (autoRefreshTimer !== null) {
    window.clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }

  const account = getSelectedAccount();
  if (
    !state.autoRefresh ||
    !account ||
    document.visibilityState !== 'visible'
  ) {
    return;
  }

  autoRefreshTimer = window.setInterval(() => {
    if (
      state.autoRefresh &&
      !state.messagesLoading &&
      !silentRefreshInFlight &&
      !state.serverSearch &&
      document.visibilityState === 'visible'
    ) {
      void loadMailboxPage(1, true, { silent: true });
    }
  }, AUTO_REFRESH_INTERVAL_MS);
}

async function loadMailboxPage(
  page: number,
  forceRefresh = false,
  opts: { silent?: boolean } = {},
): Promise<void> {
  const account = getSelectedAccount();
  if (!account) return;

  const silent = Boolean(opts.silent);
  if (silent && (state.messagesLoading || silentRefreshInFlight)) {
    return;
  }

  const mailbox = state.mailbox || 'INBOX';
  const searchTerm = state.serverSearch;
  const cacheKey = `${account.id}:${mailbox}:${searchTerm}:${page}`;
  if (!forceRefresh && !silent) {
    const cached = mailboxCache.get(cacheKey);
    if (cached) {
      state.page = cached.page;
      state.totalMessages = cached.total;
      state.messages = cached.messages;
      state.messagesLoading = false;
      state.messagesError = null;
      state.selectedUids.clear();
      renderMessageList();
      syncAutoRefreshTimer();
      return;
    }
  }

  let controller: AbortController;
  if (silent) {
    silentRefreshAbortController?.abort();
    silentRefreshAbortController = new AbortController();
    silentRefreshInFlight = true;
    controller = silentRefreshAbortController;
  } else {
    silentRefreshAbortController?.abort();
    silentRefreshInFlight = false;
    mailboxAbortController?.abort();
    mailboxAbortController = new AbortController();
    controller = mailboxAbortController;

    state.page = page;
    state.messagesLoading = true;
    state.messagesError = null;
    state.selectedUids.clear();
    renderMessageList();
    syncAutoRefreshTimer();
  }
  const signal = controller.signal;

  const previousLatest = latestMailboxState.get(account.id);
  const pageAtStart = state.page;

  try {
    const res = await apiFetchMessages(
      {
        email: account.email,
        password: account.password,
        host: account.imapHost,
        port: account.imapPort,
        tlsMode: account.tlsMode,
        page,
        pageSize: PAGE_SIZE,
        mailbox,
        search: searchTerm || undefined,
      },
      signal,
    );

    if (signal.aborted || state.selectedAccountId !== account.id) return;

    if (silent && state.page !== pageAtStart) return;
    const isOtherPage = silent && state.page !== 1;
    const oldMessages = state.messages;
    const oldTotal = state.totalMessages;
    if (page === 1) {
      const newTopUid = res.messages[0]?.uid;
      const currentLatest = { topUid: newTopUid, total: res.total };
      const comparison = compareMailboxSnapshots(previousLatest, currentLatest);
      latestMailboxState.set(account.id, currentLatest);
      if (silent && comparison.changed) {
        for (const key of mailboxCache.keys()) {
          if (key.startsWith(`${account.id}:`)) mailboxCache.delete(key);
        }
      }
      if (silent && comparison.newCount) {
        toast.show(`收到 ${comparison.newCount} 封新邮件：${res.messages[0]?.subject || '(无主题)'}${isOtherPage ? '（返回第一页查看）' : ''}`, 'success');
      }
    }
    if (isOtherPage) {
      // Keep the user's current page and selection stable while checking the newest page.
      setBoundedCache(mailboxCache, cacheKey, { total: res.total, page: res.page, messages: res.messages }, MAX_MAILBOX_CACHE);
      return;
    }
    state.messages = res.messages;
    state.totalMessages = res.total;
    state.page = res.page;
    state.messagesLoading = false;
    state.messagesError = null;

    if (silent && state.selectedUids.size > 0) {
      const presentUids = new Set(res.messages.map((m) => m.uid));
      for (const uid of Array.from(state.selectedUids)) {
        if (!presentUids.has(uid)) state.selectedUids.delete(uid);
      }
    }

    setBoundedCache(
      mailboxCache,
      cacheKey,
      { total: res.total, page: res.page, messages: res.messages },
      MAX_MAILBOX_CACHE,
    );

    updateAccountById(account.id, (item) => ({
      ...item,
      imapHost: res.host ?? item.imapHost,
      imapPort: res.port ?? item.imapPort,
      tlsMode: res.tlsMode ?? item.tlsMode,
      discoverSource:
        item.discoverSource && item.discoverSource !== 'manual'
          ? item.discoverSource
          : res.discoverSource ?? item.discoverSource,
      status: 'ok',
      errorCode: undefined,
      errorMessage: undefined,
      errorDetail: undefined,
      totalMessages: res.total,
      lastCheckedAt: Date.now(),
    }));

    // A no-op refresh should not replace focused rows or dismiss an open menu.
    if (silent && oldTotal === res.total && sameMessageWindow(oldMessages, res.messages)) {
      return;
    }

    renderSidebar();
    renderMessageList();
    syncAutoRefreshTimer();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return;
    if (state.selectedAccountId !== account.id) return;

    if (silent) {
      // Silent background polling never disrupts active list view on transient hiccups
      return;
    }

    state.messagesLoading = false;
    const msg = err instanceof ApiClientError ? `[${err.code}] ${err.message}` : '读取邮件列表失败';
    state.messagesError = msg;

    if (err instanceof ApiClientError) {
      updateAccountById(account.id, (item) => ({
        ...item,
        status: 'error',
        errorCode: err.code,
        errorMessage: err.message,
        errorDetail: err.detail,
        lastCheckedAt: Date.now(),
      }));
      renderSidebar();
    }
    renderMessageList();
    syncAutoRefreshTimer();
  } finally {
    if (silent && silentRefreshAbortController === controller) {
      silentRefreshInFlight = false;
    }
  }
}

async function loadMessageDetail(uid: number): Promise<void> {
  const account = getSelectedAccount();
  if (!account) return;

  detailAbortController?.abort();
  translateAbortController?.abort();
  state.showTranslation = false;
  state.translating = false;
  state.translatedDetail = null;

  const cacheKey = `${account.id}:${state.mailbox}:${uid}`;
  const cached = detailCache.get(cacheKey);
  if (cached) {
    state.activeMessageUid = uid;
    state.detail = cached;
    state.detailLoading = false;
    state.detailError = null;
    state.bodyViewMode = cached.html && cached.html.trim() ? 'html' : 'text';
    if (state.collapsedPanes.detail) {
      setPaneCollapsed('detail', false);
    }
    renderMessageList();
    renderDetail();
    return;
  }

  detailAbortController = new AbortController();
  const signal = detailAbortController.signal;

  state.activeMessageUid = uid;
  state.detailLoading = true;
  state.detailError = null;
  renderMessageList();
  renderDetail();

  try {
    const detail = await apiFetchMessageDetail(
      {
        email: account.email,
        password: account.password,
        host: account.imapHost,
        port: account.imapPort,
        tlsMode: account.tlsMode,
        uid,
        mailbox: state.mailbox || 'INBOX',
        size: state.messages.find((m) => m.uid === uid)?.size,
      },
      signal,
    );

    if (signal.aborted || state.selectedAccountId !== account.id) return;

    const listDate = state.messages.find((m) => m.uid === uid)?.date ?? '';
    const enriched: MessageDetailResponseData = {
      ...detail,
      date: detail.date || listDate,
    };

    setBoundedCache(detailCache, cacheKey, enriched, MAX_DETAIL_CACHE);
    state.detail = enriched;
    state.detailLoading = false;
    state.bodyViewMode = enriched.html && enriched.html.trim() ? 'html' : 'text';
    if (state.collapsedPanes.detail) {
      setPaneCollapsed('detail', false);
    }
    renderDetail();

    if (window.innerWidth <= 820) {
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      detailPaneEl.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return;
    if (state.selectedAccountId !== account.id) return;

    state.detailLoading = false;
    state.detail = null;
    state.detailError =
      err instanceof ApiClientError ? `[${err.code}] ${err.message}` : '读取邮件详情失败';
    renderDetail();
  }
}

async function handleToggleTranslate(): Promise<void> {
  const account = getSelectedAccount();
  const detail = state.detail;
  if (!account || !detail || state.translating) return;

  if (state.showTranslation) {
    state.showTranslation = false;
    renderDetail();
    return;
  }

  const cacheKey = `${account.id}:${detail.uid}`;
  const cached = translationCache.get(cacheKey);
  if (cached) {
    state.translatedDetail = cached;
    state.showTranslation = true;
    renderDetail();
    return;
  }

  translateAbortController?.abort();
  translateAbortController = new AbortController();
  const signal = translateAbortController.signal;

  state.translating = true;
  renderDetail();

  try {
    const translated = await translateEmailContent(detail, signal);
    if (signal.aborted || state.selectedAccountId !== account.id || state.activeMessageUid !== detail.uid) {
      return;
    }
    setBoundedCache(translationCache, cacheKey, translated, MAX_DETAIL_CACHE);
    state.translatedDetail = translated;
    state.showTranslation = true;
    state.translating = false;
    renderDetail();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return;
    if (state.selectedAccountId !== account.id || state.activeMessageUid !== detail.uid) return;
    state.translating = false;
    renderDetail();
    toast.show(
      err instanceof ApiClientError ? `翻译失败: ${err.message}` : '翻译邮件失败，请稍后重试',
      'error',
    );
  }
}

async function handleBatchDelete(targetUids?: number[]): Promise<void> {
  const account = getSelectedAccount();
  const uids = targetUids ?? Array.from(state.selectedUids);
  if (!account || uids.length === 0) return;

  const confirmed = await confirmDialog.ask({
    title: '永久删除确认',
    message: `确认从 ${account.email} 的收件箱永久删除这 ${uids.length} 封邮件吗？此操作将执行 IMAP +FLAGS (\\Deleted) 与 EXPUNGE，删除后无法恢复。`,
    confirmLabel: `永久删除 ${uids.length} 封`,
    cancelLabel: '取消',
  });

  if (!confirmed || state.selectedAccountId !== account.id) return;

  silentRefreshAbortController?.abort();
  silentRefreshInFlight = false;
  state.messagesLoading = true;
  renderMessageList();

  try {
    const res = await apiDeleteMessages({
      email: account.email,
      password: account.password,
      host: account.imapHost,
      port: account.imapPort,
      tlsMode: account.tlsMode,
      mailbox: state.mailbox || 'INBOX',
      uids,
    });

    invalidateAccountCaches(account.id);
    latestMailboxState.delete(account.id);
    if (state.selectedAccountId !== account.id) return;

    if (state.activeMessageUid !== null && res.uids.includes(state.activeMessageUid)) {
      state.activeMessageUid = null;
      state.detail = null;
      state.detailError = null;
      renderDetail();
    }

    const remainingTotal = Math.max(0, state.totalMessages - res.deletedCount);
    const maxPage = Math.max(1, Math.ceil(remainingTotal / PAGE_SIZE));
    const targetPage = Math.min(state.page, maxPage);

    toast.show(`已永久删除 ${res.deletedCount} 封邮件`, 'success');
    await loadMailboxPage(targetPage, true);
  } catch (err) {
    if (state.selectedAccountId !== account.id) return;
    state.messagesLoading = false;
    state.messagesError =
      err instanceof ApiClientError ? `[${err.code}] ${err.message}` : '批量删除邮件失败';
    renderMessageList();
    toast.show(state.messagesError, 'error');
  }
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const chunkSize = 0x8000;
  const chunks: BlobPart[] = [];
  for (let i = 0; i < binary.length; i += chunkSize) {
    const slice = binary.slice(i, i + chunkSize);
    const buffer = new ArrayBuffer(slice.length);
    const bytes = new Uint8Array(buffer);
    for (let j = 0; j < slice.length; j++) bytes[j] = slice.charCodeAt(j);
    chunks.push(buffer);
  }
  return new Blob(chunks, { type: mimeType || 'application/octet-stream' });
}

async function handleDownloadAttachment(
  meta: AttachmentMeta,
  button: HTMLButtonElement,
): Promise<void> {
  const account = getSelectedAccount();
  const uid = state.detail?.uid;
  if (!account || !uid) return;

  const originalLabel = button.textContent ?? '';
  button.disabled = true;
  button.textContent = '下载中…';

  try {
    const res = await apiFetchAttachment({
      email: account.email,
      password: account.password,
      host: account.imapHost,
      port: account.imapPort,
      tlsMode: account.tlsMode,
      mailbox: state.mailbox || 'INBOX',
      uid,
      part: meta.part || undefined,
      index: meta.index,
      filename: meta.filename,
      mimeType: meta.mimeType,
    });

    const blob = base64ToBlob(res.content, res.mimeType || meta.mimeType);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = res.filename || meta.filename || 'attachment';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    toast.show(`已下载附件 ${link.download}`, 'success');
  } catch (err) {
    toast.show(
      err instanceof ApiClientError ? `下载附件失败: ${err.message}` : '下载附件失败',
      'error',
    );
  } finally {
    button.disabled = false;
    button.textContent = originalLabel;
  }
}

// Wire top-level controls
importBtn.addEventListener('click', () => {
  importDialog.open();
});

verifyAllBtn.addEventListener('click', () => {
  if (state.isBatchVerifying) {
    batchAbortController?.abort();
    toast.show('已停止批量验活', 'info');
    return;
  }
  void runVerifyForList(state.accounts);
});

retryFailedBtn.addEventListener('click', () => {
  if (state.isBatchVerifying) return;
  const targets = state.accounts.filter((a) => a.status === 'error' || a.status === 'idle');
  void runVerifyForList(targets);
});

clearFailedBtn.addEventListener('click', () => {
  if (state.isBatchVerifying) {
    toast.show('请先停止当前验活任务', 'info');
    return;
  }
  const failedIds = new Set(
    state.accounts.filter((a) => a.status === 'error').map((a) => a.id),
  );
  if (failedIds.size === 0) return;

  for (const id of failedIds) {
    invalidateAccountCaches(id);
  }
  state.accounts = state.accounts.filter((a) => !failedIds.has(a.id));
  if (state.selectedAccountId && failedIds.has(state.selectedAccountId)) {
    state.selectedAccountId = null;
    resetMailboxAndDetail();
  }
  if (state.accountFilter === 'error') {
    state.accountFilter = 'all';
  }
  persistAccounts();
  renderAll();
  toast.show(`已一键清空 ${failedIds.size} 个失败账号`, 'info');
});

exportBtn.addEventListener('click', () => {
  const hasOk = state.accounts.some((a) => a.status === 'ok');
  const text = formatAccountsForExport(state.accounts, hasOk);
  if (!text) {
    toast.show('没有可导出的账号', 'info');
    return;
  }
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = hasOk ? 'verified-imap-accounts.txt' : 'imap-accounts.txt';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  toast.show(`已导出${hasOk ? '已连通' : '全部'}账号列表`, 'success');
});

clearLocalBtn.addEventListener('click', async () => {
  const confirmed = await confirmDialog.ask({
    title: '清空本地全部数据',
    message:
      '确认清空浏览器本地保存的所有邮箱账号、密码及配置吗？本工具不在服务端存储密码，清空后需要重新导入。',
    confirmLabel: '确认清空',
    cancelLabel: '取消',
  });
  if (!confirmed) return;

  batchAbortController?.abort();
  detailCache.clear();
  translationCache.clear();
  mailboxCache.clear();
  latestMailboxState.clear();
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
    persistTimer = null;
  }
  clearAllStoredData();
  state.accounts = [];
  state.selectedAccountId = null;
  resetMailboxAndDetail();
  renderAll();
  toast.show('已清空所有本地账号数据', 'info');
});

concurrencySelect.value = String(state.concurrency);
concurrencySelect.addEventListener('change', () => {
  const val = Number(concurrencySelect.value);
  if (val >= 1 && val <= 12) {
    state.concurrency = val;
    saveStoredSettings({ concurrency: state.concurrency, theme: state.theme });
    toast.show(`已设置批量并发度为 ${val} 路`, 'info');
  }
});

themeToggleBtn.addEventListener('click', () => {
  const next: ThemePreference =
    state.theme === 'auto' ? 'light' : state.theme === 'light' ? 'dark' : 'auto';
  state.theme = next;
  applyTheme(next);
  saveStoredSettings({ concurrency: state.concurrency, theme: state.theme });
});

collapseAccountsBtn.addEventListener('click', () => setPaneCollapsed('accounts', true));
collapseMessagesBtn.addEventListener('click', () => setPaneCollapsed('messages', true));
collapseDetailBtn.addEventListener('click', () => setPaneCollapsed('detail', true));

for (const rail of document.querySelectorAll<HTMLElement>('[data-expand-pane]')) {
  rail.addEventListener('click', () => {
    const pane = rail.dataset.expandPane as PaneKey | undefined;
    if (pane) setPaneCollapsed(pane, false);
  });
}

function requestSilentRefresh(): void {
  if (
    document.visibilityState === 'visible' &&
    state.autoRefresh &&
    !state.serverSearch &&
    getSelectedAccount()
  ) {
    void loadMailboxPage(1, true, { silent: true });
  }
}

document.addEventListener('visibilitychange', () => {
  syncAutoRefreshTimer();
  requestSilentRefresh();
});
window.addEventListener('online', requestSilentRefresh);
window.addEventListener('focus', requestSilentRefresh);
window.addEventListener('pagehide', flushPersistAccounts);

installDialogLightDismissFallback();
applyTheme(state.theme);
applyPaneCollapseLayout();
renderAll();
