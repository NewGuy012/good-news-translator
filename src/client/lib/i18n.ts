import type { PresetRoomId } from "../../shared/protocol.ts";

export type UiLang = "en" | "ko";

export interface Strings {
  appName: string;
  tagline: string;
  homeSubtitle: string;
  servicesHeading: string;
  roomStandby: string;
  codeJoinLabel: string;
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
  audioBlockedBanner: string;
  tapToResume: string;
  wakeLockActive: string;
  viewTranslatedOnly: string;
  viewBilingual: string;
  audioSettings: string;
  ttsEngine: string;
  ttsBroadcast: string;
  ttsDevice: string;
  ttsBroadcastShort: string;
  ttsDeviceShort: string;
  ttsBroadcastHint: string;
  ttsVoice: string;
  ttsSpeed: string;
  downloading: string;
  catchUpSkipped: (count: number) => string;
  copyTranscript: string;
  copied: string;
  downloadTxt: string;
  downloadMd: string;
  exportTranscript: string;
  jumpToLive: string;
  noTranscriptYet: string;
  transcriptTitle: string;
  hostConsoleTitle: string;
  hostSessionTitle: string;
  hostedRoomsTitle: string;
  refreshRooms: string;
  rejoinRoom: string;
  rejoinRoomButton: string;
  deleteRoom: string;
  deleteShort: string;
  confirmDeleteRoom: (roomId: string) => string;
  roomPasscodeRequired: string;
  roomUnlocked: string;
  roomCurrent: string;
  segmentsCount: (count: number) => string;
  roomHostedHint: (roomId: string, status: string, listeners: number) => string;
  roomUnlockedHint: (roomId: string) => string;
  hostAudioAiTitle: string;
  configureAudioAi: string;
  audioInputSection: string;
  aiEngineSection: string;
  voiceDisabledShort: string;
  hostBroadcastTitle: string;
  hostComposerTitle: string;
  confirmEndService: string;
  confirmClearTranscript: string;
  listenerEyebrow: string;
  displaySectionTitle: string;
  voiceSectionTitle: string;
  readingModeLabel: string;
  textSizeLabel: string;
  decreaseTextSize: string;
  increaseTextSize: string;
  audioOffHint: string;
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
  presetBalanced: string;
  presetAccurate: string;
  presetBalancedHint: string;
  presetAccurateHint: string;
  webGpuRequiredHint: string;
  localSttUrl: string;
  localSttModel: string;
  localTranslateUrl: string;
  localTranslateModel: string;
  localTranslateModelPlaceholder: string;
  localTtsUrl: string;
  localTtsUrlPlaceholder: string;
  localTtsModel: string;
  localTtsVoice: string;
  testConnection: string;
  localSetupHint: string;
  broadcastVoiceSection: string;
  broadcastVoiceEnable: string;
  broadcastVoiceHint: string;
  testVoice: string;
  testingVoice: string;
  sermonContextSection: string;
  sermonTopicLabel: string;
  sermonTopicPlaceholder: string;
  glossaryLabel: string;
  glossaryPlaceholder: string;
  glossaryStarterHint: string;
  fallbackNotice: (
    stage: "stt" | "translate" | "tts",
    reason: string,
  ) => string;
  retry: string;
  dismiss: string;
  direction: string;
  sourceLangLabel: string;
  targetLangLabel: string;
  swapDirection: string;
  textInputPlaceholder: string;
  sendText: string;
  preloadModels: string;
  modelsReady: string;
  translatorEngine: string;
  clearTranscript: string;
  startService: string;
  endService: string;
  passcodeUnlockedPlaceholder: string;
  settings: string;
  uiLanguage: string;
  switchUiLang: string;
  switchUiLangShort: string;
  homeBackLabel: string;
  switchToLight: string;
  switchToDark: string;
  translatingStatus: string;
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
  licensesBrowserNote: string;
}

const EN: Strings = {
  appName: "Good News Translator",
  tagline: "Live Sermon Translation",
  homeSubtitle: "Korean ↔ English live sermon audio & captions",
  servicesHeading: "Services",
  roomStandby: "Ready to join",
  codeJoinLabel: "Or join with a room code",
  homeHeroTitle: "Hear every sermon in your heart language.",
  homeHeroBody:
    "Live sermon translation, natural voice audio, and transcripts on your phone.",
  joinRoomTitle: "Join a Service",
  roomCodeLabel: "Room code",
  roomCodePlaceholder: "Enter room code",
  joinButton: "Join",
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
  wakeLockActive: "Screen stays awake",
  viewTranslatedOnly: "Translated only",
  viewBilingual: "Bilingual",
  audioSettings: "Voice & Display",
  ttsEngine: "Voice source",
  ttsBroadcast: "Natural Booth Voice",
  ttsDevice: "Device Voice",
  ttsBroadcastShort: "Natural Voice",
  ttsDeviceShort: "Device Voice",
  ttsBroadcastHint:
    "Natural neural voice streamed from the AV booth — no download needed on your phone.",
  ttsVoice: "Voice",
  ttsSpeed: "Speed",
  downloading: "Downloading…",
  catchUpSkipped: (n) => `Caught up (skipped ${n})`,
  copyTranscript: "Copy",
  copied: "Copied",
  downloadTxt: "Download .txt",
  downloadMd: "Download .md",
  exportTranscript: "Export transcript",
  jumpToLive: "Jump to live",
  noTranscriptYet: "Translated lines will appear here as they are spoken.",
  transcriptTitle: "Transcript",
  hostConsoleTitle: "AV Booth",
  hostSessionTitle: "Service Session",
  hostedRoomsTitle: "Active Rooms",
  refreshRooms: "Refresh",
  rejoinRoom: "Rejoin",
  rejoinRoomButton: "Rejoin Room",
  deleteRoom: "Delete Room",
  deleteShort: "Delete",
  confirmDeleteRoom: (roomId) =>
    `Delete room /${roomId}? Listeners will be cleared and this room ID will be freed.`,
  roomPasscodeRequired: "Passcode required",
  roomUnlocked: "Unlocked",
  roomCurrent: "Current",
  segmentsCount: (n) => `${n} lines`,
  roomHostedHint: (roomId, status, listeners) =>
    `/${roomId} is already hosted (${status} · ${listeners} listening). Enter its passcode to rejoin or delete it.`,
  roomUnlockedHint: (roomId) => `/${roomId} is unlocked in this browser.`,
  hostAudioAiTitle: "Audio & AI Setup",
  configureAudioAi: "Configure",
  audioInputSection: "Microphone",
  aiEngineSection: "AI Engine",
  voiceDisabledShort: "Voice off",
  hostBroadcastTitle: "Live Broadcast",
  hostComposerTitle: "Manual Text Broadcast",
  confirmEndService: "End the live service and turn off the microphone?",
  confirmClearTranscript: "Clear all transcript lines for this room?",
  listenerEyebrow: "Live Service",
  displaySectionTitle: "Display",
  voiceSectionTitle: "Voice",
  readingModeLabel: "Reading mode",
  textSizeLabel: "Text size",
  decreaseTextSize: "Decrease text size",
  increaseTextSize: "Increase text size",
  audioOffHint: "Tap to hear live translated audio",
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
  presetBalanced: "Balanced",
  presetAccurate: "High Accuracy",
  presetBalancedHint:
    "Whisper Large-v3 Turbo (fp16) + HY-MT1.5-1.8B (~2.8 GB). Lowest latency with live interim previews.",
  presetAccurateHint:
    "Whisper Large-v3 + Qwen3-4B-Instruct (~4.8 GB). Best theological nuance and ASR typo recovery.",
  webGpuRequiredHint:
    "Browser mode requires WebGPU (Chrome/Edge on Mac/PC). Switch to Local Server or use a WebGPU browser.",
  localSttUrl: "Local STT URL",
  localSttModel: "Local STT model",
  localTranslateUrl: "Local LLM URL",
  localTranslateModel: "Local LLM model",
  localTranslateModelPlaceholder: "Blank = auto-use loaded llama-server model",
  localTtsUrl: "Local TTS URL (optional)",
  localTtsUrlPlaceholder: "Blank = Browser Supertonic 3 (e.g. :8082/v1)",
  localTtsModel: "Local TTS model",
  localTtsVoice: "Local TTS voice",
  testConnection: "Test",
  localSetupHint:
    "Defaults target llama-server (:8080/v1, --jinja), whisper-server (:8081/v1 --cors), and optional OpenAI /v1/audio/speech TTS.",
  broadcastVoiceSection: "Broadcast Voice (Supertonic 3)",
  broadcastVoiceEnable: "Stream natural neural voice to phones",
  broadcastVoiceHint:
    "Synthesized once on this AV booth computer (~398 MB cached) and streamed as compact audio clips.",
  testVoice: "Test Voice",
  testingVoice: "Synthesizing…",
  sermonContextSection: "Sermon Context & Glossary",
  sermonTopicLabel: "Sermon topic / Scripture (optional)",
  sermonTopicPlaceholder: "e.g. 에베소서 2장 — 구원은 하나님의 은혜",
  glossaryLabel: "Church glossary (names, Scripture, theology)",
  glossaryPlaceholder: "은혜 = grace\n에베소서 = Ephesians\nPastor Kim",
  glossaryStarterHint:
    "All 66 Bible books and ~60 pastoral/theological terms are built in automatically. Entries above override or extend them.",
  fallbackNotice: (stage, reason) =>
    `Local ${stage === "stt" ? "speech recognition" : stage === "translate" ? "translation" : "TTS"} fell back to Browser: ${reason}`,
  retry: "Retry",
  dismiss: "Dismiss",
  direction: "Direction",
  sourceLangLabel: "Source language",
  targetLangLabel: "Target language",
  swapDirection: "Swap languages",
  textInputPlaceholder: "Type a verse or announcement to translate & send…",
  sendText: "Send",
  preloadModels: "Preload Models",
  modelsReady: "Models Ready",
  translatorEngine: "Translator",
  clearTranscript: "Clear",
  startService: "Start Service",
  endService: "End Service",
  passcodeUnlockedPlaceholder: "Unlocked in this browser",
  settings: "Settings",
  uiLanguage: "Language",
  switchUiLang: "한국어로 전환",
  switchUiLangShort: "한",
  homeBackLabel: "Back to home",
  switchToLight: "Switch to light theme",
  switchToDark: "Switch to dark theme",
  translatingStatus: "Translating…",
  qrCaption: "Scan to follow along live on your phone.",
  printQr: "Print QR",
  close: "Close",
  hostErrorNoMic: "Microphone permission was denied or unavailable.",
  passcodeMismatch: "Could not claim room. Check the passcode and try again.",
  infoButton: "Info",
  infoTitle: "Info & Licenses",
  licensesModelsHeading: "On-Device AI Models",
  licensesLibrariesHeading: "Open-Source Software",
  licensesColName: "Name",
  licensesColCreator: "Creator",
  licensesColLicense: "License",
  licensesBrowserNote:
    "ONNX ports by onnx-community. HY-MT1.5 uses Tencent Hunyuan Community terms; Supertonic 3 uses OpenRAIL-M. Device voices follow browser/OS terms.",
};

const KO: Strings = {
  appName: "Good News Translator",
  tagline: "실시간 설교 통역",
  homeSubtitle: "한국어 ↔ 영어 실시간 설교 음성·자막 통역",
  servicesHeading: "예배실",
  roomStandby: "입장 가능",
  codeJoinLabel: "또는 방 코드로 참여",
  homeHeroTitle: "모든 설교를 가장 편한 언어로 들으세요.",
  homeHeroBody:
    "스마트폰에서 실시간 설교 자연스러운 음성 통역과 자막을 바로 만나보세요.",
  joinRoomTitle: "예배 참여하기",
  roomCodeLabel: "예배방 코드",
  roomCodePlaceholder: "방 코드 입력",
  joinButton: "참여",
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
  wakeLockActive: "화면 켜짐 유지 중",
  viewTranslatedOnly: "번역만 보기",
  viewBilingual: "원문 함께 보기",
  audioSettings: "음성 및 화면 설정",
  ttsEngine: "음성 방식",
  ttsBroadcast: "자연스러운 방송실 음성",
  ttsDevice: "기기 기본 음성",
  ttsBroadcastShort: "자연스러운 음성",
  ttsDeviceShort: "기기 음성",
  ttsBroadcastHint:
    "방송실에서 생성된 자연스러운 신경망 음성을 스트리밍합니다. 스마트폰 다운로드가 필요 없습니다.",
  ttsVoice: "목소리",
  ttsSpeed: "속도",
  downloading: "다운로드 중…",
  catchUpSkipped: (n) => `실시간 동기화됨 (${n}문장 건너뜀)`,
  copyTranscript: "복사",
  copied: "복사됨",
  downloadTxt: ".txt 저장",
  downloadMd: ".md 저장",
  exportTranscript: "자막 내보내기",
  jumpToLive: "최신 자막으로",
  noTranscriptYet: "설교가 시작되면 번역된 자막이 여기에 표시됩니다.",
  transcriptTitle: "자막 기록",
  hostConsoleTitle: "방송실 콘솔",
  hostSessionTitle: "예배 세션",
  hostedRoomsTitle: "운영 중인 방",
  refreshRooms: "새로고침",
  rejoinRoom: "다시 입장",
  rejoinRoomButton: "방 다시 입장",
  deleteRoom: "방 삭제",
  deleteShort: "삭제",
  confirmDeleteRoom: (roomId) =>
    `/${roomId} 방을 삭제하시겠습니까? 청취자 자막이 지워지고 이 방 코드가 해제됩니다.`,
  roomPasscodeRequired: "암호 필요",
  roomUnlocked: "인증됨",
  roomCurrent: "현재 방",
  segmentsCount: (n) => `${n}문장`,
  roomHostedHint: (roomId, status, listeners) =>
    `/${roomId} 방이 이미 운영 중입니다 (${status} · ${listeners}명 청취 중). 다시 입장하거나 삭제하려면 암호를 입력하세요.`,
  roomUnlockedHint: (roomId) =>
    `/${roomId} 방이 이 브라우저에서 인증되어 있습니다.`,
  hostAudioAiTitle: "오디오 및 AI 설정",
  configureAudioAi: "설정",
  audioInputSection: "마이크",
  aiEngineSection: "AI 엔진",
  voiceDisabledShort: "음성 꺼짐",
  hostBroadcastTitle: "실시간 송출",
  hostComposerTitle: "텍스트 직접 전송",
  confirmEndService: "실시간 예배 송출을 종료하고 마이크를 끄시겠습니까?",
  confirmClearTranscript: "이 방의 모든 자막 기록을 지우시겠습니까?",
  listenerEyebrow: "실시간 예배",
  displaySectionTitle: "화면",
  voiceSectionTitle: "음성",
  readingModeLabel: "자막 표시",
  textSizeLabel: "글자 크기",
  decreaseTextSize: "글자 크기 줄이기",
  increaseTextSize: "글자 크기 키우기",
  audioOffHint: "눌러서 실시간 번역 음성 듣기",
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
  presetBalanced: "균형 (빠름)",
  presetAccurate: "고정밀 (최고 품질)",
  presetBalancedHint:
    "Whisper Large-v3 Turbo (fp16) + HY-MT1.5-1.8B (~2.8 GB). 실시간 임시 자막 지원 및 최저 지연.",
  presetAccurateHint:
    "Whisper Large-v3 + Qwen3-4B-Instruct (~4.8 GB). 신학 용어·문맥·오인식 보정 최고 품질.",
  webGpuRequiredHint:
    "브라우저 모드는 WebGPU가 필요합니다 (Mac/PC Chrome·Edge). 로컬 서버로 전환하거나 WebGPU 브라우저를 사용하세요.",
  localSttUrl: "로컬 STT URL",
  localSttModel: "로컬 STT 모델",
  localTranslateUrl: "로컬 LLM URL",
  localTranslateModel: "로컬 LLM 모델",
  localTranslateModelPlaceholder: "비워 두면 llama-server 로드 모델 자동 사용",
  localTtsUrl: "로컬 TTS URL (선택)",
  localTtsUrlPlaceholder: "비워 두면 브라우저 Supertonic 3 사용 (예: :8082/v1)",
  localTtsModel: "로컬 TTS 모델",
  localTtsVoice: "로컬 TTS 목소리",
  testConnection: "테스트",
  localSetupHint:
    "기본값은 llama-server(:8080/v1, --jinja), whisper-server(:8081/v1 --cors), 선택적 OpenAI /v1/audio/speech TTS입니다.",
  broadcastVoiceSection: "송출 음성 (Supertonic 3)",
  broadcastVoiceEnable: "자연스러운 신경망 음성 스마트폰 스트리밍",
  broadcastVoiceHint:
    "방송실 컴퓨터에서 한 번 합성(~398 MB 캐시)해 압축된 음성 클립으로 성도 스마트폰에 전송합니다.",
  testVoice: "음성 테스트",
  testingVoice: "합성 중…",
  sermonContextSection: "설교 주제 및 용어집",
  sermonTopicLabel: "설교 주제 / 성경 본문 (선택)",
  sermonTopicPlaceholder: "예: 에베소서 2장 — 구원은 하나님의 은혜",
  glossaryLabel: "교회 용어집 (이름, 성경, 신학 용어)",
  glossaryPlaceholder:
    "은혜 = grace\n에베소서 = Ephesians\n김목사님 = Pastor Kim",
  glossaryStarterHint:
    "성경 66권 및 주요 신학/교회 용어가 자동 포함됩니다. 위 항목은 기본 용어를 덮어쓰거나 추가합니다.",
  fallbackNotice: (stage, reason) =>
    `로컬 ${stage === "stt" ? "음성 인식" : stage === "translate" ? "번역" : "음성 합성"} 실패로 브라우저로 자동 전환됨: ${reason}`,
  retry: "재시도",
  dismiss: "닫기",
  direction: "번역 방향",
  sourceLangLabel: "원본 언어",
  targetLangLabel: "번역 언어",
  swapDirection: "언어 맞바꾸기",
  textInputPlaceholder: "성경 구절이나 광고를 입력해 번역 및 전송…",
  sendText: "전송",
  preloadModels: "모델 미리 받기",
  modelsReady: "모델 준비 완료",
  translatorEngine: "번역 엔진",
  clearTranscript: "지우기",
  startService: "예배 시작",
  endService: "예배 종료",
  passcodeUnlockedPlaceholder: "이 브라우저에서 인증됨",
  settings: "설정",
  uiLanguage: "표시 언어",
  switchUiLang: "Switch to English",
  switchUiLangShort: "EN",
  homeBackLabel: "홈으로 돌아가기",
  switchToLight: "라이트 테마로 전환",
  switchToDark: "다크 테마로 전환",
  translatingStatus: "번역 중…",
  qrCaption: "스마트폰으로 스캔해 실시간 번역을 들으세요.",
  printQr: "QR 인쇄",
  close: "닫기",
  hostErrorNoMic: "마이크 권한이 거부되었거나 장치를 사용할 수 없습니다.",
  passcodeMismatch: "방에 연결하지 못했습니다. 암호를 확인해 주세요.",
  infoButton: "정보",
  infoTitle: "정보 및 라이선스",
  licensesModelsHeading: "기기 내 AI 모델",
  licensesLibrariesHeading: "오픈소스 소프트웨어",
  licensesColName: "이름",
  licensesColCreator: "제작",
  licensesColLicense: "라이선스",
  licensesBrowserNote:
    "ONNX 포팅: onnx-community. HY-MT1.5는 Tencent Hunyuan 커뮤니티, Supertonic 3는 OpenRAIL-M 조건을 따릅니다. 기기 음성은 브라우저/OS 약관을 따릅니다.",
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
