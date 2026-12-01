export type TlsMode = 'tls' | 'starttls';

export type DiscoverSource =
  | 'manual'
  | 'preset'
  | 'mx'
  | 'srv'
  | 'autoconfig'
  | 'spf'
  | 'probe';

export type ApiErrorCode =
  | 'INVALID_PARAMS'
  | 'DISCOVER_FAILED'
  | 'CONNECT_TIMEOUT'
  | 'CONNECT_REFUSED'
  | 'AUTH_FAILED'
  | 'MESSAGE_TOO_LARGE'
  | 'IMAP_ERROR';

export interface ApiError {
  code: ApiErrorCode;
  message: string;
  detail?: string;
}

export type ApiResponse<T> =
  | { ok: true; data: T }
  | { ok: false; error: ApiError };

export interface ImapServerConfig {
  host: string;
  port: number;
  tlsMode: TlsMode;
}

export interface DiscoverRequest {
  email: string;
}

export interface DiscoverResponseData extends ImapServerConfig {
  source: DiscoverSource;
}

export interface ImapCredentials {
  email: string;
  password: string;
  host?: string;
  port?: number;
  tlsMode?: TlsMode;
}

export interface VerifyRequest extends ImapCredentials {}

export interface VerifyResponseData extends ImapServerConfig {
  discoverSource: DiscoverSource;
  totalMessages: number;
}

export interface MessagesRequest extends ImapCredentials {
  page?: number;
  pageSize?: number;
}

export interface MessageSummary {
  uid: number;
  subject: string;
  from: string;
  date: string;
  size: number;
  seen: boolean;
}

export interface MessagesResponseData {
  total: number;
  page: number;
  pageSize: number;
  messages: MessageSummary[];
  host?: string;
  port?: number;
  tlsMode?: TlsMode;
  discoverSource?: DiscoverSource;
}

export interface MessageDetailRequest extends ImapCredentials {
  uid: number;
}

export interface AttachmentMeta {
  filename: string;
  mimeType: string;
  size: number;
}

export interface MessageDetailResponseData {
  uid: number;
  subject: string;
  from: string;
  to: string[];
  cc: string[];
  date: string;
  text: string;
  html: string;
  attachments: AttachmentMeta[];
}

export interface DeleteMessagesRequest extends ImapCredentials {
  uids: number[];
}

export interface DeleteMessagesResponseData {
  deletedCount: number;
  uids: number[];
}

export interface TranslateRequest {
  segments: string[];
  targetLang?: string;
}

export interface TranslateResponseData {
  translations: string[];
  targetLang: string;
}

export interface AccountItem {
  id: string;
  email: string;
  password: string;
  imapHost?: string;
  imapPort?: number;
  tlsMode?: TlsMode;
  discoverSource?: DiscoverSource;
  status: 'idle' | 'checking' | 'ok' | 'error';
  errorCode?: ApiErrorCode | string;
  errorMessage?: string;
  errorDetail?: string;
  totalMessages?: number;
  lastCheckedAt?: number;
}
