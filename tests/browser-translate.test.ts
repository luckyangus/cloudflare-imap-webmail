import { afterEach, describe, expect, it, vi } from 'vitest';
import { translateInBrowserOrServer } from '../web/src/utils/browserTranslate';
import * as api from '../web/src/utils/api';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('browser translation', () => {
  it('translates locally with the detected language and releases resources', async () => {
    const detector = { detect: vi.fn(async () => [{ detectedLanguage: 'en', confidence: 0.99 }]), destroy: vi.fn() };
    const translator = { translate: vi.fn(async (text: string) => `译:${text}`), destroy: vi.fn() };
    vi.stubGlobal('LanguageDetector', { create: vi.fn(async () => detector) });
    vi.stubGlobal('Translator', { availability: vi.fn(async () => 'available'), create: vi.fn(async () => translator) });
    const fallback = vi.spyOn(api, 'apiTranslate');
    expect(await translateInBrowserOrServer(['Hello', 'world'])).toEqual(['译:Hello', '译:world']);
    expect(fallback).not.toHaveBeenCalled();
    expect(detector.destroy).toHaveBeenCalledOnce();
    expect(translator.destroy).toHaveBeenCalledOnce();
  });

  it('falls back to the free endpoint when the browser API is unavailable', async () => {
    vi.stubGlobal('LanguageDetector', undefined);
    const fallback = vi.spyOn(api, 'apiTranslate').mockResolvedValue({ translations: ['你好'], targetLang: 'zh-CN' });
    expect(await translateInBrowserOrServer(['Hello'])).toEqual(['你好']);
    expect(fallback).toHaveBeenCalledOnce();
  });

  it('falls back if the browser model cannot be created', async () => {
    vi.stubGlobal('LanguageDetector', { create: vi.fn().mockRejectedValue(new Error('unavailable')) });
    vi.stubGlobal('Translator', {});
    const fallback = vi.spyOn(api, 'apiTranslate').mockResolvedValue({ translations: ['你好'], targetLang: 'zh-CN' });
    expect(await translateInBrowserOrServer(['Hello'])).toEqual(['你好']);
    expect(fallback).toHaveBeenCalledOnce();
  });
});
