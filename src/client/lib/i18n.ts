import type { PresetRoomId } from "../../shared/protocol.ts";
import type { LocalLlmPreset, LocalLoadingPhase } from "./host-ai.ts";

export type UiLang = "en" | "ko";
export type LocalTarget = "both" | "stt" | "translate";

export type ModelCreditKey =
  "whisper-turbo" | "cohere-2" | "qwen3-4b" | "gemma4-26b" | "silero-vad";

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
  ttsSpeed: string;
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
  refreshRooms: string;
  rejoinRoomButton: string;
  deleteShort: string;
  deleteAllRooms: string;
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
  audioSettings: string;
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
  webGpuRequiredHint: string;
  localSttUrl: string;
  localSttModel: string;
  localLlmPresetLabel: string;
  localLlmPresetLabels: Record<LocalLlmPreset, string>;
  localTranslateUrl: string;
  localTranslateModel: string;
  localTranslateModelPlaceholder: string;
  testConnection: string;
  localSetupHint: (preset: LocalLlmPreset) => string;
  localStatusChecking: string;
  localStatusReady: string;
  localStatusLoading: string;
  localStatusDownloading: string;
  localStatusOffline: string;
  localStatusBlocked: string;
  localStatusInvalidUrl: string;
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
  licensesColCreator: string;
  licensesColHardware: string;
  licensesColLicense: string;
  modelHardwareNote: string;
  modelHardware: Record<ModelCreditKey, string>;
  footerVerses: readonly string[];
}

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
    "STT and translation run locally on the AV booth computer, and phones speak live translations using their built-in voice — no cloud API keys or phone downloads needed.",
  liveBadge: "LIVE",
  waitingBadge: "Waiting",
  connectingBadge: "Connecting",
  reconnectingBadge: "Reconnecting",
  offlineError: "Connection lost. Retrying automatically…",
  waitingTitle: "Waiting for service to begin…",
  waitingSubtitle:
    "Keep this page open. Live translation will appear here as soon as the speaker begins.",
  listenersCount: (n) => `${n} listening`,
  startListening: "Start Listening",
  listeningActive: "Audio On",
  audioBlockedBanner: "Audio was paused by your device.",
  speechUnsupportedBanner:
    "Device voice playback is not supported in this browser. Live captions will continue normally.",
  tapToResume: "Resume",
  viewTranslatedOnly: "Translated only",
  viewBilingual: "Bilingual",
  ttsPlaybackHint:
    "Uses your device's built-in voice for live listening and line replay — no audio download needed.",
  ttsVoice: "Voice",
  ttsVoiceAuto: "Auto",
  ttsSpeed: "Speed",
  preparingModels: "Preparing models…",
  downloadingModel: (label) => `Downloading ${label}…`,
  loadingCachedModel: (label) => `Loading ${label} from cache…`,
  initializingModel: (label) => `Initializing ${label}…`,
  modelCacheWarning:
    "Browser storage could not cache AI models (private window, non-HTTPS address, or low disk space). Models may re-download after reload.",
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
  refreshRooms: "Refresh",
  rejoinRoomButton: "Rejoin Room",
  deleteShort: "Delete",
  deleteAllRooms: "Delete all rooms",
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
  audioSettings: "Audio",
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
    "Whisper Turbo (fp16/q4f16) + Qwen3-4B-Instruct (~4.36 GB DL, ~4.19 GB cached). Recommended: 16 GB+ Apple Silicon Mac or WebGPU GPU. Supports sermon topic, custom/matched glossary, typo recovery & prior-line continuity.",
  webGpuRequiredHint:
    "Browser mode requires WebGPU (Chrome/Edge on Mac/PC). Switch to Local Server or use a WebGPU browser.",
  localSttUrl: "Local STT URL",
  localSttModel: "Local STT model",
  localLlmPresetLabel: "Local LLM",
  localLlmPresetLabels: {
    "gemma4-26b-a4b": "Gemma 4 26B-A4B MoE — 24 GB Mac (Default, Best)",
    "qwen3-4b": "Qwen3-4B-Instruct — 8–16 GB (Fastest)",
  },
  localTranslateUrl: "Local LLM URL",
  localTranslateModel: "Local LLM model",
  localTranslateModelPlaceholder: "Blank = auto-use loaded llama-server model",
  testConnection: "Test",
  localSetupHint: (preset) =>
    preset === "gemma4-26b-a4b"
      ? "Recommended: 24 GB+ Apple Silicon Mac (~17.3 GB RAM). Run bun run local-ai on this computer to start Cohere 2.0 STT (:8081) and Gemma 4 26B-A4B (:8080)."
      : `Recommended: 8–16 GB laptop/desktop (~4.0 GB RAM with Nano STT). Run STT_PRESET=cohere-transcribe-2.0-nano LLM_PRESET=${preset} bun run local-ai to start local STT (:8081) and Qwen3-4B (:8080).`,
  localStatusChecking: "Checking…",
  localStatusReady: "Ready",
  localStatusLoading: "Loading model…",
  localStatusDownloading: "Downloading models…",
  localStatusOffline: "Not running",
  localStatusBlocked: "Unreachable / blocked",
  localStatusInvalidUrl: "Invalid URL",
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
  glossaryAddText: "Edit terms",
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
  switchToBrowserDownload: "Switch to Browser (~4.4 GB)",
  switchToLocal: "Switch to Local Server",
  localCheckingBanner: (micActive) =>
    micActive
      ? "Mic paused — checking local AI server. Level meter is live; translation will start automatically once ready."
      : "Checking local AI server…",
  localLoadingBanner: (target, phase, micActive) => {
    const label =
      target === "both"
        ? "Local STT & LLM"
        : target === "stt"
          ? "Local STT"
          : "Local LLM";
    const action =
      phase === "downloading" ? "downloading models" : "loading models";
    return micActive
      ? `Mic paused — ${label} is ${action}. Level meter is live; translation will start automatically once ready.`
      : `${label} is ${action}. Checking automatically…`;
  },
  localUnreachableBanner: (target, isHttps, micActive) => {
    const label =
      target === "both"
        ? "Local STT & LLM"
        : target === "stt"
          ? "Local STT"
          : "Local LLM";
    if (isHttps) {
      return micActive
        ? `Mic paused — cannot reach ${label}. Make sure bun run local-ai is running and allow "Apps on device" in Site settings; translation will resume automatically.`
        : `Cannot reach ${label}. Start bun run local-ai and allow "Apps on device" in Site settings (address bar icon).`;
    }
    return micActive
      ? `Mic paused — ${label} is not running. Start it with bun run local-ai; translation will resume automatically.`
      : `${label} is not running. Start it with bun run local-ai on this computer.`;
  },
  localInvalidUrlBanner: (target, micActive) => {
    const label =
      target === "both"
        ? "Local STT & LLM"
        : target === "stt"
          ? "Local STT"
          : "Local LLM";
    return `${micActive ? "Mic paused — " : ""}${label} URL is invalid. Use http://localhost:<port>/v1 or https:// in AI settings.`;
  },
  localHardErrorBanner: (stage, detail, micActive) =>
    `${micActive ? "Mic paused — " : ""}Local ${stage === "stt" ? "speech recognition" : "translation"} failed (${detail}). Check the server or model name in AI settings.`,
  localLineSkippedNotice: (stage, kind) =>
    kind === "empty"
      ? "Local translation returned an empty response — that line was skipped."
      : `Local ${stage === "stt" ? "speech recognition" : "translation"} timed out — that line was skipped.`,
  browserMicPausedBanner: (statusText) =>
    `Mic paused — ${statusText}. Level meter is live; translation will start automatically once ready.`,
  browserPreloadErrorBanner: (reason, micActive) =>
    `${micActive ? "Mic paused — " : ""}Failed to load Browser models: ${reason}`,
  handoffToBrowserBanner: (statusText) =>
    `Switching to Browser — ${statusText} (still translating on Local Server)`,
  handoffToLocalCheckingBanner:
    "Switching to Local Server — checking connection (still translating on Browser)…",
  handoffToLocalLoadingBanner: (target, phase) => {
    const label =
      target === "both"
        ? "Local STT & LLM"
        : target === "stt"
          ? "Local STT"
          : "Local LLM";
    const action =
      phase === "downloading" ? "downloading models" : "loading models";
    return `Switching to Local Server — ${label} is ${action} (still translating on Browser)`;
  },
  handoffToLocalUnreachableBanner: (target, isHttps) => {
    const label =
      target === "both"
        ? "Local STT & LLM"
        : target === "stt"
          ? "Local STT"
          : "Local LLM";
    return isHttps
      ? `Switching to Local Server — waiting for ${label} (still translating on Browser). Start bun run local-ai and allow "Apps on device" in Site settings.`
      : `Switching to Local Server — waiting for ${label} (still translating on Browser). Start bun run local-ai on this computer.`;
  },
  handoffToLocalErrorBanner: (detail) =>
    `Switching to Local Server — ${detail} (still translating on Browser)`,
  handoffToBrowserFailedBanner: (reason) =>
    `Couldn't switch to Browser (${reason}) — staying on Local Server.`,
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
  licensesColCreator: "Creator",
  licensesColHardware: "Hardware",
  licensesColLicense: "License",
  modelHardwareNote:
    "Booth computer only — listener phones run no AI. Benchmarks measured on Apple M5 Pro (24 GB). Browser Default loads Whisper Turbo + Qwen3-4B together (~4.19 GB cached).",
  modelHardware: {
    "whisper-turbo": "16 GB+ · WebGPU",
    "cohere-2": "24 GB+ (Nano: 8–16 GB)",
    "qwen3-4b": "8–16 GB local · 16 GB+ WebGPU",
    "gemma4-26b": "24 GB+ Mac",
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
    "음성 인식·번역은 방송실 컴퓨터에서 로컬로 실행되며, 성도 기기에서는 내장 음성으로 번역을 읽어 줍니다. 클라우드 API 키나 다운로드가 필요 없습니다.",
  liveBadge: "LIVE",
  waitingBadge: "대기 중",
  connectingBadge: "연결 중",
  reconnectingBadge: "재연결 중",
  offlineError: "연결이 끊겼습니다. 자동으로 다시 연결하는 중…",
  waitingTitle: "예배 시작을 기다리는 중…",
  waitingSubtitle:
    "이 화면을 열어 두시면 설교가 시작되는 즉시 실시간 번역이 표시됩니다.",
  listenersCount: (n) => `${n}명 청취 중`,
  startListening: "듣기 시작",
  listeningActive: "음성 재생 중",
  audioBlockedBanner: "기기에서 음성 재생이 일시 중지되었습니다.",
  speechUnsupportedBanner:
    "이 브라우저에서는 기기 음성 재생을 지원하지 않습니다. 실시간 자막은 정상 표시됩니다.",
  tapToResume: "다시 듣기",
  viewTranslatedOnly: "번역만 보기",
  viewBilingual: "원문 함께 보기",
  ttsPlaybackHint:
    "실시간 듣기와 이전 자막 다시 듣기에 기기 내장 음성을 사용합니다. 추가 다운로드가 필요 없습니다.",
  ttsVoice: "목소리",
  ttsVoiceAuto: "자동",
  ttsSpeed: "속도",
  preparingModels: "모델 준비 중…",
  downloadingModel: (label) => `${label} 다운로드 중…`,
  loadingCachedModel: (label) => `캐시에서 ${label} 불러오는 중…`,
  initializingModel: (label) => `${label} 초기화 중…`,
  modelCacheWarning:
    "브라우저 저장소에 AI 모델을 캐시할 수 없습니다 (시크릿 창, 비HTTPS 주소 또는 저장 공간 부족). 새로고침 시 모델을 다시 다운로드할 수 있습니다.",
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
  refreshRooms: "새로고침",
  rejoinRoomButton: "방 다시 입장",
  deleteShort: "삭제",
  deleteAllRooms: "모든 방 삭제",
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
  audioSettings: "음성",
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
    "Whisper Turbo (fp16/q4f16) + Qwen3-4B-Instruct (~4.36 GB 다운로드, ~4.19 GB 캐시). 권장 사양: 16 GB+ Apple Silicon Mac 또는 WebGPU GPU. 설교 주제·맞춤 용어집·오인식 보정·이전 문장 문맥 지원.",
  webGpuRequiredHint:
    "브라우저 모드는 WebGPU가 필요합니다 (Mac/PC Chrome·Edge). 로컬 서버로 전환하거나 WebGPU 브라우저를 사용하세요.",
  localSttUrl: "로컬 STT URL",
  localSttModel: "로컬 STT 모델",
  localLlmPresetLabel: "로컬 LLM",
  localLlmPresetLabels: {
    "gemma4-26b-a4b": "Gemma 4 26B-A4B MoE — 24 GB Mac (기본, 최고)",
    "qwen3-4b": "Qwen3-4B-Instruct — 8–16 GB (가장 빠름)",
  },
  localTranslateUrl: "로컬 LLM URL",
  localTranslateModel: "로컬 LLM 모델",
  localTranslateModelPlaceholder: "비워 두면 llama-server 로드 모델 자동 사용",
  testConnection: "테스트",
  localSetupHint: (preset) =>
    preset === "gemma4-26b-a4b"
      ? "권장 사양: 24 GB+ Apple Silicon Mac (~17.3 GB RAM). 이 컴퓨터에서 bun run local-ai 를 실행하면 Cohere 2.0 STT(:8081)와 Gemma 4 26B-A4B(:8080)가 시작됩니다."
      : `권장 사양: 8–16 GB 노트북/데스크톱 (Nano STT 기준 ~4.0 GB RAM). STT_PRESET=cohere-transcribe-2.0-nano LLM_PRESET=${preset} bun run local-ai 를 실행하면 로컬 STT(:8081)와 Qwen3-4B(:8080)가 시작됩니다.`,
  localStatusChecking: "확인 중…",
  localStatusReady: "연결됨",
  localStatusLoading: "모델 로딩 중…",
  localStatusDownloading: "모델 다운로드 중…",
  localStatusOffline: "실행 중 아님",
  localStatusBlocked: "연결 불가 / 차단됨",
  localStatusInvalidUrl: "잘못된 URL",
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
  switchToBrowserDownload: "브라우저로 전환 (~4.4 GB)",
  switchToLocal: "로컬 서버로 전환",
  localCheckingBanner: (micActive) =>
    micActive
      ? "마이크 일시 중지 — 로컬 AI 서버를 확인 중입니다. 입력 레벨은 활성화되어 있으며 준비되면 자동으로 번역을 시작합니다."
      : "로컬 AI 서버 확인 중…",
  localLoadingBanner: (target, phase, micActive) => {
    const label =
      target === "both"
        ? "로컬 STT 및 LLM"
        : target === "stt"
          ? "로컬 STT"
          : "로컬 LLM";
    const action =
      phase === "downloading"
        ? "모델을 다운로드하는 중입니다"
        : "모델을 불러오는 중입니다";
    return micActive
      ? `마이크 일시 중지 — ${label}에서 ${action}. 준비되면 자동으로 번역을 시작합니다.`
      : `${label}에서 ${action}. 자동으로 확인 중…`;
  },
  localUnreachableBanner: (target, isHttps, micActive) => {
    const label =
      target === "both"
        ? "로컬 STT 및 LLM"
        : target === "stt"
          ? "로컬 STT"
          : "로컬 LLM";
    if (isHttps) {
      return micActive
        ? `마이크 일시 중지 — ${label}에 연결할 수 없습니다. bun run local-ai 실행 여부와 사이트 설정의 "기기의 앱(Apps on device)" 허용을 확인하세요. 연결되면 자동으로 재개됩니다.`
        : `${label}에 연결할 수 없습니다. bun run local-ai를 실행하고 주소창 사이트 설정에서 "기기의 앱(Apps on device)"을 허용하세요.`;
    }
    return micActive
      ? `마이크 일시 중지 — ${label}가 실행 중이 아닙니다. bun run local-ai로 시작하면 자동으로 번역을 재개합니다.`
      : `${label}가 실행 중이 아닙니다. 이 컴퓨터에서 bun run local-ai를 실행하세요.`;
  },
  localInvalidUrlBanner: (target, micActive) => {
    const label =
      target === "both"
        ? "로컬 STT 및 LLM"
        : target === "stt"
          ? "로컬 STT"
          : "로컬 LLM";
    return `${micActive ? "마이크 일시 중지 — " : ""}${label} URL이 올바르지 않습니다. AI 설정에서 http://localhost:<포트>/v1 또는 https:// 주소를 입력하세요.`;
  },
  localHardErrorBanner: (stage, detail, micActive) =>
    `${micActive ? "마이크 일시 중지 — " : ""}로컬 ${stage === "stt" ? "음성 인식" : "번역"} 오류 (${detail}). AI 설정에서 서버와 모델 이름을 확인하세요.`,
  localLineSkippedNotice: (stage, kind) =>
    kind === "empty"
      ? "로컬 번역 응답이 비어 있어 해당 문장을 건너뛰었습니다."
      : `로컬 ${stage === "stt" ? "음성 인식" : "번역"} 시간이 초과되어 해당 문장을 건너뛰었습니다.`,
  browserMicPausedBanner: (statusText) =>
    `마이크 일시 중지 — ${statusText}. 준비되면 자동으로 번역을 시작합니다.`,
  browserPreloadErrorBanner: (reason, micActive) =>
    `${micActive ? "마이크 일시 중지 — " : ""}브라우저 모델 로드 실패: ${reason}`,
  handoffToBrowserBanner: (statusText) =>
    `브라우저로 전환 준비 중 — ${statusText} (로컬 서버로 계속 번역 중)`,
  handoffToLocalCheckingBanner:
    "로컬 서버로 전환 준비 중 — 연결 확인 중 (브라우저로 계속 번역 중)…",
  handoffToLocalLoadingBanner: (target, phase) => {
    const label =
      target === "both"
        ? "로컬 STT 및 LLM"
        : target === "stt"
          ? "로컬 STT"
          : "로컬 LLM";
    const action =
      phase === "downloading" ? "모델을 다운로드하는 중" : "모델을 불러오는 중";
    return `로컬 서버로 전환 준비 중 — ${label}에서 ${action} (브라우저로 계속 번역 중)`;
  },
  handoffToLocalUnreachableBanner: (target, isHttps) => {
    const label =
      target === "both"
        ? "로컬 STT 및 LLM"
        : target === "stt"
          ? "로컬 STT"
          : "로컬 LLM";
    return isHttps
      ? `로컬 서버로 전환 준비 중 — ${label} 대기 중 (브라우저로 계속 번역 중). bun run local-ai 실행 및 사이트 설정 "기기의 앱" 허용을 확인하세요.`
      : `로컬 서버로 전환 준비 중 — ${label} 대기 중 (브라우저로 계속 번역 중). 이 컴퓨터에서 bun run local-ai를 실행하세요.`;
  },
  handoffToLocalErrorBanner: (detail) =>
    `로컬 서버로 전환 준비 중 — ${detail} (브라우저로 계속 번역 중)`,
  handoffToBrowserFailedBanner: (reason) =>
    `브라우저로 전환하지 못했습니다 (${reason}) — 로컬 서버를 유지합니다.`,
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
  licensesColCreator: "제작",
  licensesColHardware: "권장 사양",
  licensesColLicense: "라이선스",
  modelHardwareNote:
    "송출 컴퓨터 기준이며 청취자 휴대전화에서는 AI가 실행되지 않습니다. 벤치마크 기준: Apple M5 Pro (24 GB). 브라우저 기본 모드는 Whisper Turbo + Qwen3-4B(~4.19 GB 캐시)를 함께 로드합니다.",
  modelHardware: {
    "whisper-turbo": "16 GB+ · WebGPU",
    "cohere-2": "24 GB+ (Nano: 8–16 GB)",
    "qwen3-4b": "8–16 GB 로컬 · 16 GB+ WebGPU",
    "gemma4-26b": "24 GB+ Mac",
    "silero-vad": "모든 CPU (WASM)",
  },
  footerVerses: [
    "“그러므로 믿음은 들음에서 나며 들음은 그리스도의 말씀으로 말미암았느니라.” — 로마서 10:17",
    "“아름답도다 좋은 소식을 전하는 자들의 발이여.” — 로마서 10:15",
  ],
};

const STORAGE_KEY = "gnt-ui-lang";

export function getInitialUiLang(): UiLang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "en" || saved === "ko") return saved;
  } catch {
    // Storage may be unavailable in private contexts.
  }
  return navigator.language.toLowerCase().startsWith("ko") ? "ko" : "en";
}

export function saveUiLang(lang: UiLang): void {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // Ignore storage write errors.
  }
}

export function getStrings(lang: UiLang): Strings {
  return lang === "ko" ? KO : EN;
}
