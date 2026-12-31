import Foundation

public enum LocalAiPresetChoice: String, Codable, CaseIterable, Identifiable, Sendable {
  case auto
  case light
  case balanced
  case best

  public var id: String { rawValue }

  public var displayName: String {
    switch self {
    case .auto: "Auto"
    case .light: "Light"
    case .balanced: "Balanced"
    case .best: "Best"
    }
  }
}

public enum ResolvedPresetName: String, Codable, CaseIterable, Identifiable, Sendable {
  case light
  case balanced
  case best

  public var id: String { rawValue }

  public var ramLabel: String {
    switch self {
    case .light: "8–16 GB"
    case .balanced: "24 GB"
    case .best: "32 GB+"
    }
  }

  public var displayName: String {
    switch self {
    case .light: "Light"
    case .balanced: "Balanced"
    case .best: "Best"
    }
  }
}

public enum KvCacheType: String, Codable, CaseIterable, Identifiable, Sendable {
  case q8_0
  case f16
  case q4_0

  public var id: String { rawValue }
}

public struct LlmPresetConfig: Equatable, Sendable {
  public let id: String
  public let shortLabel: String
  public let repo: String
  public let ctxSize: Int
  public let disableThinking: Bool
  public let swaFull: Bool
  public let estimatedWiredGb: Double
}

public struct SttPresetConfig: Equatable, Sendable {
  public let id: String
  public let shortLabel: String
  public let repo: String
  public let ctxSize: Int
  public let estimatedWiredGb: Double
}

public struct ResolvedPreset: Equatable, Sendable {
  public let name: ResolvedPresetName
  public let isAuto: Bool
  public let llm: LlmPresetConfig
  public let stt: SttPresetConfig

  public var estimatedTotalWiredGb: Double {
    llm.estimatedWiredGb + stt.estimatedWiredGb
  }
}

public enum ServerTag: String, CaseIterable, Identifiable, Sendable {
  case llm = "LLM"
  case stt = "STT"

  public var id: String { rawValue }
}

public enum ServerPhase: String, Equatable, Sendable {
  case stopped
  case downloading
  case loading
  case ready
  case sleeping
  case restarting
  case failed

  public var isTransientLoading: Bool {
    self == .downloading || self == .loading || self == .restarting
  }
}

public enum Presets {
  private static let gib: UInt64 = 1_073_741_824

  public static let qwen3_4b = LlmPresetConfig(
    id: "qwen3-4b",
    shortLabel: "Qwen3-4B",
    repo: "unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_K_M",
    ctxSize: 2048,
    disableThinking: false,
    swaFull: false,
    estimatedWiredGb: 2.8
  )

  public static let gemma4_26bQ2 = LlmPresetConfig(
    id: "gemma4-26b-a4b-q2",
    shortLabel: "Gemma 4 26B Q2",
    repo: "unsloth/gemma-4-26B-A4B-it-GGUF:UD-Q2_K_XL",
    ctxSize: 2048,
    disableThinking: true,
    swaFull: true,
    estimatedWiredGb: 11.2
  )

  public static let gemma4_26bIq4 = LlmPresetConfig(
    id: "gemma4-26b-a4b",
    shortLabel: "Gemma 4 26B IQ4",
    repo: "unsloth/gemma-4-26B-A4B-it-GGUF:UD-IQ4_XS",
    ctxSize: 2048,
    disableThinking: true,
    swaFull: true,
    estimatedWiredGb: 14.2
  )

  public static let cohereNano = SttPresetConfig(
    id: "cohere-transcribe-2.0-nano",
    shortLabel: "Cohere 2.0 Nano",
    repo: "ggml-org/cohere-transcribe-2.0-nano-GGUF:Q8_0",
    ctxSize: 2048,
    estimatedWiredGb: 0.8
  )

  public static let cohereFull = SttPresetConfig(
    id: "cohere-transcribe-2.0",
    shortLabel: "Cohere 2.0",
    repo: "ggml-org/cohere-transcribe-2.0-GGUF:Q8_0",
    ctxSize: 2048,
    estimatedWiredGb: 2.5
  )

  public static func selectDefaultPreset(physicalMemoryBytes: UInt64) -> ResolvedPresetName {
    if physicalMemoryBytes < 20 * gib { return .light }
    if physicalMemoryBytes < 32 * gib { return .balanced }
    return .best
  }

  public static func resolve(
    choice: LocalAiPresetChoice,
    physicalMemoryBytes: UInt64
  ) -> ResolvedPreset {
    let isAuto = choice == .auto
    let name: ResolvedPresetName = switch choice {
    case .auto: selectDefaultPreset(physicalMemoryBytes: physicalMemoryBytes)
    case .light: .light
    case .balanced: .balanced
    case .best: .best
    }
    return switch name {
    case .light: ResolvedPreset(name: .light, isAuto: isAuto, llm: qwen3_4b, stt: cohereNano)
    case .balanced: ResolvedPreset(name: .balanced, isAuto: isAuto, llm: gemma4_26bQ2, stt: cohereFull)
    case .best: ResolvedPreset(name: .best, isAuto: isAuto, llm: gemma4_26bIq4, stt: cohereFull)
    }
  }

  private static func buildBaseLlamaArgs(
    modelPath: String?,
    hfRepo: String,
    port: Int,
    ctxSize: Int,
    cacheRam: Int,
    kvType: KvCacheType,
    sleepIdleSeconds: Int,
    offline: Bool
  ) -> [String] {
    var args: [String] = []
    if let modelPath, !modelPath.isEmpty {
      args += ["-m", modelPath]
    } else {
      args += ["-hf", hfRepo]
    }
    args += [
      "--host", "127.0.0.1",
      "--port", String(port),
      "--no-webui",
    ]
    if offline {
      args.append("--offline")
    }
    args += [
      "-c", String(ctxSize),
      "-np", "1",
      "-fa", "on",
      "--cache-type-k", kvType.rawValue,
      "--cache-type-v", kvType.rawValue,
      "--cache-ram", String(cacheRam),
      "-ngl", "all",
    ]
    if sleepIdleSeconds > 0 {
      args += ["--sleep-idle-seconds", String(sleepIdleSeconds)]
    }
    args += ["--cors-origins", "localhost"]
    return args
  }

  public static func buildLlmArgs(
    preset: LlmPresetConfig,
    settings: AppSettings,
    port: Int
  ) -> [String] {
    let modelPath = trimmedNonEmpty(settings.customLlmModelPath)
    let customRepo = trimmedNonEmpty(settings.customLlmRepo)
    let isCustomOverride = modelPath != nil || customRepo != nil
    let hfRepo = customRepo ?? preset.repo
    let ctxSize = settings.clampedLlmCtxSize(default: preset.ctxSize)
    let disableThinking = settings.customDisableThinking ?? (isCustomOverride ? false : preset.disableThinking)
    let swaFull = settings.customSwaFull ?? (isCustomOverride ? false : preset.swaFull)

    var args = buildBaseLlamaArgs(
      modelPath: modelPath,
      hfRepo: hfRepo,
      port: port,
      ctxSize: ctxSize,
      cacheRam: 256,
      kvType: settings.llmKvType,
      sleepIdleSeconds: settings.idleSleepSeconds,
      offline: settings.offlineMode
    )
    args += ["--no-mmproj", "--jinja"]
    if disableThinking {
      args += ["--chat-template-kwargs", "{\"enable_thinking\":false}"]
    }
    if swaFull {
      args.append("--swa-full")
    }
    args += ["--cache-reuse", "256"]
    return args
  }

  public static func buildSttArgs(
    preset: SttPresetConfig,
    settings: AppSettings,
    port: Int
  ) -> [String] {
    let modelPath = trimmedNonEmpty(settings.customSttModelPath)
    let customRepo = trimmedNonEmpty(settings.customSttRepo)
    let hfRepo = customRepo ?? preset.repo
    var args = buildBaseLlamaArgs(
      modelPath: modelPath,
      hfRepo: hfRepo,
      port: port,
      ctxSize: preset.ctxSize,
      cacheRam: 0,
      kvType: .q8_0,
      sleepIdleSeconds: settings.idleSleepSeconds,
      offline: settings.offlineMode
    )
    // Greedy decoding avoids sampling noise in speech-to-text transcripts.
    args += ["--temp", "0"]
    return args
  }

  public static func unavailableMessage(for phase: ServerPhase) -> String {
    switch phase {
    case .downloading: "Downloading models…"
    case .loading, .restarting: "Loading model…"
    case .stopped, .ready, .sleeping, .failed: "Local server unavailable"
    }
  }

  public static func detectDownloadLogLine(_ line: String) -> Bool {
    line.range(
      of: #"\bdownloading\s+from\b|\bdownloading\b.*(?:gguf|huggingface|model)"#,
      options: [.regularExpression, .caseInsensitive]
    ) != nil
  }

  public static func detectLoadingLogLine(_ line: String) -> Bool {
    line.range(
      of: #"\b(?:llama_model_load|load_model|loading model)\b"#,
      options: [.regularExpression, .caseInsensitive]
    ) != nil
  }

  public static func detectSleepLogLine(_ line: String) -> Bool {
    line.range(
      of: #"\b(?:entering sleep|going to sleep|sleeping due to idle|slot.*sleeping)\b"#,
      options: [.regularExpression, .caseInsensitive]
    ) != nil
  }

  public static func detectWakeLogLine(_ line: String) -> Bool {
    line.range(
      of: #"\b(?:waking up|resuming from sleep|exited sleep)\b"#,
      options: [.regularExpression, .caseInsensitive]
    ) != nil
  }

  public static func trimmedNonEmpty(_ value: String) -> String? {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
  }
}
