import { LANGUAGE_CODES, type Lang } from "../../shared/protocol.ts";
import { voiceMatchesLang } from "../../shared/voices.ts";
import type { NativeVoiceMap } from "./tts.ts";

export const MIN_FONT_SCALE = 0.9;
export const MAX_FONT_SCALE = 2.0;

export function clampFontScale(value: number): number {
  return Math.min(MAX_FONT_SCALE, Math.max(MIN_FONT_SCALE, +value.toFixed(1)));
}

export function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage restrictions.
  }
}

export interface ListenerPrefs {
  bilingual: boolean;
  fontScale: number;
  speed: number;
  customSpeed: boolean;
  nativeVoiceUris: NativeVoiceMap;
}

export const LISTENER_PREFS_STORAGE_KEY = "gnt-listener-prefs-v2";
export const LEGACY_LISTENER_PREFS_STORAGE_KEY = "gnt-listener-prefs-v1";
const LEGACY_DEFAULT_SPEED = 1;
const DEFAULT_LISTENER_PREFS: ListenerPrefs = {
  bilingual: true,
  fontScale: 1.1,
  speed: 1.1,
  customSpeed: false,
  nativeVoiceUris: {},
};

function inferLegacyVoiceLang(uri: string): Lang {
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    const match = window.speechSynthesis
      .getVoices()
      .find((voice) => voice.voiceURI === uri);
    if (match) {
      for (const code of LANGUAGE_CODES) {
        if (voiceMatchesLang(match.lang, code)) return code;
      }
    }
  }
  return /(?:^|[^a-z])ko(?:[-_][a-z]+)?(?:$|[^a-z])|[가-힣]|yuna|minsu|sora|injoon|hyunsu|bongjin|gookmin|heami|sunhi/i.test(
    uri,
  )
    ? "ko"
    : "en";
}

function parseStoredListenerPrefs(
  raw: string,
  legacy: boolean,
): ListenerPrefs | null {
  try {
    const parsed = JSON.parse(raw) as Partial<ListenerPrefs> & {
      nativeVoiceUri?: unknown;
    };
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return null;
    }
    const nativeVoiceUris: NativeVoiceMap = {};
    if (
      typeof parsed.nativeVoiceUris === "object" &&
      parsed.nativeVoiceUris !== null &&
      !Array.isArray(parsed.nativeVoiceUris)
    ) {
      const record = parsed.nativeVoiceUris as Record<string, unknown>;
      for (const code of LANGUAGE_CODES) {
        const uri = record[code];
        if (typeof uri === "string" && uri.trim()) {
          nativeVoiceUris[code] = uri.trim();
        }
      }
    } else if (
      typeof parsed.nativeVoiceUri === "string" &&
      parsed.nativeVoiceUri.trim()
    ) {
      const legacyUri = parsed.nativeVoiceUri.trim();
      nativeVoiceUris[inferLegacyVoiceLang(legacyUri)] = legacyUri;
    }
    const rawSpeed =
      typeof parsed.speed === "number" && Number.isFinite(parsed.speed)
        ? Math.min(1.5, Math.max(0.75, parsed.speed))
        : null;
    // Drop the old auto-saved 1.0x default during v1->v2 migration while keeping custom speeds.
    const keepSpeed =
      rawSpeed !== null &&
      (!legacy || Math.abs(rawSpeed - LEGACY_DEFAULT_SPEED) > 0.001);
    return {
      bilingual: parsed.bilingual !== false,
      fontScale:
        typeof parsed.fontScale === "number" &&
        Number.isFinite(parsed.fontScale)
          ? clampFontScale(parsed.fontScale)
          : DEFAULT_LISTENER_PREFS.fontScale,
      speed: keepSpeed ? rawSpeed : DEFAULT_LISTENER_PREFS.speed,
      customSpeed: keepSpeed,
      nativeVoiceUris,
    };
  } catch {
    return null;
  }
}

export function loadListenerPrefs(): {
  prefs: ListenerPrefs;
  migrated: boolean;
} {
  const raw = readStorage(LISTENER_PREFS_STORAGE_KEY);
  if (raw) {
    return {
      prefs: parseStoredListenerPrefs(raw, false) ?? DEFAULT_LISTENER_PREFS,
      migrated: false,
    };
  }
  const legacyRaw = readStorage(LEGACY_LISTENER_PREFS_STORAGE_KEY);
  if (legacyRaw) {
    return {
      prefs:
        parseStoredListenerPrefs(legacyRaw, true) ?? DEFAULT_LISTENER_PREFS,
      migrated: true,
    };
  }
  return { prefs: DEFAULT_LISTENER_PREFS, migrated: false };
}

export function saveListenerPrefs(prefs: ListenerPrefs): void {
  const payload = {
    bilingual: prefs.bilingual,
    fontScale: prefs.fontScale,
    nativeVoiceUris: prefs.nativeVoiceUris,
    ...(prefs.customSpeed ? { speed: prefs.speed } : {}),
  };
  writeStorage(LISTENER_PREFS_STORAGE_KEY, JSON.stringify(payload));
  writeStorage(LEGACY_LISTENER_PREFS_STORAGE_KEY, null);
}
