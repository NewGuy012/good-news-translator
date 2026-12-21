import type { Lang, PresetRoomId } from "../../shared/protocol.ts";

export interface Strings {
  appName: string;
  tagline: string;
  homeHeroTitle: string;
  homeHeroBody: string;
  joinRoomTitle: string;
  roomCodeLabel: string;
  roomCodePlaceholder: string;
  joinButton: string;
  navJoin: string;
  navHost: string;
  manualJoinToggle: string;
  presetRoomLabels: Record<PresetRoomId, string>;
  hostRoomLabel: string;
  hostPasscodeLabel: string;
  hostPasscodePlaceholder: string;
  randomRoomButton: string;
  invalidRoomError: string;
  passcodeRequiredError: string;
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
  stopListening: string;
  wakeLockActive: string;
  viewTranslatedOnly: string;
  viewBilingual: string;
  audioSettings: string;
  ttsEngine: string;
  ttsNative: string;
  ttsNeural: string;
  ttsVoice: string;
  ttsSpeed: string;
  downloadNeural: string;
  downloading: string;
  catchUpSkipped: (count: number) => string;
  copyTranscript: string;
  copied: string;
  downloadTxt: string;
  downloadMd: string;
  noTranscriptYet: string;
  transcriptTitle: string;
  hostConsoleTitle: string;
  hostSessionTitle: string;
  hostAudioAiTitle: string;
  hostBroadcastTitle: string;
  hostComposerTitle: string;
  confirmEndService: string;
  confirmClearTranscript: string;
  listenerEyebrow: string;
  displaySectionTitle: string;
  voiceSectionTitle: string;
  readingModeLabel: string;
  textSizeLabel: string;
  audioOffHint: string;
  deviceVoiceShort: string;
  neuralVoiceShort: string;
  shareRoom: string;
  copyLink: string;
  micLabel: string;
  defaultMic: string;
  startMic: string;
  stopMic: string;
  sttEngine: string;
  sttWhisper: string;
  sttWebSpeech: string;
  whisperModel: string;
  direction: string;
  dirEnKo: string;
  dirKoEn: string;
  flipDirection: string;
  textInputPlaceholder: string;
  sendText: string;
  preloadModels: string;
  modelsReady: string;
  translatorEngine: string;
  clearTranscript: string;
  startService: string;
  endService: string;
  passcodeUnlockedPlaceholder: string;
  backHome: string;
  settings: string;
  uiLanguage: string;
  switchToLight: string;
  switchToDark: string;
  speakingStatus: string;
  translatingStatus: string;
  qrCaption: string;
  printQr: string;
  close: string;
  hostErrorNoMic: string;
  hostErrorWebSpeech: string;
  passcodeMismatch: string;
  infoButton: string;
  infoTitle: string;
  licensesModelsHeading: string;
  licensesLibrariesHeading: string;
  licensesNonCommercialNote: string;
  licensesBrowserNote: string;
}

const EN: Strings = {
  appName: "Good News Translator",
  tagline: "Live Sermon Translation",
  homeHeroTitle: "Hear every sermon in your heart language.",
  homeHeroBody:
    "Live sermon translation, audio, and transcripts on your phone.",
  joinRoomTitle: "Join a Service",
  roomCodeLabel: "Room code",
  roomCodePlaceholder: "sunday",
  joinButton: "Listen Live",
  navJoin: "Join",
  navHost: "Host",
  manualJoinToggle: "Enter room code",
  presetRoomLabels: {
    sunday: "Sunday Service",
    main: "Main Sanctuary",
  },
  hostRoomLabel: "Room ID",
  hostPasscodeLabel: "Host passcode",
  hostPasscodePlaceholder: "Enter room or booth passcode",
  randomRoomButton: "Random",
  invalidRoomError: "Use 2–32 lowercase letters, numbers, or hyphens.",
  passcodeRequiredError: "Please enter a host passcode.",
  onDeviceNote:
    "Speech recognition, translation, and voice synthesis run locally in your browser—no cloud AI API keys required.",
  liveBadge: "LIVE",
  waitingBadge: "WAITING",
  connectingBadge: "CONNECTING",
  reconnectingBadge: "RECONNECTING",
  offlineError: "Connection lost. Retrying automatically…",
  waitingTitle: "Waiting for service to begin…",
  waitingSubtitle:
    "Keep this page open. Live translation will appear here as soon as the speaker begins.",
  listenersCount: (n) => `${n} listening`,
  startListening: "Start Listening",
  listeningActive: "Audio On",
  stopListening: "Mute Audio",
  wakeLockActive: "Screen stays awake",
  viewTranslatedOnly: "Translated only",
  viewBilingual: "Bilingual",
  audioSettings: "Voice & Display",
  ttsEngine: "Voice engine",
  ttsNative: "Device Voice (Instant)",
  ttsNeural: "Supertonic 2 Neural (~260 MB)",
  ttsVoice: "Voice",
  ttsSpeed: "Speed",
  downloadNeural: "Download Neural Voice",
  downloading: "Downloading…",
  catchUpSkipped: (n) => `Caught up (skipped ${n})`,
  copyTranscript: "Copy",
  copied: "Copied",
  downloadTxt: ".txt",
  downloadMd: ".md",
  noTranscriptYet: "Translated lines will appear here as they are spoken.",
  transcriptTitle: "Transcript",
  hostConsoleTitle: "AV Booth Console",
  hostSessionTitle: "Service Session",
  hostAudioAiTitle: "Audio & AI Setup",
  hostBroadcastTitle: "Live Broadcast",
  hostComposerTitle: "Manual Text Broadcast",
  confirmEndService: "End the live service and turn off the microphone?",
  confirmClearTranscript: "Clear all transcript lines for this room?",
  listenerEyebrow: "Live Service",
  displaySectionTitle: "Display",
  voiceSectionTitle: "Voice",
  readingModeLabel: "Reading mode",
  textSizeLabel: "Text size",
  audioOffHint: "Tap to hear live translated audio",
  deviceVoiceShort: "Device Voice",
  neuralVoiceShort: "Neural Voice",
  shareRoom: "Share QR / Link",
  copyLink: "Copy Link",
  micLabel: "Microphone",
  defaultMic: "Default Microphone",
  startMic: "Start Mic",
  stopMic: "Stop Mic",
  sttEngine: "Speech engine",
  sttWhisper: "Whisper (On-device)",
  sttWebSpeech: "Web Speech (Fast)",
  whisperModel: "Whisper model",
  direction: "Direction",
  dirEnKo: "EN → KO",
  dirKoEn: "KO → EN",
  flipDirection: "Flip",
  textInputPlaceholder: "Type a verse or announcement to translate & send…",
  sendText: "Translate & Send",
  preloadModels: "Preload Offline Models",
  modelsReady: "Models Ready",
  translatorEngine: "Translator",
  clearTranscript: "Clear",
  startService: "Start Service",
  endService: "End Service",
  passcodeUnlockedPlaceholder: "Unlocked for this session",
  backHome: "Home",
  settings: "Settings",
  uiLanguage: "Language",
  switchToLight: "Switch to light theme",
  switchToDark: "Switch to dark theme",
  speakingStatus: "Listening…",
  translatingStatus: "Translating…",
  qrCaption: "Scan to follow along live on your phone.",
  printQr: "Print QR",
  close: "Close",
  hostErrorNoMic: "Microphone permission was denied or unavailable.",
  hostErrorWebSpeech: "Web Speech API is not supported in this browser.",
  passcodeMismatch: "Could not claim room. Check the passcode and try again.",
  infoButton: "Info",
  infoTitle: "Info & Licenses",
  licensesModelsHeading: "On-Device AI Models",
  licensesLibrariesHeading: "Open-Source Software",
  licensesNonCommercialNote:
    "NLLB-200 fallback translation is licensed under CC-BY-NC-4.0 (non-commercial use only). Supertonic 2 uses OpenRAIL-M responsible-use terms.",
  licensesBrowserNote:
    "Device voices, Web Speech API, and Chrome Built-in Translator are provided by your browser or OS under their own terms.",
};

const KO: Strings = {
  appName: "Good News Translator",
  tagline: "실시간 설교 통역",
  homeHeroTitle: "모든 설교를 가장 편한 언어로 들으세요.",
  homeHeroBody: "스마트폰에서 실시간 설교 음성 통역과 자막을 바로 만나보세요.",
  joinRoomTitle: "예배 참여하기",
  roomCodeLabel: "예배방 코드",
  roomCodePlaceholder: "sunday",
  joinButton: "실시간 듣기",
  navJoin: "참여",
  navHost: "송출",
  manualJoinToggle: "코드 직접 입력",
  presetRoomLabels: {
    sunday: "주일 예배",
    main: "본당 예배",
  },
  hostRoomLabel: "방 코드",
  hostPasscodeLabel: "진행자 암호",
  hostPasscodePlaceholder: "방 또는 방송실 암호 입력",
  randomRoomButton: "무작위",
  invalidRoomError: "2~32자의 영문 소문자, 숫자, 하이픈만 사용할 수 있습니다.",
  passcodeRequiredError: "진행자 암호를 입력해 주세요.",
  onDeviceNote:
    "음성 인식, 번역, 음성 합성이 브라우저 기기 내에서 실행되므로 별도의 클라우드 AI 키가 필요 없습니다.",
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
  stopListening: "음소거",
  wakeLockActive: "화면 켜짐 유지 중",
  viewTranslatedOnly: "번역만 보기",
  viewBilingual: "원문 함께 보기",
  audioSettings: "음성 및 화면 설정",
  ttsEngine: "음성 엔진",
  ttsNative: "기기 기본 음성 (즉시 실행)",
  ttsNeural: "Supertonic 2 고음질 음성 (~260 MB)",
  ttsVoice: "목소리",
  ttsSpeed: "속도",
  downloadNeural: "고음질 음성 다운로드",
  downloading: "다운로드 중…",
  catchUpSkipped: (n) => `실시간 동기화됨 (${n}문장 건너뜀)`,
  copyTranscript: "복사",
  copied: "복사됨",
  downloadTxt: ".txt",
  downloadMd: ".md",
  noTranscriptYet: "설교가 시작되면 번역된 자막이 여기에 표시됩니다.",
  transcriptTitle: "자막 기록",
  hostConsoleTitle: "방송실 송출 콘솔",
  hostSessionTitle: "예배 세션",
  hostAudioAiTitle: "오디오 및 AI 설정",
  hostBroadcastTitle: "실시간 송출",
  hostComposerTitle: "텍스트 직접 전송",
  confirmEndService: "실시간 예배 송출을 종료하고 마이크를 끄시겠습니까?",
  confirmClearTranscript: "이 방의 모든 자막 기록을 지우시겠습니까?",
  listenerEyebrow: "실시간 예배",
  displaySectionTitle: "화면",
  voiceSectionTitle: "음성",
  readingModeLabel: "자막 표시",
  textSizeLabel: "글자 크기",
  audioOffHint: "눌러서 실시간 번역 음성 듣기",
  deviceVoiceShort: "기기 음성",
  neuralVoiceShort: "고음질 음성",
  shareRoom: "QR / 링크 공유",
  copyLink: "링크 복사",
  micLabel: "마이크 입력",
  defaultMic: "기본 마이크",
  startMic: "마이크 시작",
  stopMic: "마이크 중지",
  sttEngine: "음성 인식",
  sttWhisper: "Whisper (기기 내)",
  sttWebSpeech: "Web Speech (빠름)",
  whisperModel: "Whisper 모델",
  direction: "번역 방향",
  dirEnKo: "EN → KO",
  dirKoEn: "KO → EN",
  flipDirection: "전환",
  textInputPlaceholder: "성경 구절이나 광고를 입력해 번역 및 전송…",
  sendText: "번역 전송",
  preloadModels: "모델 미리 받기",
  modelsReady: "모델 준비 완료",
  translatorEngine: "번역 엔진",
  clearTranscript: "자막 지우기",
  startService: "예배 시작",
  endService: "예배 종료",
  passcodeUnlockedPlaceholder: "이 세션에서 인증됨",
  backHome: "처음으로",
  settings: "설정",
  uiLanguage: "표시 언어",
  switchToLight: "라이트 테마로 전환",
  switchToDark: "다크 테마로 전환",
  speakingStatus: "듣는 중…",
  translatingStatus: "번역 중…",
  qrCaption: "스마트폰으로 스캔해 실시간 번역을 들으세요.",
  printQr: "QR 인쇄",
  close: "닫기",
  hostErrorNoMic: "마이크 권한이 거부되었거나 장치를 사용할 수 없습니다.",
  hostErrorWebSpeech: "이 브라우저는 Web Speech API를 지원하지 않습니다.",
  passcodeMismatch: "방에 연결하지 못했습니다. 암호를 확인해 주세요.",
  infoButton: "정보",
  infoTitle: "정보 및 라이선스",
  licensesModelsHeading: "기기 내 AI 모델",
  licensesLibrariesHeading: "오픈소스 소프트웨어",
  licensesNonCommercialNote:
    "NLLB-200 대체 번역 모델은 CC-BY-NC-4.0(비상업적 용도 전용)이며, Supertonic 2는 OpenRAIL-M 책임감 있는 사용 조건을 따릅니다.",
  licensesBrowserNote:
    "기기 기본 음성, Web Speech API, Chrome 내장 번역기는 각 브라우저 및 OS 제공업체의 약관을 따릅니다.",
};

const STORAGE_KEY = "gnt-ui-lang";

export function getInitialUiLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "en" || saved === "ko") return saved;
  } catch {
    // Storage may be unavailable in private contexts.
  }
  return navigator.language.toLowerCase().startsWith("ko") ? "ko" : "en";
}

export function saveUiLang(lang: Lang): void {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // Ignore storage write errors.
  }
}

export function getStrings(lang: Lang): Strings {
  return lang === "ko" ? KO : EN;
}
