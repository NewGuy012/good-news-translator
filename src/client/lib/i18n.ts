import type { PresetRoomId, SupertonicVoiceId } from "../../shared/protocol.ts";
import type { LocalAiPresetOption, LocalLoadingPhase } from "./host-ai.ts";

import { readStorage, writeStorage } from "./storage.ts";

export type UiLang = "en" | "ko";
export type LocalTarget = "both" | "stt" | "translate";

type ModelCreditKey =
  "cohere-2" | "qwen3-4b" | "gemma4-26b" | "supertonic-3" | "silero-vad";

export interface CreditEntry {
  name: string;
  creator: string;
  license: string;
  href?: string;
}

interface ModelCreditEntry extends CreditEntry {
  href: string;
  hardwareKey: ModelCreditKey;
}

export const MODEL_CREDITS: readonly ModelCreditEntry[] = [
  {
    name: "Cohere Transcribe 2.0",
    creator: "Cohere Labs",
    license: "Apache-2.0",
    href: "https://huggingface.co/ggml-org/cohere-transcribe-2.0-GGUF",
    hardwareKey: "cohere-2",
  },
  {
    name: "Qwen3-4B-Instruct",
    creator: "Alibaba",
    license: "Apache-2.0",
    href: "https://huggingface.co/onnx-community/Qwen3-4B-Instruct-2507-ONNX",
    hardwareKey: "qwen3-4b",
  },
  {
    name: "Gemma 4 26B-A4B",
    creator: "Google",
    license: "Apache-2.0",
    href: "https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF",
    hardwareKey: "gemma4-26b",
  },
  {
    name: "Supertonic 3",
    creator: "Supertone",
    license: "OpenRAIL-M",
    href: "https://huggingface.co/Supertone/supertonic-3",
    hardwareKey: "supertonic-3",
  },
  {
    name: "Silero VAD",
    creator: "Silero",
    license: "MIT",
    href: "https://huggingface.co/onnx-community/silero-vad",
    hardwareKey: "silero-vad",
  },
];

export interface Strings {
  appName: string;
  homeSubtitle: string;
  servicesHeading: string;
  roomStandby: string;
  codeJoinLabel: string;
  roomCodePlaceholder: string;
  joinButton: string;
  navHome: string;
  navHost: string;
  navPrimary: string;
  skipToContent: string;
  presetRoomLabels: Record<PresetRoomId, string>;
  hostRoomLabel: string;
  hostPasscodeLabel: string;
  hostPasscodePlaceholder: string;
  invalidRoomError: string;
  onDeviceNote: string;
  liveBadge: string;
  waitingBadge: string;
  connectingBadge: string;
  reconnectingBadge: string;
  disconnectedBadge: string;
  offlineError: string;
  waitingTitle: string;
  waitingSubtitle: string;
  listenersCount: (count: number) => string;
  startListening: string;
  listeningActive: string;
  audioBlockedBanner: string;
  speechUnsupportedBanner: string;
  tapToResume: string;
  viewTranslatedOnly: string;
  viewBilingual: string;
  ttsPlaybackHint: string;
  ttsVoice: string;
  ttsVoiceAuto: string;
  ttsVoiceLanguage: string;
  ttsVoicePreview: string;
  ttsVoiceStopPreview: string;
  ttsSpeed: string;
  boothVoiceLabel: string;
  boothVoiceOn: string;
  boothVoiceOff: string;
  boothVoiceHint: string;
  boothVoiceActiveTitle: string;
  boothVoiceActiveNote: string;
  boothVoiceReadyTitle: string;
  boothVoiceReadyNote: string;
  supertonicVoiceLabels: Record<SupertonicVoiceId, string>;
  localTtsUrl: string;
  preparingModels: string;
  downloadingModel: (label: string) => string;
  loadingCachedModel: (label: string) => string;
  initializingModel: (label: string) => string;
  modelCacheWarning: string;
  catchUpSkipped: (count: number) => string;
  copyTranscript: string;
  copied: string;
  downloadTxt: string;
  downloadMd: string;
  exportTranscript: string;
  jumpToLive: string;
  replaySegment: string;
  stopReplaySegment: string;
  noTranscriptYet: string;
  transcriptTitle: string;
  hostConsoleTitle: string;
  hostSetupBackLabel: string;
  navRooms: string;
  resizeSidePanel: string;
  expandPanel: string;
  collapsePanel: string;
  expandShort: string;
  collapseShort: string;
  hostPresetsTitle: string;
  newRoom: string;
  hostRoomDetailsTitle: string;
  hostedRoomsTitle: string;
  sortRoomsNewest: string;
  sortRoomsOldest: string;
  noActiveRooms: string;
  roomsExpireNote: (hours: number) => string;
  refreshRooms: string;
  rejoinRoomButton: string;
  deleteShort: string;
  deleteAllRooms: string;
  deleteAllShort: string;
  confirmDeleteRoom: (roomId: string) => string;
  confirmDeleteAllRooms: (count: number) => string;
  roomPasscodeRequired: string;
  segmentsCount: (count: number) => string;
  roomHostedHint: (roomId: string, status: string, listeners: number) => string;
  roomUnlockedHint: (roomId: string) => string;
  hostAudioShort: string;
  hostAiShort: string;
  hostGlossaryShort: string;
  audioInputSection: string;
  hostComposerTitle: string;
  confirmEndService: string;
  confirmClearTranscript: string;
  readingModeLabel: string;
  displaySettings: string;
  moreActions: string;
  textSizeLabel: string;
  decreaseTextSize: string;
  increaseTextSize: string;
  shareRoom: string;
  copyLink: string;
  micLabel: string;
  defaultMic: string;
  rawAudioLabel: string;
  rawAudioHint: string;
  startMic: string;
  stopMic: string;
  aiModeLabel: string;
  aiModeBrowser: string;
  aiModeLocal: string;
  browserPresetLabel: string;
  presetDefault: string;
  presetDefaultHint: string;
  aiModelsInfoHeading: string;
  webGpuRequiredHint: string;
  localSttUrl: string;
  localSttModel: string;
  localTranslateUrl: string;
  localTranslateModel: string;
  localTranslateModelPlaceholder: string;
  testConnection: string;
  localStartHeading: string;
  localPresetLabel: string;
  localPresetLabels: Record<LocalAiPresetOption, string>;
  localAutoTierColumns: {
    ram: string;
    preset: string;
    stt: string;
    llm: string;
  };
  localAutoTierPresets: Record<Exclude<LocalAiPresetOption, "auto">, string>;
  localPresetAutoShort: string;
  openAiSettings: string;
  localStartHint: (preset: LocalAiPresetOption) => string;
  localMacAppHintPrefix: string;
  localMacAppLink: string;
  localStatusChecking: string;
  localStatusReady: string;
  localStatusLoading: string;
  localStatusDownloading: string;
  localStatusOffline: string;
  localStatusBlocked: string;
  localStatusInvalidUrl: string;
  localTtsBrowserFallback: string;
  localNetworkBlockedHint: string;
  localAdvancedToggle: string;
  thisServiceHeading: string;
  clearWeekly: string;
  confirmClearWeekly: string;
  sermonTopicLabel: string;
  sermonTopicPlaceholder: string;
  sermonNotesLabel: string;
  sermonNotesPlaceholder: string;
  weeklyGlossaryLabel: string;
  weeklyGlossaryPlaceholder: string;
  churchGlossaryHeading: string;
  glossaryLabel: string;
  glossaryPlaceholder: string;
  glossaryStarterHint: (termCount: number, bookCount: number) => string;
  glossaryColTerm: string;
  glossaryColTranslation: string;
  glossaryAddText: string;
  glossaryViewTable: string;
  glossaryImport: string;
  glossaryExport: string;
  confirmImportGlossary: string;
  glossaryImportEmptyError: string;
  glossaryImportTooLargeError: string;
  glossaryImportTruncatedNote: string;
  glossarySearchPlaceholder: string;
  glossaryNoMatches: string;
  glossaryCategoryLabel: string;
  glossaryCategoryAll: string;
  glossaryCategoryCustom: string;
  glossaryCategoryTheology: string;
  glossaryCategoryWorship: string;
  glossaryCategoryPeople: string;
  glossaryCategoryBooks: string;
  glossaryBadgeWeekly: string;
  glossaryBadgeChurch: string;
  micPausedBadge: string;
  checkNow: string;
  cancel: string;
  switchToBrowser: string;
  switchToBrowserDownload: string;
  switchToLocal: string;
  localCheckingBanner: (micActive: boolean) => string;
  localLoadingBanner: (
    target: LocalTarget,
    phase: LocalLoadingPhase,
    micActive: boolean,
  ) => string;
  localUnreachableBanner: (
    target: LocalTarget,
    isHttps: boolean,
    micActive: boolean,
  ) => string;
  localInvalidUrlBanner: (target: LocalTarget, micActive: boolean) => string;
  localHardErrorBanner: (
    stage: "stt" | "translate",
    detail: string,
    micActive: boolean,
  ) => string;
  localLineSkippedNotice: (
    stage: "stt" | "translate",
    kind: "timeout" | "empty",
  ) => string;
  browserMicPausedBanner: (statusText: string) => string;
  browserPreloadErrorBanner: (reason: string, micActive: boolean) => string;
  browserTtsErrorBanner: (reason: string) => string;
  handoffToBrowserBanner: (statusText: string) => string;
  handoffToLocalCheckingBanner: string;
  handoffToLocalLoadingBanner: (
    target: LocalTarget,
    phase: LocalLoadingPhase,
  ) => string;
  handoffToLocalUnreachableBanner: (
    target: LocalTarget,
    isHttps: boolean,
  ) => string;
  handoffToLocalErrorBanner: (detail: string) => string;
  handoffToBrowserFailedBanner: (reason: string) => string;
  retry: string;
  dismiss: string;
  direction: string;
  sourceLangLabel: string;
  targetLangLabel: string;
  swapDirection: string;
  textInputPlaceholder: string;
  textInputWaitingPlaceholder: string;
  sendText: string;
  modelsReady: string;
  translatorEngine: string;
  clearTranscript: string;
  startService: string;
  endService: string;
  passcodeUnlockedPlaceholder: string;
  switchUiLang: string;
  switchUiLangShort: string;
  homeBackLabel: string;
  switchToLight: string;
  switchToDark: string;
  listeningStatus: string;
  translatingStatus: string;
  shareTitle: string;
  qrCaption: string;
  printQr: string;
  close: string;
  hostErrorNoMic: string;
  passcodeRequiredError: string;
  passcodeMismatch: string;
  roomClaimNetworkError: string;
  infoButton: string;
  infoTitle: string;
  licensesModelsHeading: string;
  licensesLibrariesHeading: string;
  licensesColName: string;
  licensesColRole: string;
  licensesColCreator: string;
  licensesColHardware: string;
  licensesColLicense: string;
  modelRole: Record<ModelCreditKey, string>;
  modelHardware: Record<ModelCreditKey, string>;
  footerVerses: readonly string[];
}

const EN_LOCAL_TARGET: Record<LocalTarget, string> = {
  both: "Local",
  stt: "Local STT",
  translate: "Local LLM",
};

const KO_LOCAL_TARGET: Record<LocalTarget, string> = {
  both: "로컬",
  stt: "로컬 STT",
  translate: "로컬 LLM",
};

const EN: Strings = {
  appName: "Good News Translator",
  homeSubtitle: "Korean ↔ English live sermon audio & captions",
  servicesHeading: "Room Presets",
  roomStandby: "Ready to join",
  codeJoinLabel: "Or enter Room ID manually",
  roomCodePlaceholder: "Enter Room ID",
  joinButton: "Join",
  navHome: "Listen",
  navHost: "Broadcast",
  navPrimary: "Primary",
  skipToContent: "Skip to main content",
  presetRoomLabels: {
    sunday: "Sunday Service",
    main: "Main Sanctuary",
  },
  hostRoomLabel: "Room ID",
  hostPasscodeLabel: "Broadcast passcode",
  hostPasscodePlaceholder: "Enter room passcode",
  invalidRoomError: "Use 2–32 lowercase letters, numbers, or hyphens.",
  onDeviceNote:
    "AI runs locally on the booth computer only (no API keys); listeners hear built-in device voice or optional Booth Voice (Supertonic 3). Benchmarks: Apple M5 Pro (24 GB). Browser Default caches Cohere 2.0 Nano + Qwen3-4B (~3.3 GB).",
  liveBadge: "LIVE",
  waitingBadge: "Waiting",
  connectingBadge: "Connecting",
  reconnectingBadge: "Reconnecting",
  disconnectedBadge: "Disconnected",
  offlineError: "Connection lost. Retrying automatically…",
  waitingTitle: "Waiting for service to begin…",
  waitingSubtitle:
    "Keep this page open. Live translation will appear here as soon as the speaker begins.",
  listenersCount: (n) => `${n} listening`,
  startListening: "Start Audio",
  listeningActive: "Pause Audio",
  audioBlockedBanner: "Audio was paused by your device.",
  speechUnsupportedBanner:
    "Voice playback unsupported in this browser — captions still work.",
  tapToResume: "Resume",
  viewTranslatedOnly: "Translated only",
  viewBilingual: "Bilingual",
  ttsPlaybackHint:
    "Uses your device's built-in voice for live listening and line replay — no audio download needed.",
  ttsVoice: "Voice",
  ttsVoiceAuto: "Auto",
  ttsVoiceLanguage: "Voice language",
  ttsVoicePreview: "Preview",
  ttsVoiceStopPreview: "Stop",
  ttsSpeed: "Speed",
  boothVoiceLabel: "Booth Voice (Supertonic 3)",
  boothVoiceOn: "On",
  boothVoiceOff: "Off",
  boothVoiceHint:
    "Synthesizes English and Korean once on the booth computer (Browser WebGPU or Local Server) and broadcasts it to every phone so all listeners hear this voice.",
  boothVoiceActiveTitle: "Booth Voice active",
  boothVoiceActiveNote:
    "Audio is broadcast from the booth so every phone hears the same voice. Use Speed to adjust playback pace.",
  boothVoiceReadyTitle: "Booth Voice ready",
  boothVoiceReadyNote:
    "Tap Start Audio to hear the broadcast voice from the booth. Use Speed to adjust playback pace.",
  supertonicVoiceLabels: {
    M1: "M1 — Male (Lively)",
    M2: "M2 — Male (Deep, calm)",
    M3: "M3 — Male (Authoritative)",
    M4: "M4 — Male (Soft, friendly)",
    M5: "M5 — Male (Warm, storytelling)",
    F1: "F1 — Female (Clear)",
    F2: "F2 — Female (Calm)",
    F3: "F3 — Female (Bright)",
    F4: "F4 — Female (Gentle)",
    F5: "F5 — Female (Warm)",
  },
  localTtsUrl: "Local TTS URL",
  preparingModels: "Preparing models…",
  downloadingModel: (label) => `Downloading ${label}…`,
  loadingCachedModel: (label) => `Loading ${label}…`,
  initializingModel: (label) => `Initializing ${label}…`,
  modelCacheWarning:
    "Model caching unavailable (private mode, HTTP, or low disk) — reloads may re-download.",
  catchUpSkipped: (n) => `Caught up (skipped ${n})`,
  copyTranscript: "Copy",
  copied: "Copied",
  downloadTxt: "Download .txt",
  downloadMd: "Download .md",
  exportTranscript: "Export transcript",
  jumpToLive: "Jump to live",
  replaySegment: "Replay translation",
  stopReplaySegment: "Stop replay",
  noTranscriptYet: "Translated lines will appear here as they are spoken.",
  transcriptTitle: "Transcript",
  hostConsoleTitle: "Broadcast",
  hostSetupBackLabel: "Back to rooms",
  navRooms: "Rooms",
  resizeSidePanel: "Resize side panel",
  expandPanel: "Expand panel",
  collapsePanel: "Collapse panel",
  expandShort: "Expand",
  collapseShort: "Collapse",
  hostPresetsTitle: "Presets",
  newRoom: "New room",
  hostRoomDetailsTitle: "Room Details",
  hostedRoomsTitle: "Active Rooms",
  sortRoomsNewest: "Newest created",
  sortRoomsOldest: "Oldest created",
  noActiveRooms: "No active rooms.",
  roomsExpireNote: (hours) =>
    `Active rooms expire and are deleted after ${hours}h idle without a host.`,
  refreshRooms: "Refresh",
  rejoinRoomButton: "Rejoin Room",
  deleteShort: "Delete",
  deleteAllRooms: "Delete all rooms",
  deleteAllShort: "Delete All",
  confirmDeleteRoom: (roomId) =>
    `Delete room /${roomId}? Listeners will be cleared and this room ID will be freed.`,
  confirmDeleteAllRooms: (count) =>
    `Delete all ${count} unlocked room${count === 1 ? "" : "s"}? Listeners will be cleared and their room IDs will be freed.`,
  roomPasscodeRequired: "Passcode required",
  segmentsCount: (n) => `${n} lines`,
  roomHostedHint: (roomId, status, listeners) =>
    `/${roomId} is already hosted (${status} · ${listeners} listening). Enter its passcode to rejoin it.`,
  roomUnlockedHint: (roomId) => `/${roomId} is unlocked in this browser.`,
  hostAudioShort: "Audio",
  hostAiShort: "AI",
  hostGlossaryShort: "Glossary",
  audioInputSection: "Microphone",
  hostComposerTitle: "Manual Text Broadcast",
  confirmEndService: "End the live service and turn off the microphone?",
  confirmClearTranscript: "Clear all transcript lines for this room?",
  readingModeLabel: "Reading mode",
  displaySettings: "Display",
  moreActions: "More",
  textSizeLabel: "Text size",
  decreaseTextSize: "Decrease text size",
  increaseTextSize: "Increase text size",
  shareRoom: "Share QR",
  copyLink: "Copy Link",
  micLabel: "Input device",
  defaultMic: "Default Microphone",
  rawAudioLabel: "Direct Soundboard (Raw Audio)",
  rawAudioHint:
    "Default keeps echo cancellation/noise gates off for clear Korean speech. Turn on for USB mixers to disable auto-gain too.",
  startMic: "Start Mic",
  stopMic: "Stop Mic",
  aiModeLabel: "AI Mode",
  aiModeBrowser: "Browser (WebGPU)",
  aiModeLocal: "Local Server",
  browserPresetLabel: "Quality preset",
  presetDefault: "Default",
  presetDefaultHint:
    "Cohere 2.0 Nano (q4f16) + Qwen3-4B-Instruct (~3.3 GB cached), plus optional lazy-loaded Supertonic 3 Booth Voice (~0.4 GB). Recommended: 16 GB+ Apple Silicon Mac or WebGPU GPU. Supports sermon topic, custom/matched glossary, typo recovery & prior-line continuity.",
  aiModelsInfoHeading: "Model Details",
  webGpuRequiredHint:
    "WebGPU required (Chrome/Edge) — use Local Server or a WebGPU browser.",
  localSttUrl: "Local STT URL",
  localSttModel: "Local STT model",
  localTranslateUrl: "Local LLM URL",
  localTranslateModel: "Local LLM model",
  localTranslateModelPlaceholder: "Blank = auto-use loaded llama-server model",
  testConnection: "Test",
  localStartHeading: "Start Local Server",
  localPresetLabel: "Local server preset",
  localPresetLabels: {
    auto: "Auto (recommended)",
    light: "Light — 8–16 GB",
    balanced: "Balanced — 24 GB Mac",
    best: "Best — 32 GB+ Mac",
  },
  localAutoTierColumns: {
    ram: "RAM",
    preset: "Preset",
    stt: "STT",
    llm: "LLM",
  },
  localAutoTierPresets: {
    light: "Light",
    balanced: "Balanced",
    best: "Best",
  },
  localPresetAutoShort: "Auto",
  openAiSettings: "Open AI settings",
  localStartHint: (preset) =>
    preset === "best"
      ? "32 GB+ Mac (~17.2 GB wired). Starts Cohere 2.0 STT, Gemma 4 26B UD-IQ4_XS LLM, and Supertonic 3 TTS."
      : preset === "balanced"
        ? "24 GB Mac (~14.2 GB wired). Starts Cohere 2.0 STT, Gemma 4 26B UD-Q2_K_XL LLM, and Supertonic 3 TTS."
        : preset === "light"
          ? "8–16 GB laptop/desktop (~4.1 GB wired). Starts Cohere 2.0 Nano STT, Qwen3-4B LLM, and Supertonic 3 TTS."
          : "Run this in the project folder on this computer — picks by RAM (all include Supertonic 3 TTS) and connects once ready.",
  localMacAppHintPrefix: "On Mac, skip Terminal with the",
  localMacAppLink: "macOS Menu Bar App (.dmg)",
  localStatusChecking: "Checking…",
  localStatusReady: "Ready",
  localStatusLoading: "Loading model…",
  localStatusDownloading: "Downloading models…",
  localStatusOffline: "Not running",
  localStatusBlocked: "Unreachable / blocked",
  localStatusInvalidUrl: "Invalid URL",
  localTtsBrowserFallback: "Browser (Supertonic 3)",
  localNetworkBlockedHint:
    "If local-ai is running, allow Apps on device (not just Local network) in Site settings (address bar icon), or open http://localhost:8787/host.",
  localAdvancedToggle: "Advanced",
  thisServiceHeading: "This Service",
  clearWeekly: "Clear weekly",
  confirmClearWeekly:
    "Clear this service's topic, notes, and weekly terms? Your permanent Church Glossary will be kept.",
  sermonTopicLabel: "Sermon topic / Scripture (optional)",
  sermonTopicPlaceholder: "e.g. 에베소서 2장 — 구원은 하나님의 은혜",
  sermonNotesLabel: "Sermon notes / outline (optional)",
  sermonNotesPlaceholder:
    "Brief background points or key verses (context only — never copied into output)",
  weeklyGlossaryLabel: "Weekly terms (overrides Church Glossary)",
  weeklyGlossaryPlaceholder:
    "정목사님 = Pastor Jung\n사랑의교회 = Sarang Church\n스바냐 = Zephaniah",
  churchGlossaryHeading: "Church Glossary",
  glossaryLabel: "Permanent names, church, and preferred renderings",
  glossaryPlaceholder:
    "은혜 = grace\n에베소서 = Ephesians\n김목사님 = Pastor Kim",
  glossaryStarterHint: (termCount, bookCount) =>
    `All ${bookCount} Bible books (with spoken aliases) and ${termCount} KRV/NKRV ↔ NIV/ESV church terms are built in automatically. Weekly terms override Church Glossary.`,
  glossaryColTerm: "Term",
  glossaryColTranslation: "Translation",
  glossaryAddText: "Add",
  glossaryViewTable: "Table",
  glossaryImport: "Import",
  glossaryExport: "Export",
  confirmImportGlossary:
    "Replace your permanent Church Glossary with entries from this .txt file?",
  glossaryImportEmptyError:
    "No valid glossary entries found in that file (use one 'term = translation' per line).",
  glossaryImportTooLargeError: "File is too large (max 128 KB).",
  glossaryImportTruncatedNote:
    "Glossary was trimmed at a line boundary to fit the 2,000-character limit.",
  glossarySearchPlaceholder: "Search terms…",
  glossaryNoMatches: "No matching terms.",
  glossaryCategoryLabel: "Category",
  glossaryCategoryAll: "All categories",
  glossaryCategoryCustom: "Custom",
  glossaryCategoryTheology: "Theology & Bible",
  glossaryCategoryWorship: "Worship & Church",
  glossaryCategoryPeople: "People & Places",
  glossaryCategoryBooks: "Bible Books",
  glossaryBadgeWeekly: "Weekly",
  glossaryBadgeChurch: "Church",
  micPausedBadge: "Paused",
  checkNow: "Check now",
  cancel: "Cancel",
  switchToBrowser: "Switch to Browser",
  switchToBrowserDownload: "Switch to Browser (~3.3 GB)",
  switchToLocal: "Switch to Local Server",
  localCheckingBanner: (micActive) =>
    micActive
      ? "Mic paused — checking Local Server…"
      : "Checking Local Server…",
  localLoadingBanner: (target, phase, micActive) => {
    const label = EN_LOCAL_TARGET[target];
    const action = phase === "downloading" ? "downloading" : "loading";
    return micActive
      ? `Mic paused — ${label} ${action} models (auto-resumes)`
      : `${label} ${action} models…`;
  },
  localUnreachableBanner: (target, isHttps, micActive) => {
    const label = EN_LOCAL_TARGET[target];
    const prefix = micActive ? "Mic paused — " : "";
    return isHttps
      ? `${prefix}${label} unreachable — run local-ai & allow Apps on device.`
      : `${prefix}${label} offline — run bun run local-ai.`;
  },
  localInvalidUrlBanner: (target, micActive) =>
    `${micActive ? "Mic paused — " : ""}Invalid ${EN_LOCAL_TARGET[target]} URL in AI settings.`,
  localHardErrorBanner: (stage, detail, micActive) =>
    `${micActive ? "Mic paused — " : ""}Local ${stage === "stt" ? "STT" : "LLM"} error: ${detail}`,
  localLineSkippedNotice: (stage, kind) =>
    kind === "empty"
      ? "Local LLM returned empty — line skipped."
      : `Local ${stage === "stt" ? "STT" : "LLM"} timed out — line skipped.`,
  browserMicPausedBanner: (statusText) =>
    `Mic paused — ${statusText} (auto-resumes)`,
  browserPreloadErrorBanner: (reason, micActive) =>
    `${micActive ? "Mic paused — " : ""}Browser models failed: ${reason}`,
  browserTtsErrorBanner: (reason) => `Booth Voice failed: ${reason}`,
  handoffToBrowserBanner: (statusText) =>
    `Switching to Browser — ${statusText} (still on Local)`,
  handoffToLocalCheckingBanner:
    "Switching to Local — checking… (still on Browser)",
  handoffToLocalLoadingBanner: (target, phase) => {
    const action = phase === "downloading" ? "downloading" : "loading";
    return `Switching to Local — ${EN_LOCAL_TARGET[target]} ${action} (still on Browser)`;
  },
  handoffToLocalUnreachableBanner: (target, isHttps) =>
    isHttps
      ? `${EN_LOCAL_TARGET[target]} offline — run local-ai & allow Apps on device (still on Browser)`
      : `${EN_LOCAL_TARGET[target]} offline — run bun run local-ai (still on Browser)`,
  handoffToLocalErrorBanner: (detail) =>
    `Switching to Local — ${detail} (still on Browser)`,
  handoffToBrowserFailedBanner: (reason) =>
    `Couldn't switch to Browser (${reason}) — staying on Local.`,
  retry: "Retry",
  dismiss: "Dismiss",
  direction: "Direction",
  sourceLangLabel: "Source language",
  targetLangLabel: "Target language",
  swapDirection: "Swap languages",
  textInputPlaceholder: "Type a verse or announcement to translate & send…",
  textInputWaitingPlaceholder:
    "Waiting for translator to load… (you can type now)",
  sendText: "Send",
  modelsReady: "Models Ready",
  translatorEngine: "Translator",
  clearTranscript: "Clear",
  startService: "Start Broadcast",
  endService: "Stop",
  passcodeUnlockedPlaceholder: "Unlocked in this browser",
  switchUiLang: "한국어로 전환",
  switchUiLangShort: "한",
  homeBackLabel: "Back to home",
  switchToLight: "Switch to light theme",
  switchToDark: "Switch to dark theme",
  listeningStatus: "Listening…",
  translatingStatus: "Translating…",
  shareTitle: "Share",
  qrCaption: "Scan to follow along live on your phone.",
  printQr: "Print QR",
  close: "Close",
  hostErrorNoMic: "Microphone permission was denied or unavailable.",
  passcodeRequiredError: "Enter the room passcode to rejoin.",
  passcodeMismatch: "Could not claim room. Check the passcode and try again.",
  roomClaimNetworkError:
    "Could not reach the server. Check your connection and try again.",
  infoButton: "Info",
  infoTitle: "Info",
  licensesModelsHeading: "On-Device AI Models",
  licensesLibrariesHeading: "Open-Source Software",
  licensesColName: "Name",
  licensesColRole: "Purpose",
  licensesColCreator: "Creator",
  licensesColHardware: "Hardware",
  licensesColLicense: "License",
  modelRole: {
    "cohere-2": "Transcribe (STT)",
    "qwen3-4b": "Translate (LLM)",
    "gemma4-26b": "Translate (LLM)",
    "supertonic-3": "Speak (TTS)",
    "silero-vad": "Detect (VAD)",
  },
  modelHardware: {
    "cohere-2": "Nano: 8–16 GB · Full: 24 GB+ GPU",
    "qwen3-4b": "8–16 GB Local · 16 GB+ WebGPU",
    "gemma4-26b": "24 GB+ Mac (Balanced / Best)",
    "supertonic-3": "WebGPU or GPU/CPU (~0.4 GB)",
    "silero-vad": "Any CPU (WASM)",
  },
  footerVerses: [
    "“So faith comes from hearing, and hearing through the word of Christ.” — Romans 10:17",
    "“How beautiful are the feet of those who preach the good news!” — Romans 10:15",
  ],
};

const KO: Strings = {
  appName: "Good News Translator",
  homeSubtitle: "한국어 ↔ 영어 실시간 설교 음성·자막 통역",
  servicesHeading: "방 프리셋",
  roomStandby: "입장 가능",
  codeJoinLabel: "또는 방 코드 직접 입력",
  roomCodePlaceholder: "방 코드 입력",
  joinButton: "참여",
  navHome: "듣기",
  navHost: "송출",
  navPrimary: "주 메뉴",
  skipToContent: "본문으로 건너뛰기",
  presetRoomLabels: {
    sunday: "주일 예배",
    main: "본당 예배",
  },
  hostRoomLabel: "방 코드",
  hostPasscodeLabel: "송출 암호",
  hostPasscodePlaceholder: "방 암호 입력",
  invalidRoomError: "2~32자의 영문 소문자, 숫자, 하이픈만 사용할 수 있습니다.",
  onDeviceNote:
    "AI는 방송실 컴퓨터에서만 로컬 실행되며(API 키 불필요), 청취자는 기기 내장 음성 또는 선택 사항인 부스 음성(Supertonic 3)을 듣습니다. 벤치마크: Apple M5 Pro (24 GB). 브라우저 기본 모드는 Cohere 2.0 Nano + Qwen3-4B(~3.3 GB)를 캐시합니다.",
  liveBadge: "LIVE",
  waitingBadge: "대기 중",
  connectingBadge: "연결 중",
  reconnectingBadge: "재연결 중",
  disconnectedBadge: "연결 끊김",
  offlineError: "연결이 끊겼습니다. 자동으로 다시 연결하는 중…",
  waitingTitle: "예배 시작을 기다리는 중…",
  waitingSubtitle:
    "이 화면을 열어 두시면 설교가 시작되는 즉시 실시간 번역이 표시됩니다.",
  listenersCount: (n) => `${n}명 청취 중`,
  startListening: "음성 듣기",
  listeningActive: "음성 일시 중지",
  audioBlockedBanner: "기기에서 음성 재생이 일시 중지되었습니다.",
  speechUnsupportedBanner:
    "이 브라우저는 음성 재생을 지원하지 않습니다 (자막은 정상 표시).",
  tapToResume: "다시 듣기",
  viewTranslatedOnly: "번역만 보기",
  viewBilingual: "원문 함께 보기",
  ttsPlaybackHint:
    "실시간 듣기와 이전 자막 다시 듣기에 기기 내장 음성을 사용합니다. 추가 다운로드가 필요 없습니다.",
  ttsVoice: "목소리",
  ttsVoiceAuto: "자동",
  ttsVoiceLanguage: "음성 언어",
  ttsVoicePreview: "미리 듣기",
  ttsVoiceStopPreview: "중지",
  ttsSpeed: "속도",
  boothVoiceLabel: "부스 음성 (Supertonic 3)",
  boothVoiceOn: "켜기",
  boothVoiceOff: "끄기",
  boothVoiceHint:
    "방송실 컴퓨터(브라우저 WebGPU 또는 로컬 서버)에서 영어·한국어 음성을 한 번 생성해 모든 휴대전화로 전송합니다.",
  boothVoiceActiveTitle: "부스 음성 재생 중",
  boothVoiceActiveNote:
    "모든 청취자가 동일한 목소리를 듣도록 방송실 음성이 전송됩니다. 속도는 그대로 조절할 수 있습니다.",
  boothVoiceReadyTitle: "부스 음성 준비됨",
  boothVoiceReadyNote:
    "음성 듣기를 눌러 방송실 음성을 들으세요. 속도는 그대로 조절할 수 있습니다.",
  supertonicVoiceLabels: {
    M1: "M1 — 남성 (활기찬)",
    M2: "M2 — 남성 (깊고 차분한)",
    M3: "M3 — 남성 (신뢰감 있는)",
    M4: "M4 — 남성 (부드러운)",
    M5: "M5 — 남성 (따뜻한)",
    F1: "F1 — 여성 (또렷한)",
    F2: "F2 — 여성 (차분한)",
    F3: "F3 — 여성 (밝은)",
    F4: "F4 — 여성 (온화한)",
    F5: "F5 — 여성 (따뜻한)",
  },
  localTtsUrl: "로컬 TTS URL",
  preparingModels: "모델 준비 중…",
  downloadingModel: (label) => `${label} 다운로드 중…`,
  loadingCachedModel: (label) => `${label} 불러오는 중…`,
  initializingModel: (label) => `${label} 초기화 중…`,
  modelCacheWarning:
    "모델 캐시 불가 (시크릿·HTTP·용량 부족) — 새로고침 시 재다운로드될 수 있습니다.",
  catchUpSkipped: (n) => `실시간 동기화됨 (${n}문장 건너뜀)`,
  copyTranscript: "복사",
  copied: "복사됨",
  downloadTxt: ".txt 저장",
  downloadMd: ".md 저장",
  exportTranscript: "자막 내보내기",
  jumpToLive: "최신 자막으로",
  replaySegment: "번역 다시 듣기",
  stopReplaySegment: "다시 듣기 중지",
  noTranscriptYet: "설교가 시작되면 번역된 자막이 여기에 표시됩니다.",
  transcriptTitle: "자막 기록",
  hostConsoleTitle: "송출",
  hostSetupBackLabel: "방 목록으로 돌아가기",
  navRooms: "방",
  resizeSidePanel: "사이드 패널 너비 조절",
  expandPanel: "패널 펼치기",
  collapsePanel: "패널 접기",
  expandShort: "펼치기",
  collapseShort: "접기",
  hostPresetsTitle: "프리셋",
  newRoom: "새 방",
  hostRoomDetailsTitle: "방 정보",
  hostedRoomsTitle: "운영 중인 방",
  sortRoomsNewest: "최신 생성순",
  sortRoomsOldest: "오래된 순",
  noActiveRooms: "운영 중인 방이 없습니다.",
  roomsExpireNote: (hours) =>
    `운영 중인 방은 호스트 연결 없이 ${hours}시간 비활성 시 자동 만료·삭제됩니다.`,
  refreshRooms: "새로고침",
  rejoinRoomButton: "방 다시 입장",
  deleteShort: "삭제",
  deleteAllRooms: "모든 방 삭제",
  deleteAllShort: "전체 삭제",
  confirmDeleteRoom: (roomId) =>
    `/${roomId} 방을 삭제하시겠습니까? 청취자 자막이 지워지고 이 방 코드가 해제됩니다.`,
  confirmDeleteAllRooms: (count) =>
    `인증된 방 ${count}개를 모두 삭제하시겠습니까? 청취자 자막이 지워지고 방 코드가 해제됩니다.`,
  roomPasscodeRequired: "암호 필요",
  segmentsCount: (n) => `${n}문장`,
  roomHostedHint: (roomId, status, listeners) =>
    `/${roomId} 방이 이미 운영 중입니다 (${status} · ${listeners}명 청취 중). 다시 입장하려면 암호를 입력하세요.`,
  roomUnlockedHint: (roomId) =>
    `/${roomId} 방이 이 브라우저에서 인증되어 있습니다.`,
  hostAudioShort: "오디오",
  hostAiShort: "AI",
  hostGlossaryShort: "용어집",
  audioInputSection: "마이크",
  hostComposerTitle: "텍스트 직접 전송",
  confirmEndService: "실시간 예배 송출을 종료하고 마이크를 끄시겠습니까?",
  confirmClearTranscript: "이 방의 모든 자막 기록을 지우시겠습니까?",
  readingModeLabel: "자막 표시",
  displaySettings: "화면",
  moreActions: "더보기",
  textSizeLabel: "글자 크기",
  decreaseTextSize: "글자 크기 줄이기",
  increaseTextSize: "글자 크기 키우기",
  shareRoom: "QR 공유",
  copyLink: "링크 복사",
  micLabel: "마이크 입력",
  defaultMic: "기본 마이크",
  rawAudioLabel: "사운드보드 직결 (원본 오디오)",
  rawAudioHint:
    "기본값은 또렷한 한국어 인식을 위해 에코 제거/노이즈 억제를 끕니다. USB 믹서는 켜서 자동 게인까지 끄세요.",
  startMic: "마이크 시작",
  stopMic: "마이크 중지",
  aiModeLabel: "AI 모드",
  aiModeBrowser: "브라우저 (WebGPU)",
  aiModeLocal: "로컬 서버",
  browserPresetLabel: "품질 프리셋",
  presetDefault: "기본",
  presetDefaultHint:
    "Cohere 2.0 Nano (q4f16) + Qwen3-4B-Instruct (~3.3 GB 캐시) 및 백그라운드 로드되는 Supertonic 3 부스 음성(~0.4 GB). 권장 사양: 16 GB+ Apple Silicon Mac 또는 WebGPU GPU. 설교 주제·맞춤 용어집·오인식 보정·이전 문장 문맥 지원.",
  aiModelsInfoHeading: "모델 정보",
  webGpuRequiredHint: "WebGPU 필요 (Chrome/Edge) — 로컬 서버를 사용하세요.",
  localSttUrl: "로컬 STT URL",
  localSttModel: "로컬 STT 모델",
  localTranslateUrl: "로컬 LLM URL",
  localTranslateModel: "로컬 LLM 모델",
  localTranslateModelPlaceholder: "비워 두면 llama-server 로드 모델 자동 사용",
  testConnection: "테스트",
  localStartHeading: "로컬 서버 시작",
  localPresetLabel: "로컬 서버 프리셋",
  localPresetLabels: {
    auto: "자동 (권장)",
    light: "가벼움 — 8–16 GB",
    balanced: "균형 — 24 GB Mac",
    best: "최고 — 32 GB+ Mac",
  },
  localAutoTierColumns: {
    ram: "RAM",
    preset: "프리셋",
    stt: "STT",
    llm: "LLM",
  },
  localAutoTierPresets: {
    light: "가벼움",
    balanced: "균형",
    best: "최고",
  },
  localPresetAutoShort: "자동",
  openAiSettings: "AI 설정 열기",
  localStartHint: (preset) =>
    preset === "best"
      ? "32 GB+ Mac (~17.2 GB 와이어드). Cohere 2.0 STT, Gemma 4 26B UD-IQ4_XS LLM, Supertonic 3 TTS를 시작합니다."
      : preset === "balanced"
        ? "24 GB Mac (~14.2 GB 와이어드). Cohere 2.0 STT, Gemma 4 26B UD-Q2_K_XL LLM, Supertonic 3 TTS를 시작합니다."
        : preset === "light"
          ? "8–16 GB 노트북/데스크톱 (~4.1 GB 와이어드). Cohere 2.0 Nano STT, Qwen3-4B LLM, Supertonic 3 TTS를 시작합니다."
          : "이 컴퓨터의 프로젝트 폴더에서 실행하면 메모리에 맞춰 자동 선택되며(모두 Supertonic 3 TTS 포함), 준비되면 바로 연결됩니다.",
  localMacAppHintPrefix: "Mac에서는 터미널 없이 바로 시작할 수 있습니다:",
  localMacAppLink: "macOS 메뉴 막대 앱 (.dmg)",
  localStatusChecking: "확인 중…",
  localStatusReady: "연결됨",
  localStatusLoading: "모델 로딩 중…",
  localStatusDownloading: "모델 다운로드 중…",
  localStatusOffline: "실행 중 아님",
  localStatusBlocked: "연결 불가 / 차단됨",
  localStatusInvalidUrl: "잘못된 URL",
  localTtsBrowserFallback: "브라우저 (Supertonic 3)",
  localNetworkBlockedHint:
    "local-ai가 실행 중이라면 사이트 설정(주소창 아이콘)에서 로컬 네트워크뿐 아니라 기기의 앱(Apps on device)을 허용하거나 http://localhost:8787/host 를 여세요.",
  localAdvancedToggle: "고급 설정",
  thisServiceHeading: "이번 예배",
  clearWeekly: "초기화",
  confirmClearWeekly:
    "이번 예배의 설교 주제, 메모, 주간 용어를 지우시겠습니까? 교회 기본 용어집은 유지됩니다.",
  sermonTopicLabel: "설교 주제 / 성경 본문 (선택)",
  sermonTopicPlaceholder: "예: 에베소서 2장 — 구원은 하나님의 은혜",
  sermonNotesLabel: "설교 메모 / 개요 (선택)",
  sermonNotesPlaceholder:
    "간단한 배경 요점이나 핵심 구절 (참고용이며 원문에 없는 내용은 추가되지 않습니다)",
  weeklyGlossaryLabel: "이번 주 용어 (교회 용어집보다 우선)",
  weeklyGlossaryPlaceholder:
    "정목사님 = Pastor Jung\n사랑의교회 = Sarang Church\n스바냐 = Zephaniah",
  churchGlossaryHeading: "교회 용어집",
  glossaryLabel: "고정 이름, 교회명, 선호 번역",
  glossaryPlaceholder:
    "은혜 = grace\n에베소서 = Ephesians\n김목사님 = Pastor Kim",
  glossaryStarterHint: (termCount, bookCount) =>
    `성경 ${bookCount}권(약칭 포함) 및 개역한글/개역개정 ↔ NIV/ESV 교회·신학 용어 ${termCount}개가 자동 포함됩니다. 이번 주 용어가 교회 용어집보다 우선합니다.`,
  glossaryColTerm: "용어",
  glossaryColTranslation: "번역",
  glossaryAddText: "편집",
  glossaryViewTable: "표로 보기",
  glossaryImport: "가져오기",
  glossaryExport: "내보내기",
  confirmImportGlossary:
    "이 .txt 파일의 내용으로 교회 용어집을 덮어쓰시겠습니까?",
  glossaryImportEmptyError:
    "파일에서 유효한 용어를 찾을 수 없습니다 (한 줄에 '용어 = 번역' 형식).",
  glossaryImportTooLargeError: "파일이 너무 큽니다 (최대 128 KB).",
  glossaryImportTruncatedNote:
    "2,000자 제한에 맞춰 마지막 완전한 항목까지만 가져왔습니다.",
  glossarySearchPlaceholder: "용어 검색…",
  glossaryNoMatches: "일치하는 용어가 없습니다.",
  glossaryCategoryLabel: "분류",
  glossaryCategoryAll: "전체 분류",
  glossaryCategoryCustom: "사용자 지정",
  glossaryCategoryTheology: "신학·성경",
  glossaryCategoryWorship: "예배·교회",
  glossaryCategoryPeople: "인물·지명",
  glossaryCategoryBooks: "성경 66권",
  glossaryBadgeWeekly: "주간",
  glossaryBadgeChurch: "교회",
  micPausedBadge: "일시 중지",
  checkNow: "지금 확인",
  cancel: "취소",
  switchToBrowser: "브라우저로 전환",
  switchToBrowserDownload: "브라우저로 전환 (~3.3 GB)",
  switchToLocal: "로컬 서버로 전환",
  localCheckingBanner: (micActive) =>
    micActive ? "마이크 일시 중지 — 로컬 서버 확인 중…" : "로컬 서버 확인 중…",
  localLoadingBanner: (target, phase, micActive) => {
    const label = KO_LOCAL_TARGET[target];
    const action = phase === "downloading" ? "다운로드" : "로딩";
    return micActive
      ? `마이크 일시 중지 — ${label} ${action} 중 (자동 재개)`
      : `${label} ${action} 중…`;
  },
  localUnreachableBanner: (target, isHttps, micActive) => {
    const label = KO_LOCAL_TARGET[target];
    const prefix = micActive ? "마이크 일시 중지 — " : "";
    return isHttps
      ? `${prefix}${label} 연결 불가 — local-ai 실행·기기의 앱 허용`
      : `${prefix}${label} 오프라인 — bun run local-ai 실행`;
  },
  localInvalidUrlBanner: (target, micActive) =>
    `${micActive ? "마이크 일시 중지 — " : ""}${KO_LOCAL_TARGET[target]} URL이 올바르지 않습니다.`,
  localHardErrorBanner: (stage, detail, micActive) =>
    `${micActive ? "마이크 일시 중지 — " : ""}로컬 ${stage === "stt" ? "STT" : "LLM"} 오류: ${detail}`,
  localLineSkippedNotice: (stage, kind) =>
    kind === "empty"
      ? "로컬 번역 응답이 비어 건너뛰었습니다."
      : `로컬 ${stage === "stt" ? "STT" : "LLM"} 시간 초과로 건너뛰었습니다.`,
  browserMicPausedBanner: (statusText) =>
    `마이크 일시 중지 — ${statusText} (자동 재개)`,
  browserPreloadErrorBanner: (reason, micActive) =>
    `${micActive ? "마이크 일시 중지 — " : ""}브라우저 모델 로드 실패: ${reason}`,
  browserTtsErrorBanner: (reason) => `부스 음성 로드 실패: ${reason}`,
  handoffToBrowserBanner: (statusText) =>
    `브라우저 전환 중 — ${statusText} (로컬 유지 중)`,
  handoffToLocalCheckingBanner:
    "로컬 전환 중 — 연결 확인 중… (브라우저 유지 중)",
  handoffToLocalLoadingBanner: (target, phase) => {
    const action = phase === "downloading" ? "다운로드" : "로딩";
    return `로컬 전환 중 — ${KO_LOCAL_TARGET[target]} ${action} 중 (브라우저 유지 중)`;
  },
  handoffToLocalUnreachableBanner: (target, isHttps) =>
    isHttps
      ? `${KO_LOCAL_TARGET[target]} 오프라인 — local-ai 실행·기기의 앱 허용 (브라우저 유지 중)`
      : `${KO_LOCAL_TARGET[target]} 오프라인 — bun run local-ai 실행 (브라우저 유지 중)`,
  handoffToLocalErrorBanner: (detail) =>
    `로컬 전환 중 — ${detail} (브라우저 유지 중)`,
  handoffToBrowserFailedBanner: (reason) =>
    `브라우저 전환 실패 (${reason}) — 로컬 유지`,
  retry: "재시도",
  dismiss: "닫기",
  direction: "번역 방향",
  sourceLangLabel: "원본 언어",
  targetLangLabel: "번역 언어",
  swapDirection: "언어 맞바꾸기",
  textInputPlaceholder: "성경 구절이나 광고를 입력해 번역 및 전송…",
  textInputWaitingPlaceholder: "번역 모델 준비 중… (미리 입력할 수 있습니다)",
  sendText: "전송",
  modelsReady: "모델 준비 완료",
  translatorEngine: "번역 엔진",
  clearTranscript: "지우기",
  startService: "송출 시작",
  endService: "종료",
  passcodeUnlockedPlaceholder: "이 브라우저에서 인증됨",
  switchUiLang: "Switch to English",
  switchUiLangShort: "EN",
  homeBackLabel: "홈으로 돌아가기",
  switchToLight: "라이트 테마로 전환",
  switchToDark: "다크 테마로 전환",
  listeningStatus: "듣는 중…",
  translatingStatus: "번역 중…",
  shareTitle: "공유",
  qrCaption: "스마트폰으로 스캔해 실시간 번역을 들으세요.",
  printQr: "QR 인쇄",
  close: "닫기",
  hostErrorNoMic: "마이크 권한이 거부되었거나 장치를 사용할 수 없습니다.",
  passcodeRequiredError: "방에 다시 입장하려면 암호를 입력해 주세요.",
  passcodeMismatch: "방에 연결하지 못했습니다. 암호를 확인해 주세요.",
  roomClaimNetworkError:
    "서버에 연결할 수 없습니다. 네트워크 상태를 확인 후 다시 시도해 주세요.",
  infoButton: "정보",
  infoTitle: "정보",
  licensesModelsHeading: "기기 내 AI 모델",
  licensesLibrariesHeading: "오픈소스 소프트웨어",
  licensesColName: "이름",
  licensesColRole: "용도",
  licensesColCreator: "제작",
  licensesColHardware: "권장 사양",
  licensesColLicense: "라이선스",
  modelRole: {
    "cohere-2": "음성 인식 (STT)",
    "qwen3-4b": "번역 (LLM)",
    "gemma4-26b": "번역 (LLM)",
    "supertonic-3": "음성 합성 (TTS)",
    "silero-vad": "음성 감지 (VAD)",
  },
  modelHardware: {
    "cohere-2": "Nano: 8–16 GB · 전체: 24 GB+ GPU",
    "qwen3-4b": "8–16 GB 로컬 · 16 GB+ WebGPU",
    "gemma4-26b": "24 GB+ Mac (균형 / 최고)",
    "supertonic-3": "WebGPU 또는 GPU/CPU (~0.4 GB)",
    "silero-vad": "모든 CPU (WASM)",
  },
  footerVerses: [
    "“그러므로 믿음은 들음에서 나며 들음은 그리스도의 말씀으로 말미암았느니라.” — 로마서 10:17",
    "“아름답도다 좋은 소식을 전하는 자들의 발이여.” — 로마서 10:15",
  ],
};

const STORAGE_KEY = "gnt-ui-lang";

export function getInitialUiLang(): UiLang {
  const saved = readStorage(STORAGE_KEY);
  if (saved === "en" || saved === "ko") return saved;
  return navigator.language.toLowerCase().startsWith("ko") ? "ko" : "en";
}

export function saveUiLang(lang: UiLang): void {
  writeStorage(STORAGE_KEY, lang);
}

export function getStrings(lang: UiLang): Strings {
  return lang === "ko" ? KO : EN;
}
