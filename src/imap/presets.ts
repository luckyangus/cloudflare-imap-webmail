import type { ImapServerConfig } from '../types';

export interface DomainPreset extends ImapServerConfig {
  provider: string;
  requiresIdCommand?: boolean;
}

export interface MxProviderRule extends ImapServerConfig {
  provider: string;
  suffixes: string[];
}

export interface SpfProviderRule extends ImapServerConfig {
  provider: string;
  includeSuffixes: string[];
}

export interface TxtVerificationRule extends ImapServerConfig {
  provider: string;
  prefixes: string[];
}

export const DOMAIN_PRESETS: Record<string, DomainPreset> = {
  // Gmail
  'gmail.com': { provider: 'Gmail', host: 'imap.gmail.com', port: 993, tlsMode: 'tls' },
  'googlemail.com': { provider: 'Gmail', host: 'imap.gmail.com', port: 993, tlsMode: 'tls' },

  // Outlook / Live / Hotmail
  'outlook.com': { provider: 'Outlook', host: 'outlook.office365.com', port: 993, tlsMode: 'tls' },
  'outlook.cn': { provider: 'Outlook', host: 'outlook.office365.com', port: 993, tlsMode: 'tls' },
  'outlook.jp': { provider: 'Outlook', host: 'outlook.office365.com', port: 993, tlsMode: 'tls' },
  'hotmail.com': { provider: 'Outlook', host: 'outlook.office365.com', port: 993, tlsMode: 'tls' },
  'hotmail.co.uk': { provider: 'Outlook', host: 'outlook.office365.com', port: 993, tlsMode: 'tls' },
  'hotmail.fr': { provider: 'Outlook', host: 'outlook.office365.com', port: 993, tlsMode: 'tls' },
  'hotmail.de': { provider: 'Outlook', host: 'outlook.office365.com', port: 993, tlsMode: 'tls' },
  'hotmail.jp': { provider: 'Outlook', host: 'outlook.office365.com', port: 993, tlsMode: 'tls' },
  'live.com': { provider: 'Outlook', host: 'outlook.office365.com', port: 993, tlsMode: 'tls' },
  'live.cn': { provider: 'Outlook', host: 'outlook.office365.com', port: 993, tlsMode: 'tls' },
  'msn.com': { provider: 'Outlook', host: 'outlook.office365.com', port: 993, tlsMode: 'tls' },

  // Apple iCloud
  'icloud.com': { provider: 'iCloud', host: 'imap.mail.me.com', port: 993, tlsMode: 'tls' },
  'me.com': { provider: 'iCloud', host: 'imap.mail.me.com', port: 993, tlsMode: 'tls' },
  'mac.com': { provider: 'iCloud', host: 'imap.mail.me.com', port: 993, tlsMode: 'tls' },

  // Yahoo / AOL / Verizon / AT&T
  'yahoo.com': { provider: 'Yahoo', host: 'imap.mail.yahoo.com', port: 993, tlsMode: 'tls' },
  'yahoo.co.jp': { provider: 'Yahoo Japan', host: 'imap.mail.yahoo.com', port: 993, tlsMode: 'tls' },
  'yahoo.co.uk': { provider: 'Yahoo UK', host: 'imap.mail.yahoo.com', port: 993, tlsMode: 'tls' },
  'ymail.com': { provider: 'Yahoo', host: 'imap.mail.yahoo.com', port: 993, tlsMode: 'tls' },
  'aol.com': { provider: 'AOL', host: 'imap.aol.com', port: 993, tlsMode: 'tls' },
  'verizon.net': { provider: 'AOL/Verizon', host: 'imap.aol.com', port: 993, tlsMode: 'tls' },
  'att.net': { provider: 'AT&T', host: 'imap.mail.att.net', port: 993, tlsMode: 'tls' },
  'sbcglobal.net': { provider: 'AT&T', host: 'imap.mail.att.net', port: 993, tlsMode: 'tls' },
  'bellsouth.net': { provider: 'AT&T', host: 'imap.mail.att.net', port: 993, tlsMode: 'tls' },
  'comcast.net': { provider: 'Comcast', host: 'imap.comcast.net', port: 993, tlsMode: 'tls' },
  'btinternet.com': { provider: 'BT Internet', host: 'mail.btinternet.com', port: 993, tlsMode: 'tls' },

  // Zoho Mail (regional endpoints)
  'zoho.com': { provider: 'Zoho', host: 'imap.zoho.com', port: 993, tlsMode: 'tls' },
  'zohomail.com': { provider: 'Zoho', host: 'imap.zoho.com', port: 993, tlsMode: 'tls' },
  'zoho.eu': { provider: 'Zoho EU', host: 'imap.zoho.eu', port: 993, tlsMode: 'tls' },
  'zoho.com.cn': { provider: 'Zoho CN', host: 'imap.zoho.com.cn', port: 993, tlsMode: 'tls' },
  'zoho.in': { provider: 'Zoho IN', host: 'imap.zoho.in', port: 993, tlsMode: 'tls' },

  // Yandex Mail (first-party Yandex domains only)
  'yandex.com': { provider: 'Yandex', host: 'imap.yandex.com', port: 993, tlsMode: 'tls' },
  'yandex.ru': { provider: 'Yandex', host: 'imap.yandex.com', port: 993, tlsMode: 'tls' },
  'yandex.ua': { provider: 'Yandex', host: 'imap.yandex.com', port: 993, tlsMode: 'tls' },
  'yandex.by': { provider: 'Yandex', host: 'imap.yandex.com', port: 993, tlsMode: 'tls' },
  'yandex.kz': { provider: 'Yandex', host: 'imap.yandex.com', port: 993, tlsMode: 'tls' },
  'ya.ru': { provider: 'Yandex', host: 'imap.yandex.com', port: 993, tlsMode: 'tls' },
  'narod.ru': { provider: 'Yandex', host: 'imap.yandex.com', port: 993, tlsMode: 'tls' },

  // Mail.ru / Rambler / Ukr.net
  'mail.ru': { provider: 'Mail.ru', host: 'imap.mail.ru', port: 993, tlsMode: 'tls' },
  'bk.ru': { provider: 'Mail.ru', host: 'imap.mail.ru', port: 993, tlsMode: 'tls' },
  'list.ru': { provider: 'Mail.ru', host: 'imap.mail.ru', port: 993, tlsMode: 'tls' },
  'inbox.ru': { provider: 'Mail.ru', host: 'imap.mail.ru', port: 993, tlsMode: 'tls' },
  'internet.ru': { provider: 'Mail.ru', host: 'imap.mail.ru', port: 993, tlsMode: 'tls' },
  'mail.ua': { provider: 'Mail.ru', host: 'imap.mail.ru', port: 993, tlsMode: 'tls' },
  'rambler.ru': { provider: 'Rambler', host: 'imap.rambler.ru', port: 993, tlsMode: 'tls' },
  'lenta.ru': { provider: 'Rambler', host: 'imap.rambler.ru', port: 993, tlsMode: 'tls' },
  'autorambler.ru': { provider: 'Rambler', host: 'imap.rambler.ru', port: 993, tlsMode: 'tls' },
  'myrambler.ru': { provider: 'Rambler', host: 'imap.rambler.ru', port: 993, tlsMode: 'tls' },
  'ro.ru': { provider: 'Rambler', host: 'imap.rambler.ru', port: 993, tlsMode: 'tls' },
  'ukr.net': { provider: 'Ukr.net', host: 'imap.ukr.net', port: 993, tlsMode: 'tls' },

  // European & Global major consumer ISPs
  'gmx.com': { provider: 'GMX', host: 'imap.gmx.com', port: 993, tlsMode: 'tls' },
  'gmx.net': { provider: 'GMX', host: 'imap.gmx.net', port: 993, tlsMode: 'tls' },
  'gmx.de': { provider: 'GMX', host: 'imap.gmx.net', port: 993, tlsMode: 'tls' },
  'web.de': { provider: 'Web.de', host: 'imap.web.de', port: 993, tlsMode: 'tls' },
  't-online.de': { provider: 'T-Online', host: 'secureimap.t-online.de', port: 993, tlsMode: 'tls' },
  'freenet.de': { provider: 'Freenet', host: 'mx.freenet.de', port: 993, tlsMode: 'tls' },
  'posteo.de': { provider: 'Posteo', host: 'posteo.de', port: 993, tlsMode: 'tls' },
  'mailbox.org': { provider: 'Mailbox.org', host: 'imap.mailbox.org', port: 993, tlsMode: 'tls' },
  'seznam.cz': { provider: 'Seznam', host: 'imap.seznam.cz', port: 993, tlsMode: 'tls' },
  'email.cz': { provider: 'Seznam', host: 'imap.seznam.cz', port: 993, tlsMode: 'tls' },
  'post.cz': { provider: 'Seznam', host: 'imap.seznam.cz', port: 993, tlsMode: 'tls' },
  'centrum.cz': { provider: 'Centrum', host: 'imap.centrum.cz', port: 993, tlsMode: 'tls' },
  'volny.cz': { provider: 'Centrum', host: 'imap.centrum.cz', port: 993, tlsMode: 'tls' },
  'o2.pl': { provider: 'O2.pl', host: 'poczta.o2.pl', port: 993, tlsMode: 'tls' },
  'wp.pl': { provider: 'WP.pl', host: 'imap.wp.pl', port: 993, tlsMode: 'tls' },
  'onet.pl': { provider: 'Onet.pl', host: 'imap.poczta.onet.pl', port: 993, tlsMode: 'tls' },
  'interia.pl': { provider: 'Interia', host: 'poczta.interia.pl', port: 993, tlsMode: 'tls' },
  'orange.fr': { provider: 'Orange', host: 'imap.orange.fr', port: 993, tlsMode: 'tls' },
  'wanadoo.fr': { provider: 'Orange', host: 'imap.orange.fr', port: 993, tlsMode: 'tls' },
  'free.fr': { provider: 'Free.fr', host: 'imap.free.fr', port: 993, tlsMode: 'tls' },
  'laposte.net': { provider: 'La Poste', host: 'imap.laposte.net', port: 993, tlsMode: 'tls' },
  'libero.it': { provider: 'Libero', host: 'imapmail.libero.it', port: 993, tlsMode: 'tls' },

  // Naver / Daum
  'naver.com': { provider: 'Naver', host: 'imap.naver.com', port: 993, tlsMode: 'tls' },
  'daum.net': { provider: 'Daum', host: 'imap.daum.net', port: 993, tlsMode: 'tls' },
  'hanmail.net': { provider: 'Daum', host: 'imap.daum.net', port: 993, tlsMode: 'tls' },

  // Fastmail
  'fastmail.com': { provider: 'Fastmail', host: 'imap.fastmail.com', port: 993, tlsMode: 'tls' },
  'fastmail.fm': { provider: 'Fastmail', host: 'imap.fastmail.com', port: 993, tlsMode: 'tls' },

  // QQ / Foxmail
  'qq.com': { provider: 'QQ', host: 'imap.qq.com', port: 993, tlsMode: 'tls' },
  'foxmail.com': { provider: 'Foxmail', host: 'imap.qq.com', port: 993, tlsMode: 'tls' },
  'vip.qq.com': { provider: 'VIP QQ', host: 'imap.qq.com', port: 993, tlsMode: 'tls' },

  // NetEase 163 / 126 / Yeah / 188
  '163.com': { provider: '163', host: 'imap.163.com', port: 993, tlsMode: 'tls', requiresIdCommand: true },
  'vip.163.com': { provider: 'VIP 163', host: 'imap.vip.163.com', port: 993, tlsMode: 'tls', requiresIdCommand: true },
  '126.com': { provider: '126', host: 'imap.126.com', port: 993, tlsMode: 'tls', requiresIdCommand: true },
  'vip.126.com': { provider: 'VIP 126', host: 'imap.vip.126.com', port: 993, tlsMode: 'tls', requiresIdCommand: true },
  'yeah.net': { provider: 'Yeah', host: 'imap.yeah.net', port: 993, tlsMode: 'tls', requiresIdCommand: true },
  '188.com': { provider: '188', host: 'imap.188.com', port: 993, tlsMode: 'tls', requiresIdCommand: true },

  // Sina / Sohu / 189 / 139 / Tom
  'sina.com': { provider: 'Sina', host: 'imap.sina.com', port: 993, tlsMode: 'tls' },
  'sina.cn': { provider: 'Sina', host: 'imap.sina.com', port: 993, tlsMode: 'tls' },
  'vip.sina.com': { provider: 'VIP Sina', host: 'imap.vip.sina.com', port: 993, tlsMode: 'tls' },
  'sohu.com': { provider: 'Sohu', host: 'imap.sohu.com', port: 993, tlsMode: 'tls' },
  '189.cn': { provider: '189', host: 'imap.189.cn', port: 993, tlsMode: 'tls' },
  '139.com': { provider: '139', host: 'imap.139.com', port: 993, tlsMode: 'tls' },
  'tom.com': { provider: 'Tom', host: 'imap.tom.com', port: 993, tlsMode: 'tls' },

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
    provider: 'Zoho EU 企业邮箱',
    suffixes: ['zoho.eu'],
    host: 'imappro.zoho.eu',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Zoho CN 企业邮箱',
    suffixes: ['zoho.com.cn'],
    host: 'imappro.zoho.com.cn',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Zoho IN 企业邮箱',
    suffixes: ['zoho.in'],
    host: 'imappro.zoho.in',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Zoho AU 企业邮箱',
    suffixes: ['zoho.com.au'],
    host: 'imappro.zoho.com.au',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Zoho JP 企业邮箱',
    suffixes: ['zoho.jp'],
    host: 'imappro.zoho.jp',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Zoho 企业邮箱',
    suffixes: ['zoho.com'],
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
    provider: 'VK WorkSpace / Mail.ru',
    suffixes: ['emx.mail.ru', 'mxs.mail.ru'],
    host: 'imap.mail.ru',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Rambler Hosted',
    suffixes: ['rambler.ru'],
    host: 'imap.rambler.ru',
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
  {
    provider: '263 企业邮箱',
    suffixes: ['263xmail.com', '263.net'],
    host: 'imap.263.net',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: '新浪企业邮箱',
    suffixes: ['sina.net'],
    host: 'imap.sina.net',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'GoDaddy Workspace',
    suffixes: ['secureserver.net'],
    host: 'imap.secureserver.net',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Titan Email',
    suffixes: ['titan.email'],
    host: 'imap.titan.email',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Namecheap PrivateEmail',
    suffixes: ['privateemail.com'],
    host: 'mail.privateemail.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Hostinger Email',
    suffixes: ['hostinger.com', 'hstgr.cloud'],
    host: 'imap.hostinger.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Migadu',
    suffixes: ['migadu.com'],
    host: 'imap.migadu.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Purelymail',
    suffixes: ['purelymail.com'],
    host: 'imap.purelymail.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Gandi Mail',
    suffixes: ['gandi.net'],
    host: 'mail.gandi.net',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Infomaniak',
    suffixes: ['infomaniak.ch'],
    host: 'mail.infomaniak.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Mailbox.org',
    suffixes: ['mailbox.org'],
    host: 'imap.mailbox.org',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Posteo',
    suffixes: ['posteo.de'],
    host: 'posteo.de',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Runbox',
    suffixes: ['runbox.com'],
    host: 'mail.runbox.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Soverin',
    suffixes: ['soverin.net'],
    host: 'imap.soverin.net',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'OpenSRS / Hover',
    suffixes: ['hostedemail.com'],
    host: 'mail.hostedemail.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Rackspace Email',
    suffixes: ['emailsrvr.com'],
    host: 'secure.emailsrvr.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'OVH Mail',
    suffixes: ['ovh.net'],
    host: 'ssl0.ovh.net',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Apple iCloud Custom Domain',
    suffixes: ['mail.icloud.com'],
    host: 'imap.mail.me.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Yahoo Hosted',
    suffixes: ['yahoodns.net'],
    host: 'imap.mail.yahoo.com',
    port: 993,
    tlsMode: 'tls',
  },
];

export const SPF_PROVIDER_RULES: SpfProviderRule[] = [
  {
    provider: 'Yandex 360',
    includeSuffixes: ['_spf.yandex.net', '_spf.yandex.ru', 'yandex.net', 'yandex.ru'],
    host: 'imap.yandex.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Mail.ru / VK WorkSpace',
    includeSuffixes: ['spf.mail.ru', '_spf.mail.ru', 'mail.ru'],
    host: 'imap.mail.ru',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Microsoft 365',
    includeSuffixes: ['spf.protection.outlook.com', 'outlook.com'],
    host: 'outlook.office365.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Google Workspace',
    includeSuffixes: ['_spf.google.com'],
    host: 'imap.gmail.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Fastmail',
    includeSuffixes: ['spf.messagingengine.com', 'messagingengine.com'],
    host: 'imap.fastmail.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Zoho EU',
    includeSuffixes: ['zoho.eu'],
    host: 'imappro.zoho.eu',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Zoho CN',
    includeSuffixes: ['zoho.com.cn'],
    host: 'imappro.zoho.com.cn',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Zoho Mail',
    includeSuffixes: ['zoho.com'],
    host: 'imappro.zoho.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: '阿里企业邮箱',
    includeSuffixes: ['spf.mxhichina.com', 'mxhichina.com'],
    host: 'imap.qiye.aliyun.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: '腾讯企业邮',
    includeSuffixes: ['spf.mail.qq.com', '_spf.qq.com'],
    host: 'imap.exmail.qq.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Titan Email',
    includeSuffixes: ['spf.titan.email', 'titan.email'],
    host: 'imap.titan.email',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Hostinger Email',
    includeSuffixes: ['_spf.mail.hostinger.com', 'mail.hostinger.com'],
    host: 'imap.hostinger.com',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'PrivateEmail',
    includeSuffixes: ['spf.privateemail.com', 'privateemail.com'],
    host: 'mail.privateemail.com',
    port: 993,
    tlsMode: 'tls',
  },
];

export const TXT_VERIFICATION_RULES: TxtVerificationRule[] = [
  {
    provider: 'Yandex Mail',
    prefixes: ['yandex-verification:'],
    host: 'imap.yandex.ru',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Mail.ru',
    prefixes: ['mailru-verification:'],
    host: 'imap.mail.ru',
    port: 993,
    tlsMode: 'tls',
  },
  {
    provider: 'Zoho Mail',
    prefixes: ['zoho-verification='],
    host: 'imappro.zoho.com',
    port: 993,
    tlsMode: 'tls',
  },
];

const NO_DIRECT_IMAP_DOMAINS = new Set([
  'proton.me',
  'protonmail.com',
  'pm.me',
  'protonmail.ch',
  'tuta.com',
  'tuta.io',
  'tutanota.com',
  'tutanota.de',
  'tutamail.com',
  'keemail.me',
]);

export function getNoDirectImapNotice(domain: string): string | undefined {
  const normalized = domain.trim().toLowerCase();
  if (!NO_DIRECT_IMAP_DOMAINS.has(normalized)) return undefined;
  return `${normalized} 属于端到端加密邮箱，官方不提供公网直连 IMAP 服务，因此无法通过浏览器直连登录`;
}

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

export function matchSpfInclude(includeHost: string): SpfProviderRule | undefined {
  const normalized = includeHost.trim().toLowerCase().replace(/\.$/, '');
  if (!normalized) return undefined;

  for (const rule of SPF_PROVIDER_RULES) {
    for (const suffix of rule.includeSuffixes) {
      if (normalized === suffix || normalized.endsWith(`.${suffix}`)) {
        return rule;
      }
    }
  }
  return undefined;
}

export function matchTxtVerificationRules(txtRecords: string[]): TxtVerificationRule[] {
  const matched: TxtVerificationRule[] = [];
  const seenHosts = new Set<string>();
  for (const raw of txtRecords) {
    const normalized = raw.trim().toLowerCase();
    for (const rule of TXT_VERIFICATION_RULES) {
      if (rule.prefixes.some((prefix) => normalized.startsWith(prefix)) && !seenHosts.has(rule.host)) {
        seenHosts.add(rule.host);
        matched.push(rule);
      }
    }
  }
  return matched;
}

export function isNeteaseDomainOrHost(email: string, host: string): boolean {
  const domain = email.split('@')[1]?.trim().toLowerCase() ?? '';
  const normalizedHost = host.trim().toLowerCase();
  return (
    domain === '163.com' ||
    domain === 'vip.163.com' ||
    domain === '126.com' ||
    domain === 'vip.126.com' ||
    domain === 'yeah.net' ||
    domain === '188.com' ||
    normalizedHost.endsWith('.163.com') ||
    normalizedHost.endsWith('.126.com') ||
    normalizedHost.endsWith('.yeah.net') ||
    normalizedHost.endsWith('.188.com')
  );
}
