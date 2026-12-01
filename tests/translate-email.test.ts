/// <reference lib="dom" />
// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { MessageDetailResponseData } from '../src/types';
import { translateEmailContent } from '../web/src/utils/translateEmail';
import { buildSandboxedEmailSrcdoc } from '../web/src/components/formatters';

vi.mock('../web/src/utils/browserTranslate', () => ({
  translateInBrowserOrServer: async (segments: string[]) => segments.map((text) => ({
    'Welcome': '欢迎',
    'Read more': '阅读更多',
  } as Record<string, string>)[text] ?? text),
}));

describe('HTML email translation', () => {
  it('preserves template styles, document attributes, links and images while translating text', async () => {
    const html = `<!doctype html><html lang="en"><head><style>.card { background: red; }</style></head>
      <body class="newsletter" style="background: #eee"><table class="card"><tr><td>
      <a href="https://example.com">Read more</a><img src="https://example.com/image.png" alt="logo">
      </td></tr></table></body></html>`;
    const result = await translateEmailContent({ subject: 'Welcome', text: 'Read more', html } as MessageDetailResponseData);
    const parsed = new DOMParser().parseFromString(result.html, 'text/html');
    expect(result.subject).toBe('欢迎');
    expect(result.text).toBe('阅读更多');
    expect(parsed.documentElement.getAttribute('lang')).toBe('en');
    expect(parsed.head.querySelector('style')?.textContent).toContain('.card { background: red; }');
    expect(parsed.body.className).toBe('newsletter');
    expect(parsed.body.getAttribute('style')).toContain('background');
    expect(parsed.querySelector('table.card')).not.toBeNull();
    expect(parsed.querySelector('a')?.textContent).toBe('阅读更多');
    expect(parsed.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
    expect(parsed.querySelector('img')?.getAttribute('src')).toBe('https://example.com/image.png');
    const preview = new DOMParser().parseFromString(buildSandboxedEmailSrcdoc(result.html), 'text/html');
    expect(preview.querySelector('style')?.textContent).toContain('color-scheme');
    expect([...preview.querySelectorAll('style')].some((style) => style.textContent?.includes('.card { background: red; }'))).toBe(true);
    expect(preview.querySelector('table.card a')?.textContent).toBe('阅读更多');
  });

  it('keeps styles in HTML fragments and does not translate CSS', async () => {
    const result = await translateEmailContent({ subject: '', text: '', html: '<style>.card { color: red }</style><div class="card">Welcome</div>' } as MessageDetailResponseData);
    const parsed = new DOMParser().parseFromString(result.html, 'text/html');
    expect(parsed.querySelector('style')?.textContent).toBe('.card { color: red }');
    expect(parsed.querySelector('.card')?.textContent).toBe('欢迎');
  });
});
