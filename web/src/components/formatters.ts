import type { DiscoverSource } from '../../../src/types';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const dateFormatter = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const fullDateFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export function formatMailDate(isoOrRaw: string, full = false): string {
  if (!isoOrRaw) return '未知时间';
  const parsed = Date.parse(isoOrRaw);
  if (Number.isNaN(parsed)) return isoOrRaw;
  const date = new Date(parsed);
  return full ? fullDateFormatter.format(date) : dateFormatter.format(date);
}

export function getDiscoverSourceLabel(source?: DiscoverSource): string {
  switch (source) {
    case 'manual':
      return '手动';
    case 'preset':
      return '内置';
    case 'mx':
      return 'MX';
    case 'srv':
      return 'SRV';
    case 'autoconfig':
      return '自动发现';
    case 'spf':
      return 'SPF 解析';
    case 'probe':
      return '探测';
    default:
      return '待寻址';
  }
}

export function buildSandboxedEmailSrcdoc(html: string): string {
  // Always render inside an isolated sandbox="" iframe with strict meta CSP and explicit light canvas
  return [
    '<!DOCTYPE html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src https: http: data:; font-src https: http: data:;">',
    '<style>',
    '  :root { color-scheme: light; }',
    '  html, body { margin: 0; padding: 16px; background: #ffffff; color: #1e293b; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; font-size: 14px; line-height: 1.6; overflow-wrap: anywhere; }',
    '  img { max-width: 100%; height: auto; }',
    '  table { max-width: 100%; border-collapse: collapse; }',
    '  pre, code { white-space: pre-wrap; word-break: break-word; }',
    '  a { color: #2563eb; }',
    '</style>',
    '</head>',
    '<body>',
    html,
    '</body>',
    '</html>',
  ].join('\n');
}
