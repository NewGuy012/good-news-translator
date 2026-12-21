import {
  DEFAULT_DIRECTION,
  type Direction,
  type Lang,
  resolveDirection,
} from "../../shared/protocol.ts";
import { aiClient } from "./ai-client.ts";

export type TranslatorBackend = "chrome-builtin" | "nllb-wasm";

interface BrowserTranslatorInstance {
  translate(text: string): Promise<string>;
  destroy(): void;
}

interface BrowserTranslatorStatic {
  availability(options: {
    sourceLanguage: string;
    targetLanguage: string;
  }): Promise<"available" | "downloadable" | "downloading" | "unavailable">;
  create(options: {
    sourceLanguage: string;
    targetLanguage: string;
    monitor?(monitor: {
      addEventListener(
        type: "downloadprogress",
        listener: (event: { loaded: number }) => void,
      ): void;
    }): void;
  }): Promise<BrowserTranslatorInstance>;
}

function getBrowserTranslator(): BrowserTranslatorStatic | null {
  const candidate = (
    self as unknown as { Translator?: BrowserTranslatorStatic }
  ).Translator;
  return candidate && typeof candidate.availability === "function"
    ? candidate
    : null;
}

class TranslatorFacade {
  private chromeInstances = new Map<string, BrowserTranslatorInstance>();
  private backend: TranslatorBackend | null = null;

  get activeBackend(): TranslatorBackend | null {
    return this.backend;
  }

  async isChromeTranslatorAvailable(
    srcLang: Lang,
    tgtLang: Lang,
  ): Promise<boolean> {
    const api = getBrowserTranslator();
    if (!api) return false;
    try {
      const status = await api.availability({
        sourceLanguage: srcLang,
        targetLanguage: tgtLang,
      });
      return status !== "unavailable";
    } catch {
      return false;
    }
  }

  private async getChromeInstance(
    srcLang: Lang,
    tgtLang: Lang,
    onProgress?: (percent: number) => void,
  ): Promise<BrowserTranslatorInstance | null> {
    const key = `${srcLang}-${tgtLang}`;
    const cached = this.chromeInstances.get(key);
    if (cached) return cached;

    const api = getBrowserTranslator();
    if (!api) return null;
    try {
      const status = await api.availability({
        sourceLanguage: srcLang,
        targetLanguage: tgtLang,
      });
      if (status === "unavailable") return null;
      const instance = await api.create({
        sourceLanguage: srcLang,
        targetLanguage: tgtLang,
        monitor(monitor) {
          monitor.addEventListener("downloadprogress", (event) => {
            onProgress?.(Math.round(event.loaded * 100));
          });
        },
      });
      this.chromeInstances.set(key, instance);
      this.backend = "chrome-builtin";
      return instance;
    } catch {
      return null;
    }
  }

  async preload(
    onProgress?: (percent: number) => void,
    direction: Direction = DEFAULT_DIRECTION,
  ): Promise<TranslatorBackend> {
    const { srcLang, tgtLang } = resolveDirection(direction);
    const chrome = await this.getChromeInstance(srcLang, tgtLang, onProgress);
    if (chrome) {
      this.backend = "chrome-builtin";
      return "chrome-builtin";
    }
    await aiClient.loadTranslator();
    this.backend = "nllb-wasm";
    return "nllb-wasm";
  }

  async translate(
    text: string,
    srcLang: Lang,
    tgtLang: Lang,
  ): Promise<{ text: string; backend: TranslatorBackend }> {
    const trimmed = text.trim();
    if (!trimmed) {
      return { text: "", backend: this.backend ?? "nllb-wasm" };
    }
    if (srcLang === tgtLang) {
      return { text: trimmed, backend: this.backend ?? "chrome-builtin" };
    }

    const chrome = await this.getChromeInstance(srcLang, tgtLang);
    if (chrome) {
      try {
        const translated = await chrome.translate(trimmed);
        return { text: translated.trim(), backend: "chrome-builtin" };
      } catch {
        // Fall through to on-device NLLB-200.
      }
    }

    this.backend = "nllb-wasm";
    const result = await aiClient.translate(trimmed, srcLang, tgtLang);
    return { text: result.text, backend: "nllb-wasm" };
  }

  dispose(): void {
    for (const instance of this.chromeInstances.values()) {
      try {
        instance.destroy();
      } catch {
        // Ignore cleanup errors.
      }
    }
    this.chromeInstances.clear();
  }
}

export const translator = new TranslatorFacade();
