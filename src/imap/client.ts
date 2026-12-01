import type {
  DeleteMessagesResponseData,
  DiscoverSource,
  ImapCredentials,
  ImapServerConfig,
  MessageDetailResponseData,
  MessagesResponseData,
  MessageSummary,
  VerifyResponseData,
} from '../types';
import { discoverImapServer, type DiscoverDependencies } from './discover';
import { ImapAppError, isValidEmail, isValidHost, isValidPort } from './errors';
import { parseRawEmailMessage } from './mime';
import {
  compressUidSet,
  extractCapabilitiesFromResponse,
  ImapStreamReader,
  parseFetchDetailResponse,
  parseFetchListResponse,
  type ParsedImapResponse,
  withTimeout,
} from './parser';
import { isNeteaseDomainOrHost } from './presets';
import { cloudflareSocketConnector, type ImapSocket, type SocketConnector } from './socket';

const CONNECT_TIMEOUT_MS = 7000;
const COMMAND_TIMEOUT_MS = 10000;
const LOGOUT_WRITE_TIMEOUT_MS = 500;
const MAX_MESSAGE_BYTES = 5 * 1024 * 1024;
const MAX_DELETE_BATCH = 500;

const textEncoder = new TextEncoder();

export interface ImapClientOptions {
  connector?: SocketConnector;
  discoverDeps?: DiscoverDependencies;
}

type CommandArg =
  | { type: 'raw'; text: string }
  | { type: 'string'; value: string };

function encodeImapStringArg(value: string): { mode: 'quoted'; text: string } | { mode: 'literal'; bytes: Uint8Array } {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code >= 0x7f) {
      return { mode: 'literal', bytes: textEncoder.encode(value) };
    }
  }
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return { mode: 'quoted', text: `"${escaped}"` };
}

export function classifyAuthFailureMessage(taggedLine: string, untagged: ParsedImapResponse[] = []): string {
  const combined = [taggedLine, ...untagged.map((u) => u.textLine)].join(' ').toLowerCase();

  if (
    combined.includes('unsafe login') ||
    combined.includes('kefu@188.com') ||
    combined.includes('mail.163.com/help')
  ) {
    return '被网易风控拦截（Unsafe Login），请确认已开启 IMAP 并使用 16 位授权码';
  }
  if (
    combined.includes('not enabled') ||
    combined.includes('imap is disabled') ||
    combined.includes('service is disabled') ||
    combined.includes('pop/imap') ||
    combined.includes('imap disabled')
  ) {
    return '该邮箱尚未开启 IMAP 服务，请前往网页端邮箱设置中启用 IMAP';
  }
  if (
    combined.includes('application-specific') ||
    combined.includes('app password') ||
    combined.includes('2-step') ||
    combined.includes('two-factor') ||
    combined.includes('webalert') ||
    combined.includes('weblogin')
  ) {
    return '账号已开启两步验证或安全保护，请生成并使用「应用专用密码」';
  }
  if (
    combined.includes('oauth') ||
    combined.includes('xoauth2') ||
    combined.includes('basic authentication')
  ) {
    return '目标邮箱已禁用基础密码登录，要求使用 OAuth2 或应用专用密码';
  }
  if (
    combined.includes('locked') ||
    combined.includes('suspended') ||
    combined.includes('blocked') ||
    combined.includes('too many') ||
    combined.includes('frequency') ||
    combined.includes('sysbusy') ||
    combined.includes('try again later')
  ) {
    return '账号被临时锁定或登录频率受限，请稍后重试或登录网页版解除限制';
  }
  if (
    combined.includes('authenticationfailed') ||
    combined.includes('invalid credentials') ||
    combined.includes('login failed') ||
    combined.includes('password') ||
    combined.includes('wrong') ||
    combined.includes('auth')
  ) {
    return '密码或授权码不正确（QQ/163/Gmail/iCloud 等需使用授权码或应用专用密码）';
  }

  return '邮箱登录验证失败，请检查账号密码/授权码或 IMAP 开启状态';
}

class ImapConnection {
  private socket: ImapSocket;
  private streamReader: ImapStreamReader;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private tagCounter = 0;
  private abortedOnLargeLiteral = false;
  readonly capabilities = new Set<string>();

  constructor(socket: ImapSocket) {
    this.socket = socket;
    this.streamReader = new ImapStreamReader(socket.readable);
    this.writer = socket.writable.getWriter();
  }

  private nextTag(): string {
    this.tagCounter += 1;
    return `A${String(this.tagCounter).padStart(3, '0')}`;
  }

  private recordCapabilities(tokens: ParsedImapResponse['tokens']): void {
    for (const cap of extractCapabilitiesFromResponse(tokens)) {
      this.capabilities.add(cap);
    }
  }

  private async writeBytes(bytes: Uint8Array, timeoutMs: number): Promise<void> {
    await withTimeout(
      this.writer.write(bytes),
      timeoutMs,
      () => new ImapAppError('CONNECT_TIMEOUT', '写入 IMAP 指令超时'),
    );
  }

  async readGreeting(timeoutMs: number): Promise<ParsedImapResponse> {
    const greeting = await this.streamReader.readResponse(timeoutMs);
    this.recordCapabilities(greeting.tokens);

    const status = typeof greeting.tokens[1] === 'string' ? greeting.tokens[1].toUpperCase() : '';
    if (greeting.tokens[0] !== '*' || (status !== 'OK' && status !== 'PREAUTH')) {
      throw new ImapAppError('CONNECT_REFUSED', 'IMAP 服务器未返回有效欢迎语', greeting.textLine);
    }
    return greeting;
  }

  async upgradeStartTls(): Promise<void> {
    this.streamReader.releaseLock();
    try {
      this.writer.releaseLock();
    } catch {
      // Ignore if already released
    }

    let secureSocket: ImapSocket;
    try {
      secureSocket = this.socket.startTls();
    } catch (err) {
      throw new ImapAppError(
        'CONNECT_REFUSED',
        'STARTTLS 升级失败',
        err instanceof Error ? err.message : String(err),
        { cause: err },
      );
    }

    this.socket = secureSocket;
    this.streamReader = new ImapStreamReader(secureSocket.readable);
    this.writer = secureSocket.writable.getWriter();
  }

  async execute(
    commandName: string,
    args: CommandArg[] = [],
    timeoutMs = COMMAND_TIMEOUT_MS,
    maxLiteralBytes?: number,
  ): Promise<{ tag: string; status: 'OK' | 'NO' | 'BAD'; taggedLine: string; untagged: ParsedImapResponse[] }> {
    const tag = this.nextTag();
    const parts: Array<{ kind: 'text'; text: string } | { kind: 'literal'; bytes: Uint8Array }> = [
      { kind: 'text', text: `${tag} ${commandName}` },
    ];

    for (const arg of args) {
      if (arg.type === 'raw') {
        parts.push({ kind: 'text', text: ` ${arg.text}` });
      } else {
        const encoded = encodeImapStringArg(arg.value);
        if (encoded.mode === 'quoted') {
          parts.push({ kind: 'text', text: ` ${encoded.text}` });
        } else {
          parts.push({ kind: 'text', text: ` {${encoded.bytes.byteLength}}` });
          parts.push({ kind: 'literal', bytes: encoded.bytes });
        }
      }
    }

    const untagged: ParsedImapResponse[] = [];
    let pendingText = '';

    for (const part of parts) {
      if (part.kind === 'text') {
        pendingText += part.text;
      } else {
        await this.writeBytes(textEncoder.encode(`${pendingText}\r\n`), timeoutMs);
        pendingText = '';

        while (true) {
          const resp = await this.streamReader.readResponse(timeoutMs, maxLiteralBytes);
          if (resp.tokens[0] === '+') {
            break;
          }
          if (resp.tokens[0] === tag) {
            const status = typeof resp.tokens[1] === 'string' ? resp.tokens[1].toUpperCase() : 'BAD';
            return {
              tag,
              status: status === 'OK' || status === 'NO' ? status : 'BAD',
              taggedLine: resp.textLine,
              untagged,
            };
          }
          this.recordCapabilities(resp.tokens);
          untagged.push(resp);
        }

        await this.writeBytes(part.bytes, timeoutMs);
      }
    }

    await this.writeBytes(textEncoder.encode(`${pendingText}\r\n`), timeoutMs);

    try {
      while (true) {
        const resp = await this.streamReader.readResponse(timeoutMs, maxLiteralBytes);
        this.recordCapabilities(resp.tokens);

        if (resp.tokens[0] === tag) {
          const status = typeof resp.tokens[1] === 'string' ? resp.tokens[1].toUpperCase() : 'BAD';
          return {
            tag,
            status: status === 'OK' || status === 'NO' ? status : 'BAD',
            taggedLine: resp.textLine,
            untagged,
          };
        }

        untagged.push(resp);
      }
    } catch (err) {
      if (err instanceof ImapAppError && err.code === 'MESSAGE_TOO_LARGE') {
        this.abortedOnLargeLiteral = true;
      }
      throw err;
    }
  }

  async sendLogoutFast(): Promise<void> {
    if (this.abortedOnLargeLiteral) return;
    const tag = this.nextTag();
    try {
      await this.writeBytes(textEncoder.encode(`${tag} LOGOUT\r\n`), LOGOUT_WRITE_TIMEOUT_MS);
    } catch {
      // Best-effort LOGOUT write
    }
  }

  async close(): Promise<void> {
    await this.streamReader.cancelAndClose();
    try {
      this.writer.releaseLock();
    } catch {
      // Ignore release errors
    }
    try {
      await this.socket.close();
    } catch {
      // Ignore close errors
    }
  }
}

export async function probeImapGreeting(
  config: ImapServerConfig,
  timeoutMs = 2000,
  connector: SocketConnector = cloudflareSocketConnector,
): Promise<boolean> {
  if (!isValidHost(config.host) || !isValidPort(config.port)) {
    return false;
  }

  let socket: ImapSocket | undefined;
  let reader: ImapStreamReader | undefined;
  try {
    socket = connector.connect(
      { hostname: config.host, port: config.port },
      {
        secureTransport: config.tlsMode === 'tls' ? 'on' : 'starttls',
        allowHalfOpen: false,
      },
    );

    await withTimeout(
      socket.opened,
      timeoutMs,
      () => new ImapAppError('CONNECT_TIMEOUT', '探测 IMAP 超时'),
    );

    reader = new ImapStreamReader(socket.readable);
    const greeting = await reader.readResponse(timeoutMs);
    const status = typeof greeting.tokens[1] === 'string' ? greeting.tokens[1].toUpperCase() : '';
    if (greeting.tokens[0] !== '*' || (status !== 'OK' && status !== 'PREAUTH')) {
      return false;
    }

    if (config.tlsMode === 'starttls') {
      // Verify actual STARTTLS certificate & TLS handshake before accepting port 143 as valid
      const writer = socket.writable.getWriter();
      try {
        await withTimeout(
          writer.write(textEncoder.encode('P001 STARTTLS\r\n')),
          timeoutMs,
          () => new ImapAppError('CONNECT_TIMEOUT', '探测 STARTTLS 超时'),
        );
      } finally {
        try {
          writer.releaseLock();
        } catch {
          // Ignore
        }
      }

      const startTlsResp = await reader.readResponse(timeoutMs);
      if (
        startTlsResp.tokens[0] !== 'P001' ||
        String(startTlsResp.tokens[1]).toUpperCase() !== 'OK'
      ) {
        return false;
      }

      reader.releaseLock();
      const secureSocket = socket.startTls();
      socket = secureSocket;
      reader = new ImapStreamReader(secureSocket.readable);

      const secureWriter = secureSocket.writable.getWriter();
      try {
        await withTimeout(
          secureWriter.write(textEncoder.encode('P002 NOOP\r\n')),
          timeoutMs,
          () => new ImapAppError('CONNECT_TIMEOUT', '探测 STARTTLS 握手超时'),
        );
      } finally {
        try {
          secureWriter.releaseLock();
        } catch {
          // Ignore
        }
      }

      const noopResp = await reader.readResponse(timeoutMs);
      return noopResp.tokens[0] === 'P002' && String(noopResp.tokens[1]).toUpperCase() === 'OK';
    }

    return true;
  } catch {
    return false;
  } finally {
    if (reader) {
      await reader.cancelAndClose();
    }
    if (socket) {
      try {
        await socket.close();
      } catch {
        // Ignore
      }
    }
  }
}

async function resolveTargetConfig(
  creds: ImapCredentials,
  options: ImapClientOptions,
): Promise<{ host: string; port: number; tlsMode: 'tls' | 'starttls'; discoverSource: DiscoverSource }> {
  const email = creds.email?.trim() ?? '';
  const password = creds.password ?? '';

  if (!isValidEmail(email) || !password) {
    throw new ImapAppError('INVALID_PARAMS', '邮箱地址与密码不能为空');
  }

  const connector = options.connector ?? cloudflareSocketConnector;
  const probeImapFn =
    options.discoverDeps?.probeImapFn ??
    ((cfg, ms) => probeImapGreeting(cfg, ms, connector));

  if (creds.host && creds.host.trim()) {
    const host = creds.host.trim();
    if (!isValidHost(host)) {
      throw new ImapAppError('INVALID_PARAMS', 'IMAP 主机格式不正确');
    }
    const tlsMode =
      creds.tlsMode === 'starttls'
        ? 'starttls'
        : creds.tlsMode === 'tls'
          ? 'tls'
          : creds.port === 143
            ? 'starttls'
            : 'tls';
    const port = creds.port ?? (tlsMode === 'starttls' ? 143 : 993);
    if (!isValidPort(port)) {
      throw new ImapAppError('INVALID_PARAMS', 'IMAP 端口号无效（有效范围 1~65535，且不支持 25 端口）');
    }
    return { host, port, tlsMode, discoverSource: 'manual' };
  }

  const discovered = await discoverImapServer(email, {
    ...options.discoverDeps,
    probeImapFn,
  });

  if (!isValidPort(discovered.port)) {
    throw new ImapAppError('INVALID_PARAMS', `自动寻址返回的端口无效: ${discovered.port}`);
  }

  return {
    host: discovered.host,
    port: discovered.port,
    tlsMode: discovered.tlsMode,
    discoverSource: discovered.source,
  };
}

function parseExistsCount(untagged: ParsedImapResponse[]): number {
  let exists = 0;
  for (const resp of untagged) {
    if (
      resp.tokens[0] === '*' &&
      typeof resp.tokens[1] === 'string' &&
      typeof resp.tokens[2] === 'string' &&
      resp.tokens[2].toUpperCase() === 'EXISTS'
    ) {
      const n = Number(resp.tokens[1]);
      if (Number.isInteger(n) && n >= 0) {
        exists = n;
      }
    }
  }
  return exists;
}

async function withImapSession<T>(
  creds: ImapCredentials,
  options: ImapClientOptions,
  handler: (ctx: {
    conn: ImapConnection;
    config: { host: string; port: number; tlsMode: 'tls' | 'starttls'; discoverSource: DiscoverSource };
    totalMessages: number;
  }) => Promise<T>,
): Promise<T> {
  const config = await resolveTargetConfig(creds, options);
  const connector = options.connector ?? cloudflareSocketConnector;

  let socket: ImapSocket;
  try {
    socket = connector.connect(
      { hostname: config.host, port: config.port },
      {
        secureTransport: config.tlsMode === 'tls' ? 'on' : 'starttls',
        allowHalfOpen: false,
      },
    );
  } catch (err) {
    throw new ImapAppError(
      'CONNECT_REFUSED',
      `无法建立到 ${config.host}:${config.port} 的连接`,
      err instanceof Error ? err.message : String(err),
      { cause: err },
    );
  }

  const conn = new ImapConnection(socket);

  try {
    try {
      await withTimeout(
        socket.opened,
        CONNECT_TIMEOUT_MS,
        () => new ImapAppError('CONNECT_TIMEOUT', `连接 ${config.host}:${config.port} 超时`),
      );
    } catch (err) {
      if (err instanceof ImapAppError) throw err;
      throw new ImapAppError(
        'CONNECT_REFUSED',
        `连接 ${config.host}:${config.port} 失败或 TLS 握手被拒绝`,
        err instanceof Error ? err.message : String(err),
        { cause: err },
      );
    }

    await conn.readGreeting(CONNECT_TIMEOUT_MS);

    if (config.tlsMode === 'starttls') {
      const startTlsRes = await conn.execute('STARTTLS', [], CONNECT_TIMEOUT_MS);
      if (startTlsRes.status !== 'OK') {
        throw new ImapAppError('CONNECT_REFUSED', '服务器拒绝 STARTTLS 加密升级', startTlsRes.taggedLine);
      }
      await conn.upgradeStartTls();
    }

    const loginRes = await conn.execute('LOGIN', [
      { type: 'string', value: creds.email.trim() },
      { type: 'string', value: creds.password },
    ]);

    if (loginRes.status !== 'OK') {
      const reason = classifyAuthFailureMessage(loginRes.taggedLine, loginRes.untagged);
      throw new ImapAppError('AUTH_FAILED', reason, loginRes.taggedLine);
    }

    if (isNeteaseDomainOrHost(creds.email, config.host)) {
      await conn.execute('ID', [
        { type: 'raw', text: '("name" "CFWebmail" "version" "1.0.0" "vendor" "CFWebmail")' },
      ]);
    }

    const selectRes = await conn.execute('SELECT', [{ type: 'string', value: 'INBOX' }]);
    if (selectRes.status !== 'OK') {
      const lowerSelect = selectRes.taggedLine.toLowerCase();
      if (lowerSelect.includes('unsafe login')) {
        throw new ImapAppError(
          'AUTH_FAILED',
          '被服务器风控拦截（Unsafe Login），请检查授权码及 IMAP 权限',
          selectRes.taggedLine,
        );
      }
      throw new ImapAppError('IMAP_ERROR', '无法打开收件箱 (SELECT INBOX)', selectRes.taggedLine);
    }

    const totalMessages = parseExistsCount(selectRes.untagged);
    return await handler({ conn, config, totalMessages });
  } catch (err) {
    if (err instanceof ImapAppError) throw err;
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new ImapAppError(
      'CONNECT_REFUSED',
      `连接 ${config.host}:${config.port} 中断或 TLS 证书校验失败（如证书域名不匹配，请点击「配置」填写服务商真实主机名）`,
      rawMsg,
      { cause: err },
    );
  } finally {
    await conn.sendLogoutFast();
    await conn.close();
  }
}

export async function verifyImapAccount(
  creds: ImapCredentials,
  options: ImapClientOptions = {},
): Promise<VerifyResponseData> {
  return withImapSession(creds, options, async ({ config, totalMessages }) => ({
    host: config.host,
    port: config.port,
    tlsMode: config.tlsMode,
    discoverSource: config.discoverSource,
    totalMessages,
  }));
}

export async function fetchImapMessages(
  creds: ImapCredentials,
  pageInput = 1,
  pageSizeInput = 20,
  options: ImapClientOptions = {},
): Promise<MessagesResponseData> {
  const page = Number.isInteger(pageInput) && pageInput >= 1 ? pageInput : 1;
  const pageSize =
    Number.isInteger(pageSizeInput) && pageSizeInput >= 1 ? Math.min(pageSizeInput, 50) : 20;

  return withImapSession(creds, options, async ({ conn, config, totalMessages }) => {
    if (totalMessages === 0) {
      return {
        total: 0,
        page,
        pageSize,
        messages: [],
        host: config.host,
        port: config.port,
        tlsMode: config.tlsMode,
        discoverSource: config.discoverSource,
      };
    }

    const end = totalMessages - (page - 1) * pageSize;
    if (end < 1) {
      return {
        total: totalMessages,
        page,
        pageSize,
        messages: [],
        host: config.host,
        port: config.port,
        tlsMode: config.tlsMode,
        discoverSource: config.discoverSource,
      };
    }
    const start = Math.max(1, end - pageSize + 1);

    const fetchRes = await conn.execute('FETCH', [
      { type: 'raw', text: `${start}:${end}` },
      { type: 'raw', text: '(UID FLAGS INTERNALDATE RFC822.SIZE ENVELOPE)' },
    ]);

    if (fetchRes.status !== 'OK') {
      throw new ImapAppError('IMAP_ERROR', '获取邮件列表失败', fetchRes.taggedLine);
    }

    const messages: MessageSummary[] = [];
    for (const resp of fetchRes.untagged) {
      const item = parseFetchListResponse(resp.tokens);
      if (item) {
        messages.push(item);
      }
    }

    messages.sort((a, b) => b.uid - a.uid);

    return {
      total: totalMessages,
      page,
      pageSize,
      messages,
      host: config.host,
      port: config.port,
      tlsMode: config.tlsMode,
      discoverSource: config.discoverSource,
    };
  });
}

export async function fetchImapMessageDetail(
  creds: ImapCredentials,
  uid: number,
  options: ImapClientOptions = {},
): Promise<MessageDetailResponseData> {
  if (!Number.isInteger(uid) || uid <= 0) {
    throw new ImapAppError('INVALID_PARAMS', '非法的邮件 UID');
  }

  return withImapSession(creds, options, async ({ conn }) => {
    // Single-RTT fetch: stream reader immediately rejects literals larger than MAX_MESSAGE_BYTES
    const bodyRes = await conn.execute(
      'UID',
      [{ type: 'raw', text: `FETCH ${uid} (BODY.PEEK[])` }],
      COMMAND_TIMEOUT_MS,
      MAX_MESSAGE_BYTES,
    );

    if (bodyRes.status !== 'OK') {
      throw new ImapAppError('IMAP_ERROR', '拉取邮件正文失败', bodyRes.taggedLine);
    }

    let rawBytes: Uint8Array | undefined;
    for (const resp of bodyRes.untagged) {
      const parsed = parseFetchDetailResponse(resp.tokens);
      if (parsed?.bodyBytes) {
        rawBytes = parsed.bodyBytes;
        break;
      }
    }

    if (!rawBytes) {
      throw new ImapAppError('IMAP_ERROR', `未找到 UID 为 ${uid} 的邮件或邮件内容为空`);
    }

    if (rawBytes.byteLength > MAX_MESSAGE_BYTES) {
      throw new ImapAppError(
        'MESSAGE_TOO_LARGE',
        `邮件正文大小 (${(rawBytes.byteLength / (1024 * 1024)).toFixed(2)} MB) 超过 5 MB 解析上限`,
      );
    }

    return await parseRawEmailMessage(rawBytes, uid);
  });
}

export async function deleteImapMessages(
  creds: ImapCredentials,
  uids: number[],
  options: ImapClientOptions = {},
): Promise<DeleteMessagesResponseData> {
  if (!Array.isArray(uids) || uids.length === 0) {
    throw new ImapAppError('INVALID_PARAMS', '请至少选择一封要删除的邮件');
  }
  if (uids.length > MAX_DELETE_BATCH) {
    throw new ImapAppError('INVALID_PARAMS', `单次最多删除 ${MAX_DELETE_BATCH} 封邮件`);
  }

  const { uidSet, uniqueUids } = compressUidSet(uids);

  return withImapSession(creds, options, async ({ conn }) => {
    const storeRes = await conn.execute('UID', [
      { type: 'raw', text: `STORE ${uidSet} +FLAGS.SILENT (\\Deleted)` },
    ]);

    if (storeRes.status !== 'OK') {
      throw new ImapAppError('IMAP_ERROR', '标记邮件删除状态失败', storeRes.taggedLine);
    }

    if (conn.capabilities.has('UIDPLUS')) {
      const expungeRes = await conn.execute('UID', [
        { type: 'raw', text: `EXPUNGE ${uidSet}` },
      ]);
      if (expungeRes.status !== 'OK') {
        throw new ImapAppError('IMAP_ERROR', '永久删除邮件 (UID EXPUNGE) 失败', expungeRes.taggedLine);
      }
    } else {
      const expungeRes = await conn.execute('EXPUNGE');
      if (expungeRes.status !== 'OK') {
        throw new ImapAppError('IMAP_ERROR', '永久删除邮件 (EXPUNGE) 失败', expungeRes.taggedLine);
      }
    }

    return {
      deletedCount: uniqueUids.length,
      uids: uniqueUids,
    };
  });
}
