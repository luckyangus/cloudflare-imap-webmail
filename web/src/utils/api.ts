import type {
  ApiResponse,
  AttachmentResponseData,
  DeleteMessagesResponseData,
  DiscoverResponseData,
  ImapCredentials,
  MailboxesResponseData,
  MessageDetailResponseData,
  MessagesResponseData,
  TranslateResponseData,
  VerifyResponseData,
} from '../../../src/types';

export class ApiClientError extends Error {
  readonly code: string;
  readonly detail?: string;

  constructor(code: string, message: string, detail?: string) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.detail = detail;
  }
}

async function postApi<TReq, TRes>(
  path: string,
  payload: TReq,
  signal?: AbortSignal,
): Promise<TRes> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    if (err instanceof DOMException && err.name === 'TimeoutError') {
      throw new ApiClientError('CONNECT_TIMEOUT', '请求边缘节点超时');
    }
    throw new ApiClientError(
      'CONNECT_REFUSED',
      '网络请求失败，请检查服务是否可用',
      err instanceof Error ? err.message : String(err),
    );
  }

  let parsed: ApiResponse<TRes>;
  try {
    parsed = (await response.json()) as ApiResponse<TRes>;
  } catch {
    throw new ApiClientError('IMAP_ERROR', `服务端返回了非 JSON 响应 (HTTP ${response.status})`);
  }

  if (!parsed.ok) {
    throw new ApiClientError(parsed.error.code, parsed.error.message, parsed.error.detail);
  }

  return parsed.data;
}

export function apiDiscover(email: string, signal?: AbortSignal): Promise<DiscoverResponseData> {
  return postApi('/api/imap/discover', { email }, signal);
}

export function apiVerify(creds: ImapCredentials, signal?: AbortSignal): Promise<VerifyResponseData> {
  return postApi('/api/imap/verify', creds, signal);
}

export function apiFetchMessages(
  creds: ImapCredentials & { page: number; pageSize: number; mailbox?: string; search?: string },
  signal?: AbortSignal,
): Promise<MessagesResponseData> {
  return postApi('/api/imap/messages', creds, signal);
}

export function apiFetchMessageDetail(
  creds: ImapCredentials & { uid: number; mailbox?: string; size?: number },
  signal?: AbortSignal,
): Promise<MessageDetailResponseData> {
  return postApi('/api/imap/message', creds, signal);
}

export function apiFetchMailboxes(
  creds: ImapCredentials,
  signal?: AbortSignal,
): Promise<MailboxesResponseData> {
  return postApi('/api/imap/mailboxes', creds, signal);
}

export function apiFetchAttachment(
  creds: ImapCredentials & {
    uid: number;
    part?: string;
    index?: number;
    mailbox?: string;
    filename?: string;
    mimeType?: string;
  },
  signal?: AbortSignal,
): Promise<AttachmentResponseData> {
  return postApi('/api/imap/attachment', creds, signal);
}

export function apiDeleteMessages(
  creds: ImapCredentials & { uids: number[]; mailbox?: string },
  signal?: AbortSignal,
): Promise<DeleteMessagesResponseData> {
  return postApi('/api/imap/messages/delete', creds, signal);
}

export function apiTranslate(
  segments: string[],
  targetLang = 'zh-CN',
  signal?: AbortSignal,
): Promise<TranslateResponseData> {
  return postApi('/api/translate', { segments, targetLang }, signal);
}
