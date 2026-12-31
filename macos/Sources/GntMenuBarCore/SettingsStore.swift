import Foundation

public struct AppSettings: Codable, Equatable, Sendable {
  public static let defaultBroadcastUrl = "https://good-news-translator.juyoung-m-yoo.workers.dev/host"
  public static let defaultAllowedOrigins: [String] = [
    "https://good-news-translator.juyoung-m-yoo.workers.dev",
    "http://localhost:8787",
    "http://127.0.0.1:8787",
  ]
  public static let defaultLlmPort = 8080
  public static let defaultSttPort = 8081
  public static let defaultIdleSleepMinutes = 45
  public static let defaultIdleExitMinutes = 90
  public static let minCtxSize = 512
  public static let maxCtxSize = 131_072
  public static let maxIdleMinutes = 1_440

  public var preset: LocalAiPresetChoice
  public var offlineMode: Bool
  public var broadcastUrl: String
  public var browserBundleId: String?
  public var customLlamaBinaryPath: String
  public var llmPort: Int
  public var sttPort: Int
  public var idleSleepMinutes: Int
  public var idleExitMinutes: Int
  public var customLlmRepo: String
  public var customLlmModelPath: String
  public var customSttRepo: String
  public var customSttModelPath: String
  public var llmCtxSize: Int?
  public var llmKvType: KvCacheType
  public var customDisableThinking: Bool?
  public var customSwaFull: Bool?

  public init(
    preset: LocalAiPresetChoice = .auto,
    offlineMode: Bool = false,
    broadcastUrl: String = AppSettings.defaultBroadcastUrl,
    browserBundleId: String? = nil,
    customLlamaBinaryPath: String = "",
    llmPort: Int = AppSettings.defaultLlmPort,
    sttPort: Int = AppSettings.defaultSttPort,
    idleSleepMinutes: Int = AppSettings.defaultIdleSleepMinutes,
    idleExitMinutes: Int = AppSettings.defaultIdleExitMinutes,
    customLlmRepo: String = "",
    customLlmModelPath: String = "",
    customSttRepo: String = "",
    customSttModelPath: String = "",
    llmCtxSize: Int? = nil,
    llmKvType: KvCacheType = .q8_0,
    customDisableThinking: Bool? = nil,
    customSwaFull: Bool? = nil
  ) {
    self.preset = preset
    self.offlineMode = offlineMode
    self.broadcastUrl = broadcastUrl
    self.browserBundleId = browserBundleId
    self.customLlamaBinaryPath = customLlamaBinaryPath
    self.llmPort = llmPort
    self.sttPort = sttPort
    self.idleSleepMinutes = idleSleepMinutes
    self.idleExitMinutes = idleExitMinutes
    self.customLlmRepo = customLlmRepo
    self.customLlmModelPath = customLlmModelPath
    self.customSttRepo = customSttRepo
    self.customSttModelPath = customSttModelPath
    self.llmCtxSize = llmCtxSize
    self.llmKvType = llmKvType
    self.customDisableThinking = customDisableThinking
    self.customSwaFull = customSwaFull
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    self.init(
      preset: (try? c.decodeIfPresent(LocalAiPresetChoice.self, forKey: .preset)) ?? .auto,
      offlineMode: (try? c.decodeIfPresent(Bool.self, forKey: .offlineMode)) ?? false,
      broadcastUrl: (try? c.decodeIfPresent(String.self, forKey: .broadcastUrl)) ?? Self.defaultBroadcastUrl,
      browserBundleId: try? c.decodeIfPresent(String.self, forKey: .browserBundleId),
      customLlamaBinaryPath: (try? c.decodeIfPresent(String.self, forKey: .customLlamaBinaryPath)) ?? "",
      llmPort: (try? c.decodeIfPresent(Int.self, forKey: .llmPort)) ?? Self.defaultLlmPort,
      sttPort: (try? c.decodeIfPresent(Int.self, forKey: .sttPort)) ?? Self.defaultSttPort,
      idleSleepMinutes: (try? c.decodeIfPresent(Int.self, forKey: .idleSleepMinutes)) ?? Self.defaultIdleSleepMinutes,
      idleExitMinutes: (try? c.decodeIfPresent(Int.self, forKey: .idleExitMinutes)) ?? Self.defaultIdleExitMinutes,
      customLlmRepo: (try? c.decodeIfPresent(String.self, forKey: .customLlmRepo)) ?? "",
      customLlmModelPath: (try? c.decodeIfPresent(String.self, forKey: .customLlmModelPath)) ?? "",
      customSttRepo: (try? c.decodeIfPresent(String.self, forKey: .customSttRepo)) ?? "",
      customSttModelPath: (try? c.decodeIfPresent(String.self, forKey: .customSttModelPath)) ?? "",
      llmCtxSize: try? c.decodeIfPresent(Int.self, forKey: .llmCtxSize),
      llmKvType: (try? c.decodeIfPresent(KvCacheType.self, forKey: .llmKvType)) ?? .q8_0,
      customDisableThinking: try? c.decodeIfPresent(Bool.self, forKey: .customDisableThinking),
      customSwaFull: try? c.decodeIfPresent(Bool.self, forKey: .customSwaFull)
    )
  }

  public var idleSleepSeconds: Int {
    max(0, min(Self.maxIdleMinutes, idleSleepMinutes)) * 60
  }

  public var idleExitSeconds: Int {
    max(0, min(Self.maxIdleMinutes, idleExitMinutes)) * 60
  }

  public var hasKnownWeights: Bool {
    Presets.trimmedNonEmpty(customLlmModelPath) == nil &&
      Presets.trimmedNonEmpty(customSttModelPath) == nil &&
      Presets.trimmedNonEmpty(customLlmRepo) == nil &&
      Presets.trimmedNonEmpty(customSttRepo) == nil
  }

  public static func areValidPorts(llm: Int, stt: Int) -> Bool {
    (1...65_535).contains(llm) && (1...65_535).contains(stt) && llm != stt
  }

  public var hasValidPorts: Bool {
    Self.areValidPorts(llm: llmPort, stt: sttPort)
  }

  public func clampedLlmCtxSize(default defaultSize: Int) -> Int {
    guard let value = llmCtxSize else { return defaultSize }
    return max(Self.minCtxSize, min(Self.maxCtxSize, value))
  }

  public func validatedBroadcastUrl() -> URL? {
    let raw = Presets.trimmedNonEmpty(broadcastUrl) ?? Self.defaultBroadcastUrl
    guard let components = URLComponents(string: raw),
          let scheme = components.scheme?.lowercased(),
          scheme == "https" || scheme == "http",
          components.user == nil,
          components.password == nil,
          let host = components.host,
          !host.isEmpty,
          let url = components.url
    else {
      return nil
    }
    return url
  }

  public func broadcastLaunchUrl() -> URL {
    let base = validatedBroadcastUrl() ?? URL(string: Self.defaultBroadcastUrl)!
    guard var components = URLComponents(url: base, resolvingAgainstBaseURL: false) else {
      return base
    }
    var items = (components.queryItems ?? []).filter { $0.name != "ai" }
    items.append(URLQueryItem(name: "ai", value: "local"))
    components.queryItems = items
    return components.url ?? base
  }

  public func allowedOrigins() -> Set<String> {
    var origins = Set(Self.defaultAllowedOrigins)
    if let url = validatedBroadcastUrl(),
       let scheme = url.scheme?.lowercased(),
       let host = url.host?.lowercased()
    {
      let bareHost = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
      let formattedHost = bareHost.contains(":") ? "[\(bareHost)]" : bareHost
      let portPart: String
      if let port = url.port,
         !((scheme == "https" && port == 443) || (scheme == "http" && port == 80))
      {
        portPart = ":\(port)"
      } else {
        portPart = ""
      }
      origins.insert("\(scheme)://\(formattedHost)\(portPart)")
    }
    return origins
  }

  /// Identifies settings that require restarting llama-server or proxies to take effect.
  public var serverConfigSignature: String {
    [
      preset.rawValue,
      String(offlineMode),
      customLlamaBinaryPath,
      String(llmPort),
      String(sttPort),
      String(idleSleepMinutes),
      String(idleExitMinutes),
      customLlmRepo,
      customLlmModelPath,
      customSttRepo,
      customSttModelPath,
      llmCtxSize.map(String.init) ?? "",
      llmKvType.rawValue,
      customDisableThinking.map(String.init) ?? "",
      customSwaFull.map(String.init) ?? "",
      Array(allowedOrigins()).sorted().joined(separator: ","),
    ].joined(separator: "|")
  }
}

public final class SettingsStore: Sendable {
  public let fileURL: URL

  public init(fileURL: URL = SettingsStore.defaultFileURL()) {
    self.fileURL = fileURL
  }

  public static func defaultFileURL() -> URL {
    let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support", isDirectory: true)
    return appSupport
      .appendingPathComponent("GoodNewsTranslator", isDirectory: true)
      .appendingPathComponent("settings.json", isDirectory: false)
  }

  public func load() -> AppSettings {
    guard let data = try? Data(contentsOf: fileURL),
          let decoded = try? JSONDecoder().decode(AppSettings.self, from: data)
    else {
      return AppSettings()
    }
    return decoded
  }

  public func save(_ settings: AppSettings) throws {
    let directory = fileURL.deletingLastPathComponent()
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    let data = try encoder.encode(settings)
    try data.write(to: fileURL, options: .atomic)
  }
}
