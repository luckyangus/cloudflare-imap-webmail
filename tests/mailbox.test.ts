import { describe, expect, it } from 'vitest';
import {
  decodeModifiedUtf7,
  encodeModifiedUtf7,
  parseListResponse,
} from '../src/imap/mailbox';

describe('IMAP mailbox names', () => {
  it('decodes modified UTF-7 folder names', () => {
    // "&Zecw4TD8MOswxzD8ML8-" is the modified UTF-7 form of a Japanese folder name
    const decoded = decodeModifiedUtf7('&Zecw4TD8MOswxzD8ML8-');
    expect(decoded).not.toContain('&');
    expect(/[^\x00-\x7f]/.test(decoded)).toBe(true);
  });

  it('round-trips Japanese folder names', () => {
    const original = '日本語フォルダ';
    expect(decodeModifiedUtf7(encodeModifiedUtf7(original))).toBe(original);
  });

  it('keeps the INBOX path readable', () => {
    expect(decodeModifiedUtf7('INBOX')).toBe('INBOX');
    expect(decodeModifiedUtf7('&Zecw4TD8MOswxzD8ML8-/INBOX')).toContain('/INBOX');
  });

  it('escapes a literal ampersand', () => {
    expect(decodeModifiedUtf7('A&-B')).toBe('A&B');
  });

  it('parses LIST responses with special-use flags', () => {
    const sent = parseListResponse([
      '*',
      'LIST',
      ['\\HasNoChildren', '\\Sent'],
      '/',
      'Sent',
    ] as never);
    expect(sent).toMatchObject({
      name: 'Sent',
      displayName: 'Sent',
      delimiter: '/',
      specialUse: '\\Sent',
      selectable: true,
    });

    const noselect = parseListResponse([
      '*',
      'LIST',
      ['\\Noselect', '\\HasChildren'],
      '/',
      'Archive',
    ] as never);
    expect(noselect?.selectable).toBe(false);

    expect(parseListResponse(['*', 'OK', 'done'] as never)).toBeUndefined();
  });
});
