import type { DiscoverResponseData, ImapServerConfig, TlsMode } from '../types';
import { ImapAppError, extractEmailDomain, isValidEmail, isValidHost } from './errors';
import { matchDomainPreset, matchMxHost } from './presets';

interface DnsJsonAnswer {
  name?: string;
  type?: number;
  TTL?: number;
  data?: string;
}

interface DnsJsonResponse {
  Status?: number;
  Answer?: DnsJsonAnswer[];
}

export interface MxRecord {
  priority: number;
  exchange: string;
}

export interface SrvRecord {
  priority: number;
  weight: number;
  port: number;
  target: string;
}

export interface DiscoverDependencies {
  fetchFn?: typeof fetch;
  probeImapFn?: (config: ImapServerConfig, timeoutMs: number) => Promise<boolean>;
  skipCache?: boolean;
}

export interface DiscoverOptions extends DiscoverDependencies {
  explicitHost?: string;
  explicitPort?: number;
  explicitTlsMode?: TlsMode;
}

const DOH_ENDPOINT = 'https://cloudflare-dns.com/dns-query';
const DOH_TIMEOUT_MS = 2500;
const AUTOCONFIG_TIMEOUT_MS = 2000;
const PROBE_TIMEOUT_MS = 2000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;

interface CacheEntry {
  value: DiscoverResponseData;
  expiresAt: number;
}

const domainDiscoverCache = new Map<string, CacheEntry>();

export function clearDiscoverCache(): void {
  domainDiscoverCache.clear();
}

function getCachedDomain(domain: string): DiscoverResponseData | undefined {
  const entry = domainDiscoverCache.get(domain);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    domainDiscoverCache.delete(domain);
    return undefined;
  }
  return entry.value;
}

function setCachedDomain(domain: string, value: DiscoverResponseData): void {
  if (domainDiscoverCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = domainDiscoverCache.keys().next().value;
    if (oldestKey !== undefined) {
      domainDiscoverCache.delete(oldestKey);
    }
  }
  domainDiscoverCache.set(domain, {
    value,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
}

async function queryDohJson(
  name: string,
  type: 'MX' | 'SRV' | 'A',
  fetchFn: typeof fetch,
  parentSignal?: AbortSignal,
): Promise<DnsJsonAnswer[]> {
  const url = `${DOH_ENDPOINT}?name=${encodeURIComponent(name)}&type=${type}`;
  const signal = parentSignal
    ? AbortSignal.any([parentSignal, AbortSignal.timeout(DOH_TIMEOUT_MS)])
    : AbortSignal.timeout(DOH_TIMEOUT_MS);

  const response = await fetchFn(url, {
    method: 'GET',
    headers: { Accept: 'application/dns-json' },
    signal,
  });

  if (!response.ok) {
    await response.body?.cancel();
    return [];
  }

  const data = (await response.json()) as DnsJsonResponse;
  if (data.Status !== 0 || !Array.isArray(data.Answer)) {
    return [];
  }
  return data.Answer;
}

export function parseCnameTarget(answers: DnsJsonAnswer[]): string | undefined {
  let target: string | undefined;
  for (const ans of answers) {
    if (ans.type === 5 && typeof ans.data === 'string') {
      const clean = ans.data.replace(/\.$/, '').trim().toLowerCase();
      if (clean && isValidHost(clean)) {
        target = clean;
      }
    }
  }
  return target;
}

function extractBaseDomain(host: string): string {
  const parts = host.toLowerCase().split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const lastTwo = parts.slice(-2).join('.');
  const secondLevelCcTlds = new Set([
    'co.uk', 'org.uk', 'co.jp', 'ne.jp', 'com.cn', 'net.cn', 'org.cn', 'com.hk', 'com.tw', 'com.au',
  ]);
  if (secondLevelCcTlds.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

export function parseMxAnswers(answers: DnsJsonAnswer[]): MxRecord[] {
  const records: MxRecord[] = [];
  for (const ans of answers) {
    if (ans.type !== 15 || typeof ans.data !== 'string') continue;
    const match = /^\s*(\d+)\s+(\S+)\s*$/.exec(ans.data);
    if (!match) continue;
    const priority = Number(match[1]);
    const exchange = match[2].replace(/\.$/, '').toLowerCase();
    if (!exchange || exchange === '.') continue;
    records.push({ priority, exchange });
  }
  return records.toSorted((a, b) => a.priority - b.priority);
}

export function parseSrvAnswers(answers: DnsJsonAnswer[]): SrvRecord[] {
  const records: SrvRecord[] = [];
  for (const ans of answers) {
    if (ans.type !== 33 || typeof ans.data !== 'string') continue;
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(ans.data);
    if (!match) continue;
    const priority = Number(match[1]);
    const weight = Number(match[2]);
    const port = Number(match[3]);
    const target = match[4].replace(/\.$/, '').toLowerCase();
    if (!target || target === '.' || port <= 0 || port > 65535 || port === 25) continue;
    records.push({ priority, weight, port, target });
  }
  return records.toSorted((a, b) => a.priority - b.priority || b.weight - a.weight);
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'");
}

function extractXmlTag(block: string, tagName: string): string | undefined {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const match = re.exec(block);
  if (!match) return undefined;
  let value = match[1].trim();
  const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/i.exec(value);
  if (cdata) {
    value = cdata[1].trim();
  }
  return decodeXmlEntities(value);
}

export function parseAutoconfigXml(xml: string, domain: string): ImapServerConfig | undefined {
  const serverRe = /<incomingServer\b([^>]*)>([\s\S]*?)<\/incomingServer>/gi;
  let match: RegExpExecArray | null;

  while ((match = serverRe.exec(xml)) !== null) {
    const attrs = match[1];
    const body = match[2];
    if (!/\btype\s*=\s*(?:"imap"|'imap')/i.test(attrs)) continue;

    let hostname = extractXmlTag(body, 'hostname');
    if (!hostname) continue;
    hostname = hostname.replace(/%EMAILDOMAIN%/gi, domain).trim().toLowerCase();
    if (!isValidHost(hostname)) continue;

    const portRaw = extractXmlTag(body, 'port');
    const socketTypeRaw = extractXmlTag(body, 'socketType')?.toUpperCase();

    let tlsMode: TlsMode | undefined;
    if (socketTypeRaw === 'SSL' || socketTypeRaw === 'TLS') {
      tlsMode = 'tls';
    } else if (socketTypeRaw === 'STARTTLS') {
      tlsMode = 'starttls';
    } else if (socketTypeRaw === 'PLAIN') {
      continue;
    }

    const parsedPort = portRaw ? Number(portRaw) : undefined;
    const port =
      parsedPort && Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 && parsedPort !== 25
        ? parsedPort
        : tlsMode === 'starttls'
          ? 143
          : 993;

    if (!tlsMode) {
      tlsMode = port === 143 ? 'starttls' : 'tls';
    }

    return { host: hostname, port, tlsMode };
  }

  return undefined;
}

/**
 * Runs Level 3 (MX) and Level 4a (RFC 6186 SRV) DoH lookups concurrently (3 outbound connections).
 */
async function discoverByMxAndSrvParallel(
  domain: string,
  fetchFn: typeof fetch,
): Promise<{
  hit?: DiscoverResponseData;
  mxHosts: string[];
}> {
  const [mxRes, imapsRes, imapRes] = await Promise.allSettled([
    queryDohJson(domain, 'MX', fetchFn),
    queryDohJson(`_imaps._tcp.${domain}`, 'SRV', fetchFn),
    queryDohJson(`_imap._tcp.${domain}`, 'SRV', fetchFn),
  ]);

  const mxHosts: string[] = [];
  if (mxRes.status === 'fulfilled') {
    const records = parseMxAnswers(mxRes.value);
    for (const record of records) {
      mxHosts.push(record.exchange);
      const rule = matchMxHost(record.exchange);
      if (rule) {
        return {
          hit: { host: rule.host, port: rule.port, tlsMode: rule.tlsMode, source: 'mx' },
          mxHosts,
        };
      }
    }
  }

  if (imapsRes.status === 'fulfilled') {
    const imaps = parseSrvAnswers(imapsRes.value);
    if (imaps.length > 0 && isValidHost(imaps[0].target)) {
      return {
        hit: { host: imaps[0].target, port: imaps[0].port, tlsMode: 'tls', source: 'srv' },
        mxHosts,
      };
    }
  }

  if (imapRes.status === 'fulfilled') {
    const imap = parseSrvAnswers(imapRes.value);
    if (imap.length > 0 && isValidHost(imap[0].target)) {
      return {
        hit: { host: imap[0].target, port: imap[0].port, tlsMode: 'starttls', source: 'srv' },
        mxHosts,
      };
    }
  }

  return { mxHosts };
}

/**
 * Runs Level 4b (Thunderbird Autoconfig & Mozilla ISPDB) in parallel (3 outbound connections)
 * and picks the highest-priority valid configuration.
 */
async function discoverByAutoconfigParallel(
  email: string,
  domain: string,
  fetchFn: typeof fetch,
): Promise<ImapServerConfig | undefined> {
  const urls = [
    `https://autoconfig.${domain}/mail/config-v1.1.xml?emailaddress=${encodeURIComponent(email)}`,
    `https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml`,
    `https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(domain)}`,
  ];

  const results = await Promise.allSettled(
    urls.map(async (url) => {
      const response = await fetchFn(url, {
        method: 'GET',
        headers: { Accept: 'application/xml, text/xml, */*' },
        signal: AbortSignal.timeout(AUTOCONFIG_TIMEOUT_MS),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return undefined;
      }
      const xml = await response.text();
      return parseAutoconfigXml(xml, domain);
    }),
  );

  for (const item of results) {
    if (item.status === 'fulfilled' && item.value) {
      return item.value;
    }
  }
  return undefined;
}

/**
 * Probes common IMAP endpoints in small concurrent batches (<=4 per batch, well under Cloudflare's 6-connection cap),
 * following CNAME targets (e.g. mail.custom.cz -> jaguar.blueboard.cz) and MX provider base domains before STARTTLS 143.
 */
async function discoverByProbeParallel(
  domain: string,
  mxHosts: string[],
  fetchFn: typeof fetch,
  probeFn: (config: ImapServerConfig, timeoutMs: number) => Promise<boolean>,
): Promise<ImapServerConfig | undefined> {
  const [imapARes, mailARes] = await Promise.allSettled([
    queryDohJson(`imap.${domain}`, 'A', fetchFn),
    queryDohJson(`mail.${domain}`, 'A', fetchFn),
  ]);

  const candidates: ImapServerConfig[] = [];
  const seenKeys = new Set<string>();
  const addCandidate = (cfg: ImapServerConfig) => {
    if (!isValidHost(cfg.host)) return;
    const key = `${cfg.host}:${cfg.port}:${cfg.tlsMode}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      candidates.push(cfg);
    }
  };

  addCandidate({ host: `imap.${domain}`, port: 993, tlsMode: 'tls' });
  addCandidate({ host: `mail.${domain}`, port: 993, tlsMode: 'tls' });

  // CNAME targets (shared hosting providers often host SSL cert on the CNAME target, not the customer domain)
  if (imapARes.status === 'fulfilled') {
    const cname = parseCnameTarget(imapARes.value);
    if (cname) addCandidate({ host: cname, port: 993, tlsMode: 'tls' });
  }
  if (mailARes.status === 'fulfilled') {
    const cname = parseCnameTarget(mailARes.value);
    if (cname) addCandidate({ host: cname, port: 993, tlsMode: 'tls' });
  }

  // Provider base domain inferred from MX record (e.g. mx.blueboard.cz -> mail.blueboard.cz / imap.blueboard.cz)
  const firstMx = mxHosts[0];
  if (firstMx && isValidHost(firstMx)) {
    const mxBase = extractBaseDomain(firstMx);
    if (mxBase && mxBase !== domain) {
      addCandidate({ host: `imap.${mxBase}`, port: 993, tlsMode: 'tls' });
      addCandidate({ host: `mail.${mxBase}`, port: 993, tlsMode: 'tls' });
    }
    addCandidate({ host: firstMx, port: 993, tlsMode: 'tls' });
  }

  addCandidate({ host: `imap.${domain}`, port: 143, tlsMode: 'starttls' });
  addCandidate({ host: `mail.${domain}`, port: 143, tlsMode: 'starttls' });

  const BATCH_SIZE = 4;
  for (let start = 0; start < candidates.length; start += BATCH_SIZE) {
    const batch = candidates.slice(start, start + BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map((candidate) => probeFn(candidate, PROBE_TIMEOUT_MS)),
    );
    for (let i = 0; i < batch.length; i++) {
      const res = results[i];
      if (res.status === 'fulfilled' && res.value) {
        return batch[i];
      }
    }
  }

  return undefined;
}

export async function discoverImapServer(
  email: string,
  options: DiscoverOptions = {},
): Promise<DiscoverResponseData> {
  const trimmedEmail = email.trim();
  if (!isValidEmail(trimmedEmail)) {
    throw new ImapAppError('INVALID_PARAMS', '邮箱格式不正确');
  }

  // Level 1: Explicit override
  if (options.explicitHost && options.explicitHost.trim()) {
    const host = options.explicitHost.trim();
    if (!isValidHost(host)) {
      throw new ImapAppError('INVALID_PARAMS', 'IMAP 主机格式不正确');
    }
    const tlsMode: TlsMode = options.explicitTlsMode ?? (options.explicitPort === 143 ? 'starttls' : 'tls');
    const port = options.explicitPort ?? (tlsMode === 'starttls' ? 143 : 993);
    return { host, port, tlsMode, source: 'manual' };
  }

  const domain = extractEmailDomain(trimmedEmail);
  if (!isValidHost(domain)) {
    throw new ImapAppError('INVALID_PARAMS', '邮箱域名格式不正确');
  }

  if (!options.skipCache) {
    const cached = getCachedDomain(domain);
    if (cached) return cached;
  }

  // Level 2: Built-in provider presets (zero network latency)
  const preset = matchDomainPreset(domain);
  if (preset) {
    const result: DiscoverResponseData = {
      host: preset.host,
      port: preset.port,
      tlsMode: preset.tlsMode,
      source: 'preset',
    };
    if (!options.skipCache) setCachedDomain(domain, result);
    return result;
  }

  const fetchFn = options.fetchFn ?? fetch;

  // Level 3 + 4a: Parallel MX & RFC 6186 SRV lookups
  const { hit: mxOrSrvHit, mxHosts } = await discoverByMxAndSrvParallel(domain, fetchFn);
  if (mxOrSrvHit) {
    if (!options.skipCache) setCachedDomain(domain, mxOrSrvHit);
    return mxOrSrvHit;
  }

  // Level 4b: Parallel Thunderbird Autoconfig & Mozilla ISPDB lookups
  const autoconfigHit = await discoverByAutoconfigParallel(trimmedEmail, domain, fetchFn);
  if (autoconfigHit) {
    const result: DiscoverResponseData = { ...autoconfigHit, source: 'autoconfig' };
    if (!options.skipCache) setCachedDomain(domain, result);
    return result;
  }

  // Level 5: Parallel subdomain/CNAME/MX TCP probe fallback
  if (options.probeImapFn) {
    const probeHit = await discoverByProbeParallel(domain, mxHosts, fetchFn, options.probeImapFn);
    if (probeHit) {
      const result: DiscoverResponseData = { ...probeHit, source: 'probe' };
      if (!options.skipCache) setCachedDomain(domain, result);
      return result;
    }
  }

  throw new ImapAppError(
    'DISCOVER_FAILED',
    `无法自动识别域名 ${domain} 的 IMAP 服务器，请点击「配置」手动填写主机与端口`,
  );
}
