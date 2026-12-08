import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearCertAliasCache,
  clearDiscoverCache,
  discoverImapServer,
  parseAutoconfigXml,
  parseAutodiscoverXml,
  parseMxAnswers,
  parseSpfRecords,
  parseSrvAnswers,
} from '../src/imap/discover';

describe('5-level IMAP discovery', () => {
  beforeEach(() => {
    clearDiscoverCache();
    clearCertAliasCache();
  });

  it('Level 1: uses explicit override host/port/tlsMode immediately', async () => {
    const fetchFn = vi.fn();
    const res = await discoverImapServer('user@qq.com', {
      explicitHost: 'custom.imap.local.org',
      explicitPort: 143,
      explicitTlsMode: 'starttls',
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(res).toEqual({
      host: 'custom.imap.local.org',
      port: 143,
      tlsMode: 'starttls',
      source: 'manual',
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('Level 2: matches built-in presets with zero network calls', async () => {
    const fetchFn = vi.fn();
    const cases: Array<[string, string]> = [
      ['a@qq.com', 'imap.qq.com'],
      ['b@foxmail.com', 'imap.qq.com'],
      ['c@163.com', 'imap.163.com'],
      ['d@126.com', 'imap.126.com'],
      ['e@yeah.net', 'imap.yeah.net'],
      ['f@gmail.com', 'imap.gmail.com'],
      ['g@icloud.com', 'imap.mail.me.com'],
      ['h@outlook.com', 'outlook.office365.com'],
      ['i@feishu.cn', 'imap.feishu.cn'],
    ];

    for (const [email, expectedHost] of cases) {
      const res = await discoverImapServer(email, {
        fetchFn: fetchFn as unknown as typeof fetch,
      });
      expect(res.host).toBe(expectedHost);
      expect(res.port).toBe(993);
      expect(res.tlsMode).toBe('tls');
      expect(res.source).toBe('preset');
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('Level 3: discovers custom domains via DoH MX lookup', async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('type=MX')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [
              { type: 15, data: '20 alt1.aspmx.l.google.com.' },
              { type: 15, data: '1 aspmx.l.google.com.' },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('', { status: 404 });
    });

    const res = await discoverImapServer('ceo@acme-startup.io', {
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(res).toEqual({
      host: 'imap.gmail.com',
      port: 993,
      tlsMode: 'tls',
      source: 'mx',
    });

    const callsAfterFirst = fetchFn.mock.calls.length;
    expect(callsAfterFirst).toBe(3);

    // Cached second call for same domain does not call fetchFn again
    const cached = await discoverImapServer('cto@acme-startup.io', {
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(cached).toEqual(res);
    expect(fetchFn).toHaveBeenCalledTimes(callsAfterFirst);
  });

  it('Level 3: maps Tencent Exmail and Alibaba Enterprise Mail MX records', async () => {
    const mxProviders: Array<[string, string, string]> = [
      ['corp-qq.cn', '5 mxbiz1.qq.com.', 'imap.exmail.qq.com'],
      ['corp-ali.cn', '10 mxn.mxhichina.com.', 'imap.qiye.aliyun.com'],
      ['corp-ms.cn', '0 corp-ms-cn.mail.protection.outlook.com.', 'outlook.office365.com'],
      ['corp-163.cn', '10 qiymx1.qiye.163.com.', 'imap.qiye.163.com'],
    ];

    for (const [domain, mxData, expectedImap] of mxProviders) {
      const fetchFn = vi.fn(async () =>
        new Response(JSON.stringify({ Status: 0, Answer: [{ type: 15, data: mxData }] }), {
          status: 200,
        }),
      );
      const res = await discoverImapServer(`admin@${domain}`, {
        fetchFn: fetchFn as unknown as typeof fetch,
        skipCache: true,
      });
      expect(res.host).toBe(expectedImap);
      expect(res.source).toBe('mx');
    }
  });

  it('Level 4a: falls back to RFC 6186 DNS SRV lookup', async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('type=MX')) {
        return new Response(
          JSON.stringify({ Status: 0, Answer: [{ type: 15, data: '10 mx.selfhosted.org.' }] }),
          { status: 200 },
        );
      }
      if (url.includes('_imaps._tcp.selfhosted.org')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [
              { type: 33, data: '20 1 993 backup-imap.selfhosted.org.' },
              { type: 33, data: '10 5 1993 mail.selfhosted.org.' },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
    });

    const res = await discoverImapServer('me@selfhosted.org', {
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(res).toEqual({
      host: 'mail.selfhosted.org',
      port: 1993,
      tlsMode: 'tls',
      source: 'srv',
    });
  });

  it('Level 4b: parses Thunderbird Autoconfig XML', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <clientConfig version="1.1">
        <emailProvider id="example.net">
          <incomingServer type="pop3">
            <hostname>pop.example.net</hostname>
            <port>995</port>
            <socketType>SSL</socketType>
          </incomingServer>
          <incomingServer type="imap">
            <hostname>imap.example.net</hostname>
            <port>143</port>
            <socketType>STARTTLS</socketType>
          </incomingServer>
        </emailProvider>
      </clientConfig>`;

    expect(parseAutoconfigXml(xml, 'example.net')).toEqual({
      host: 'imap.example.net',
      port: 143,
      tlsMode: 'starttls',
    });

    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('autoconfig.example.net')) {
        return new Response(xml, { status: 200 });
      }
      return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
    });

    const res = await discoverImapServer('u@example.net', {
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(res).toEqual({
      host: 'imap.example.net',
      port: 143,
      tlsMode: 'starttls',
      source: 'autoconfig',
    });
  });

  it('Level 5: probes common subdomains and throws DISCOVER_FAILED when all fail', async () => {
    const fetchFn = vi.fn(async () => new Response('', { status: 404 }));
    const probed: string[] = [];
    const probeImapFn = vi.fn(async (cfg) => {
      probed.push(`${cfg.host}:${cfg.port}:${cfg.tlsMode}`);
      return cfg.host === 'mail.fallback.dev' && cfg.port === 993;
    });

    const ok = await discoverImapServer('user@fallback.dev', {
      fetchFn: fetchFn as unknown as typeof fetch,
      probeImapFn,
    });
    expect(ok).toEqual({
      host: 'mail.fallback.dev',
      port: 993,
      tlsMode: 'tls',
      source: 'probe',
    });
    expect(probed).toContain('imap.fallback.dev:993:tls');
    expect(probed).toContain('mail.fallback.dev:993:tls');

    await expect(
      discoverImapServer('user@unknown.invalid', {
        fetchFn: fetchFn as unknown as typeof fetch,
        probeImapFn: async () => false,
      }),
    ).rejects.toMatchObject({ code: 'DISCOVER_FAILED' });
  });

  it('Level 5: follows CNAME targets on mail.<domain> for shared-cert hosting providers', async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('type=MX')) {
        return new Response(
          JSON.stringify({ Status: 0, Answer: [{ type: 15, data: '10 mx.blueboard.cz.' }] }),
          { status: 200 },
        );
      }
      if (url.includes('name=mail.custom.cz&type=A')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [
              { type: 5, data: 'jaguar.blueboard.cz.' },
              { type: 1, data: '178.251.187.8' },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
    });

    const probeImapFn = vi.fn(async (cfg) => cfg.host === 'jaguar.blueboard.cz' && cfg.port === 993);

    const res = await discoverImapServer('user@custom.cz', {
      fetchFn: fetchFn as unknown as typeof fetch,
      probeImapFn,
    });
    expect(res).toEqual({
      host: 'jaguar.blueboard.cz',
      port: 993,
      tlsMode: 'tls',
      source: 'probe',
    });
  });

  it('Level 5: swaps in a certificate-valid alias when it resolves to the same mail server', async () => {
    // Real-world case: regalia.nir.jp (CYBERHOME / MOSE shared hosting).
    // mail.regalia.nir.jp only serves the provider wildcard cert (*.cyberhome.ne.jp),
    // so Workers can never complete the TLS handshake on that hostname.
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('type=MX')) {
        return new Response(
          JSON.stringify({ Status: 0, Answer: [{ type: 15, data: '0 mx.mose-mail.jp.' }] }),
          { status: 200 },
        );
      }
      if (url.includes('name=mail.regalia.nir.jp&type=A')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [
              { type: 5, data: 'mose-fnj-mbox002-v4.xspmail.jp.' },
              { type: 1, data: '220.156.64.109' },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('name=mail.cyberhome.ne.jp&type=A')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [
              { type: 5, data: 'mose-fnj-mbox002-v4.xspmail.jp.' },
              { type: 1, data: '220.156.64.109' },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
    });

    const probed: string[] = [];
    const probeImapFn = vi.fn(async (cfg) => {
      probed.push(cfg.host);
      return cfg.host === 'mail.cyberhome.ne.jp';
    });

    const res = await discoverImapServer('misaho63@regalia.nir.jp', {
      fetchFn: fetchFn as unknown as typeof fetch,
      probeImapFn,
    });
    expect(res).toEqual({
      host: 'mail.cyberhome.ne.jp',
      port: 993,
      tlsMode: 'tls',
      source: 'probe',
    });
    expect(probed[0]).toBe('mail.cyberhome.ne.jp');
  });

  it('Level 5: never uses the alias when it points at a different backend shard', async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('type=MX')) {
        return new Response(
          JSON.stringify({ Status: 0, Answer: [{ type: 15, data: '0 mx.mose-mail.jp.' }] }),
          { status: 200 },
        );
      }
      if (url.includes('name=mail.other-shard.nir.jp&type=A')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [
              { type: 5, data: 'mose-ucv-mbox002-v4.xspmail.jp.' },
              { type: 1, data: '220.156.64.123' },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('name=mail.cyberhome.ne.jp&type=A')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [
              { type: 5, data: 'mose-fnj-mbox002-v4.xspmail.jp.' },
              { type: 1, data: '220.156.64.109' },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
    });

    const probed: string[] = [];
    const probeImapFn = vi.fn(async (cfg) => {
      probed.push(cfg.host);
      return cfg.host === 'mail.cyberhome.ne.jp';
    });

    await expect(
      discoverImapServer('user@other-shard.nir.jp', {
        fetchFn: fetchFn as unknown as typeof fetch,
        probeImapFn,
      }),
    ).rejects.toMatchObject({ code: 'DISCOVER_FAILED' });
    expect(probed).not.toContain('mail.cyberhome.ne.jp');
  });

  it('ignores null MX and null SRV targets', () => {
    expect(parseMxAnswers([{ type: 15, data: '0 .' }])).toEqual([]);
    expect(parseSrvAnswers([{ type: 33, data: '0 0 0 .' }])).toEqual([]);
  });

  it('Level 4c: discovers IMAP via SPF-referenced domain SRV when direct MX is absent', async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('name=legacy-portal.example&type=TXT')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [{ type: 16, data: '"v=spf1 a:smtpout.hub.example -all"' }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('_imaps._tcp.hub.example')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [{ type: 33, data: '5 0 993 imap.cloud-provider.example.' }],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
    });

    const parsed = parseSpfRecords(['v=spf1 a:smtpout.hub.example include:sendgrid.net -all'], 'legacy-portal.example');
    expect(parsed.referencedDomains).toContain('hub.example');
    expect(parsed.includes).not.toContain('sendgrid.net');

    const res = await discoverImapServer('user@legacy-portal.example', {
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(res).toEqual({
      host: 'imap.cloud-provider.example',
      port: 993,
      tlsMode: 'tls',
      source: 'srv',
    });
  });

  it('Level 4b: parses Microsoft Autodiscover POX XML and prefers SSL 993 in autoconfig', () => {
    const poxXml = `<?xml version="1.0" encoding="utf-8"?>
      <Autodiscover>
        <Response>
          <Account>
            <Protocol>
              <Type>IMAP</Type>
              <Server>imap.corp.example</Server>
              <Port>993</Port>
              <SSL>on</SSL>
            </Protocol>
          </Account>
        </Response>
      </Autodiscover>`;
    expect(parseAutodiscoverXml(poxXml)).toEqual({
      host: 'imap.corp.example',
      port: 993,
      tlsMode: 'tls',
    });

    const multiXml = `<clientConfig version="1.1"><emailProvider id="multi">
      <incomingServer type="imap"><hostname>imap.multi.example</hostname><port>143</port><socketType>STARTTLS</socketType></incomingServer>
      <incomingServer type="imap"><hostname>imaps.multi.example</hostname><port>993</port><socketType>SSL</socketType></incomingServer>
    </emailProvider></clientConfig>`;
    expect(parseAutoconfigXml(multiXml, 'multi.example')).toEqual({
      host: 'imaps.multi.example',
      port: 993,
      tlsMode: 'tls',
    });
  });

  it('falls back to parent domain preset for subdomain email addresses', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ Status: 3 }), { status: 200 }));
    const res = await discoverImapServer('vip@team.yandex.ru', {
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(res).toEqual({
      host: 'imap.yandex.com',
      port: 993,
      tlsMode: 'tls',
      source: 'preset',
    });
  });
});
