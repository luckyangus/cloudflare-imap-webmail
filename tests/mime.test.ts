import { describe, expect, it } from 'vitest';
import { parseRawEmailMessage } from '../src/imap/mime';

describe('MIME parser cid inline images', () => {
  it('converts small inline cid: image attachments into data URIs in html output', async () => {
    const raw = [
      'From: Brand <noreply@brand.com>',
      'To: user@example.com',
      'Subject: Inline CID Test',
      'Date: Tue, 01 Dec 2026 08:00:00 +0800',
      'MIME-Version: 1.0',
      'Content-Type: multipart/related; boundary="rel1"',
      '',
      '--rel1',
      'Content-Type: text/html; charset="utf-8"',
      '',
      '<p>Logo: <img src="cid:logo123@brand.com"></p>',
      '--rel1',
      'Content-Type: image/png; name="logo.png"',
      'Content-ID: <logo123@brand.com>',
      'Content-Disposition: inline; filename="logo.png"',
      'Content-Transfer-Encoding: base64',
      '',
      'iVBORw0KGgo=',
      '--rel1--',
    ].join('\r\n');

    const parsed = await parseRawEmailMessage(new TextEncoder().encode(raw), 77);
    expect(parsed.html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
    expect(parsed.attachments).toEqual([
      { filename: 'logo.png', mimeType: 'image/png', size: 8 },
    ]);
  });
});
