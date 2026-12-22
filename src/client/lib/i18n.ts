import type { PresetRoomId } from "../../shared/protocol.ts";
import type { LocalLlmPreset } from "./host-ai.ts";

export type UiLang = "en" | "ko";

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
  tapToResume: string;
  viewTranslatedOnly: string;
  viewBilingual: string;
  audioSettings: string;
  ttsEngine: string;
  ttsBroadcastShort: string;
  ttsDeviceShort: string;
  ttsBroadcastHint: string;
  ttsDeviceHint: string;
  ttsPlaybackHint: string;
  ttsVoice: string;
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
  expandNav: string;
  collapseNav: string;
  hostPresetsTitle: string;
  newRoom: string;
  hostRoomDetailsTitle: string;
  hostedRoomsTitle: string;
  sortRoomsNewest: string;
  sortRoomsOldest: string;
  noActiveRooms: string;
  refreshRooms: string;
  rejoinRoom: string;
  rejoinRoomButton: string;
  deleteShort: string;
  deleteAllRooms: string;
  confirmDeleteRoom: (roomId: string) => string;
  confirmDeleteAllRooms: (count: number) => string;
  roomPasscodeRequired: string;
  segmentsCount: (count: number) => string;
  roomHostedHint: (roomId: string, status: string, listeners: number) => string;
  roomUnlockedHint: (roomId: string) => string;
  hostSettingsTitle: string;
  hostAudioShort: string;
  hostAiShort: string;
  hostGlossaryShort: string;
  audioInputSection: string;
  aiEngineSection: string;
  hostComposerTitle: string;
  confirmEndService: string;
  confirmClearTranscript: string;
  displaySectionTitle: string;
  liveVoiceSectionTitle: string;
  playbackVoiceSectionTitle: string;
  readingModeLabel: string;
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
  presetLight: string;
  presetModerate: string;
  presetHeavy: string;
  presetIntensive: string;
  presetLightHint: string;
  presetModerateHint: string;
  presetHeavyHint: string;
  presetIntensiveHint: string;
  chromeTranslatorUnavailableHint: string;
  webGpuRequiredHint: string;
  localSttUrl: string;
  localSttModel: string;
  localLlmPresetLabel: string;
  localLlmPresetQwen3: string;
  localLlmPresetTranslateGemma: string;
  localTranslateUrl: string;
  localTranslateModel: string;
  localTranslateModelPlaceholder: string;
  localTtsUrl: string;
  localTtsUrlPlaceholder: string;
  localTtsModel: string;
  localTtsVoice: string;
  testConnection: string;
  localSetupHint: (preset: LocalLlmPreset) => string;
  localStatusChecking: string;
  localStatusReady: string;
  localStatusOffline: string;
  localTtsBrowserDefault: string;
  localAdvancedToggle: string;
  broadcastVoiceSection: string;
  broadcastVoiceEnable: string;
  broadcastVoiceHint: string;
  testVoice: string;
  testingVoice: string;
  sermonTopicLabel: string;
  sermonTopicPlaceholder: string;
  glossaryLabel: string;
  glossaryPlaceholder: string;
  glossaryStarterHint: string;
  glossaryColTerm: string;
  glossaryColTranslation: string;
  glossaryAddText: string;
  glossaryViewTable: string;
  fallbackNotice: (
    stage: "stt" | "translate" | "tts",
    reason: string,
    source?: "local" | "chrome",
  ) => string;
  retry: string;
  dismiss: string;
  direction: string;
  sourceLangLabel: string;
  targetLangLabel: string;
  swapDirection: string;
  textInputPlaceholder: string;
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
  passcodeMismatch: string;
  infoButton: string;
  infoTitle: string;
  licensesModelsHeading: string;
  licensesLibrariesHeading: string;
  licensesColName: string;
  licensesColCreator: string;
  licensesColLicense: string;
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
  presetRoomLabels: {
    sunday: "Sunday Service",
    main: "Main Sanctuary",
  },
  hostRoomLabel: "Room ID",
  hostPasscodeLabel: "Broadcast passcode",
  hostPasscodePlaceholder: "Enter room passcode",
  invalidRoomError: "Use 2–32 lowercase letters, numbers, or hyphens.",
  onDeviceNote:
    "STT, translation, and Supertonic 3 TTS run locally on the AV booth computer — no cloud API keys or phone downloads needed.",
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
  tapToResume: "Resume",
  viewTranslatedOnly: "Translated only",
  viewBilingual: "Bilingual",
  audioSettings: "Voice & Display",
  ttsEngine: "Voice source",
  ttsBroadcastShort: "Natural Voice",
  ttsDeviceShort: "Device Voice",
  ttsBroadcastHint:
    "Natural neural voice streamed from the AV booth — no download needed on your phone.",
  ttsDeviceHint:
    "Uses your phone's built-in voice selected below — no audio streamed from the AV booth.",
  ttsPlaybackHint:
    "Used when replaying past lines on your phone. Also used for live audio when Device Voice is selected.",
  ttsVoice: "Voice",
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
  expandNav: "Expand navigation",
  collapseNav: "Collapse navigation",
  hostPresetsTitle: "Presets",
  newRoom: "New room",
  hostRoomDetailsTitle: "Room Details",
  hostedRoomsTitle: "Active Rooms",
  sortRoomsNewest: "Newest created",
  sortRoomsOldest: "Oldest created",
  noActiveRooms: "No active rooms.",
  refreshRooms: "Refresh",
  rejoinRoom: "Rejoin",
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
  hostSettingsTitle: "Settings",
  hostAudioShort: "Audio",
  hostAiShort: "AI",
  hostGlossaryShort: "Glossary",
  audioInputSection: "Microphone",
  aiEngineSection: "AI Engine",
  hostComposerTitle: "Manual Text Broadcast",
  confirmEndService: "End the live service and turn off the microphone?",
  confirmClearTranscript: "Clear all transcript lines for this room?",
  displaySectionTitle: "Display",
  liveVoiceSectionTitle: "Live Voice",
  playbackVoiceSectionTitle: "Playback Voice",
  readingModeLabel: "Reading mode",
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
  presetLight: "Light",
  presetModerate: "Moderate",
  presetHeavy: "Heavy",
  presetIntensive: "Intensive",
  presetLightHint:
    "Whisper Turbo (fp16/q4f16) + Chrome Translator (~1.47 GB). Fastest zero-download translation with live interim previews (no glossary/context).",
  presetModerateHint:
    "Whisper Turbo (fp16/q4f16) + Liquid AI LFM2.5-1.2B (~2.23 GB). Fast on-device translation with matched glossary & live previews.",
  presetHeavyHint:
    "Whisper Turbo (fp16/q4f16) + HY-MT1.5-1.8B (~2.70 GB). Dedicated translation model with matched glossary & live previews.",
  presetIntensiveHint:
    "Whisper Large-v3 + Qwen3-4B-Instruct (~4.77 GB). Highest theological nuance, custom/matched glossary, topic & 8-line context (interim off).",
  chromeTranslatorUnavailableHint:
    "Chrome Translator API requires Chrome 138+ on desktop with Korean/English support. Using Moderate (LFM2.5-1.2B) instead.",
  webGpuRequiredHint:
    "Browser mode requires WebGPU (Chrome/Edge on Mac/PC). Switch to Local Server or use a WebGPU browser.",
  localSttUrl: "Local STT URL",
  localSttModel: "Local STT model",
  localLlmPresetLabel: "Local LLM",
  localLlmPresetQwen3: "Qwen3-4B-Instruct (Default)",
  localLlmPresetTranslateGemma: "TranslateGemma 3 4B",
  localTranslateUrl: "Local LLM URL",
  localTranslateModel: "Local LLM model",
  localTranslateModelPlaceholder: "Blank = auto-use loaded llama-server model",
  localTtsUrl: "Local TTS URL (optional)",
  localTtsUrlPlaceholder: "Blank = Browser Supertonic 3 (e.g. :8082/v1)",
  localTtsModel: "Local TTS model",
  localTtsVoice: "Local TTS voice",
  testConnection: "Test",
  localSetupHint: (preset) =>
    preset === "translategemma-4b"
      ? "Run LLM_PRESET=translategemma-4b bun run local-ai on this computer to start local STT (:8081) and TranslateGemma 3 4B (:8080)."
      : "Run bun run local-ai on this computer to start local STT (:8081) and Qwen3-4B (:8080).",
  localStatusChecking: "Checking…",
  localStatusReady: "Ready",
  localStatusOffline: "Not running",
  localTtsBrowserDefault: "Browser Supertonic 3",
  localAdvancedToggle: "Advanced",
  broadcastVoiceSection: "Broadcast Voice (Supertonic 3)",
  broadcastVoiceEnable: "Stream natural neural voice to phones",
  broadcastVoiceHint:
    "Synthesized once on this AV booth computer (~398 MB cached) and streamed as compact audio clips.",
  testVoice: "Test Voice",
  testingVoice: "Synthesizing…",
  sermonTopicLabel: "Sermon topic / Scripture (optional)",
  sermonTopicPlaceholder: "e.g. 에베소서 2장 — 구원은 하나님의 은혜",
  glossaryLabel: "Church glossary (names, Scripture, theology)",
  glossaryPlaceholder: "은혜 = grace\n에베소서 = Ephesians\nPastor Kim",
  glossaryStarterHint:
    "All 66 Bible books and ~60 pastoral/theological terms are built in automatically. Entries above override or extend them.",
  glossaryColTerm: "Term",
  glossaryColTranslation: "Translation",
  glossaryAddText: "Add text",
  glossaryViewTable: "Table",
  fallbackNotice: (stage, reason, source) =>
    source === "chrome"
      ? `Chrome Translator fell back to LFM2.5-1.2B: ${reason}`
      : `Local ${stage === "stt" ? "speech recognition" : stage === "translate" ? "translation" : "TTS"} fell back to Browser: ${reason}`,
  retry: "Retry",
  dismiss: "Dismiss",
  direction: "Direction",
  sourceLangLabel: "Source language",
  targetLangLabel: "Target language",
  swapDirection: "Swap languages",
  textInputPlaceholder: "Type a verse or announcement to translate & send…",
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
  passcodeMismatch: "Could not claim room. Check the passcode and try again.",
  infoButton: "Info",
  infoTitle: "Info",
  licensesModelsHeading: "On-Device AI Models",
  licensesLibrariesHeading: "Open-Source Software",
  licensesColName: "Name",
  licensesColCreator: "Creator",
  licensesColLicense: "License",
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
  presetRoomLabels: {
    sunday: "주일 예배",
    main: "본당 예배",
  },
  hostRoomLabel: "방 코드",
  hostPasscodeLabel: "송출 암호",
  hostPasscodePlaceholder: "방 암호 입력",
  invalidRoomError: "2~32자의 영문 소문자, 숫자, 하이픈만 사용할 수 있습니다.",
  onDeviceNote:
    "음성 인식·번역·Supertonic 3 음성은 방송실 컴퓨터에서 로컬로 실행됩니다. 클라우드 API 키나 성도 기기 다운로드가 필요 없습니다.",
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
  tapToResume: "다시 듣기",
  viewTranslatedOnly: "번역만 보기",
  viewBilingual: "원문 함께 보기",
  audioSettings: "음성 및 화면 설정",
  ttsEngine: "음성 방식",
  ttsBroadcastShort: "자연스러운 음성",
  ttsDeviceShort: "기기 음성",
  ttsBroadcastHint:
    "방송실에서 생성된 자연스러운 신경망 음성을 스트리밍합니다. 스마트폰 다운로드가 필요 없습니다.",
  ttsDeviceHint:
    "방송실 음성을 스트리밍하지 않고 아래에서 선택한 기기 음성을 사용합니다.",
  ttsPlaybackHint:
    "이전 자막을 다시 들을 때 사용됩니다. 실시간 음성에서 기기 음성을 선택해도 이 목소리가 사용됩니다.",
  ttsVoice: "목소리",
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
  expandNav: "탐색 메뉴 펼치기",
  collapseNav: "탐색 메뉴 접기",
  hostPresetsTitle: "프리셋",
  newRoom: "새 방",
  hostRoomDetailsTitle: "방 정보",
  hostedRoomsTitle: "운영 중인 방",
  sortRoomsNewest: "최신 생성순",
  sortRoomsOldest: "오래된 순",
  noActiveRooms: "운영 중인 방이 없습니다.",
  refreshRooms: "새로고침",
  rejoinRoom: "다시 입장",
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
  hostSettingsTitle: "설정",
  hostAudioShort: "오디오",
  hostAiShort: "AI",
  hostGlossaryShort: "용어집",
  audioInputSection: "마이크",
  aiEngineSection: "AI 엔진",
  hostComposerTitle: "텍스트 직접 전송",
  confirmEndService: "실시간 예배 송출을 종료하고 마이크를 끄시겠습니까?",
  confirmClearTranscript: "이 방의 모든 자막 기록을 지우시겠습니까?",
  displaySectionTitle: "화면",
  liveVoiceSectionTitle: "실시간 음성",
  playbackVoiceSectionTitle: "다시 듣기 음성",
  readingModeLabel: "자막 표시",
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
  presetLight: "경량",
  presetModerate: "보통",
  presetHeavy: "정밀",
  presetIntensive: "최고",
  presetLightHint:
    "Whisper Turbo (fp16/q4f16) + Chrome 번역기 (~1.47 GB). 추가 다운로드 없이 가장 빠름, 임시 자막 지원 (용어집/문맥 미적용).",
  presetModerateHint:
    "Whisper Turbo (fp16/q4f16) + Liquid AI LFM2.5-1.2B (~2.23 GB). 빠른 온디바이스 번역, 맞춤 용어집·실시간 임시 자막 지원.",
  presetHeavyHint:
    "Whisper Turbo (fp16/q4f16) + HY-MT1.5-1.8B (~2.70 GB). 전용 번역 모델, 맞춤 용어집·실시간 임시 자막 지원.",
  presetIntensiveHint:
    "Whisper Large-v3 + Qwen3-4B-Instruct (~4.77 GB). 신학 용어·문맥 최고 품질, 용어집·주제·8문장 문맥 (임시 자막 꺼짐).",
  chromeTranslatorUnavailableHint:
    "Chrome 번역기 API는 한국어/영어를 지원하는 데스크톱 Chrome 138+가 필요합니다. 보통(LFM2.5-1.2B) 모델을 대신 사용합니다.",
  webGpuRequiredHint:
    "브라우저 모드는 WebGPU가 필요합니다 (Mac/PC Chrome·Edge). 로컬 서버로 전환하거나 WebGPU 브라우저를 사용하세요.",
  localSttUrl: "로컬 STT URL",
  localSttModel: "로컬 STT 모델",
  localLlmPresetLabel: "로컬 LLM",
  localLlmPresetQwen3: "Qwen3-4B-Instruct (기본)",
  localLlmPresetTranslateGemma: "TranslateGemma 3 4B",
  localTranslateUrl: "로컬 LLM URL",
  localTranslateModel: "로컬 LLM 모델",
  localTranslateModelPlaceholder: "비워 두면 llama-server 로드 모델 자동 사용",
  localTtsUrl: "로컬 TTS URL (선택)",
  localTtsUrlPlaceholder: "비워 두면 브라우저 Supertonic 3 사용 (예: :8082/v1)",
  localTtsModel: "로컬 TTS 모델",
  localTtsVoice: "로컬 TTS 목소리",
  testConnection: "테스트",
  localSetupHint: (preset) =>
    preset === "translategemma-4b"
      ? "이 컴퓨터에서 LLM_PRESET=translategemma-4b bun run local-ai 를 실행하면 로컬 STT(:8081)와 TranslateGemma 3 4B(:8080)가 시작됩니다."
      : "이 컴퓨터에서 bun run local-ai 를 실행하면 로컬 STT(:8081)와 Qwen3-4B(:8080)가 함께 시작됩니다.",
  localStatusChecking: "확인 중…",
  localStatusReady: "연결됨",
  localStatusOffline: "실행 중 아님",
  localTtsBrowserDefault: "브라우저 Supertonic 3",
  localAdvancedToggle: "고급 설정",
  broadcastVoiceSection: "송출 음성 (Supertonic 3)",
  broadcastVoiceEnable: "자연스러운 신경망 음성 스마트폰 스트리밍",
  broadcastVoiceHint:
    "방송실 컴퓨터에서 한 번 합성(~398 MB 캐시)해 압축된 음성 클립으로 성도 스마트폰에 전송합니다.",
  testVoice: "음성 테스트",
  testingVoice: "합성 중…",
  sermonTopicLabel: "설교 주제 / 성경 본문 (선택)",
  sermonTopicPlaceholder: "예: 에베소서 2장 — 구원은 하나님의 은혜",
  glossaryLabel: "교회 용어집 (이름, 성경, 신학 용어)",
  glossaryPlaceholder:
    "은혜 = grace\n에베소서 = Ephesians\n김목사님 = Pastor Kim",
  glossaryStarterHint:
    "성경 66권 및 주요 신학/교회 용어가 자동 포함됩니다. 위 항목은 기본 용어를 덮어쓰거나 추가합니다.",
  glossaryColTerm: "용어",
  glossaryColTranslation: "번역",
  glossaryAddText: "텍스트 추가",
  glossaryViewTable: "표로 보기",
  fallbackNotice: (stage, reason, source) =>
    source === "chrome"
      ? `Chrome 번역기 실패로 LFM2.5-1.2B로 자동 전환됨: ${reason}`
      : `로컬 ${stage === "stt" ? "음성 인식" : stage === "translate" ? "번역" : "음성 합성"} 실패로 브라우저로 자동 전환됨: ${reason}`,
  retry: "재시도",
  dismiss: "닫기",
  direction: "번역 방향",
  sourceLangLabel: "원본 언어",
  targetLangLabel: "번역 언어",
  swapDirection: "언어 맞바꾸기",
  textInputPlaceholder: "성경 구절이나 광고를 입력해 번역 및 전송…",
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
  passcodeMismatch: "방에 연결하지 못했습니다. 암호를 확인해 주세요.",
  infoButton: "정보",
  infoTitle: "정보",
  licensesModelsHeading: "기기 내 AI 모델",
  licensesLibrariesHeading: "오픈소스 소프트웨어",
  licensesColName: "이름",
  licensesColCreator: "제작",
  licensesColLicense: "라이선스",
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
