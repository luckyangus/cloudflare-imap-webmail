import type {
  AccountItem,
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
import { MessageListPaneView } from './components/MessageListPane';
import { ToastManager } from './components/Toast';
import {
  ApiClientError,
  apiDeleteMessages,
  apiFetchMessageDetail,
  apiFetchMessages,
} from './utils/api';
import { applyPresetDiscoveryLocally, runBatchVerification } from './utils/concurrency';
import { mergeImportedAccounts } from './utils/importParser';
import {
  clearAllStoredData,
  formatAccountsForExport,
  loadStoredAccounts,
  loadStoredSettings,
  saveStoredAccounts,
  saveStoredSettings,
  type ThemePreference,
} from './utils/storage';

const PAGE_SIZE = 20;
const MAX_DETAIL_CACHE = 60;
const MAX_MAILBOX_CACHE = 40;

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
  detailLoading: boolean;
  detailError: string | null;
  detail: MessageDetailResponseData | null;
  bodyViewMode: BodyViewMode;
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
  detailLoading: false,
  detailError: null,
  detail: null,
  bodyViewMode: 'html',
};

const detailCache = new Map<string, MessageDetailResponseData>();
const mailboxCache = new Map<string, { total: number; page: number; messages: MessageSummary[] }>();

let batchAbortController: AbortController | null = null;
let mailboxAbortController: AbortController | null = null;
let detailAbortController: AbortController | null = null;

// DOM refs
const announcerEl = document.getElementById('live-announcer')!;
const toastRegionEl = document.getElementById('toast-region')!;
const progressWrapEl = document.getElementById('batch-progress-wrap')!;
const progressTextEl = document.getElementById('batch-progress-text')!;
const progressEl = document.getElementById('batch-progress') as HTMLProgressElement;
const concurrencySelect = document.getElementById('concurrency-select') as HTMLSelectElement;
const themeToggleBtn = document.getElementById('btn-theme-toggle') as HTMLButtonElement;
const importBtn = document.getElementById('btn-open-import') as HTMLButtonElement;
const verifyAllBtn = document.getElementById('btn-verify-all') as HTMLButtonElement;
const retryFailedBtn = document.getElementById('btn-retry-failed') as HTMLButtonElement;
const exportBtn = document.getElementById('btn-export-accounts') as HTMLButtonElement;
const clearLocalBtn = document.getElementById('btn-clear-local') as HTMLButtonElement;
const detailPaneEl = document.getElementById('pane-detail')!;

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

function getSelectedAccount(): AccountItem | null {
  if (!state.selectedAccountId) return null;
  return state.accounts.find((a) => a.id === state.selectedAccountId) ?? null;
}

function persistAccounts(): void {
  saveStoredAccounts(state.accounts);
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
  onCopyAccount: (id) => {
    const target = state.accounts.find((a) => a.id === id);
    if (target) {
      void copyText(target.email, '邮箱');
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
    void loadMailboxPage(state.page, true);
  },
  onToggleSelectAll: (checked) => {
    const visible = state.unreadOnly ? state.messages.filter((m) => !m.seen) : state.messages;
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
  onPageChange: (nextPage) => {
    void loadMailboxPage(nextPage);
  },
  onUnreadOnlyChange: (unreadOnly) => {
    state.unreadOnly = unreadOnly;
    renderMessageList();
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

    // Auto-discover & auto-verify newly imported / updated accounts immediately (zero manual clicks)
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
  detailAbortController?.abort();
  state.messages = [];
  state.totalMessages = 0;
  state.page = 1;
  state.messagesLoading = false;
  state.messagesError = null;
  state.selectedUids.clear();
  state.activeMessageUid = null;
  state.unreadOnly = false;
  state.detailLoading = false;
  state.detailError = null;
  state.detail = null;
}

function renderSidebar(): void {
  sidebarView.render(
    state.accounts,
    state.selectedAccountId,
    state.accountFilter,
    state.accountSearch,
  );
  verifyAllBtn.textContent = state.isBatchVerifying ? '停止验活' : '全部验活';
  verifyAllBtn.disabled = state.accounts.length === 0 && !state.isBatchVerifying;

  const failedOrIdle = state.accounts.filter((a) => a.status === 'error' || a.status === 'idle');
  const showRetryFailed =
    !state.isBatchVerifying &&
    failedOrIdle.length > 0 &&
    failedOrIdle.length < state.accounts.length;
  retryFailedBtn.hidden = !showRetryFailed;
  retryFailedBtn.textContent = `重检异常 (${failedOrIdle.length})`;

  exportBtn.disabled = state.accounts.length === 0;
  clearLocalBtn.disabled = state.accounts.length === 0;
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
  });
}

function renderDetail(): void {
  detailView.render({
    loading: state.detailLoading,
    errorMessage: state.detailError,
    detail: state.detail,
    viewMode: state.bodyViewMode,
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
  progressTextEl.textContent = `验活进度 0 / ${targets.length}`;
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
            if (state.messagesError || state.messages.length === 0) {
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
          progressTextEl.textContent = `验活进度 ${completed} / ${total}`;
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
  }
}

async function selectAccount(id: string): Promise<void> {
  state.selectedAccountId = id;
  resetMailboxAndDetail();
  renderAll();
  await loadMailboxPage(1);
}

async function loadMailboxPage(page: number, forceRefresh = false): Promise<void> {
  const account = getSelectedAccount();
  if (!account) return;

  const cacheKey = `${account.id}:${page}`;
  if (!forceRefresh) {
    const cached = mailboxCache.get(cacheKey);
    if (cached) {
      state.page = cached.page;
      state.totalMessages = cached.total;
      state.messages = cached.messages;
      state.messagesLoading = false;
      state.messagesError = null;
      state.selectedUids.clear();
      renderMessageList();
      return;
    }
  }

  mailboxAbortController?.abort();
  mailboxAbortController = new AbortController();
  const signal = mailboxAbortController.signal;

  state.page = page;
  state.messagesLoading = true;
  state.messagesError = null;
  state.selectedUids.clear();
  renderMessageList();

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
      },
      signal,
    );

    if (signal.aborted || state.selectedAccountId !== account.id) return;

    state.messages = res.messages;
    state.totalMessages = res.total;
    state.page = res.page;
    state.messagesLoading = false;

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
      discoverSource: item.discoverSource && item.discoverSource !== 'manual'
        ? item.discoverSource
        : res.discoverSource ?? item.discoverSource,
      status: 'ok',
      errorCode: undefined,
      errorMessage: undefined,
      errorDetail: undefined,
      totalMessages: res.total,
      lastCheckedAt: Date.now(),
    }));
    renderSidebar();
    renderMessageList();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return;
    if (state.selectedAccountId !== account.id) return;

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
  }
}

async function loadMessageDetail(uid: number): Promise<void> {
  const account = getSelectedAccount();
  if (!account) return;

  detailAbortController?.abort();

  const cacheKey = `${account.id}:${uid}`;
  const cached = detailCache.get(cacheKey);
  if (cached) {
    state.activeMessageUid = uid;
    state.detail = cached;
    state.detailLoading = false;
    state.detailError = null;
    state.bodyViewMode = cached.html && cached.html.trim() ? 'html' : 'text';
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
    renderDetail();

    if (window.innerWidth <= 760) {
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

async function handleBatchDelete(): Promise<void> {
  const account = getSelectedAccount();
  const uids = Array.from(state.selectedUids);
  if (!account || uids.length === 0) return;

  const confirmed = await confirmDialog.ask({
    title: '永久删除确认',
    message: `确认从 ${account.email} 的收件箱永久删除已选中的 ${uids.length} 封邮件吗？此操作将执行 IMAP +FLAGS (\\Deleted) 与 EXPUNGE，删除后无法恢复。`,
    confirmLabel: `永久删除 ${uids.length} 封`,
    cancelLabel: '取消',
  });

  if (!confirmed) return;

  state.messagesLoading = true;
  renderMessageList();

  try {
    const res = await apiDeleteMessages({
      email: account.email,
      password: account.password,
      host: account.imapHost,
      port: account.imapPort,
      tlsMode: account.tlsMode,
      uids,
    });

    invalidateAccountCaches(account.id);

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
    state.messagesLoading = false;
    state.messagesError =
      err instanceof ApiClientError ? `[${err.code}] ${err.message}` : '批量删除邮件失败';
    renderMessageList();
    toast.show(state.messagesError, 'error');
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
    title: '清空本地数据',
    message:
      '确认清空浏览器本地保存的所有邮箱账号、密码及配置吗？本工具不在服务端存储密码，清空后需要重新导入。',
    confirmLabel: '确认清空',
    cancelLabel: '取消',
  });
  if (!confirmed) return;

  batchAbortController?.abort();
  detailCache.clear();
  mailboxCache.clear();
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
  if (val >= 1 && val <= 5) {
    state.concurrency = val;
    saveStoredSettings({ concurrency: state.concurrency, theme: state.theme });
    toast.show(`已设置批量验活并发度为 ${val} 路`, 'info');
  }
});

themeToggleBtn.addEventListener('click', () => {
  const next: ThemePreference =
    state.theme === 'auto' ? 'light' : state.theme === 'light' ? 'dark' : 'auto';
  state.theme = next;
  applyTheme(next);
  saveStoredSettings({ concurrency: state.concurrency, theme: state.theme });
});

installDialogLightDismissFallback();
applyTheme(state.theme);
renderAll();
