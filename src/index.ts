import {
  deleteImapMessages,
  fetchImapAttachment,
  fetchImapMessageDetail,
  fetchImapMessages,
  listImapMailboxes,
  probeImapGreeting,
  verifyImapAccount,
  type ImapClientOptions,
} from './imap/client';
import { discoverImapServer } from './imap/discover';
import { ImapAppError } from './imap/errors';
import { cloudflareSocketConnector } from './imap/socket';
import { translateSegments } from './translate/google';
import type {
  ApiError,
  ApiResponse,
  AttachmentRequest,
  DeleteMessagesRequest,
  DiscoverRequest,
  MailboxesRequest,
  MessageDetailRequest,
  MessagesRequest,
  TlsMode,
  VerifyRequest,
} from './types';

export interface Env {
  ASSETS?: Fetcher;
}

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), geolocation=(), microphone=()',
};

function jsonResponse<T>(status: number, body: ApiResponse<T>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Vary': 'Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site',
      ...SECURITY_HEADERS,
    },
  });
}

function errorResponse(status: number, error: ApiError): Response {
  return jsonResponse(status, { ok: false, error });
}

function mapErrorToHttpStatus(code: ApiError['code']): number {
  switch (code) {
    case 'INVALID_PARAMS':
      return 400;
    case 'AUTH_FAILED':
      return 401;
    case 'MESSAGE_TOO_LARGE':
      return 413;
    case 'DISCOVER_FAILED':
      return 422;
    case 'CONNECT_TIMEOUT':
      return 504;
    case 'CONNECT_REFUSED':
    case 'IMAP_ERROR':
      return 502;
    default:
      return 500;
  }
}

async function parseJsonBody<T extends Record<string, unknown>>(request: Request): Promise<T> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new ImapAppError('INVALID_PARAMS', '请求体必须是合法的 JSON 格式');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ImapAppError('INVALID_PARAMS', '请求体必须是 JSON 对象');
  }
  return parsed as T;
}

function normalizeTlsMode(raw: unknown): TlsMode | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (raw === 'tls' || raw === 'starttls') return raw;
  throw new ImapAppError('INVALID_PARAMS', 'tlsMode 仅支持 "tls" 或 "starttls"');
}

function normalizeOptionalPort(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > 65535 || num === 25) {
    throw new ImapAppError('INVALID_PARAMS', 'port 必须是 1~65535 的有效整数（禁止 25 端口）');
  }
  return num;
}

function normalizeCredentials(body: Record<string, unknown>) {
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const host = typeof body.host === 'string' ? body.host.trim() || undefined : undefined;
  const port = normalizeOptionalPort(body.port);
  const tlsMode = normalizeTlsMode(body.tlsMode);

  if (!email || !password) {
    throw new ImapAppError('INVALID_PARAMS', '缺少必填参数 email 或 password');
  }

  return { email, password, host, port, tlsMode };
}

function normalizeMailbox(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 512) {
    throw new ImapAppError('INVALID_PARAMS', '邮件夹名称过长');
  }
  if (/[\r\n\0]/.test(trimmed)) {
    throw new ImapAppError('INVALID_PARAMS', '邮件夹名称包含非法字符');
  }
  return trimmed;
}

function normalizeSearch(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 200) {
    throw new ImapAppError('INVALID_PARAMS', '搜索关键词过长（最多 200 字符）');
  }
  if (/[\r\n\0]/.test(trimmed)) {
    throw new ImapAppError('INVALID_PARAMS', '搜索关键词包含非法字符');
  }
  return trimmed;
}

export async function handleWorkerRequest(
  request: Request,
  env: Env,
  options: ImapClientOptions = {},
): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;

  if (!pathname.startsWith('/api/')) {
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not Found', { status: 404, headers: SECURITY_HEADERS });
  }

  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (fetchSite === 'cross-site') {
    return errorResponse(403, {
      code: 'INVALID_PARAMS',
      message: '禁止跨站调用内部接口',
    });
  }

  if (request.method !== 'POST') {
    return errorResponse(405, {
      code: 'INVALID_PARAMS',
      message: 'API 接口仅支持 POST 请求',
    });
  }

  try {
    const connector = options.connector ?? cloudflareSocketConnector;

    switch (pathname) {
      case '/api/imap/discover': {
        const body = await parseJsonBody<DiscoverRequest & Record<string, unknown>>(request);
        const email = typeof body.email === 'string' ? body.email.trim() : '';
        if (!email) {
          throw new ImapAppError('INVALID_PARAMS', '缺少必填参数 email');
        }
        const probeImapFn =
          options.discoverDeps?.probeImapFn ??
          ((cfg, ms) => probeImapGreeting(cfg, ms, connector));
        const data = await discoverImapServer(email, {
          ...options.discoverDeps,
          probeImapFn,
        });
        return jsonResponse(200, { ok: true, data });
      }

      case '/api/imap/verify': {
        const body = await parseJsonBody<VerifyRequest & Record<string, unknown>>(request);
        const creds = normalizeCredentials(body);
        const data = await verifyImapAccount(creds, options);
        return jsonResponse(200, { ok: true, data });
      }

      case '/api/imap/messages': {
        const body = await parseJsonBody<MessagesRequest & Record<string, unknown>>(request);
        const creds = normalizeCredentials(body);
        const page = body.page === undefined ? 1 : Number(body.page);
        const pageSize = body.pageSize === undefined ? 20 : Number(body.pageSize);
        if (!Number.isInteger(page) || page < 1) {
          throw new ImapAppError('INVALID_PARAMS', 'page 必须是大于等于 1 的整数');
        }
        if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 50) {
          throw new ImapAppError('INVALID_PARAMS', 'pageSize 必须是 1~50 的整数');
        }
        const data = await fetchImapMessages(
          { ...creds, mailbox: normalizeMailbox(body.mailbox), search: normalizeSearch(body.search) },
          page,
          pageSize,
          options,
        );
        return jsonResponse(200, { ok: true, data });
      }

      case '/api/imap/message': {
        const body = await parseJsonBody<MessageDetailRequest & Record<string, unknown>>(request);
        const creds = normalizeCredentials(body);
        const uid = Number(body.uid);
        if (!Number.isInteger(uid) || uid <= 0) {
          throw new ImapAppError('INVALID_PARAMS', 'uid 必须是正整数');
        }
        const size = Number(body.size);
        const data = await fetchImapMessageDetail(
          {
            ...creds,
            mailbox: normalizeMailbox(body.mailbox),
            size: Number.isFinite(size) && size > 0 ? size : undefined,
          },
          uid,
          options,
        );
        return jsonResponse(200, { ok: true, data });
      }

      case '/api/imap/mailboxes': {
        const body = await parseJsonBody<MailboxesRequest & Record<string, unknown>>(request);
        const creds = normalizeCredentials(body);
        const data = await listImapMailboxes(creds, options);
        return jsonResponse(200, { ok: true, data });
      }

      case '/api/imap/attachment': {
        const body = await parseJsonBody<AttachmentRequest & Record<string, unknown>>(request);
        const creds = normalizeCredentials(body);
        const uid = Number(body.uid);
        if (!Number.isInteger(uid) || uid <= 0) {
          throw new ImapAppError('INVALID_PARAMS', 'uid 必须是正整数');
        }
        const data = await fetchImapAttachment(
          {
            ...creds,
            mailbox: normalizeMailbox(body.mailbox),
            part: typeof body.part === 'string' ? body.part : '',
            index: body.index === undefined ? undefined : Number(body.index),
            filename: typeof body.filename === 'string' ? body.filename : undefined,
            mimeType: typeof body.mimeType === 'string' ? body.mimeType : undefined,
          },
          uid,
          options,
        );
        return jsonResponse(200, { ok: true, data });
      }

      case '/api/imap/messages/delete': {
        const body = await parseJsonBody<DeleteMessagesRequest & Record<string, unknown>>(request);
        const creds = normalizeCredentials(body);
        if (!Array.isArray(body.uids) || body.uids.length === 0) {
          throw new ImapAppError('INVALID_PARAMS', 'uids 必须是非空整数数组');
        }
        const uids = body.uids.map((item) => Number(item));
        const data = await deleteImapMessages(
          { ...creds, mailbox: normalizeMailbox(body.mailbox) },
          uids,
          options,
        );
        return jsonResponse(200, { ok: true, data });
      }

      case '/api/translate': {
        const body = await parseJsonBody<{ segments?: unknown; targetLang?: unknown }>(request);
        const segments = Array.isArray(body.segments) ? (body.segments as string[]) : [];
        const targetLang = typeof body.targetLang === 'string' ? body.targetLang : undefined;
        const data = await translateSegments(segments, targetLang);
        return jsonResponse(200, { ok: true, data });
      }

      default:
        return errorResponse(404, {
          code: 'INVALID_PARAMS',
          message: `未知接口路径: ${pathname}`,
        });
    }
  } catch (err) {
    if (err instanceof ImapAppError) {
      return errorResponse(mapErrorToHttpStatus(err.code), err.toApiError());
    }
    return errorResponse(500, {
      code: 'IMAP_ERROR',
      message: '服务器处理 IMAP 请求时发生未知错误',
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleWorkerRequest(request, env);
  },
};
