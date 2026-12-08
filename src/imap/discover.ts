import type { DiscoverResponseData, ImapServerConfig, TlsMode } from '../types';
import { ImapAppError, extractEmailDomain, isValidEmail, isValidHost } from './errors';
import {
  getNoDirectImapNotice,
  matchDomainPreset,
  matchMxHost,
  matchSpfInclude,
  matchTxtVerificationRules,
} from './presets';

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

export interface SpfParsedData {
  includes: string[];
  referencedDomains: string[];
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
const AUTOCONFIG_TIMEOUT_MS = 1500;
const PROBE_TIMEOUT_MS = 2000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const FAILURE_TTL_MS = 90 * 1000;
const MAX_CACHE_ENTRIES = 500;
const PROBE_BATCH_SIZE = 6;
const MAX_PROBE_CANDIDATES = 8;

const SECOND_LEVEL_CCTLDS = new Set([
  'co.uk', 'org.uk', 'ac.uk',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp',
  'com.cn', 'net.cn', 'org.cn', 'edu.cn', 'gov.cn',
  'com.hk', 'com.tw', 'edu.tw',
  'com.au', 'net.au', 'org.au',
  'com.br', 'org.br', 'com.mx', 'com.ar',
  'co.nz', 'co.za', 'co.kr', 'co.in', 'co.id', 'co.il', 'co.th',
  'com.sg', 'com.my', 'com.tr', 'com.pl', 'net.pl',
  'msk.ru', 'spb.ru', 'org.ru', 'net.ru',
]);

// Outbound-only transactional/marketing ESPs in SPF records that never host user IMAP mailboxes
const BULK_SPF_IGNORE_SUFFIXES = [
  'sendgrid.net',
  'mailgun.org',
  'amazonses.com',
  'mailchimp.com',
  'mandrillapp.com',
  'mcsv.net',
  'rsgsv.net',
  'postmarkapp.com',
  'sparkpostmail.com',
  'sendinblue.com',
  'brevo.com',
  'hubspotemail.net',
  'constantcontact.com',
  'klaviyo.com',
  'intercom.io',
  'zendesk.com',
  'freshdesk.com',
  'salesforce.com',
  'exacttarget.com',
];

interface CacheEntry {
  value: DiscoverResponseData;
  expiresAt: number;
}

const domainDiscoverCache = new Map<string, CacheEntry>();
/** Short-lived negative cache so a broken domain does not re-run the full 5-level discovery. */
const domainFailureCache = new Map<string, number>();

export function clearDiscoverCache(): void {
  domainDiscoverCache.clear();
  domainFailureCache.clear();
}

function getCachedFailure(domain: string): boolean {
  const expiresAt = domainFailureCache.get(domain);
  if (expiresAt === undefined) return false;
  if (Date.now() > expiresAt) {
    domainFailureCache.delete(domain);
    return false;
  }
  return true;
}

function setCachedFailure(domain: string): void {
  if (domainFailureCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = domainFailureCache.keys().next().value;
    if (oldestKey !== undefined) domainFailureCache.delete(oldestKey);
  }
  domainFailureCache.set(domain, Date.now() + FAILURE_TTL_MS);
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

async function queryDohJsonRaw(
  name: string,
  type: 'MX' | 'SRV' | 'A' | 'TXT',
  fetchFn: typeof fetch,
  parentSignal?: AbortSignal,
): Promise<{ status: number | null; answers: DnsJsonAnswer[] }> {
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
    return { status: null, answers: [] };
  }

  const data = (await response.json()) as DnsJsonResponse;
  const status = typeof data.Status === 'number' ? data.Status : null;
  if (status !== 0 || !Array.isArray(data.Answer)) {
    return { status, answers: [] };
  }
  return { status, answers: data.Answer };
}

async function queryDohJson(
  name: string,
  type: 'MX' | 'SRV' | 'A' | 'TXT',
  fetchFn: typeof fetch,
  parentSignal?: AbortSignal,
): Promise<DnsJsonAnswer[]> {
  const { answers } = await queryDohJsonRaw(name, type, fetchFn, parentSignal);
  return answers;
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

export function extractBaseDomain(host: string): string {
  const parts = host.toLowerCase().split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const lastTwo = parts.slice(-2).join('.');
  if (SECOND_LEVEL_CCTLDS.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

function stripFirstSubdomain(host: string): string | undefined {
  const parts = host.toLowerCase().split('.').filter(Boolean);
  if (parts.length <= 2) return undefined;
  const stripped = parts.slice(1).join('.');
  return SECOND_LEVEL_CCTLDS.has(stripped) ? undefined : stripped;
}

function isIgnoredBulkDomain(host: string): boolean {
  const normalized = host.toLowerCase().replace(/\.$/, '');
  return BULK_SPF_IGNORE_SUFFIXES.some(
    (suffix) => normalized === suffix || normalized.endsWith(`.${suffix}`),
  );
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

export function parseTxtAnswers(answers: DnsJsonAnswer[]): string[] {
  const texts: string[] = [];
  for (const ans of answers) {
    if (ans.type !== 16 || typeof ans.data !== 'string') continue;
    // DoH TXT answers wrap chunks in double quotes ("part1" "part2")
    const cleaned = ans.data
      .trim()
      .replace(/"\s+"/g, '')
      .replace(/^"|"$/g, '')
      .trim();
    if (cleaned) texts.push(cleaned);
  }
  return texts;
}

export function parseSpfRecords(txtRecords: string[], selfDomain: string): SpfParsedData {
  const includes: string[] = [];
  const referencedDomains: string[] = [];
  const seenIncludes = new Set<string>();
  const seenRefs = new Set<string>();

  const addRef = (rawHost: string) => {
    const clean = rawHost.split('/')[0].replace(/\.$/, '').trim().toLowerCase();
    if (!clean || !clean.includes('.') || clean.includes('%') || !isValidHost(clean)) return;
    if (isIgnoredBulkDomain(clean)) return;

    const base = extractBaseDomain(clean);
    if (base && base !== selfDomain && !isIgnoredBulkDomain(base) && !seenRefs.has(base)) {
      seenRefs.add(base);
      referencedDomains.push(base);
    }
    if (clean !== selfDomain && clean !== base && !seenRefs.has(clean)) {
      seenRefs.add(clean);
      referencedDomains.push(clean);
    }
  };

  for (const txt of txtRecords) {
    if (!/^v=spf1\b/i.test(txt)) continue;
    const tokens = txt.split(/\s+/);
    for (const rawToken of tokens) {
      const token = rawToken.replace(/^[+\-~?]/, '');
      const lower = token.toLowerCase();

      if (lower.startsWith('include:')) {
        const target = lower.slice('include:'.length).replace(/\.$/, '');
        if (target && !seenIncludes.has(target) && !isIgnoredBulkDomain(target)) {
          seenIncludes.add(target);
          includes.push(target);
        }
      } else if (lower.startsWith('redirect=')) {
        addRef(lower.slice('redirect='.length));
      } else if (lower.startsWith('a:')) {
        addRef(lower.slice('a:'.length));
      } else if (lower.startsWith('mx:')) {
        addRef(lower.slice('mx:'.length));
      }
    }
  }

  return { includes, referencedDomains };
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
  let fallbackStartTls: ImapServerConfig | undefined;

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

    const candidate: ImapServerConfig = { host: hostname, port, tlsMode };
    if (tlsMode === 'tls') return candidate;
    if (!fallbackStartTls) fallbackStartTls = candidate;
  }

  return fallbackStartTls;
}

export function parseAutodiscoverXml(xml: string): ImapServerConfig | undefined {
  const protoRe = /<Protocol\b[^>]*>([\s\S]*?)<\/Protocol>/gi;
  let match: RegExpExecArray | null;
  let fallbackStartTls: ImapServerConfig | undefined;

  while ((match = protoRe.exec(xml)) !== null) {
    const body = match[1];
    const type = extractXmlTag(body, 'Type')?.toUpperCase();
    if (type !== 'IMAP') continue;

    const server = extractXmlTag(body, 'Server')?.trim().toLowerCase();
    if (!server || !isValidHost(server)) continue;

    const portRaw = extractXmlTag(body, 'Port');
    const sslRaw = extractXmlTag(body, 'SSL')?.toUpperCase();
    const encRaw = extractXmlTag(body, 'Encryption')?.toUpperCase();

    const parsedPort = portRaw ? Number(portRaw) : undefined;
    let tlsMode: TlsMode = 'tls';
    if (encRaw === 'TLS' && parsedPort === 143) {
      tlsMode = 'starttls';
    } else if (sslRaw === 'OFF' || encRaw === 'NONE') {
      if (parsedPort === 143) {
        tlsMode = 'starttls';
      } else {
        continue;
      }
    } else if (parsedPort === 143 && !sslRaw && !encRaw) {
      tlsMode = 'starttls';
    }

    const port =
      parsedPort && Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 && parsedPort !== 25
        ? parsedPort
        : tlsMode === 'starttls'
          ? 143
          : 993;

    const candidate: ImapServerConfig = { host: server, port, tlsMode };
    if (tlsMode === 'tls') return candidate;
    if (!fallbackStartTls) fallbackStartTls = candidate;
  }

  return fallbackStartTls;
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

async function fetchAutoconfigXmlUrl(
  url: string,
  domain: string,
  fetchFn: typeof fetch,
): Promise<ImapServerConfig | undefined> {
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
}

async function fetchAutodiscoverXmlUrl(
  url: string,
  email: string,
  fetchFn: typeof fetch,
): Promise<ImapServerConfig | undefined> {
  const payload =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<Autodiscover xmlns="http://schemas.microsoft.com/exchange/autodiscover/outlook/requestschema/2006">` +
    `<Request><EMailAddress>${email}</EMailAddress>` +
    `<AcceptableResponseSchema>http://schemas.microsoft.com/exchange/autodiscover/outlook/responseschema/2006a</AcceptableResponseSchema>` +
    `</Request></Autodiscover>`;

  const response = await fetchFn(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
      Accept: 'application/xml, text/xml, */*',
    },
    body: payload,
    signal: AbortSignal.timeout(AUTOCONFIG_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return undefined;
  }
  const xml = await response.text();
  return parseAutodiscoverXml(xml);
}

/**
 * Runs Level 4b (Thunderbird Autoconfig, Mozilla ISPDB, Microsoft Autodiscover & DNS TXT)
 * cleanly under Cloudflare's 6-connection limit.
 */
async function discoverByAutoconfigAndTxtParallel(
  email: string,
  domain: string,
  fetchFn: typeof fetch,
): Promise<{
  autoconfigHit?: ImapServerConfig;
  txtRecords: string[];
}> {
  const [r0, r1, r2, r3, txtRes] = await Promise.allSettled([
    fetchAutoconfigXmlUrl(
      `https://autoconfig.${domain}/mail/config-v1.1.xml?emailaddress=${encodeURIComponent(email)}`,
      domain,
      fetchFn,
    ),
    fetchAutoconfigXmlUrl(
      `https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml`,
      domain,
      fetchFn,
    ),
    fetchAutoconfigXmlUrl(
      `https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(domain)}`,
      domain,
      fetchFn,
    ),
    fetchAutodiscoverXmlUrl(
      `https://autodiscover.${domain}/autodiscover/autodiscover.xml`,
      email,
      fetchFn,
    ),
    queryDohJson(domain, 'TXT', fetchFn),
  ]);

  const txtRecords = txtRes.status === 'fulfilled' ? parseTxtAnswers(txtRes.value) : [];

  for (const item of [r0, r1, r2, r3]) {
    if (item.status === 'fulfilled' && item.value) {
      return { autoconfigHit: item.value, txtRecords };
    }
  }

  // Secondary Autoconfig fallback: plain HTTP autoconfig + domain root Autodiscover + SRV Autodiscover
  const [b0, b1, autoSrv] = await Promise.allSettled([
    fetchAutoconfigXmlUrl(
      `http://autoconfig.${domain}/mail/config-v1.1.xml?emailaddress=${encodeURIComponent(email)}`,
      domain,
      fetchFn,
    ),
    fetchAutodiscoverXmlUrl(
      `https://${domain}/autodiscover/autodiscover.xml`,
      email,
      fetchFn,
    ),
    queryDohJson(`_autodiscover._tcp.${domain}`, 'SRV', fetchFn),
  ]);

  for (const item of [b0, b1]) {
    if (item.status === 'fulfilled' && item.value) {
      return { autoconfigHit: item.value, txtRecords };
    }
  }

  if (autoSrv.status === 'fulfilled') {
    const srvList = parseSrvAnswers(autoSrv.value);
    if (srvList.length > 0 && srvList[0].target !== domain && isValidHost(srvList[0].target)) {
      const portSuffix = srvList[0].port !== 443 ? `:${srvList[0].port}` : '';
      try {
        const hit = await fetchAutodiscoverXmlUrl(
          `https://${srvList[0].target}${portSuffix}/autodiscover/autodiscover.xml`,
          email,
          fetchFn,
        );
        if (hit) return { autoconfigHit: hit, txtRecords };
      } catch {
        // Ignore secondary autoconfig failure
      }
    }
  }

  return { txtRecords };
}

/**
 * Checks SPF-referenced domains (redirect= / a: / mx:) via MX provider rules and RFC 6186 SRV records.
 * Handles domains like e1.ru whose DNS TXT publishes "v=spf1 a:smtpout.ngs.ru -all" -> _imaps._tcp.ngs.ru -> imap.yandex.ru.
 */
async function discoverBySpfReferencedDomains(
  referencedDomains: string[],
  fetchFn: typeof fetch,
): Promise<DiscoverResponseData | undefined> {
  const targets = referencedDomains.slice(0, 2);
  for (const refDomain of targets) {
    const { hit } = await discoverByMxAndSrvParallel(refDomain, fetchFn);
    if (hit) {
      return {
        host: hit.host,
        port: hit.port,
        tlsMode: hit.tlsMode,
        source: hit.source === 'mx' ? 'mx' : 'srv',
      };
    }
  }
  return undefined;
}

type HostDnsState = 'ok' | 'nxdomain' | 'unknown';

interface ResolvedHostDns {
  state: HostDnsState;
  cname?: string;
  ips: string[];
}

/**
 * Shared-hosting front-ends that only publish a certificate for the provider's own wildcard
 * domain. Every customer hostname (mail.<customer-domain>) resolves to the same server but
 * fails TLS hostname verification, which Cloudflare Workers cannot skip.
 *
 * These aliases are only used when DNS proves they point at the exact same server as the
 * customer's own mail host, so a customer on a different backend shard is never misrouted.
 */
const CERT_ALIAS_HOSTS = ['mail.cyberhome.ne.jp'];

const CERT_ALIAS_TTL_MS = 10 * 60 * 1000;
const certAliasDnsCache = new Map<string, { value: ResolvedHostDns; expiresAt: number }>();

export function clearCertAliasCache(): void {
  certAliasDnsCache.clear();
}

async function resolveHostDnsState(host: string, fetchFn: typeof fetch): Promise<ResolvedHostDns> {
  try {
    const { status, answers } = await queryDohJsonRaw(host, 'A', fetchFn);
    if (status === 0 && answers.length > 0) {
      const ips = answers
        .filter((ans) => ans.type === 1 && typeof ans.data === 'string')
        .map((ans) => (ans.data as string).trim());
      return { state: 'ok', cname: parseCnameTarget(answers), ips };
    }
    if (status === 3 || status === 0) {
      return { state: 'nxdomain', ips: [] };
    }
    return { state: 'unknown', ips: [] };
  } catch {
    return { state: 'unknown', ips: [] };
  }
}

async function resolveCertAliasDns(alias: string, fetchFn: typeof fetch): Promise<ResolvedHostDns> {
  const cached = certAliasDnsCache.get(alias);
  if (cached && Date.now() <= cached.expiresAt) {
    return cached.value;
  }
  const value = await resolveHostDnsState(alias, fetchFn);
  certAliasDnsCache.set(alias, { value, expiresAt: Date.now() + CERT_ALIAS_TTL_MS });
  return value;
}

/**
 * Returns a certificate-valid alias for `host` when one of CERT_ALIAS_HOSTS resolves to the
 * same server (same IPv4 set, or same final CNAME target).
 */
export async function findCertAliasHost(
  host: string,
  dns: ResolvedHostDns,
  fetchFn: typeof fetch,
): Promise<string | undefined> {
  if (dns.state !== 'ok') return undefined;
  for (const alias of CERT_ALIAS_HOSTS) {
    if (alias === host.toLowerCase()) continue;
    const aliasDns = await resolveCertAliasDns(alias, fetchFn);
    if (aliasDns.state !== 'ok') continue;
    if (dns.ips.length > 0 && aliasDns.ips.length > 0) {
      if (dns.ips.some((ip) => aliasDns.ips.includes(ip))) return alias;
      continue;
    }
    if (dns.cname && aliasDns.cname && dns.cname === aliasDns.cname) return alias;
  }
  return undefined;
}

/**
 * Probes IMAP endpoints in small concurrent batches (<=4 per batch), prioritizing DNS-verified
 * hosts & CNAME targets before MX-derived hosts and STARTTLS 143 fallbacks.
 */
async function discoverByProbeParallel(
  domain: string,
  mxHosts: string[],
  fetchFn: typeof fetch,
  probeFn: (config: ImapServerConfig, timeoutMs: number) => Promise<boolean>,
): Promise<ImapServerConfig | undefined> {
  const hostnames = [`imap.${domain}`, `mail.${domain}`, `webmail.${domain}`, domain];
  const dnsResults = await Promise.all(hostnames.map((h) => resolveHostDnsState(h, fetchFn)));
  const dnsMap = new Map<string, ResolvedHostDns>();
  hostnames.forEach((h, i) => dnsMap.set(h, dnsResults[i]));

  const prioritized: ImapServerConfig[] = [];
  const deferred: ImapServerConfig[] = [];
  const seenKeys = new Set<string>();

  const addCandidate = (cfg: ImapServerConfig, toPriority: boolean) => {
    if (!isValidHost(cfg.host)) return;
    const key = `${cfg.host}:${cfg.port}:${cfg.tlsMode}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    if (toPriority) {
      prioritized.push(cfg);
    } else {
      deferred.push(cfg);
    }
  };

  // 0. TLS certificate aliases: shared clusters often sign only their own wildcard domain,
  //    so the customer hostname (mail.<domain>) can never pass hostname verification inside
  //    Workers. Accepted only when DNS proves the alias serves the exact same server.
  const aliasHosts = await Promise.all(
    [`mail.${domain}`, `imap.${domain}`].map(async (h) => {
      const info = dnsMap.get(h);
      if (!info) return undefined;
      return await findCertAliasHost(h, info, fetchFn);
    }),
  );
  for (const aliasHost of aliasHosts) {
    if (aliasHost) {
      addCandidate({ host: aliasHost, port: 993, tlsMode: 'tls' }, true);
    }
  }

  // 1. CNAME targets first (shared hosting providers often serve valid TLS certs on CNAME target)
  for (const h of hostnames) {
    const info = dnsMap.get(h);
    if (info?.cname) {
      addCandidate({ host: info.cname, port: 993, tlsMode: 'tls' }, true);
    }
  }

  // 2. DNS-verified hostnames on 993 (skip hosts explicitly confirmed NXDOMAIN by DoH)
  for (const h of [`imap.${domain}`, `mail.${domain}`]) {
    const state = dnsMap.get(h)?.state ?? 'unknown';
    if (state === 'ok') {
      addCandidate({ host: h, port: 993, tlsMode: 'tls' }, true);
    } else if (state === 'unknown') {
      addCandidate({ host: h, port: 993, tlsMode: 'tls' }, false);
    }
  }

  // 3. MX hosts & derived provider bases (top 2 MX records)
  for (const mxHost of mxHosts.slice(0, 2)) {
    if (!isValidHost(mxHost)) continue;
    const mxBase = extractBaseDomain(mxHost);
    if (mxBase && mxBase !== domain) {
      addCandidate({ host: `imap.${mxBase}`, port: 993, tlsMode: 'tls' }, true);
      addCandidate({ host: `mail.${mxBase}`, port: 993, tlsMode: 'tls' }, true);
    }
    const stripped = stripFirstSubdomain(mxHost);
    if (stripped && stripped !== domain && stripped !== mxBase) {
      addCandidate({ host: `imap.${stripped}`, port: 993, tlsMode: 'tls' }, true);
      addCandidate({ host: `mail.${stripped}`, port: 993, tlsMode: 'tls' }, true);
    }
    addCandidate({ host: mxHost, port: 993, tlsMode: 'tls' }, true);
  }

  // 4. Webmail & bare apex domain (Mailcow / iRedMail / Poste / VPS)
  for (const h of [`webmail.${domain}`, domain]) {
    if (dnsMap.get(h)?.state === 'ok') {
      addCandidate({ host: h, port: 993, tlsMode: 'tls' }, true);
    }
  }

  // 5. STARTTLS 143 fallbacks (DNS-verified hosts, CNAMEs, top MX)
  for (const h of hostnames) {
    const info = dnsMap.get(h);
    if (info?.cname) {
      addCandidate({ host: info.cname, port: 143, tlsMode: 'starttls' }, false);
    }
  }
  for (const h of [`imap.${domain}`, `mail.${domain}`]) {
    const state = dnsMap.get(h)?.state ?? 'unknown';
    if (state !== 'nxdomain') {
      addCandidate({ host: h, port: 143, tlsMode: 'starttls' }, false);
    }
  }
  if (mxHosts[0] && isValidHost(mxHosts[0])) {
    addCandidate({ host: mxHosts[0], port: 143, tlsMode: 'starttls' }, false);
  }

  const candidates = [...prioritized, ...deferred].slice(0, MAX_PROBE_CANDIDATES);
  for (let start = 0; start < candidates.length; start += PROBE_BATCH_SIZE) {
    const batch = candidates.slice(start, start + PROBE_BATCH_SIZE);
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

async function discoverSingleDomain(
  email: string,
  domain: string,
  fetchFn: typeof fetch,
  probeImapFn?: (config: ImapServerConfig, timeoutMs: number) => Promise<boolean>,
): Promise<DiscoverResponseData | undefined> {
  // Level 2: Built-in provider presets (zero network latency)
  const preset = matchDomainPreset(domain);
  if (preset) {
    return {
      host: preset.host,
      port: preset.port,
      tlsMode: preset.tlsMode,
      source: 'preset',
    };
  }

  // Level 3 + 4a: Parallel MX & RFC 6186 SRV lookups (exact 3 DoH calls on fast path)
  const { hit: mxOrSrvHit, mxHosts } = await discoverByMxAndSrvParallel(domain, fetchFn);
  if (mxOrSrvHit) {
    return mxOrSrvHit;
  }

  // Level 4b (autoconfig/ISPDB/autodiscover + TXT) and Level 5 (endpoint probe) run
  // concurrently: autoconfig is authoritative but slow, and a verified mail host usually
  // answers first on shared hosting.
  const [autoResult, probeHit] = await Promise.all([
    discoverByAutoconfigAndTxtParallel(email, domain, fetchFn),
    probeImapFn
      ? discoverByProbeParallel(domain, mxHosts, fetchFn, probeImapFn)
      : Promise.resolve(undefined),
  ]);

  if (autoResult.autoconfigHit) {
    return { ...autoResult.autoconfigHit, source: 'autoconfig' };
  }

  const spfData = parseSpfRecords(autoResult.txtRecords, domain);

  if (probeHit) {
    return { ...probeHit, source: 'probe' };
  }

  // Level 4c: If MX on the domain itself is absent, inspect SPF-referenced domains (e.g. redirect=/a:/mx:)
  // before spending seconds waiting on closed TCP ports.
  if (mxHosts.length === 0 && spfData.referencedDomains.length > 0) {
    const spfRefHit = await discoverBySpfReferencedDomains(spfData.referencedDomains, fetchFn);
    if (spfRefHit) {
      return spfRefHit;
    }
  }

  // Level 6: SPF fallback (for domains whose MX is behind third-party gateways or missing)
  if (mxHosts.length > 0 && spfData.referencedDomains.length > 0) {
    const spfRefHit = await discoverBySpfReferencedDomains(spfData.referencedDomains, fetchFn);
    if (spfRefHit) {
      return spfRefHit;
    }
  }

  for (const includeHost of spfData.includes) {
    const spfRule = matchSpfInclude(includeHost);
    if (spfRule) {
      return {
        host: spfRule.host,
        port: spfRule.port,
        tlsMode: spfRule.tlsMode,
        source: 'spf',
      };
    }
  }

  // Level 7: TXT domain verification fallback (e.g. yandex-verification / mailru-verification)
  const txtRules = matchTxtVerificationRules(autoResult.txtRecords);
  if (txtRules.length === 1) {
    return {
      host: txtRules[0].host,
      port: txtRules[0].port,
      tlsMode: txtRules[0].tlsMode,
      source: 'spf',
    };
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

  const noDirectNotice = getNoDirectImapNotice(domain);
  if (noDirectNotice) {
    throw new ImapAppError('DISCOVER_FAILED', noDirectNotice);
  }

  if (!options.skipCache) {
    const cached = getCachedDomain(domain);
    if (cached) return cached;
    if (getCachedFailure(domain)) {
      throw new ImapAppError(
        'DISCOVER_FAILED',
        `无法自动识别域名 ${domain} 的 IMAP 服务器（刚刚失败过，请稍后重试或点击「配置」手动填写主机与端口）`,
      );
    }
  }

  const fetchFn = options.fetchFn ?? fetch;

  const primaryHit = await discoverSingleDomain(trimmedEmail, domain, fetchFn, options.probeImapFn);
  if (primaryHit) {
    if (!options.skipCache) {
      setCachedDomain(domain, primaryHit);
      domainFailureCache.delete(domain);
    }
    return primaryHit;
  }

  // Subdomain parent fallback (e.g. student@dept.university.edu -> university.edu)
  const baseDomain = extractBaseDomain(domain);
  if (baseDomain && baseDomain !== domain) {
    const parentHit = await discoverSingleDomain(trimmedEmail, baseDomain, fetchFn, options.probeImapFn);
    if (parentHit) {
      if (!options.skipCache) {
        setCachedDomain(domain, parentHit);
        domainFailureCache.delete(domain);
      }
      return parentHit;
    }
  }

  if (!options.skipCache) setCachedFailure(domain);

  throw new ImapAppError(
    'DISCOVER_FAILED',
    `无法自动识别域名 ${domain} 的 IMAP 服务器，请点击「配置」手动填写主机与端口`,
  );
}
