import type { ImapServerConfig } from '../types';

export interface DomainPreset extends ImapServerConfig {
  provider: string;
  requiresIdCommand?: boolean;
}

export interface MxProviderRule extends ImapServerConfig {
  provider: string;
  suffixes: string[];
}

export const DOMAIN_PRESETS: Record<string, DomainPreset> = {
  // Gmail
  'gmail.com': { provider: 'Gmail', host: 'imap.gmail.com', port: 993, tlsMode: 'tls' },
  'googlemail.com': { provider: 'Gmail', host: 'imap.gmail.com', port: 993, tlsMode: 'tls' },

  // Outlook / Live
  'outlook.com': { provider: 'Outlook', host: 'outlook.office365.com', port: 993, tlsMode: 'tls' },
  'hotmail.com': { provider: 'Outlook', host: 'outlook.office365.com', port: 993, tlsMode: 'tls' },
  'live.com': { provider: 'Outlook', host: 'outlook.office365.com', port: 993, tlsMode: 'tls' },
  'msn.com': { provider: 'Outlook', host: 'outlook.office365.com', port: 993, tlsMode: 'tls' },

  // Apple iCloud
  'icloud.com': { provider: 'iCloud', host: 'imap.mail.me.com', port: 993, tlsMode: 'tls' },
  'me.com': { provider: 'iCloud', host: 'imap.mail.me.com', port: 993, tlsMode: 'tls' },
  'mac.com': { provider: 'iCloud', host: 'imap.mail.me.com', port: 993, tlsMode: 'tls' },

  // Yahoo Mail
  'yahoo.com': { provider: 'Yahoo', host: 'imap.mail.yahoo.com', port: 993, tlsMode: 'tls' },
  'yahoo.co.jp': { provider: 'Yahoo Japan', host: 'imap.mail.yahoo.com', port: 993, tlsMode: 'tls' },
  'ymail.com': { provider: 'Yahoo', host: 'imap.mail.yahoo.com', port: 993, tlsMode: 'tls' },

  // Zoho Mail
  'zoho.com': { provider: 'Zoho', host: 'imap.zoho.com', port: 993, tlsMode: 'tls' },
  'zohomail.com': { provider: 'Zoho', host: 'imap.zoho.com', port: 993, tlsMode: 'tls' },

  // Yandex Mail
  'yandex.com': { provider: 'Yandex', host: 'imap.yandex.com', port: 993, tlsMode: 'tls' },
  'yandex.ru': { provider: 'Yandex', host: 'imap.yandex.com', port: 993, tlsMode: 'tls' },
  'ya.ru': { provider: 'Yandex', host: 'imap.yandex.com', port: 993, tlsMode: 'tls' },

  // Fastmail
  'fastmail.com': { provider: 'Fastmail', host: 'imap.fastmail.com', port: 993, tlsMode: 'tls' },
  'fastmail.fm': { provider: 'Fastmail', host: 'imap.fastmail.com', port: 993, tlsMode: 'tls' },

  // QQ / Foxmail
  'qq.com': { provider: 'QQ', host: 'imap.qq.com', port: 993, tlsMode: 'tls' },
  'foxmail.com': { provider: 'Foxmail', host: 'imap.qq.com', port: 993, tlsMode: 'tls' },
  'vip.qq.com': { provider: 'VIP QQ', host: 'imap.qq.com', port: 993, tlsMode: 'tls' },

  // NetEase 163 / 126 / Yeah
  '163.com': { provider: '163', host: 'imap.163.com', port: 993, tlsMode: 'tls', requiresIdCommand: true },
  'vip.163.com': { provider: 'VIP 163', host: 'imap.163.com', port: 993, tlsMode: 'tls', requiresIdCommand: true },
  '126.com': { provider: '126', host: 'imap.126.com', port: 993, tlsMode: 'tls', requiresIdCommand: true },
  'yeah.net': { provider: 'Yeah', host: 'imap.yeah.net', port: 993, tlsMode: 'tls', requiresIdCommand: true },

  // Aliyun personal
  'aliyun.com': { provider: 'Aliyun', host: 'imap.aliyun.com', port: 993, tlsMode: 'tls' },

  // Feishu
  'feishu.cn': { provider: 'Feishu', host: 'imap.feishu.cn', port: 993, tlsMode: 'tls' },
};

export const MX_PROVIDER_RULES: MxProviderRule[] = [
  {
    provider: 'Google Workspace',
    suffixes: ['google.com', 'googlemail.com', 'smtp.google.com'],
    host: 'imap.gmail.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Microsoft 365',
    suffixes: ['protection.outlook.com', 'mail.eo.outlook.com'],
    host: 'outlook.office365.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: '腾讯企业邮',
    suffixes: ['exmail.qq.com', 'mxdomain.qq.com', 'mxbiz1.qq.com', 'mxbiz2.qq.com'],
    host: 'imap.exmail.qq.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: '阿里企业邮箱',
    suffixes: ['mxhichina.com', 'qiye.aliyun.com'],
    host: 'imap.qiye.aliyun.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: '飞书企业邮箱',
    suffixes: ['feishu.cn', 'larksuite.com'],
    host: 'imap.feishu.cn',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Zoho 企业邮箱',
    suffixes: ['zoho.com', 'zoho.eu', 'zoho.com.cn'],
    host: 'imappro.zoho.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Yandex 360',
    suffixes: ['yandex.net', 'yandex.ru'],
    host: 'imap.yandex.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Fastmail',
    suffixes: ['messagingengine.com'],
    host: 'imap.fastmail.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: '网易企业邮',
    suffixes: ['qiye.163.com', 'ym.163.com'],
    host: 'imap.qiye.163.com',
    port: 993,
    tlsMode: 'tls',
  },
];

export function matchDomainPreset(domain: string): DomainPreset | undefined {
  return DOMAIN_PRESETS[domain.trim().toLowerCase()];
}

export function matchMxHost(mxHost: string): MxProviderRule | undefined {
  const normalized = mxHost.trim().toLowerCase().replace(/\.$/, '');
  if (!normalized) return undefined;

  for (const rule of MX_PROVIDER_RULES) {
    for (const suffix of rule.suffixes) {
      if (normalized === suffix || normalized.endsWith(`.${suffix}`)) {
        return rule;
      }
    }
  }
  return undefined;
}

export function isNeteaseDomainOrHost(email: string, host: string): boolean {
  const domain = email.split('@')[1]?.trim().toLowerCase() ?? '';
  const normalizedHost = host.trim().toLowerCase();
  return (
    domain === '163.com' ||
    domain === 'vip.163.com' ||
    domain === '126.com' ||
    domain === 'yeah.net' ||
    normalizedHost === 'imap.163.com' ||
    normalizedHost === 'imap.126.com' ||
    normalizedHost === 'imap.yeah.net' ||
    normalizedHost === 'imap.qiye.163.com' ||
    normalizedHost.endsWith('.163.com') ||
    normalizedHost.endsWith('.126.com') ||
    normalizedHost.endsWith('.yeah.net')
  );
}
