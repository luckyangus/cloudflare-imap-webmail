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

    if (upper.startsWith('UID FETCH ')) {
      const parts = rest.split(' ');
      const uid = Number(parts[2]);
      const msg = (this.behavior.messages ?? []).find((m) => m.uid === uid);
      if (!msg) {
        this.pushText(`${tag} OK UID FETCH completed\r\n`);
        return;
      }
      if (upper.includes('RFC822.SIZE')) {
        this.pushText(`* 1 FETCH (UID ${msg.uid} RFC822.SIZE ${msg.size})\r\n`);
        this.pushText(`${tag} OK UID FETCH completed\r\n`);
        return;
      }
      if (msg.size > 5 * 1024 * 1024) {
        // Simulate server advertising >5MB literal size before streaming bytes
        this.pushText(`* 1 FETCH (UID ${msg.uid} BODY[] {${msg.size}}\r\n`);
        return;
      }
      const rawBytes = this.encoder.encode(msg.rawRfc822);
      this.pushText(`* 1 FETCH (UID ${msg.uid} BODY[] {${rawBytes.byteLength}}\r\n`);
      this.controller.enqueue(rawBytes);
      this.pushText(')\r\n');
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
          size: 6 * 1024 * 1024,
          seen: false,
          subject: 'Huge',
          from: 'a@b.com',
          rawRfc822: '',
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
      { email: 'user@qq.com', password: 'pw', uid: 1003 },
      connector,
    );
    expect(detailRes.status).toBe(200);
    expect(detailRes.json.data.subject).toBe('验证码通知');
    expect(detailRes.json.data.from).toBe('测试发件人 <sender@example.com>');
    expect(detailRes.json.data.html).toContain('123456');
    expect(detailRes.json.data.attachments).toEqual([
      { filename: 'invoice.pdf', mimeType: 'application/pdf', size: 9 },
    ]);

    // 3. Reject oversized message (>5MB) before BODY.PEEK[]
    const hugeRes = await callApi(
      '/api/imap/message',
      { email: 'user@qq.com', password: 'pw', uid: 1002 },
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
