import { describe, expect, it } from 'vitest';
import {
  mergeImportedAccounts,
  parseBatchImportText,
} from '../web/src/utils/importParser';

describe('importParser', () => {
  it('parses mixed formats, ignores comments/blank lines, and keeps failure line numbers', () => {
    const raw = [
      '',
      '# 这是注释行',
      '   // 双斜杠注释',
      'a@qq.com:pass123',
      'b@163.com---auth456',
      'c@gmail.com----appPass789',
      'd@outlook.com|pw|123',
      'e@yahoo.com\ttabPass',
      'f@icloud.com   spacePass',
      'invalid-email-line',
      'g@custom.com:secret:mail.custom.com:993',
      'h@custom.org----myPass----imap.custom.org----143',
      'bad@',
    ].join('\n');

    const result = parseBatchImportText(raw);
    expect(result.ignoredLines).toBe(3);
    expect(result.failures).toEqual([
      {
        lineNumber: 10,
        raw: 'invalid-email-line',
        reason: '未识别有效分隔符或首个字段不是合法邮箱格式',
      },
      {
        lineNumber: 13,
        raw: 'bad@',
        reason: '未识别有效分隔符或首个字段不是合法邮箱格式',
      },
    ]);

    expect(result.entries).toEqual([
      { email: 'a@qq.com', password: 'pass123' },
      { email: 'b@163.com', password: 'auth456' },
      { email: 'c@gmail.com', password: 'appPass789' },
      { email: 'd@outlook.com', password: 'pw|123' },
      { email: 'e@yahoo.com', password: 'tabPass' },
      { email: 'f@icloud.com', password: 'spacePass' },
      { email: 'g@custom.com', password: 'secret', imapHost: 'mail.custom.com', imapPort: 993 },
      { email: 'h@custom.org', password: 'myPass', imapHost: 'imap.custom.org', imapPort: 143 },
    ]);
  });

  it('protects passwords containing colons or shorter delimiters without truncation', () => {
    const raw = [
      'user1@example.com:p@ss:word:123',
      'user2@example.com:my:complex:pass:imap.foo.com:993',
      'user3@example.com:pass----with---dashes',
      'user4@example.com----pass:with:colon',
    ].join('\n');

    const result = parseBatchImportText(raw);
    expect(result.failures).toHaveLength(0);
    expect(result.entries).toEqual([
      { email: 'user1@example.com', password: 'p@ss:word:123' },
      {
        email: 'user2@example.com',
        password: 'my:complex:pass',
        imapHost: 'imap.foo.com',
        imapPort: 993,
      },
      { email: 'user3@example.com', password: 'pass----with---dashes' },
      { email: 'user4@example.com', password: 'pass:with:colon' },
    ]);
  });

  it('deduplicates by lowercase email with overwrite and skip strategies', () => {
    const initial = mergeImportedAccounts([], [{ email: 'User@QQ.com', password: 'old' }]).accounts;
    initial[0].status = 'ok';
    initial[0].totalMessages = 10;

    const skipped = mergeImportedAccounts(
      initial,
      [
        { email: 'user@qq.com', password: 'new' },
        { email: 'other@163.com', password: 'p2' },
      ],
      'skip',
    );
    expect(skipped.skippedCount).toBe(1);
    expect(skipped.addedCount).toBe(1);
    expect(skipped.accounts[0].password).toBe('old');
    expect(skipped.accounts[0].status).toBe('ok');

    const overwritten = mergeImportedAccounts(
      initial,
      [{ email: 'user@qq.com', password: 'new' }],
      'overwrite',
    );
    expect(overwritten.updatedCount).toBe(1);
    expect(overwritten.accounts[0].password).toBe('new');
    expect(overwritten.accounts[0].status).toBe('idle');
    expect(overwritten.accounts[0].totalMessages).toBeUndefined();
  });
});
