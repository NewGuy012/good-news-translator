import type { Lang } from "../../shared/protocol.ts";

type ChromeTranslatorAvailability =
  "available" | "downloadable" | "downloading" | "unavailable";

interface DownloadProgressEvent {
  loaded: number;
  total?: number;
}

interface TranslatorMonitor {
  addEventListener(
    type: "downloadprogress",
    listener: (event: DownloadProgressEvent) => void,
  ): void;
}

interface ChromeTranslatorInstance {
  translate(input: string): Promise<string>;
  destroy?(): void;
}

interface ChromeTranslatorStatic {
  availability(options: {
    sourceLanguage: string;
    targetLanguage: string;
  }): Promise<ChromeTranslatorAvailability>;
  create(options: {
    sourceLanguage: string;
    targetLanguage: string;
    monitor?: (monitor: TranslatorMonitor) => void;
  }): Promise<ChromeTranslatorInstance>;
}

function getTranslatorApi(): ChromeTranslatorStatic | null {
  const api = (globalThis as { Translator?: ChromeTranslatorStatic })
    .Translator;
  if (
    !api ||
    typeof api.availability !== "function" ||
    typeof api.create !== "function"
  ) {
    return null;
  }
  return api;
}

const translatorCache = new Map<string, Promise<ChromeTranslatorInstance>>();

function pairKey(srcLang: Lang, tgtLang: Lang): string {
  return `${srcLang}-${tgtLang}`;
}

async function checkChromeTranslatorAvailability(
  srcLang: Lang,
  tgtLang: Lang,
): Promise<ChromeTranslatorAvailability> {
  const api = getTranslatorApi();
  if (!api || srcLang === tgtLang) return "unavailable";
  try {
    return await api.availability({
      sourceLanguage: srcLang,
      targetLanguage: tgtLang,
    });
  } catch {
    return "unavailable";
  }
}

export async function checkAnyChromeTranslatorPair(): Promise<boolean> {
  if (!getTranslatorApi()) return false;
  const [koEn, enKo] = await Promise.all([
    checkChromeTranslatorAvailability("ko", "en"),
    checkChromeTranslatorAvailability("en", "ko"),
  ]);
  return koEn !== "unavailable" || enKo !== "unavailable";
}

function getOrCreateTranslator(
  srcLang: Lang,
  tgtLang: Lang,
  onProgress?: (percent: number) => void,
): Promise<ChromeTranslatorInstance> {
  const key = pairKey(srcLang, tgtLang);
  const existing = translatorCache.get(key);
  if (existing) return existing;

  const api = getTranslatorApi();
  if (!api) {
    return Promise.reject(
      new Error("Chrome Translator API is not available in this browser."),
    );
  }
  const pending = api
    .create({
      sourceLanguage: srcLang,
      targetLanguage: tgtLang,
      ...(onProgress
        ? {
            monitor(monitor) {
              monitor.addEventListener("downloadprogress", (event) => {
                const ratio =
                  typeof event.total === "number" && event.total > 0
                    ? event.loaded / event.total
                    : event.loaded;
                if (Number.isFinite(ratio)) {
                  onProgress(
                    Math.min(100, Math.max(0, Math.floor(ratio * 100))),
                  );
                }
              });
            },
          }
        : {}),
    })
    .catch((err: unknown) => {
      translatorCache.delete(key);
      throw err;
    });
  translatorCache.set(key, pending);
  return pending;
}

export async function warmChromeTranslator(
  srcLang: Lang,
  tgtLang: Lang,
  onProgress?: (percent: number) => void,
): Promise<void> {
  if (srcLang === tgtLang) return;
  await getOrCreateTranslator(srcLang, tgtLang, onProgress);
}

export async function translateWithChrome(
  text: string,
  srcLang: Lang,
  tgtLang: Lang,
): Promise<string> {
  const trimmed = text.trim();
  if (!trimmed || srcLang === tgtLang) return trimmed;
  const translator = await getOrCreateTranslator(srcLang, tgtLang);
  try {
    const result = await translator.translate(trimmed);
    return typeof result === "string" ? result.trim() : "";
  } catch (err) {
    translatorCache.delete(pairKey(srcLang, tgtLang));
    try {
      translator.destroy?.();
    } catch {
      // Ignore cleanup errors on a failed translator instance.
    }
    throw err;
  }
}
