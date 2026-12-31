import Foundation
import Testing
@testable import GntMenuBarCore

@Suite("Presets & Args")
struct PresetsTests {
  private let gib: UInt64 = 1_073_741_824

  @Test func autoSelectsPresetByMemory() {
    #expect(Presets.selectDefaultPreset(physicalMemoryBytes: 8 * gib) == .light)
    #expect(Presets.selectDefaultPreset(physicalMemoryBytes: 16 * gib) == .light)
    #expect(Presets.selectDefaultPreset(physicalMemoryBytes: 24 * gib) == .balanced)
    #expect(Presets.selectDefaultPreset(physicalMemoryBytes: 32 * gib) == .best)
    #expect(Presets.selectDefaultPreset(physicalMemoryBytes: 64 * gib) == .best)
  }

  @Test func buildsGemmaLlmArgsWithSwaFullAndDisabledThinking() {
    let settings = AppSettings(
      preset: .balanced,
      offlineMode: true,
      idleSleepMinutes: 30,
      llmCtxSize: 4096,
      llmKvType: .f16
    )
    let resolved = Presets.resolve(choice: .balanced, physicalMemoryBytes: 24 * gib)
    let args = Presets.buildLlmArgs(preset: resolved.llm, settings: settings, port: 51234)

    #expect(args.contains("-hf"))
    #expect(args.contains("unsloth/gemma-4-26B-A4B-it-GGUF:UD-Q2_K_XL"))
    #expect(args.contains("--offline"))
    #expect(args.contains("--swa-full"))
    #expect(args.contains("--chat-template-kwargs"))
    #expect(args.contains("{\"enable_thinking\":false}"))
    #expect(args.contains("--cache-reuse"))
    #expect(args.contains("256"))
    #expect(args.contains("--cache-type-k"))
    #expect(args.contains("f16"))
    #expect(args.contains("4096"))
    #expect(args.contains("--sleep-idle-seconds"))
    #expect(args.contains("1800"))
    #expect(args.contains("--no-webui"))
    #expect(args.contains("--no-mmproj"))
  }

  @Test func customLlmOverrideDisablesPresetSpecificFlagsByDefault() {
    let settings = AppSettings(
      preset: .best,
      idleSleepMinutes: 0,
      customLlmModelPath: "/tmp/custom.gguf"
    )
    let resolved = Presets.resolve(choice: .best, physicalMemoryBytes: 64 * gib)
    let args = Presets.buildLlmArgs(preset: resolved.llm, settings: settings, port: 51235)

    #expect(args.contains("-m"))
    #expect(args.contains("/tmp/custom.gguf"))
    #expect(!args.contains("-hf"))
    #expect(!args.contains("--swa-full"))
    #expect(!args.contains("--chat-template-kwargs"))
    #expect(!args.contains("--sleep-idle-seconds"))
    #expect(!args.contains("--offline"))
  }

  @Test func buildsSttArgsWithGreedyDecodingAndZeroCacheRam() {
    let settings = AppSettings(preset: .light, offlineMode: true)
    let resolved = Presets.resolve(choice: .light, physicalMemoryBytes: 16 * gib)
    let args = Presets.buildSttArgs(preset: resolved.stt, settings: settings, port: 52000)

    #expect(args.contains("ggml-org/cohere-transcribe-2.0-nano-GGUF:Q8_0"))
    #expect(args.contains("--cache-ram"))
    #expect(args.contains("0"))
    #expect(args.contains("--temp"))
    #expect(args.contains("--offline"))
  }

  @Test func broadcastLaunchUrlAppendsAiLocalAndPreservesOtherParams() {
    let settings = AppSettings(broadcastUrl: "https://example.org/host/sunday?foo=1&ai=browser")
    let launch = settings.broadcastLaunchUrl()
    #expect(launch.absoluteString.contains("/host/sunday"))
    #expect(launch.absoluteString.contains("foo=1"))
    #expect(launch.absoluteString.contains("ai=local"))
    #expect(!launch.absoluteString.contains("ai=browser"))
    #expect(settings.allowedOrigins().contains("https://example.org"))
  }
}

@Suite("SystemMemory & BinaryLocator & IdleMonitor")
struct CoreUtilitiesTests {
  @Test func evaluatesWiredHeadroomThresholds() {
    let ok = SystemMemory.evaluateWiredHeadroom(
      wireLimitBytes: 20_000_000_000,
      currentWiredBytes: 5_000_000_000,
      estimatedAiGb: 10.0
    )
    #expect(ok.level == .ok)
    #expect(abs(ok.projectedFreeGb - 5.0) < 0.001)

    let warn = SystemMemory.evaluateWiredHeadroom(
      wireLimitBytes: 20_000_000_000,
      currentWiredBytes: 6_500_000_000,
      estimatedAiGb: 10.0
    )
    #expect(warn.level == .warn)

    let critical = SystemMemory.evaluateWiredHeadroom(
      wireLimitBytes: 20_000_000_000,
      currentWiredBytes: 8_500_000_000,
      estimatedAiGb: 10.0
    )
    #expect(critical.level == .critical)
  }

  @Test func binaryLocatorRespectsPriorityOrder() throws {
    let fm = FileManager.default
    let root = fm.temporaryDirectory.appendingPathComponent("gnt-bin-test-\(UUID().uuidString)")
    defer { try? fm.removeItem(at: root) }

    let customDir = root.appendingPathComponent("custom")
    let llamaDir = root.appendingPathComponent("llama/bin/v1")
    try fm.createDirectory(at: customDir, withIntermediateDirectories: true)
    try fm.createDirectory(at: llamaDir, withIntermediateDirectories: true)

    let customBin = customDir.appendingPathComponent("llama-server")
    let llamaBin = llamaDir.appendingPathComponent("llama-server")
    try Data("#!/bin/sh\n".utf8).write(to: customBin)
    try Data("#!/bin/sh\n".utf8).write(to: llamaBin)
    try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: customBin.path)
    try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: llamaBin.path)

    let customMatch = BinaryLocator.locate(
      customPath: customBin.path,
      pathEnv: "",
      homeDirectory: root,
      standardCandidates: [],
      llamaSearchRoots: [root.appendingPathComponent("llama")]
    )
    #expect(customMatch == LlamaBinaryMatch(path: customBin.path, source: .custom))

    let llamaMatch = BinaryLocator.locate(
      customPath: "",
      pathEnv: "",
      homeDirectory: root,
      standardCandidates: [],
      llamaSearchRoots: [root.appendingPathComponent("llama")]
    )
    #expect(llamaMatch?.source == .llamaMacOS)
    #expect(llamaMatch.map { URL(fileURLWithPath: $0.path).resolvingSymlinksInPath().path } == llamaBin.resolvingSymlinksInPath().path)

    let missingCustom = BinaryLocator.locate(
      customPath: root.appendingPathComponent("does-not-exist").path,
      pathEnv: "",
      homeDirectory: root,
      standardCandidates: [],
      llamaSearchRoots: [root.appendingPathComponent("llama")]
    )
    #expect(missingCustom == nil)
  }

  @Test func restartTrackerAllowsThreeInWindowWithBackoff() {
    var tracker = RestartTracker(maxRestarts: 3, windowSeconds: 60)
    let t0 = Date(timeIntervalSince1970: 1_000)
    #expect(tracker.recordAttempt(now: t0) == .allow(delaySeconds: 1))
    #expect(tracker.recordAttempt(now: t0.addingTimeInterval(5)) == .allow(delaySeconds: 2))
    #expect(tracker.recordAttempt(now: t0.addingTimeInterval(10)) == .allow(delaySeconds: 4))
    #expect(tracker.recordAttempt(now: t0.addingTimeInterval(20)) == .deny)
    #expect(tracker.recordAttempt(now: t0.addingTimeInterval(61)) == .allow(delaySeconds: 4))
  }

  @Test func idleMonitorPausesDuringInFlightRequest() async throws {
    let fired = LockedCounter()
    let monitor = IdleMonitor(timeoutSeconds: 0.12) {
      fired.increment()
    }
    monitor.arm()
    let finish = monitor.beginRequest()
    try await Task.sleep(for: .milliseconds(200))
    #expect(fired.value == 0)
    finish()
    try await Task.sleep(for: .milliseconds(220))
    #expect(fired.value == 1)
  }
}

private final class LockedCounter: @unchecked Sendable {
  private let lock = NSLock()
  private var count = 0

  func increment() {
    lock.lock()
    count += 1
    lock.unlock()
  }

  var value: Int {
    lock.lock()
    defer { lock.unlock() }
    return count
  }
}
