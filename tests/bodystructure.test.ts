import { describe, expect, it } from 'vitest';
import {
  collectInlineImageParts,
  parseBodyStructure,
} from '../src/imap/bodystructure';
import type { ImapValue } from '../src/imap/parser';

function multipartMixed(): ImapValue[] {
  return [
    ['TEXT', 'PLAIN', ['CHARSET', 'UTF-8'], null, null, '7BIT', '12', '1'],
    ['TEXT', 'HTML', ['CHARSET', 'UTF-8'], null, null, 'QUOTED-PRINTABLE', '30', '2'],
    [
      'APPLICATION',
      'PDF',
      ['NAME', 'invoice.pdf'],
      '<cid-part3>',
      null,
      'BASE64',
      '9',
      null,
      ['ATTACHMENT', ['FILENAME', 'invoice.pdf']],
    ],
    'MIXED',
    ['BOUNDARY', 'b1'],
    null,
    null,
    null,
  ] as ImapValue[];
}

describe('BODYSTRUCTURE parsing', () => {
  it('walks a multipart/mixed message and identifies text parts + attachments', () => {
    const parsed = parseBodyStructure(multipartMixed());
    expect(parsed).toBeDefined();
    expect(parsed!.root.isMultipart).toBe(true);
    expect(parsed!.root.subtype).toBe('MIXED');
    expect(parsed!.textPlain?.path).toBe('1');
    expect(parsed!.textHtml?.path).toBe('2');
    expect(parsed!.attachments).toHaveLength(1);
    expect(parsed!.attachments[0]).toMatchObject({
      path: '3',
      filename: 'invoice.pdf',
      type: 'APPLICATION',
      subtype: 'PDF',
      size: 9,
      disposition: 'ATTACHMENT',
    });
    expect(parsed!.protectedContent).toBe(false);
  });

  it('numbers nested multipart parts and collects inline images by content id', () => {
    const nested: ImapValue[] = [
      [
        ['TEXT', 'PLAIN', ['CHARSET', 'UTF-8'], null, null, '7BIT', '10', '1'],
        ['TEXT', 'HTML', ['CHARSET', 'UTF-8'], null, null, '7BIT', '40', '2'],
        'ALTERNATIVE',
        ['BOUNDARY', 'b2'],
        null,
        null,
      ],
      [
        [
          'IMAGE',
          'PNG',
          ['NAME', 'logo.png'],
          '<logo@cid>',
          null,
          'BASE64',
          '2048',
          null,
          ['INLINE', null],
        ],
        'RELATED',
        ['BOUNDARY', 'b3'],
        null,
        null,
      ],
      'MIXED',
      ['BOUNDARY', 'b1'],
      null,
      null,
    ] as ImapValue[];

    const parsed = parseBodyStructure(nested);
    expect(parsed).toBeDefined();
    expect(parsed!.textPlain?.path).toBe('1.1');
    expect(parsed!.textHtml?.path).toBe('1.2');

    const images = parsed!.parts.filter((p) => p.type === 'IMAGE');
    expect(images).toHaveLength(1);
    expect(images[0].path).toBe('2.1');
    expect(images[0].contentId).toBe('logo@cid');
    expect(images[0].size).toBe(2048);

    const picked = collectInlineImageParts(parsed!, 256 * 1024, 1024 * 1024);
    expect(picked).toHaveLength(1);
    expect(picked[0].contentId).toBe('logo@cid');
  });

  it('flags signed/encrypted containers so the caller can fall back to a full fetch', () => {
    const encrypted: ImapValue[] = [
      ['TEXT', 'PLAIN', ['CHARSET', 'UTF-8'], null, null, '7BIT', '10', '1'],
      'ENCRYPTED',
      ['BOUNDARY', 'b1'],
      ['PROTOCOL', 'application/pgp-encrypted'],
    ] as ImapValue[];

    const parsed = parseBodyStructure(encrypted);
    expect(parsed!.protectedContent).toBe(true);
  });

  it('parses a single-part text message as part 1', () => {
    const single: ImapValue[] = [
      'TEXT',
      'PLAIN',
      ['CHARSET', 'ISO-2022-JP'],
      null,
      null,
      '7BIT',
      '120',
      '4',
    ] as ImapValue[];

    const parsed = parseBodyStructure(single);
    expect(parsed!.textPlain?.path).toBe('1');
    expect(parsed!.textPlain?.params.charset).toBe('ISO-2022-JP');
    expect(parsed!.attachments).toHaveLength(0);
  });
});
