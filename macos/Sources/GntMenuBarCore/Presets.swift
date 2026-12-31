import Foundation

public enum LocalAiPresetChoice: String, Codable, Sendable {
  case auto
  case light
  case balanced
  case best
}

public enum ResolvedPresetName: String, Codable, CaseIterable, Identifiable, Sendable {
  case light
  case balanced
  case best

  public var id: String { rawValue }

  public var displayName: String {
    switch self {
    case .light: "Light"
    case .balanced: "Balanced"
    case .best: "Best"
    }
  }

  public var choice: LocalAiPresetChoice {
    switch self {
    case .light: .light
    case .balanced: .balanced
    case .best: .best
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
  public let shortLabel: String
  public let repo: String
  public let ctxSize: Int
  public let disableThinking: Bool
  public let swaFull: Bool
  public let estimatedWiredGb: Double
}

public struct SttPresetConfig: Equatable, Sendable {
  public let shortLabel: String
  public let repo: String
  public let ctxSize: Int
  public let estimatedWiredGb: Double
}

public struct ResolvedPreset: Equatable, Sendable {
  public let name: ResolvedPresetName
  public let llm: LlmPresetConfig
  public let stt: SttPresetConfig

  public var estimatedTotalWiredGb: Double {
    llm.estimatedWiredGb + stt.estimatedWiredGb
  }
}

public enum ServerTag: String, Sendable {
  case llm = "LLM"
  case stt = "STT"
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
    shortLabel: "Qwen3-4B",
    repo: "unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_K_M",
    ctxSize: 2048,
    disableThinking: false,
    swaFull: false,
    estimatedWiredGb: 2.8
  )

  public static let gemma4_26bQ2 = LlmPresetConfig(
    shortLabel: "Gemma 4 26B Q2",
    repo: "unsloth/gemma-4-26B-A4B-it-GGUF:UD-Q2_K_XL",
    ctxSize: 2048,
    disableThinking: true,
    swaFull: true,
    estimatedWiredGb: 11.2
  )

  public static let gemma4_26bIq4 = LlmPresetConfig(
    shortLabel: "Gemma 4 26B IQ4",
    repo: "unsloth/gemma-4-26B-A4B-it-GGUF:UD-IQ4_XS",
    ctxSize: 2048,
    disableThinking: true,
    swaFull: true,
    estimatedWiredGb: 14.2
  )

  public static let cohereNano = SttPresetConfig(
    shortLabel: "Cohere 2.0 Nano",
    repo: "ggml-org/cohere-transcribe-2.0-nano-GGUF:Q8_0",
    ctxSize: 2048,
    estimatedWiredGb: 0.8
  )

  public static let cohereFull = SttPresetConfig(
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

  public static func preset(for name: ResolvedPresetName) -> ResolvedPreset {
    switch name {
    case .light: ResolvedPreset(name: .light, llm: qwen3_4b, stt: cohereNano)
    case .balanced: ResolvedPreset(name: .balanced, llm: gemma4_26bQ2, stt: cohereFull)
    case .best: ResolvedPreset(name: .best, llm: gemma4_26bIq4, stt: cohereFull)
    }
  }

  public static func resolve(
    choice: LocalAiPresetChoice,
    physicalMemoryBytes: UInt64
  ) -> ResolvedPreset {
    let name: ResolvedPresetName = switch choice {
    case .auto: selectDefaultPreset(physicalMemoryBytes: physicalMemoryBytes)
    case .light: .light
    case .balanced: .balanced
    case .best: .best
    }
    return preset(for: name)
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
    let modelPath = expandedPath(settings.customLlmModelPath)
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
    let modelPath = expandedPath(settings.customSttModelPath)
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
    line.contains(/\bdownloading\s+from\b|\bdownloading\b.*(?:gguf|huggingface|model)/.ignoresCase())
  }

  public static func detectLoadingLogLine(_ line: String) -> Bool {
    line.contains(/\b(?:llama_model_load|load_model|loading model)\b/.ignoresCase())
  }

  public static func detectSleepLogLine(_ line: String) -> Bool {
    line.contains(/\b(?:entering sleep|going to sleep|sleeping due to idle|slot.*sleeping)\b/.ignoresCase())
  }

  public static func detectWakeLogLine(_ line: String) -> Bool {
    line.contains(/\b(?:waking up|resuming from sleep|exited sleep)\b/.ignoresCase())
  }

  public static func trimmedNonEmpty(_ value: String) -> String? {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
  }

  public static func expandedPath(_ value: String) -> String? {
    trimmedNonEmpty(value).map { ($0 as NSString).expandingTildeInPath }
  }
}
