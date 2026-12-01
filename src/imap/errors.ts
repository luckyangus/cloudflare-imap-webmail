import type { ApiError, ApiErrorCode } from '../types';

export class ImapAppError extends Error {
  readonly code: ApiErrorCode;
  readonly detail?: string;

  constructor(code: ApiErrorCode, message: string, detail?: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ImapAppError';
    this.code = code;
    this.detail = detail;
  }

  toApiError(): ApiError {
    return this.detail ? { code: this.code, message: this.message, detail: this.detail } : { code: this.code, message: this.message };
  }
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function extractEmailDomain(email: string): string {
  const atIndex = email.lastIndexOf('@');
  if (atIndex === -1) return '';
  return email.slice(atIndex + 1).trim().toLowerCase();
}

export function isValidHost(host: string): boolean {
  const trimmed = host.trim();
  if (!trimmed || trimmed.length > 253) return false;
  if (/[\s\r\n\0/\\:@]/.test(trimmed)) return false;
  // IPv4 or domain hostname
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(trimmed)) {
    return trimmed.split('.').every((part) => Number(part) <= 255);
  }
  return /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+(?:[a-zA-Z]{2,63}|xn--[a-zA-Z0-9-]{2,59})$/.test(trimmed);
}

export function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535 && port !== 25;
}
