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
  mailbox?: string;
  search?: string;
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
  mailbox: string;
  search?: string;
  host?: string;
  port?: number;
  tlsMode?: TlsMode;
  discoverSource?: DiscoverSource;
}

export interface MailboxInfo {
  name: string;
  displayName: string;
  delimiter: string;
  flags: string[];
  specialUse?: string;
  selectable: boolean;
}

export interface MailboxesRequest extends ImapCredentials {}

export interface MailboxesResponseData {
  mailboxes: MailboxInfo[];
  host?: string;
  port?: number;
  tlsMode?: TlsMode;
  discoverSource?: DiscoverSource;
}

export interface MessageDetailRequest extends ImapCredentials {
  uid: number;
  mailbox?: string;
  /** Size hint from the message list; only used to pick a fetch strategy. */
  size?: number;
}

export interface AttachmentMeta {
  filename: string;
  mimeType: string;
  size: number;
  /** IMAP BODY part path used to download the content ("" when only the index is known). */
  part: string;
  inline: boolean;
  /** Position in the message's attachment list; lets the server resolve the part on demand. */
  index: number;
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
  truncated?: boolean;
}

export interface AttachmentRequest extends ImapCredentials {
  uid: number;
  part?: string;
  index?: number;
  mailbox?: string;
  filename?: string;
  mimeType?: string;
}

export interface AttachmentResponseData {
  filename: string;
  mimeType: string;
  size: number;
  /** Base64-encoded raw part content. */
  content: string;
}

export interface DeleteMessagesRequest extends ImapCredentials {
  uids: number[];
  mailbox?: string;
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
