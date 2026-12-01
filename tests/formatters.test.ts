import { describe, expect, it } from 'vitest';
import {
  buildSandboxedEmailSrcdoc,
  formatBytes,
  formatMailDate,
  getDiscoverSourceLabel,
} from '../web/src/components/formatters';

describe('formatters', () => {
  it('formats sizes, dates, and discovery labels', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.00 MB');

    expect(formatMailDate('')).toBe('未知时间');
    expect(formatMailDate('2026-12-01T06:30:00.000Z', true)).toContain('2026');

    expect(getDiscoverSourceLabel('preset')).toBe('内置');
    expect(getDiscoverSourceLabel('mx')).toBe('MX');
    expect(getDiscoverSourceLabel('srv')).toBe('SRV');
    expect(getDiscoverSourceLabel('autoconfig')).toBe('自动发现');
    expect(getDiscoverSourceLabel('probe')).toBe('探测');
    expect(getDiscoverSourceLabel('manual')).toBe('手动');
  });

  it('wraps HTML body with strict sandbox meta CSP', () => {
    const srcdoc = buildSandboxedEmailSrcdoc('<p>Hello</p>');
    expect(srcdoc).toContain("default-src 'none'");
    expect(srcdoc).toContain("style-src 'unsafe-inline'");
    expect(srcdoc).toContain('<p>Hello</p>');
  });
});
