import { describe, expect, it, vi } from 'vitest';
import { translateSegments } from '../src/translate/google';

describe('Google Translate GTX adapter', () => {
  it('translates multi-segment batches using index markers and preserves empty entries', async () => {
    const fetchFn = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const params = new URLSearchParams(String(init?.body ?? ''));
      expect(params.get('tl')).toBe('zh-CN');
      const q = params.get('q') ?? '';
      expect(q).toContain('⟦#0⟧');
      expect(q).toContain('⟦#2⟧');
      return new Response(
        JSON.stringify([[['⟦#0⟧\n你好世界\n\n⟦#2⟧\n验证码 1234', null, null, 1]]]),
        { status: 200 },
      );
    });

    const res = await translateSegments(['Hello world', '   ', 'Verification code 1234'], 'zh-CN', {
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    expect(res.targetLang).toBe('zh-CN');
    expect(res.translations).toEqual(['你好世界', '   ', '验证码 1234']);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('falls back to individual translation if markers are mangled in batch output', async () => {
    let callCount = 0;
    const fetchFn = vi.fn(async () => {
      callCount++;
      if (callCount === 1) {
        return new Response(JSON.stringify([[['no markers returned']]]), { status: 200 });
      }
      return new Response(JSON.stringify([[['片段' + (callCount - 1)]]]), { status: 200 });
    });

    const res = await translateSegments(['One', 'Two'], 'zh-CN', {
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(res.translations).toEqual(['片段1', '片段2']);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('rejects empty or invalid segments input', async () => {
    await expect(translateSegments([])).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  });
});
