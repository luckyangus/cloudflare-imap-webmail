import { describe, expect, it } from 'vitest';
import {
  compressUidSet,
  ImapStreamReader,
  parseFetchDetailResponse,
  parseFetchListResponse,
} from '../src/imap/parser';

function makeChunkedStream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  let idx = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (idx < chunks.length) {
        controller.enqueue(chunks[idx++]);
      } else {
        controller.close();
      }
    },
  });
}

describe('IMAP binary stream parser', () => {
  it('handles fragmented TCP chunks and binary literals containing CRLF', async () => {
    const encoder = new TextEncoder();
    const literalBody = encoder.encode('Line 1\r\nLine 2 )\r\n{999}\r\nEnd');
    const fullWire = new Uint8Array([
      ...encoder.encode(`* 1 FETCH (UID 42 BODY[] {${literalBody.byteLength}}\r\n`),
      ...literalBody,
      ...encoder.encode(' FLAGS (\\Seen))\r\nA001 OK FETCH completed\r\n'),
    ]);

    // Split into tiny 3-byte chunks to simulate extreme TCP half-packets & coalescing
    const tinyChunks: Uint8Array[] = [];
    for (let i = 0; i < fullWire.byteLength; i += 3) {
      tinyChunks.push(fullWire.subarray(i, Math.min(i + 3, fullWire.byteLength)));
    }

    const reader = new ImapStreamReader(makeChunkedStream(tinyChunks));
    const resp1 = await reader.readResponse(2000);
    const resp2 = await reader.readResponse(2000);

    const detail = parseFetchDetailResponse(resp1.tokens);
    expect(detail?.uid).toBe(42);
    expect(new TextDecoder().decode(detail?.bodyBytes)).toBe('Line 1\r\nLine 2 )\r\n{999}\r\nEnd');

    expect(resp2.tokens).toEqual(['A001', 'OK', 'FETCH', 'completed']);
  });

  it('decodes RFC 2047 UTF-8 and GBK subjects and senders in ENVELOPE', async () => {
    const encoder = new TextEncoder();
    // "验证码通知" in UTF-8 Base64: 6aqM6K+B56CB6YCa55+l
    // "系统通知" in GBK Base64: z7XNs82o1qo=
    const wire = encoder.encode(
      '* 1 FETCH (UID 1085 FLAGS (\\Seen) RFC822.SIZE 4520 INTERNALDATE "01-Dec-2026 06:30:00 +0800" ENVELOPE ("Mon, 1 Dec 2026 06:30:00 +0800" "=?UTF-8?B?6aqM6K+B56CB6YCa55+l?= =?UTF-8?Q?_=5BQ=5D?=" (("=?GBK?B?z7XNs82o1qo=?=" NIL "noreply" "example.com")) NIL NIL (("User" NIL "u" "example.com")) NIL NIL NIL "<id@example.com>"))\r\n',
    );

    const reader = new ImapStreamReader(makeChunkedStream([wire]));
    const resp = await reader.readResponse(2000);
    const summary = parseFetchListResponse(resp.tokens);

    expect(summary).toEqual({
      uid: 1085,
      subject: '验证码通知 [Q]',
      from: '系统通知 <noreply@example.com>',
      date: '2026-11-30T22:30:00.000Z',
      size: 4520,
      seen: true,
    });
  });

  it('compresses UID arrays into canonical IMAP UID sets', () => {
    expect(compressUidSet([108, 101, 103, 102, 108, 110])).toEqual({
      uidSet: '101:103,108,110',
      uniqueUids: [101, 102, 103, 108, 110],
    });
  });
});
