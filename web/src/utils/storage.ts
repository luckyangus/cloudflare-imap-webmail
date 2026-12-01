import type { AccountItem } from '../../../src/types';

const ACCOUNTS_STORAGE_KEY = 'cf_imap_webmail_accounts_v1';
const SETTINGS_STORAGE_KEY = 'cf_imap_webmail_settings_v1';

export type ThemePreference = 'auto' | 'light' | 'dark';

export interface AppSettings {
  concurrency: number;
  theme: ThemePreference;
}

const DEFAULT_SETTINGS: AppSettings = {
  concurrency: 8,
  theme: 'auto',
};

export function loadStoredAccounts(): AccountItem[] {
  try {
    const raw = localStorage.getItem(ACCOUNTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is AccountItem =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof item.id === 'string' &&
          typeof item.email === 'string' &&
          typeof item.password === 'string',
      )
      .map((item) =>
        item.status === 'checking'
          ? { ...item, status: 'idle' }
          : item,
      );
  } catch {
    return [];
  }
}

export function saveStoredAccounts(accounts: AccountItem[]): void {
  try {
    localStorage.setItem(ACCOUNTS_STORAGE_KEY, JSON.stringify(accounts));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadStoredSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const concurrency =
      typeof parsed.concurrency === 'number' && parsed.concurrency >= 1 && parsed.concurrency <= 12
        ? Math.floor(parsed.concurrency)
        : DEFAULT_SETTINGS.concurrency;
    const theme: ThemePreference =
      parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'auto'
        ? parsed.theme
        : DEFAULT_SETTINGS.theme;
    return { concurrency, theme };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveStoredSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage errors
  }
}

export function clearAllStoredData(): void {
  try {
    localStorage.removeItem(ACCOUNTS_STORAGE_KEY);
    localStorage.removeItem(SETTINGS_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function formatAccountsForExport(accounts: AccountItem[], onlyVerified = false): string {
  const list = onlyVerified ? accounts.filter((a) => a.status === 'ok') : accounts;
  return list
    .map((acc) =>
      acc.imapHost
        ? `${acc.email}:${acc.password}:${acc.imapHost}:${acc.imapPort ?? (acc.tlsMode === 'starttls' ? 143 : 993)}`
        : `${acc.email}:${acc.password}`,
    )
    .join('\n');
}
