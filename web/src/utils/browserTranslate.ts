import { apiTranslate } from './api';

interface LanguageDetectorInstance {
  detect(text: string, options?: { signal?: AbortSignal }): Promise<Array<{ detectedLanguage: string; confidence: number }>>;
  destroy(): void;
}
interface TranslatorInstance {
  translate(text: string, options?: { signal?: AbortSignal }): Promise<string>;
  destroy(): void;
}
interface BrowserTranslationApis {
  LanguageDetector?: { create(options?: { signal?: AbortSignal }): Promise<LanguageDetectorInstance> };
  Translator?: {
    availability(options: { sourceLanguage: string; targetLanguage: string }): Promise<string>;
    create(options: { sourceLanguage: string; targetLanguage: string; signal?: AbortSignal }): Promise<TranslatorInstance>;
  };
}

// A browser may not expose these APIs, support the detected language pair, or allow a model download.
// In those cases use the existing free server-side translation endpoint.
export async function translateInBrowserOrServer(segments: string[], signal?: AbortSignal): Promise<string[]> {
  const { LanguageDetector, Translator } = globalThis as unknown as BrowserTranslationApis;
  if (LanguageDetector && Translator) {
    let detector: LanguageDetectorInstance | undefined;
    let translator: TranslatorInstance | undefined;
    try {
      detector = await LanguageDetector.create({ signal });
      const sample = segments.join('\n').slice(0, 5000);
      const detected = (await detector.detect(sample, { signal }))[0];
      if (!detected || detected.confidence < 0.5) throw new Error('Source language uncertain');
      const sourceLanguage = detected.detectedLanguage;
      // Mixed-language messages may be classified as Chinese; let the server detect each chunk.
      if (sourceLanguage === 'zh' || sourceLanguage === 'zh-Hans') throw new Error('Chinese or mixed source');
      const options = { sourceLanguage, targetLanguage: 'zh' };
      if (await Translator.availability(options) === 'unavailable') throw new Error('Language pair unavailable');
      translator = await Translator.create({ ...options, signal });
      const results: string[] = [];
      for (const segment of segments) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        results.push(await translator.translate(segment, { signal }));
      }
      return results;
    } catch (error) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
    } finally {
      translator?.destroy();
      detector?.destroy();
    }
  }
  return (await apiTranslate(segments, 'zh-CN', signal)).translations;
}
