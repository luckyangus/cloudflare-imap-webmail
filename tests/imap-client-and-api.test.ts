import { describe, expect, it } from 'vitest';
import { classifyAuthFailureMessage, probeImapGreeting } from '../src/imap/client';
import { handleWorkerRequest } from '../src/index';
import type { ImapSocket, SocketConnector } from '../src/imap/socket';

interface MockImapBehavior {
  host: string;
  port: number;
  startTlsSupported?: boolean;
  uidPlusSupported?: boolean;
  acceptPassword?: string;
  requireIdBeforeSelect?: boolean;
  messages?: Array<{
    uid: number;
    size: number;
    seen: boolean;
    subject: string;
    from: string;
    rawRfc822: string;
    bodyStructure?: string;
    headers?: string;
    parts?: Record<string, string>;
  }>;
}

class MockImapSession {
  readonly sentCommands: string[] = [];
  closed = false;
  startTlsUpgraded = false;
  private loggedIn = false;
  private idSent = false;
  private expectingLiteralBytes = 0;
  private bufferedCmd = '';
  private literalParts: Uint8Array[] = [];
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private encoder = new TextEncoder();
  private decoder = new TextDecoder();

  constructor(private behavior: MockImapBehavior) {}

  createSocket(initialSecure: 'on' | 'off' | 'starttls'): ImapSocket {
    const makeStreams = () => {
      const readable = new ReadableStream<Uint8Array>({
        start: (controller) => {
          this.controller = controller;
          if (!this.startTlsUpgraded) {
            const caps = this.behavior.uidPlusSupported ? 'IMAP4rev1 UIDPLUS' : 'IMAP4rev1';
            this.pushText(`* OK [CAPABILITY ${caps} STARTTLS] Mock IMAP Ready\r\n`);
          }
        },
      });
      const writable = new WritableStream<Uint8Array>({
        write: (chunk) => {
          this.handleIncomingBytes(chunk);
        },
      });
      return { readable, writable };
    };

    let streams = makeStreams();
    const socketObj: ImapSocket = {
      get readable() {
        return streams.readable;
      },
      get writable() {
        return streams.writable;
      },
      opened: Promise.resolve({}),
      close: async () => {
        this.closed = true;
        try {
          this.controller.close();
        } catch {
          // Ignore
        }
      },
      startTls: () => {
        if (initialSecure !== 'starttls') {
          throw new Error('Not a starttls socket');
        }
        this.startTlsUpgraded = true;
        streams = makeStreams();
        return socketObj;
      },
    };
    return socketObj;
  }

  private pushText(text: string): void {
    this.controller.enqueue(this.encoder.encode(text));
  }

  private handleIncomingBytes(chunk: Uint8Array): void {
    let offset = 0;
    while (offset < chunk.byteLength) {
      if (this.expectingLiteralBytes > 0) {
        const take = Math.min(this.expectingLiteralBytes, chunk.byteLength - offset);
        this.literalParts.push(chunk.subarray(offset, offset + take));
        offset += take;
        this.expectingLiteralBytes -= take;
        if (this.expectingLiteralBytes === 0) {
          const merged = new Uint8Array(this.literalParts.reduce((s, p) => s + p.byteLength, 0));
          let pos = 0;
          for (const p of this.literalParts) {
            merged.set(p, pos);
            pos += p.byteLength;
          }
          this.literalParts = [];
          this.bufferedCmd += this.decoder.decode(merged);
        }
        continue;
      }

      const nl = chunk.indexOf(0x0a, offset);
      if (nl === -1) {
        this.bufferedCmd += this.decoder.decode(chunk.subarray(offset));
        break;
      }

      this.bufferedCmd += this.decoder.decode(chunk.subarray(offset, nl + 1));
      offset = nl + 1;

      const trimmedEnd = this.bufferedCmd.replace(/\r?\n$/, '');
      const litMatch = /\{(\d+)\}$/.exec(trimmedEnd);
      if (litMatch) {
        this.expectingLiteralBytes = Number(litMatch[1]);
        this.bufferedCmd = `${trimmedEnd.slice(0, litMatch.index)}"__LIT__"`;
        this.pushText('+ Ready for literal\r\n');
        continue;
      }

      const cmd = trimmedEnd;
      this.bufferedCmd = '';
      this.processCommand(cmd);
    }
  }

  private processCommand(line: string): void {
    this.sentCommands.push(line);
    const spaceIdx = line.indexOf(' ');
    const tag = line.slice(0, spaceIdx);
    const rest = line.slice(spaceIdx + 1);
    const upper = rest.toUpperCase();

    if (upper === 'STARTTLS') {
      this.pushText(`${tag} OK Begin TLS negotiation\r\n`);
      return;
    }

    if (upper === 'NOOP') {
      this.pushText(`${tag} OK NOOP completed\r\n`);
      return;
    }

    if (upper.startsWith('LOGIN ')) {
      const expected = this.behavior.acceptPassword ?? 'secret123';
      if (line.includes(expected)) {
        this.loggedIn = true;
        this.pushText(`${tag} OK LOGIN completed\r\n`);
      } else {
        this.pushText(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
      }
      return;
    }

    if (upper.startsWith('ID ')) {
      this.idSent = true;
      this.pushText('* ID ("name" "MockMail")\r\n');
      this.pushText(`${tag} OK ID completed\r\n`);
      return;
    }

    if (upper.startsWith('SELECT ')) {
      if (!this.loggedIn) {
        this.pushText(`${tag} NO Not logged in\r\n`);
        return;
      }
      if (this.behavior.requireIdBeforeSelect && !this.idSent) {
        this.pushText(`${tag} NO SELECT Unsafe Login\r\n`);
        return;
      }
      const msgs = this.behavior.messages ?? [];
      this.pushText(`* ${msgs.length} EXISTS\r\n`);
      this.pushText(`${tag} OK [READ-WRITE] SELECT completed\r\n`);
      return;
    }

    if (upper.startsWith('FETCH ')) {
      const msgs = this.behavior.messages ?? [];
      const rangePart = rest.split(' ')[1] ?? '1:1';
      const [sStr, eStr] = rangePart.split(':');
      const start = Number(sStr);
      const end = Number(eStr ?? sStr);
      for (let seq = start; seq <= end; seq++) {
        const m = msgs[seq - 1];
        if (!m) continue;
        const flags = m.seen ? '\\Seen' : '';
        this.pushText(
          `* ${seq} FETCH (UID ${m.uid} FLAGS (${flags}) RFC822.SIZE ${m.size} INTERNALDATE "01-Dec-2026 06:30:00 +0800" ENVELOPE ("Mon, 1 Dec 2026 06:30:00 +0800" "${m.subject}" (("Sender" NIL "sender" "example.com")) NIL NIL (("Me" NIL "me" "example.com")) NIL NIL NIL "<m${m.uid}@example.com>"))\r\n`,
        );
      }
      this.pushText(`${tag} OK FETCH completed\r\n`);
      return;
    }

    if (upper.startsWith('UID SEARCH')) {
      const msgs = this.behavior.messages ?? [];
      const quoted = /"([^"]*)"/.exec(rest);
      if (upper.includes(' ALL')) {
        this.pushText(`* SEARCH ${msgs.map((m) => m.uid).join(' ')}\r\n`);
      } else {
        const term = (quoted?.[1] ?? '').toLowerCase();
        const hits = msgs.filter((m) => m.subject.toLowerCase().includes(term));
        this.pushText(`* SEARCH ${hits.map((m) => m.uid).join(' ')}\r\n`);
      }
      this.pushText(`${tag} OK UID SEARCH completed\r\n`);
      return;
    }

    if (upper.startsWith('UID FETCH ')) {
      const parts = rest.split(' ');
      const setStr = parts[2] ?? '';
      const argsPart = rest.slice(rest.indexOf(setStr) + setStr.length).trim();

      const uids: number[] = [];
      for (const chunk of setStr.split(',')) {
        const [aStr, bStr] = chunk.split(':');
        const rangeStart = Number(aStr);
        const rangeEnd = bStr === undefined ? rangeStart : Number(bStr);
        for (let u = rangeStart; u <= rangeEnd; u++) uids.push(u);
      }

      const msgs = this.behavior.messages ?? [];
      for (const uid of uids) {
        const msg = msgs.find((m) => m.uid === uid);
        if (!msg) continue;
        const seq = msgs.indexOf(msg) + 1;

        if (argsPart.includes('BODYSTRUCTURE')) {
          const struct =
            msg.bodyStructure ?? '("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" 10 1)';
          const headerBytes = this.encoder.encode(msg.headers ?? 'Subject: mock\r\n\r\n');
          this.pushText(
            `* ${seq} FETCH (UID ${msg.uid} BODYSTRUCTURE ${struct} RFC822.SIZE ${msg.size} BODY[HEADER] {${headerBytes.byteLength}}\r\n`,
          );
          this.controller.enqueue(headerBytes);
          this.pushText(')\r\n');
          this.pushText(`${tag} OK UID FETCH completed\r\n`);
          continue;
        }

        if (argsPart.includes('BODY.PEEK[]') || argsPart.includes('BODY[]')) {
          const rawBytes = this.encoder.encode(msg.rawRfc822);
          this.pushText(`* ${seq} FETCH (UID ${msg.uid} BODY[] {${rawBytes.byteLength}}\r\n`);
          this.controller.enqueue(rawBytes);
          this.pushText(')\r\n');
          continue;
        }

        if (argsPart.includes('FLAGS') && argsPart.includes('ENVELOPE')) {
          const flags = msg.seen ? '\\Seen' : '';
          this.pushText(
            `* ${seq} FETCH (UID ${msg.uid} FLAGS (${flags}) RFC822.SIZE ${msg.size} INTERNALDATE "01-Dec-2026 06:30:00 +0800" ENVELOPE ("Mon, 1 Dec 2026 06:30:00 +0800" "${msg.subject}" (("Sender" NIL "sender" "example.com")) NIL NIL (("Me" NIL "me" "example.com")) NIL NIL NIL "<m${msg.uid}@example.com>"))\r\n`,
          );
          continue;
        }

        const sections = Array.from(argsPart.matchAll(/BODY\.PEEK\[([^\]]*)\]/g)).map((m) => m[1]);
        if (sections.length > 0) {
          this.pushText(`* ${seq} FETCH (UID ${msg.uid}`);
          for (const section of sections) {
            const body = msg.parts?.[section] ?? '';
            const bytes = this.encoder.encode(body);
            this.pushText(` BODY[${section}] {${bytes.byteLength}}\r\n`);
            this.controller.enqueue(bytes);
          }
          this.pushText(')\r\n');
          continue;
        }

        if (argsPart.includes('RFC822.SIZE')) {
          this.pushText(`* ${seq} FETCH (UID ${msg.uid} RFC822.SIZE ${msg.size})\r\n`);
        }
      }
      this.pushText(`${tag} OK UID FETCH completed\r\n`);
      return;
    }

    if (upper.startsWith('UID STORE ')) {
      this.pushText(`${tag} OK UID STORE completed\r\n`);
      return;
    }

    if (upper.startsWith('UID EXPUNGE ') || upper === 'EXPUNGE') {
      this.pushText(`${tag} OK EXPUNGE completed\r\n`);
      return;
    }

    if (upper === 'LOGOUT') {
      this.pushText('* BYE Logging out\r\n');
      this.pushText(`${tag} OK LOGOUT completed\r\n`);
      return;
    }

    this.pushText(`${tag} BAD Unknown command\r\n`);
  }
}

function makeConnector(behavior: MockImapBehavior): {
  connector: SocketConnector;
  sessions: MockImapSession[];
} {
  const sessions: MockImapSession[] = [];
  const connector: SocketConnector = {
    connect(addr, opts) {
      expect(addr.hostname).toBe(behavior.host);
      expect(addr.port).toBe(behavior.port);
      const session = new MockImapSession(behavior);
      sessions.push(session);
      return session.createSocket(opts.secureTransport);
    },
  };
  return { connector, sessions };
}

async function callApi(
  path: string,
  body: unknown,
  connector: SocketConnector,
): Promise<any> {
  const req = new Request(`https://worker.local${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const res = await handleWorkerRequest(req, {}, { connector });
  return { status: res.status, json: await res.json() };
}

describe('Worker IMAP API & client integration', () => {
  it('verifies NetEase 163 account by automatically sending IMAP ID before SELECT', async () => {
    const { connector, sessions } = makeConnector({
      host: 'imap.163.com',
      port: 993,
      requireIdBeforeSelect: true,
      acceptPassword: 'auth163password',
      messages: [
        { uid: 101, size: 512, seen: false, subject: 'Hello', from: 'a@b.com', rawRfc822: '' },
      ],
    });

    const res = await callApi(
      '/api/imap/verify',
      { email: 'tester@163.com', password: 'auth163password' },
      connector,
    );

    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      ok: true,
      data: {
        host: 'imap.163.com',
        port: 993,
        tlsMode: 'tls',
        discoverSource: 'preset',
        totalMessages: 1,
      },
    });
    expect(sessions[0].sentCommands.some((c) => c.includes('ID ("name" "CFWebmail"'))).toBe(true);
    expect(sessions[0].sentCommands.at(-1)).toContain('LOGOUT');
    expect(sessions[0].closed).toBe(true);
  });

  it('upgrades STARTTLS on port 143 and supports non-ASCII literal passwords', async () => {
    const { connector, sessions } = makeConnector({
      host: 'imap.custom.test',
      port: 143,
      startTlsSupported: true,
      acceptPassword: '密码🔥123',
      messages: [],
    });

    const res = await callApi(
      '/api/imap/verify',
      {
        email: 'user@custom.test',
        password: '密码🔥123',
        host: 'imap.custom.test',
        port: 143,
        tlsMode: 'starttls',
      },
      connector,
    );

    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
    expect(sessions[0].startTlsUpgraded).toBe(true);
    expect(sessions[0].closed).toBe(true);
  });

  it('returns AUTH_FAILED on invalid password and closes socket', async () => {
    const { connector, sessions } = makeConnector({
      host: 'imap.qq.com',
      port: 993,
      acceptPassword: 'correct',
    });

    const res = await callApi(
      '/api/imap/verify',
      { email: 'user@qq.com', password: 'wrong' },
      connector,
    );

    expect(res.status).toBe(401);
    expect(res.json.ok).toBe(false);
    expect(res.json.error.code).toBe('AUTH_FAILED');
    expect(sessions[0].closed).toBe(true);
  });

  it('fetches paginated messages, parses MIME details, rejects >5MB messages, and deletes with UIDPLUS', async () => {
    const rawEmail = [
      'From: =?UTF-8?B?5rWL6K+V5Y+R5Lu25Lq6?= <sender@example.com>',
      'To: user@qq.com',
      'Subject: =?UTF-8?B?6aqM6K+B56CB6YCa55+l?=',
      'Date: Tue, 01 Dec 2026 06:30:00 +0800',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="b1"',
      '',
      '--b1',
      'Content-Type: text/html; charset="utf-8"',
      '',
      '<p>验证码 <b>123456</b></p><script>alert(1)</script>',
      '--b1',
      'Content-Type: application/pdf; name="invoice.pdf"',
      'Content-Disposition: attachment; filename="invoice.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      'JVBERi0xLjQK',
      '--b1--',
    ].join('\r\n');

    const { connector, sessions } = makeConnector({
      host: 'imap.qq.com',
      port: 993,
      uidPlusSupported: true,
      acceptPassword: 'pw',
      messages: [
        { uid: 1001, size: 300, seen: true, subject: 'Old', from: 'a@b.com', rawRfc822: rawEmail },
        {
          uid: 1002,
          size: 25 * 1024 * 1024,
          seen: false,
          subject: 'Huge',
          from: 'a@b.com',
          rawRfc822: '',
          // An unusable structure forces the full-body path, which must refuse >20MB.
          bodyStructure: '',
        },
        {
          uid: 1003,
          size: rawEmail.length,
          seen: false,
          subject: '=?UTF-8?B?6aqM6K+B56CB6YCa55+l?=',
          from: 'sender@example.com',
          rawRfc822: rawEmail,
        },
      ],
    });

    // 1. Fetch list
    const listRes = await callApi(
      '/api/imap/messages',
      { email: 'user@qq.com', password: 'pw', page: 1, pageSize: 2 },
      connector,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.json.data.total).toBe(3);
    expect(listRes.json.data.messages.map((m: any) => m.uid)).toEqual([1003, 1002]);

    // 2. Fetch detail (MIME + attachment metadata)
    const detailRes = await callApi(
      '/api/imap/message',
      { email: 'user@qq.com', password: 'pw', uid: 1003, size: rawEmail.length },
      connector,
    );
    expect(detailRes.status).toBe(200);
    expect(detailRes.json.data.subject).toBe('验证码通知');
    expect(detailRes.json.data.from).toBe('测试发件人 <sender@example.com>');
    expect(detailRes.json.data.html).toContain('123456');
    expect(detailRes.json.data.attachments).toEqual([
      { filename: 'invoice.pdf', mimeType: 'application/pdf', size: 9, part: '', inline: false, index: 0 },
    ]);

    // 3. Reject a message above the hard ceiling before fetching its body
    const hugeRes = await callApi(
      '/api/imap/message',
      { email: 'user@qq.com', password: 'pw', uid: 1002, size: 25 * 1024 * 1024 },
      connector,
    );
    expect(hugeRes.status).toBe(413);
    expect(hugeRes.json.error.code).toBe('MESSAGE_TOO_LARGE');

    // 4. Batch delete uses UID EXPUNGE when UIDPLUS is present
    const delRes = await callApi(
      '/api/imap/messages/delete',
      { email: 'user@qq.com', password: 'pw', uids: [1001, 1003] },
      connector,
    );
    expect(delRes.status).toBe(200);
    expect(delRes.json.data).toEqual({ deletedCount: 2, uids: [1001, 1003] });
    const delCommands = sessions[3].sentCommands;
    expect(delCommands.some((c) => c.includes('UID STORE 1001,1003 +FLAGS.SILENT (\\Deleted)'))).toBe(true);
    expect(delCommands.some((c) => c.includes('UID EXPUNGE 1001,1003'))).toBe(true);
  });

  it('reads a large message part-by-part and downloads the decoded attachment', async () => {
    const plainBody = 'hello';
    const htmlBody = '<p>こんにちは</p>';
    const b64Attachment = 'QkFTRTY0IQ=='; // "BASE64!"

    const structure =
      '(("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" 5 1)' +
      '("TEXT" "HTML" ("CHARSET" "UTF-8") NIL NIL "7BIT" 20 1)' +
      '("APPLICATION" "OCTET-STREAM" ("NAME" "report.bin") NIL NIL "BASE64" 8 NIL' +
      ' ("ATTACHMENT" ("FILENAME" "report.bin")))' +
      '"MIXED" ("BOUNDARY" "b1") NIL NIL)';

    const { connector } = makeConnector({
      host: 'imap.qq.com',
      port: 993,
      acceptPassword: 'pw',
      messages: [
        {
          uid: 2001,
          size: 900000,
          seen: false,
          subject: 'Big',
          from: 'a@b.com',
          rawRfc822: '',
          headers:
            'From: A <a@b.com>\r\nTo: me@qq.com\r\nSubject: big mail\r\nDate: Tue, 01 Dec 2026 06:30:00 +0800\r\n\r\n',
          bodyStructure: structure,
          parts: { '1': plainBody, '2': htmlBody, '3': b64Attachment },
        },
      ],
    });

    const detailRes = await callApi(
      '/api/imap/message',
      { email: 'user@qq.com', password: 'pw', uid: 2001, size: 900000 },
      connector,
    );
    expect(detailRes.status).toBe(200);
    expect(detailRes.json.data.text.trim()).toBe(plainBody);
    expect(detailRes.json.data.html).toContain('こんにちは');
    expect(detailRes.json.data.attachments).toEqual([
      {
        filename: 'report.bin',
        mimeType: 'application/octet-stream',
        size: 8,
        part: '3',
        inline: false,
        index: 0,
      },
    ]);

    const attRes = await callApi(
      '/api/imap/attachment',
      { email: 'user@qq.com', password: 'pw', uid: 2001, part: '3' },
      connector,
    );
    expect(attRes.status).toBe(200);
    expect(attRes.json.data.filename).toBe('report.bin');
    expect(attRes.json.data.size).toBe(7);
    expect(atob(attRes.json.data.content)).toBe('BASE64!');
  });

  it('rejects malformed requests, non-POST methods, and cross-site Sec-Fetch-Site requests', async () => {
    const { connector } = makeConnector({ host: 'imap.qq.com', port: 993 });

    const badEmailRes = await callApi('/api/imap/discover', { email: 'invalid' }, connector);
    expect(badEmailRes.status).toBe(400);
    expect(badEmailRes.json).toEqual({
      ok: false,
      error: { code: 'INVALID_PARAMS', message: '邮箱格式不正确' },
    });

    const getReq = new Request('https://worker.local/api/imap/discover', { method: 'GET' });
    const getRes = await handleWorkerRequest(getReq, {}, { connector });
    expect(getRes.status).toBe(405);

    const crossSiteReq = new Request('https://worker.local/api/imap/discover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' },
      body: JSON.stringify({ email: 'a@qq.com' }),
    });
    const crossSiteRes = await handleWorkerRequest(crossSiteReq, {}, { connector });
    expect(crossSiteRes.status).toBe(403);
  });

  it('classifies IMAP login failure details into clear Chinese error reasons', () => {
    expect(classifyAuthFailureMessage('A001 NO [AUTHENTICATIONFAILED] Invalid credentials')).toContain('密码或授权码不正确');
    expect(classifyAuthFailureMessage('A001 NO IMAP is disabled for your account')).toContain('尚未开启 IMAP');
    expect(classifyAuthFailureMessage('A001 NO [WEBALERT] Application-specific password required')).toContain('应用专用密码');
    expect(classifyAuthFailureMessage('A001 NO SELECT Unsafe Login')).toContain('Unsafe Login');
  });

  it('verifies actual STARTTLS handshake during port 143 probeImapGreeting', async () => {
    const { connector } = makeConnector({
      host: 'imap.starttls.test',
      port: 143,
      startTlsSupported: true,
    });
    const ok = await probeImapGreeting(
      { host: 'imap.starttls.test', port: 143, tlsMode: 'starttls' },
      2000,
      connector,
    );
    expect(ok).toBe(true);

    const failingConnector: SocketConnector = {
      connect() {
        const session = new MockImapSession({ host: 'bad.cert.test', port: 143 });
        const sock = session.createSocket('starttls');
        sock.startTls = () => {
          throw new Error('TLS handshake failed: invalid peer certificate: NotValidForName');
        };
        return sock;
      },
    };
    const bad = await probeImapGreeting(
      { host: 'bad.cert.test', port: 143, tlsMode: 'starttls' },
      2000,
      failingConnector,
    );
    expect(bad).toBe(false);
  });
});
