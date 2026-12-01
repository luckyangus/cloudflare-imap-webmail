import { matchDomainPreset } from '../../../src/imap/presets';
import type { AccountItem, DiscoverResponseData, VerifyResponseData } from '../../../src/types';
import { ApiClientError, apiDiscover, apiVerify } from './api';

export interface VerifyQueueCallbacks {
  onAccountStart: (id: string) => void;
  onAccountSuccess: (id: string, result: VerifyResponseData) => void;
  onAccountError: (id: string, code: string, message: string, detail?: string) => void;
  onProgress?: (completed: number, total: number) => void;
}

export interface VerifyQueueDependencies {
  discoverFn?: (email: string, signal?: AbortSignal) => Promise<DiscoverResponseData>;
  verifyFn?: typeof apiVerify;
  retryDelayMs?: number;
}

function getDomain(email: string): string {
  const idx = email.lastIndexOf('@');
  return idx === -1 ? '' : email.slice(idx + 1).trim().toLowerCase();
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Populates built-in provider IMAP settings synchronously at 0 ms so imported rows
 * show their resolved IMAP server immediately even before network verification starts.
 */
export function applyPresetDiscoveryLocally(accounts: AccountItem[]): AccountItem[] {
  return accounts.map((acc) => {
    if (acc.imapHost) return acc;
    const domain = getDomain(acc.email);
    const preset = domain ? matchDomainPreset(domain) : undefined;
    if (!preset) return acc;
    return {
      ...acc,
      imapHost: preset.host,
      imapPort: preset.port,
      tlsMode: preset.tlsMode,
      discoverSource: 'preset',
    };
  });
}

export async function runBatchVerification(
  accounts: AccountItem[],
  concurrencyInput: number,
  callbacks: VerifyQueueCallbacks,
  signal?: AbortSignal,
  deps: VerifyQueueDependencies = {},
): Promise<void> {
  if (accounts.length === 0) return;

  const concurrency = Math.max(1, Math.min(12, Math.floor(concurrencyInput)));
  const discoverFn = deps.discoverFn ?? apiDiscover;
  const verifyFn = deps.verifyFn ?? apiVerify;
  const retryDelayMs = deps.retryDelayMs ?? 600;

  // Count unknown domains in this batch:
  // - Preset domains resolve locally at 0ms.
  // - Single-account unknown domains let /api/imap/verify discover + login in 1 HTTP round-trip.
  // - Multi-account unknown domains share 1 /api/imap/discover Promise before verifying each account.
  const unknownDomainCounts = new Map<string, number>();
  for (const acc of accounts) {
    if (acc.imapHost) continue;
    const domain = getDomain(acc.email);
    if (!domain || matchDomainPreset(domain)) continue;
    unknownDomainCounts.set(domain, (unknownDomainCounts.get(domain) ?? 0) + 1);
  }

  const domainDiscoveryCache = new Map<string, Promise<DiscoverResponseData | null>>();

  const resolveDomainConfig = (email: string): Promise<DiscoverResponseData | null> => {
    const domain = getDomain(email);
    if (!domain) return Promise.resolve(null);
    let pending = domainDiscoveryCache.get(domain);
    if (!pending) {
      pending = discoverFn(email, signal).catch(() => null);
      domainDiscoveryCache.set(domain, pending);
    }
    return pending;
  };

  let nextIndex = 0;
  let completed = 0;
  const total = accounts.length;

  const verifySingle = async (account: AccountItem): Promise<void> => {
    if (signal?.aborted) return;

    callbacks.onAccountStart(account.id);

    try {
      let host = account.imapHost;
      let port = account.imapPort;
      let tlsMode = account.tlsMode;
      let preDiscoveredSource = account.discoverSource;

      if (!host) {
        const domain = getDomain(account.email);
        const preset = domain ? matchDomainPreset(domain) : undefined;
        if (preset) {
          host = preset.host;
          port = preset.port;
          tlsMode = preset.tlsMode;
          preDiscoveredSource = 'preset';
        } else if ((unknownDomainCounts.get(domain) ?? 0) > 1) {
          const discovered = await resolveDomainConfig(account.email);
          if (discovered) {
            host = discovered.host;
            port = discovered.port;
            tlsMode = discovered.tlsMode;
            preDiscoveredSource = discovered.source;
          }
        }
      }

      const executeVerify = () =>
        verifyFn(
          {
            email: account.email,
            password: account.password,
            host,
            port,
            tlsMode,
          },
          signal,
        );

      let result: VerifyResponseData;
      try {
        result = await executeVerify();
      } catch (err) {
        if (err instanceof ApiClientError && err.code === 'CONNECT_TIMEOUT') {
          await sleep(retryDelayMs, signal);
          result = await executeVerify();
        } else {
          throw err;
        }
      }

      const preservedSource =
        preDiscoveredSource && preDiscoveredSource !== 'manual' && result.discoverSource === 'manual'
          ? preDiscoveredSource
          : result.discoverSource;

      callbacks.onAccountSuccess(account.id, {
        ...result,
        discoverSource: preservedSource,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      if (err instanceof ApiClientError) {
        callbacks.onAccountError(account.id, err.code, err.message, err.detail);
      } else {
        callbacks.onAccountError(
          account.id,
          'IMAP_ERROR',
          err instanceof Error ? err.message : '未知验证错误',
        );
      }
    } finally {
      if (!signal?.aborted) {
        completed++;
        callbacks.onProgress?.(completed, total);
      }
    }
  };

  const workerCount = Math.min(concurrency, accounts.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (!signal?.aborted) {
      const idx = nextIndex++;
      if (idx >= accounts.length) break;
      await verifySingle(accounts[idx]);
    }
  });

  await Promise.all(workers);
}
