import { describe, expect, it } from 'vitest';
import { compareMailboxSnapshots } from '../web/src/utils/mailboxRefresh';

describe('mailbox refresh', () => {
  it('does not report existing mail on the first check', () => {
    expect(compareMailboxSnapshots(undefined, { topUid: 10, total: 5 }).newCount).toBe(0);
  });
  it('detects new mail in an empty inbox and when the total has not changed', () => {
    expect(compareMailboxSnapshots({ topUid: undefined, total: 0 }, { topUid: 1, total: 1 }).newCount).toBe(1);
    expect(compareMailboxSnapshots({ topUid: 10, total: 5 }, { topUid: 11, total: 5 }).newCount).toBe(1);
    expect(compareMailboxSnapshots({ topUid: 10, total: 5 }, { topUid: 13, total: 8 }).newCount).toBe(3);
  });
  it('invalidates changed pages without reporting deletion as new mail', () => {
    expect(compareMailboxSnapshots({ topUid: 10, total: 5 }, { topUid: 9, total: 4 })).toEqual({ changed: true, newCount: 0 });
    expect(compareMailboxSnapshots({ topUid: 10, total: 5 }, { topUid: 10, total: 5 })).toEqual({ changed: false, newCount: 0 });
  });
});
