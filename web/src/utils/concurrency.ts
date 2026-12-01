import type { AccountItem, DiscoverResponseData, VerifyResponseData } from '../../../src/types';
import { ApiClientError, apiDiscover, apiVerify } from './api';

export interface VerifyQueueCallbacks {
  onAccountStart: (id: string) => void;
  onAccountSuccess: (id: string, result: VerifyResponseData) => void;
  onAccountError: (id: string, code: string, message: string) => void;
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

export async function runBatchVerification(
  accounts: AccountItem[],
  concurrencyInput: number,
  callbacks: VerifyQueueCallbacks,
  signal?: AbortSignal,
  deps: VerifyQueueDependencies = {},
): Promise<void> {
  if (accounts.length === 0) return;

  const concurrency = Math.max(1, Math.min(5, Math.floor(concurrencyInput)));
  const discoverFn = deps.discoverFn ?? apiDiscover;
  const verifyFn = deps.verifyFn ?? apiVerify;
  const retryDelayMs = deps.retryDelayMs ?? 800;

  // Share a single discovery promise per domain so same-domain accounts don't duplicate DNS/probes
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
        const discovered = await resolveDomainConfig(account.email);
        if (discovered) {
          host = discovered.host;
          port = discovered.port;
          tlsMode = discovered.tlsMode;
          preDiscoveredSource = discovered.source;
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

      callbacks.onAccountSuccess(account.id, {
        ...result,
        discoverSource:
          preDiscoveredSource && result.discoverSource === 'manual' && !account.imapHost
            ? preDiscoveredSource
            : result.discoverSource,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      if (err instanceof ApiClientError) {
        callbacks.onAccountError(account.id, err.code, err.message);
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
