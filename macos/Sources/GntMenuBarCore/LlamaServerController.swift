import Darwin
import Foundation
import Observation

public enum LogSource: String, CaseIterable, Identifiable, Sendable {
  case llm = "LLM"
  case stt = "STT"
  case proxy = "Proxy"
  case system = "System"

  public var id: String { rawValue }
}

public struct LogEntry: Identifiable, Equatable, Sendable {
  public let id: UUID
  public let timestamp: Date
  public let source: LogSource
  public let message: String

  public init(timestamp: Date = Date(), source: LogSource, message: String) {
    self.id = UUID()
    self.timestamp = timestamp
    self.source = source
    self.message = message
  }
}

public struct ServerInstanceState: Equatable, Sendable {
  public let tag: ServerTag
  public var phase: ServerPhase = .stopped
  public var publicPort: Int
  public var modelLabel: String
  public var startedAt: Date?
  public var readySeconds: Double?
  public var lastError: String?

  public init(tag: ServerTag, publicPort: Int, modelLabel: String) {
    self.tag = tag
    self.publicPort = publicPort
    self.modelLabel = modelLabel
  }
}

private final class ProcessRegistry: @unchecked Sendable {
  private let lock = NSLock()
  private var processes: [ServerTag: Process] = [:]

  func set(_ process: Process?, for tag: ServerTag) {
    lock.lock()
    processes[tag] = process
    lock.unlock()
  }

  func current(for tag: ServerTag) -> Process? {
    lock.lock()
    defer { lock.unlock() }
    return processes[tag]
  }

  func removeAll() -> [Process] {
    lock.lock()
    let active = Array(processes.values)
    processes.removeAll()
    lock.unlock()
    return active
  }
}

private final class PhaseBox: @unchecked Sendable {
  private let lock = NSLock()
  private var phases: [ServerTag: ServerPhase] = [.llm: .stopped, .stt: .stopped]
  private var ports: [ServerTag: Int] = [.llm: 0, .stt: 0]

  func setPhase(_ phase: ServerPhase, for tag: ServerTag) {
    lock.lock()
    phases[tag] = phase
    lock.unlock()
  }

  func phase(for tag: ServerTag) -> ServerPhase {
    lock.lock()
    defer { lock.unlock() }
    return phases[tag] ?? .stopped
  }

  func setPort(_ port: Int, for tag: ServerTag) {
    lock.lock()
    ports[tag] = port
    lock.unlock()
  }

  func port(for tag: ServerTag) -> Int {
    lock.lock()
    defer { lock.unlock() }
    return ports[tag] ?? 0
  }
}

private final class LogLineBuffer: @unchecked Sendable {
  private let lock = NSLock()
  private var remainder = Data()

  func append(_ data: Data) -> [String] {
    lock.lock()
    defer { lock.unlock() }
    remainder.append(data)
    var lines: [String] = []
    var start = remainder.startIndex
    var index = start
    while index < remainder.endIndex {
      let byte = remainder[index]
      if byte == 0x0a || byte == 0x0d {
        if index > start {
          let slice = remainder[start..<index]
          let text = String(decoding: slice, as: UTF8.self).trimmingCharacters(in: .whitespaces)
          if !text.isEmpty { lines.append(text) }
        }
        let next = remainder.index(after: index)
        if byte == 0x0d && next < remainder.endIndex && remainder[next] == 0x0a {
          start = remainder.index(after: next)
        } else {
          start = next
        }
        index = start
      } else {
        index = remainder.index(after: index)
      }
    }
    if start > remainder.startIndex {
      remainder = Data(remainder[start..<remainder.endIndex])
    }
    return lines
  }

  func flush() -> String? {
    lock.lock()
    defer { lock.unlock() }
    guard !remainder.isEmpty else { return nil }
    let text = String(decoding: remainder, as: UTF8.self).trimmingCharacters(in: .whitespaces)
    remainder = Data()
    return text.isEmpty ? nil : text
  }
}

@MainActor
@Observable
public final class LlamaServerController {
  private static let maxLogEntries = 500

  public let settingsStore: SettingsStore
  public var settings: AppSettings
  public private(set) var binaryMatch: LlamaBinaryMatch?
  public private(set) var llmState: ServerInstanceState
  public private(set) var sttState: ServerInstanceState
  public private(set) var externalInstance: ExternalInstanceState?
  public private(set) var memorySnapshot: WiredMemorySnapshot?
  public let physicalMemoryBytes: UInt64
  public private(set) var logs: [LogEntry] = []
  public private(set) var lastError: String?
  public private(set) var activeConfigSignature: String?
  public private(set) var isWaking = false

  @ObservationIgnored private let processRegistry = ProcessRegistry()
  @ObservationIgnored private let phaseBox = PhaseBox()
  @ObservationIgnored private var proxies: [LoopbackProxy] = []
  @ObservationIgnored private var healthTasks: [ServerTag: Task<Void, Never>] = [:]
  @ObservationIgnored private var restartTasks: [ServerTag: Task<Void, Never>] = [:]
  @ObservationIgnored private var restartTrackers: [ServerTag: RestartTracker] = [:]
  @ObservationIgnored private var recentLogs: [ServerTag: [String]] = [:]
  @ObservationIgnored private var everReady: Set<ServerTag> = []
  @ObservationIgnored private var idleMonitor: IdleMonitor?
  @ObservationIgnored private var memoryTask: Task<Void, Never>?
  @ObservationIgnored private var sessionGen: Int = 0
  @ObservationIgnored private var stopping = false

  public init(settingsStore: SettingsStore = SettingsStore()) {
    self.settingsStore = settingsStore
    let loaded = settingsStore.load()
    self.settings = loaded
    let mem = SystemMemory.physicalMemoryBytes()
    self.physicalMemoryBytes = mem
    let resolved = Presets.resolve(choice: loaded.preset, physicalMemoryBytes: mem)
    self.llmState = ServerInstanceState(
      tag: .llm,
      publicPort: loaded.llmPort,
      modelLabel: Self.modelLabel(customPath: loaded.customLlmModelPath, customRepo: loaded.customLlmRepo, fallback: resolved.llm.shortLabel)
    )
    self.sttState = ServerInstanceState(
      tag: .stt,
      publicPort: loaded.sttPort,
      modelLabel: Self.modelLabel(customPath: loaded.customSttModelPath, customRepo: loaded.customSttRepo, fallback: resolved.stt.shortLabel)
    )
    refreshEnvironment()
    startMemoryPolling()
  }

  public var resolvedPreset: ResolvedPreset {
    Presets.resolve(choice: settings.preset, physicalMemoryBytes: physicalMemoryBytes)
  }

  public var headroom: WiredHeadroomEvaluation? {
    guard let memorySnapshot, settings.hasKnownWeights else { return nil }
    return SystemMemory.evaluateWiredHeadroom(
      wireLimitBytes: memorySnapshot.wireLimitBytes,
      currentWiredBytes: memorySnapshot.currentWiredBytes,
      estimatedAiGb: resolvedPreset.estimatedTotalWiredGb
    )
  }

  public var isRunning: Bool {
    llmState.phase != .stopped && llmState.phase != .failed ||
      sttState.phase != .stopped && sttState.phase != .failed ||
      !proxies.isEmpty
  }

  public var isReady: Bool {
    externalInstance != nil ||
      ((llmState.phase == .ready || llmState.phase == .sleeping) &&
        (sttState.phase == .ready || sttState.phase == .sleeping))
  }

  public var isSleeping: Bool {
    llmState.phase == .sleeping || sttState.phase == .sleeping
  }

  public var isLoading: Bool {
    llmState.phase.isTransientLoading || sttState.phase.isTransientLoading
  }

  public var needsRestartForConfigChange: Bool {
    guard let activeConfigSignature, isRunning else { return false }
    return activeConfigSignature != settings.serverConfigSignature
  }

  public var overallStatusLabel: String {
    if let externalInstance {
      return switch externalInstance {
      case .ready: "External"
      case .loading: "External (Loading)"
      }
    }
    if lastError != nil && !isRunning { return "Error" }
    if llmState.phase == .downloading || sttState.phase == .downloading { return "Downloading…" }
    if llmState.phase == .loading || sttState.phase == .loading { return "Loading…" }
    if llmState.phase == .restarting || sttState.phase == .restarting { return "Restarting…" }
    if isSleeping && isReady { return "Sleeping" }
    if isReady { return "Ready" }
    return "Stopped"
  }

  public func refreshEnvironment() {
    binaryMatch = BinaryLocator.locate(customPath: settings.customLlamaBinaryPath)
    memorySnapshot = SystemMemory.readWiredSnapshot()
    syncIdleLabels()
  }

  public func updateSettings(_ next: AppSettings) {
    settings = next
    do {
      try settingsStore.save(next)
    } catch {
      appendLog(source: .system, message: "Failed to save settings: \(error.localizedDescription)")
    }
    binaryMatch = BinaryLocator.locate(customPath: next.customLlamaBinaryPath)
    syncIdleLabels()
  }

  public func resetSettingsToDefaults() {
    updateSettings(AppSettings())
  }

  public func clearLogs() {
    logs.removeAll()
  }

  public func formattedLogsText(filter: LogSource? = nil) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withTime, .withColonSeparatorInTime]
    return logs
      .filter { filter == nil || $0.source == filter }
      .map { "[\(formatter.string(from: $0.timestamp))] [\($0.source.rawValue)] \($0.message)" }
      .joined(separator: "\n")
  }

  public func start(openConsoleOnStart: (() -> Void)? = nil) async {
    guard !isRunning else {
      openConsoleOnStart?()
      return
    }
    refreshEnvironment()
    lastError = nil
    externalInstance = nil

    guard settings.hasValidPorts else {
      failStart("LLM and STT ports must be distinct integers between 1 and 65535.")
      return
    }
    if let existingLlm = await LoopbackNetwork.probeExistingLocalAi(port: settings.llmPort) {
      externalInstance = existingLlm
      appendLog(source: .system, message: "Detected existing Good News Translator Local AI on :\(settings.llmPort).")
      openConsoleOnStart?()
      return
    }
    if let existingStt = await LoopbackNetwork.probeExistingLocalAi(port: settings.sttPort) {
      externalInstance = existingStt
      appendLog(source: .system, message: "Detected existing Good News Translator Local AI on :\(settings.sttPort).")
      openConsoleOnStart?()
      return
    }

    guard let binary = binaryMatch else {
      failStart("llama-server not found. Install via Homebrew (brew install llama.cpp) or choose a binary in Settings.")
      return
    }

    let resolved = resolvedPreset
    if let path = Presets.trimmedNonEmpty(settings.customLlmModelPath),
       !FileManager.default.fileExists(atPath: (path as NSString).expandingTildeInPath)
    {
      failStart("Custom LLM model file not found: \(path)")
      return
    }
    if let path = Presets.trimmedNonEmpty(settings.customSttModelPath),
       !FileManager.default.fileExists(atPath: (path as NSString).expandingTildeInPath)
    {
      failStart("Custom STT model file not found: \(path)")
      return
    }

    let internalPorts: [Int]
    do {
      internalPorts = try LoopbackNetwork.pickFreeLoopbackPorts(count: 2)
    } catch {
      failStart(error.localizedDescription)
      return
    }

    sessionGen += 1
    let currentGen = sessionGen
    stopping = false
    everReady.removeAll()
    restartTrackers = [.llm: RestartTracker(), .stt: RestartTracker()]
    recentLogs = [.llm: [], .stt: []]
    activeConfigSignature = settings.serverConfigSignature

    let internalLlmPort = internalPorts[0]
    let internalSttPort = internalPorts[1]
    phaseBox.setPort(internalLlmPort, for: .llm)
    phaseBox.setPort(internalSttPort, for: .stt)
    setPhase(.loading, for: .llm, resetStart: true)
    setPhase(.loading, for: .stt, resetStart: true)

    let monitor = IdleMonitor(timeoutSeconds: Double(settings.idleExitSeconds)) { [weak self] in
      Task { @MainActor [weak self] in
        guard let self, self.sessionGen == currentGen, !self.stopping else { return }
        self.appendLog(
          source: .system,
          message: "Idle for \(self.settings.idleExitMinutes)m — shutting down local AI servers."
        )
        await self.stop()
      }
    }
    idleMonitor = monitor

    let origins = settings.allowedOrigins()
    let proxyLlm = LoopbackProxy(
      tag: .llm,
      listenPort: settings.llmPort,
      upstreamPortProvider: { [phaseBox] in phaseBox.port(for: .llm) },
      allowedOrigins: origins,
      getPhase: { [phaseBox] in phaseBox.phase(for: .llm) },
      onInferenceRequest: { monitor.beginRequest() },
      onLog: { [weak self] msg in
        Task { @MainActor [weak self] in
          self?.appendLog(source: .proxy, message: "[LLM] \(msg)")
        }
      }
    )
    let proxyStt = LoopbackProxy(
      tag: .stt,
      listenPort: settings.sttPort,
      upstreamPortProvider: { [phaseBox] in phaseBox.port(for: .stt) },
      allowedOrigins: origins,
      getPhase: { [phaseBox] in phaseBox.phase(for: .stt) },
      onInferenceRequest: { monitor.beginRequest() },
      onLog: { [weak self] msg in
        Task { @MainActor [weak self] in
          self?.appendLog(source: .proxy, message: "[STT] \(msg)")
        }
      }
    )

    do {
      _ = try await proxyLlm.start()
      _ = try await proxyStt.start()
      proxies = [proxyLlm, proxyStt]
    } catch {
      proxyLlm.stop()
      proxyStt.stop()
      proxies.removeAll()
      idleMonitor?.stop()
      idleMonitor = nil
      activeConfigSignature = nil
      setPhase(.stopped, for: .llm)
      setPhase(.stopped, for: .stt)
      failStart(error.localizedDescription)
      return
    }

    let llmArgs = Presets.buildLlmArgs(preset: resolved.llm, settings: settings, port: internalLlmPort)
    let sttArgs = Presets.buildSttArgs(preset: resolved.stt, settings: settings, port: internalSttPort)
    appendLog(
      source: .system,
      message: "Starting \(resolved.name.displayName) preset (\(resolved.llm.shortLabel) + \(resolved.stt.shortLabel)) using \(binary.path)."
    )

    launchProcess(tag: .llm, binaryPath: binary.path, args: llmArgs, internalPort: internalLlmPort, gen: currentGen)
    launchProcess(tag: .stt, binaryPath: binary.path, args: sttArgs, internalPort: internalSttPort, gen: currentGen)
    openConsoleOnStart?()
  }

  public func restart(openConsoleOnStart: (() -> Void)? = nil) async {
    await stop()
    await start(openConsoleOnStart: openConsoleOnStart)
  }

  public func stop() async {
    guard isRunning || !proxies.isEmpty || idleMonitor != nil else { return }
    stopping = true
    sessionGen += 1
    idleMonitor?.stop()
    idleMonitor = nil

    for task in healthTasks.values { task.cancel() }
    healthTasks.removeAll()
    for task in restartTasks.values { task.cancel() }
    restartTasks.removeAll()

    for proxy in proxies { proxy.stop() }
    proxies.removeAll()

    let active = processRegistry.removeAll()
    await Self.terminateProcesses(active, graceSeconds: 3.0)

    activeConfigSignature = nil
    setPhase(.stopped, for: .llm)
    setPhase(.stopped, for: .stt)
    appendLog(source: .system, message: "All local AI servers stopped.")
    memorySnapshot = SystemMemory.readWiredSnapshot()
  }

  /// Synchronous teardown for NSApplication.willTerminateNotification so no child process is orphaned.
  public func shutdownBlocking() {
    stopping = true
    sessionGen += 1
    idleMonitor?.stop()
    idleMonitor = nil
    for task in healthTasks.values { task.cancel() }
    healthTasks.removeAll()
    for task in restartTasks.values { task.cancel() }
    restartTasks.removeAll()
    for proxy in proxies { proxy.stop() }
    proxies.removeAll()

    let active = processRegistry.removeAll()
    guard !active.isEmpty else { return }
    for proc in active where proc.isRunning {
      proc.terminate()
    }
    let deadline = Date().addingTimeInterval(2.5)
    while Date() < deadline && active.contains(where: \.isRunning) {
      usleep(50_000)
    }
    for proc in active where proc.isRunning {
      kill(proc.processIdentifier, SIGKILL)
    }
  }

  public func wakeIfSleeping() async {
    guard isSleeping, !isWaking, llmState.phase == .sleeping else { return }
    isWaking = true
    defer { isWaking = false }
    guard let url = URL(string: "http://127.0.0.1:\(settings.llmPort)/v1/chat/completions") else { return }
    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.timeoutInterval = 30
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = try? JSONSerialization.data(withJSONObject: [
      "messages": [["role": "user", "content": "hi"]],
      "max_tokens": 1,
    ])
    setPhase(.loading, for: .llm)
    do {
      let (_, response) = try await URLSession.shared.data(for: req)
      if let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) {
        setPhase(.ready, for: .llm)
        appendLog(source: .system, message: "LLM server awake.")
      } else {
        setPhase(.ready, for: .llm)
      }
    } catch {
      appendLog(source: .system, message: "Wake request failed: \(error.localizedDescription)")
      setPhase(.sleeping, for: .llm)
    }
  }

  private func failStart(_ message: String) {
    lastError = message
    appendLog(source: .system, message: "Error: \(message)")
  }

  private func syncIdleLabels() {
    let resolved = resolvedPreset
    if !isRunning {
      llmState.publicPort = settings.llmPort
      sttState.publicPort = settings.sttPort
      llmState.modelLabel = Self.modelLabel(
        customPath: settings.customLlmModelPath,
        customRepo: settings.customLlmRepo,
        fallback: resolved.llm.shortLabel
      )
      sttState.modelLabel = Self.modelLabel(
        customPath: settings.customSttModelPath,
        customRepo: settings.customSttRepo,
        fallback: resolved.stt.shortLabel
      )
    }
  }

  private static func modelLabel(customPath: String, customRepo: String, fallback: String) -> String {
    if let path = Presets.trimmedNonEmpty(customPath) {
      return URL(fileURLWithPath: path).lastPathComponent
    }
    if let repo = Presets.trimmedNonEmpty(customRepo) {
      return repo.split(separator: "/").last.map(String.init) ?? repo
    }
    return fallback
  }

  private func setPhase(_ phase: ServerPhase, for tag: ServerTag, resetStart: Bool = false) {
    phaseBox.setPhase(phase, for: tag)
    switch tag {
    case .llm:
      llmState.phase = phase
      if resetStart {
        llmState.startedAt = Date()
        llmState.readySeconds = nil
        llmState.lastError = nil
      }
    case .stt:
      sttState.phase = phase
      if resetStart {
        sttState.startedAt = Date()
        sttState.readySeconds = nil
        sttState.lastError = nil
      }
    }
  }

  private func recordReady(for tag: ServerTag, elapsedSeconds: Double) {
    everReady.insert(tag)
    phaseBox.setPhase(.ready, for: tag)
    switch tag {
    case .llm:
      llmState.phase = .ready
      llmState.readySeconds = elapsedSeconds
      llmState.lastError = nil
    case .stt:
      sttState.phase = .ready
      sttState.readySeconds = elapsedSeconds
      sttState.lastError = nil
    }
    appendLog(source: tag == .llm ? .llm : .stt, message: String(format: "Ready in %.1fs", elapsedSeconds))
    if everReady.contains(.llm) && everReady.contains(.stt) {
      idleMonitor?.arm()
    }
  }

  private func appendLog(source: LogSource, message: String) {
    logs.append(LogEntry(source: source, message: message))
    if logs.count > Self.maxLogEntries {
      logs.removeFirst(logs.count - Self.maxLogEntries)
    }
  }

  private func startMemoryPolling() {
    memoryTask?.cancel()
    memoryTask = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(5))
        guard !Task.isCancelled, let self else { break }
        self.memorySnapshot = SystemMemory.readWiredSnapshot()
      }
    }
  }

  private func launchProcess(
    tag: ServerTag,
    binaryPath: String,
    args: [String],
    internalPort: Int,
    gen: Int
  ) {
    guard !stopping, sessionGen == gen else { return }

    let process = Process()
    process.executableURL = URL(fileURLWithPath: binaryPath)
    process.arguments = args
    process.standardInput = FileHandle.nullDevice

    let outPipe = Pipe()
    let errPipe = Pipe()
    process.standardOutput = outPipe
    process.standardError = errPipe

    attachLogPipe(outPipe, tag: tag, gen: gen)
    attachLogPipe(errPipe, tag: tag, gen: gen)

    let bootStart = Date()
    process.terminationHandler = { [weak self] exited in
      outPipe.fileHandleForReading.readabilityHandler = nil
      errPipe.fileHandleForReading.readabilityHandler = nil
      Task { @MainActor [weak self] in
        self?.handleChildExit(
          tag: tag,
          binaryPath: binaryPath,
          args: args,
          internalPort: internalPort,
          exitCode: exited.terminationStatus,
          gen: gen,
          process: exited
        )
      }
    }

    do {
      try process.run()
      processRegistry.set(process, for: tag)
    } catch {
      outPipe.fileHandleForReading.readabilityHandler = nil
      errPipe.fileHandleForReading.readabilityHandler = nil
      handleFatal("\(tag.rawValue) failed to launch: \(error.localizedDescription)", tag: tag, gen: gen)
      return
    }

    healthTasks[tag]?.cancel()
    healthTasks[tag] = Task { [weak self] in
      await self?.pollHealth(tag: tag, internalPort: internalPort, bootStart: bootStart, gen: gen, process: process)
    }
  }

  private func attachLogPipe(_ pipe: Pipe, tag: ServerTag, gen: Int) {
    let lineBuffer = LogLineBuffer()
    pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      if data.isEmpty {
        handle.readabilityHandler = nil
        if let tail = lineBuffer.flush() {
          Task { @MainActor [weak self] in
            self?.handleChildLogLine(tag: tag, line: tail, gen: gen)
          }
        }
        return
      }
      let lines = lineBuffer.append(data)
      if !lines.isEmpty {
        Task { @MainActor [weak self] in
          for line in lines {
            self?.handleChildLogLine(tag: tag, line: line, gen: gen)
          }
        }
      }
    }
  }

  private func handleChildLogLine(tag: ServerTag, line: String, gen: Int) {
    guard sessionGen == gen else { return }
    let logSource: LogSource = tag == .llm ? .llm : .stt
    appendLog(source: logSource, message: line)
    var ring = recentLogs[tag] ?? []
    ring.append(line)
    if ring.count > 20 { ring.removeFirst(ring.count - 20) }
    recentLogs[tag] = ring

    let currentPhase = phaseBox.phase(for: tag)
    if currentPhase == .ready || currentPhase == .sleeping {
      if Presets.detectSleepLogLine(line) {
        setPhase(.sleeping, for: tag)
      } else if Presets.detectWakeLogLine(line) {
        setPhase(.ready, for: tag)
      }
      return
    }
    if Presets.detectDownloadLogLine(line) {
      setPhase(.downloading, for: tag)
    } else if currentPhase == .downloading && Presets.detectLoadingLogLine(line) {
      setPhase(.loading, for: tag)
    }
  }

  private func pollHealth(
    tag: ServerTag,
    internalPort: Int,
    bootStart: Date,
    gen: Int,
    process: Process
  ) async {
    guard let url = URL(string: "http://127.0.0.1:\(internalPort)/health") else { return }
    var req = URLRequest(url: url)
    req.timeoutInterval = 1.5
    while !Task.isCancelled && !stopping && sessionGen == gen && processRegistry.current(for: tag) === process {
      do {
        let (_, response) = try await URLSession.shared.data(for: req)
        if let http = response as? HTTPURLResponse,
           (200...299).contains(http.statusCode),
           !stopping,
           sessionGen == gen,
           processRegistry.current(for: tag) === process
        {
          let elapsed = Date().timeIntervalSince(bootStart)
          recordReady(for: tag, elapsedSeconds: elapsed)
          return
        }
      } catch {
        // Still downloading or loading model.
      }
      try? await Task.sleep(for: .milliseconds(250))
    }
  }

  private func handleChildExit(
    tag: ServerTag,
    binaryPath: String,
    args: [String],
    internalPort: Int,
    exitCode: Int32,
    gen: Int,
    process: Process
  ) {
    if processRegistry.current(for: tag) === process {
      processRegistry.set(nil, for: tag)
    }
    healthTasks[tag]?.cancel()
    healthTasks.removeValue(forKey: tag)

    guard !stopping && sessionGen == gen else { return }

    let tail = (recentLogs[tag] ?? []).suffix(5).joined(separator: " | ")
    if !everReady.contains(tag) {
      let detail = tail.isEmpty ? "exit code \(exitCode)" : "exit code \(exitCode): \(tail)"
      handleFatal("\(tag.rawValue) exited during startup (\(detail)).", tag: tag, gen: gen)
      return
    }

    var tracker = restartTrackers[tag] ?? RestartTracker()
    let decision = tracker.recordAttempt()
    restartTrackers[tag] = tracker

    switch decision {
    case .deny:
      handleFatal("\(tag.rawValue) crashed repeatedly (last exit code \(exitCode)).", tag: tag, gen: gen)
    case .allow(let delaySeconds):
      setPhase(.restarting, for: tag)
      appendLog(
        source: tag == .llm ? .llm : .stt,
        message: "Exited unexpectedly (code \(exitCode)); restarting in \(Int(delaySeconds))s…"
      )
      restartTasks[tag]?.cancel()
      restartTasks[tag] = Task { [weak self] in
        try? await Task.sleep(for: .seconds(delaySeconds))
        guard !Task.isCancelled, let self, !self.stopping, self.sessionGen == gen else { return }
        self.launchProcess(
          tag: tag,
          binaryPath: binaryPath,
          args: args,
          internalPort: internalPort,
          gen: gen
        )
      }
    }
  }

  private func handleFatal(_ reason: String, tag: ServerTag, gen: Int) {
    guard sessionGen == gen, !stopping else { return }
    lastError = reason
    switch tag {
    case .llm: llmState.lastError = reason
    case .stt: sttState.lastError = reason
    }
    appendLog(source: .system, message: "Fatal: \(reason)")
    Task { [weak self] in
      await self?.stop()
      self?.setPhase(.failed, for: tag)
    }
  }

  private static func terminateProcesses(_ processes: [Process], graceSeconds: TimeInterval) async {
    let running = processes.filter(\.isRunning)
    guard !running.isEmpty else { return }
    for proc in running { proc.terminate() }
    let deadline = Date().addingTimeInterval(graceSeconds)
    while Date() < deadline && running.contains(where: \.isRunning) {
      try? await Task.sleep(for: .milliseconds(100))
    }
    for proc in running where proc.isRunning {
      kill(proc.processIdentifier, SIGKILL)
    }
  }
}
