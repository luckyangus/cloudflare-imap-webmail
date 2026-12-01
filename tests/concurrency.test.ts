import { describe, expect, it, vi } from 'vitest';
import type { AccountItem } from '../src/types';
import { ApiClientError } from '../web/src/utils/api';
import { runBatchVerification } from '../web/src/utils/concurrency';

describe('concurrency batch queue', () => {
  it('caps in-flight concurrency, caches discovery per domain, and retries CONNECT_TIMEOUT once', async () => {
    const accounts: AccountItem[] = Array.from({ length: 20 }, (_, i) => ({
      id: `user${i}@custom-corp.io`,
      email: `user${i}@custom-corp.io`,
      password: `pw${i}`,
      status: 'idle',
    }));

    let currentInFlight = 0;
    let maxObservedInFlight = 0;
    const attempts = new Map<string, number>();

    const discoverFn = vi.fn(async () => ({
      host: 'imap.custom-corp.io',
      port: 993,
      tlsMode: 'tls' as const,
      source: 'mx' as const,
    }));

    const verifyFn = vi.fn(async (creds) => {
      currentInFlight++;
      maxObservedInFlight = Math.max(maxObservedInFlight, currentInFlight);
      await new Promise((r) => setTimeout(r, 5));

      const count = (attempts.get(creds.email) ?? 0) + 1;
      attempts.set(creds.email, count);
      currentInFlight--;

      if (creds.email === 'user2@custom-corp.io' && count === 1) {
        throw new ApiClientError('CONNECT_TIMEOUT', 'timeout once');
      }
      if (creds.email === 'user5@custom-corp.io') {
        throw new ApiClientError('AUTH_FAILED', 'bad password');
      }

      return {
        host: creds.host ?? 'imap.custom-corp.io',
        port: creds.port ?? 993,
        tlsMode: creds.tlsMode ?? ('tls' as const),
        discoverSource: 'manual' as const,
        totalMessages: 7,
      };
    });

    const results = new Map<string, string>();
    const sources = new Map<string, string>();

    await runBatchVerification(
      accounts,
      3,
      {
        onAccountStart: () => {},
        onAccountSuccess: (id, res) => {
          results.set(id, 'ok');
          sources.set(id, res.discoverSource);
        },
        onAccountError: (id, code) => {
          results.set(id, code);
        },
      },
      undefined,
      {
        discoverFn,
        verifyFn,
        retryDelayMs: 1,
      },
    );

    expect(maxObservedInFlight).toBeLessThanOrEqual(3);
    expect(discoverFn).toHaveBeenCalledTimes(1);
    expect(attempts.get('user2@custom-corp.io')).toBe(2);
    expect(results.get('user2@custom-corp.io')).toBe('ok');
    expect(sources.get('user2@custom-corp.io')).toBe('mx');
    expect(results.get('user5@custom-corp.io')).toBe('AUTH_FAILED');
    expect(results.size).toBe(20);
  });
});
