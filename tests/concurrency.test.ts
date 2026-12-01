import { describe, expect, it, vi } from 'vitest';
import type { AccountItem } from '../src/types';
import { ApiClientError } from '../web/src/utils/api';
import { applyPresetDiscoveryLocally, runBatchVerification } from '../web/src/utils/concurrency';

describe('concurrency batch queue', () => {
  it('pre-populates built-in preset IMAP settings synchronously on import and preserves preset source after verify', async () => {
    const accounts: AccountItem[] = [
      { id: 'u@aliyun.com', email: 'u@aliyun.com', password: 'p', status: 'idle' },
      { id: 'u@unknown.org', email: 'u@unknown.org', password: 'p', status: 'idle' },
    ];
    const resolved = applyPresetDiscoveryLocally(accounts);
    expect(resolved[0].imapHost).toBe('imap.aliyun.com');
    expect(resolved[0].discoverSource).toBe('preset');
    expect(resolved[1].imapHost).toBeUndefined();

    const sources = new Map<string, string>();
    await runBatchVerification(
      [resolved[0]],
      1,
      {
        onAccountStart: () => {},
        onAccountSuccess: (id, res) => sources.set(id, res.discoverSource),
        onAccountError: () => {},
      },
      undefined,
      {
        verifyFn: async (creds) => ({
          host: creds.host ?? 'imap.aliyun.com',
          port: creds.port ?? 993,
          tlsMode: creds.tlsMode ?? 'tls',
          discoverSource: 'manual',
          totalMessages: 3,
        }),
      },
    );
    expect(sources.get('u@aliyun.com')).toBe('preset');
  });

  it('caps in-flight concurrency, caches discovery per domain, propagates error detail, and retries CONNECT_TIMEOUT once', async () => {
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
        throw new ApiClientError('AUTH_FAILED', '密码或授权码不正确', 'A001 NO LOGIN failed.');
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
    const errorDetails = new Map<string, string | undefined>();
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
        onAccountError: (id, code, _msg, detail) => {
          results.set(id, code);
          errorDetails.set(id, detail);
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
    expect(errorDetails.get('user5@custom-corp.io')).toBe('A001 NO LOGIN failed.');
    expect(results.size).toBe(20);
  });
});
