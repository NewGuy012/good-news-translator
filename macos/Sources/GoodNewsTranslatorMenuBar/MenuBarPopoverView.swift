import AppKit
import GntMenuBarCore
import Observation
import ServiceManagement
import SwiftUI

@MainActor
@Observable
final class PopoverViewState {
  var launchAtLogin = SMAppService.mainApp.status == .enabled
  var loginItemMessage: String?
  var copiedBrewCommand = false
}

struct MenuBarPopoverView: View {
  @Bindable var controller: LlamaServerController
  @Bindable var ui: PopoverViewState
  @Environment(\.openWindow) private var openWindow

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      header
      if controller.binaryMatch == nil && controller.externalInstance == nil {
        missingBinaryCallout
      }
      if let external = controller.externalInstance {
        externalInstanceCallout(external)
      }
      if let error = controller.lastError, !controller.isRunning {
        errorCallout(error)
      }
      primaryActions
      if controller.needsRestartForConfigChange {
        restartBanner
      }
      servicesCard
      presetPicker
      quickToggles
      Divider()
      footer
    }
    .padding(14)
    .frame(width: 316)
    .onAppear {
      controller.refreshEnvironment()
      ui.launchAtLogin = SMAppService.mainApp.status == .enabled
    }
  }

  private var header: some View {
    HStack(spacing: 8) {
      Image(systemName: "waveform.circle.fill")
        .font(.system(size: 20))
        .foregroundStyle(Color.accentColor)
      VStack(alignment: .leading, spacing: 1) {
        Text("Good News Translator")
          .font(.system(size: 13, weight: .semibold))
        Text("Local AI Server")
          .font(.system(size: 10.5))
          .foregroundStyle(.secondary)
      }
      Spacer()
      statusBadge
    }
  }

  private var statusBadge: some View {
    HStack(spacing: 5) {
      Circle()
        .fill(statusColor)
        .frame(width: 7, height: 7)
      Text(controller.overallStatusLabel)
        .font(.system(size: 11, weight: .medium))
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 3)
    .background(statusColor.opacity(0.14), in: Capsule())
  }

  private var statusColor: Color {
    if controller.externalInstance != nil {
      if case .loading = controller.externalInstance { return .orange }
      return .green
    }
    if controller.lastError != nil && !controller.isRunning { return .red }
    if controller.isLoading { return .orange }
    if controller.isSleeping && controller.isReady { return .secondary }
    if controller.isReady { return .green }
    return .secondary
  }

  private var missingBinaryCallout: some View {
    VStack(alignment: .leading, spacing: 8) {
      Label("llama-server not found", systemImage: "exclamationmark.triangle.fill")
        .font(.system(size: 12, weight: .semibold))
        .foregroundStyle(.orange)
      Text("Install llama.cpp via Homebrew or select an existing llama-server binary (e.g. from Llama.app).")
        .font(.system(size: 11))
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
      HStack(spacing: 6) {
        Button(ui.copiedBrewCommand ? "Copied" : "Copy brew cmd") {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString("brew install llama.cpp", forType: .string)
          ui.copiedBrewCommand = true
          Task {
            try? await Task.sleep(for: .seconds(1.5))
            ui.copiedBrewCommand = false
          }
        }
        .controlSize(.small)
        Button("Choose…") {
          if let path = BrowserLauncher.chooseExecutable(title: "Select llama-server") {
            var next = controller.settings
            next.customLlamaBinaryPath = path
            controller.updateSettings(next)
          }
        }
        .controlSize(.small)
        Button("Re-scan") {
          controller.refreshEnvironment()
        }
        .controlSize(.small)
      }
    }
    .padding(10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Color.orange.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
  }

  private func externalInstanceCallout(_ state: ExternalInstanceState) -> some View {
    let port: Int
    let label: String
    switch state {
    case .ready(let p):
      port = p
      label = "Local AI is already running on :\(port)."
    case .loading(let p):
      port = p
      label = "Local AI is starting up on :\(port)."
    }
    return HStack(spacing: 8) {
      Image(systemName: "info.circle.fill")
        .foregroundStyle(Color.accentColor)
      Text(label)
        .font(.system(size: 11))
        .fixedSize(horizontal: false, vertical: true)
    }
    .padding(8)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Color.accentColor.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
  }

  private func errorCallout(_ message: String) -> some View {
    HStack(alignment: .top, spacing: 6) {
      Image(systemName: "xmark.octagon.fill")
        .foregroundStyle(.red)
        .font(.system(size: 12))
      Text(message)
        .font(.system(size: 11))
        .foregroundStyle(.primary)
        .lineLimit(3)
        .fixedSize(horizontal: false, vertical: true)
    }
    .padding(8)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Color.red.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
  }

  private var primaryActions: some View {
    VStack(spacing: 6) {
      if controller.isRunning || controller.externalInstance != nil {
        Button {
          openConsole()
        } label: {
          Label("Open Broadcast Console", systemImage: "safari")
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        .controlSize(.large)

        if controller.isRunning {
          HStack(spacing: 6) {
            if controller.isSleeping {
              Button {
                Task { await controller.wakeIfSleeping() }
              } label: {
                Label(controller.isWaking ? "Waking…" : "Wake", systemImage: "bolt.fill")
                  .frame(maxWidth: .infinity)
              }
              .disabled(controller.isWaking)
              .controlSize(.regular)
            }
            Button(role: .destructive) {
              Task { await controller.stop() }
            } label: {
              Label("Stop Servers", systemImage: "stop.fill")
                .frame(maxWidth: .infinity)
            }
            .controlSize(.regular)
          }
        }
      } else {
        Button {
          Task {
            await controller.start(openConsoleOnStart: openConsole)
          }
        } label: {
          Label("Start Broadcast", systemImage: "dot.radiowaves.left.and.right")
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        .controlSize(.large)
        .disabled(controller.binaryMatch == nil)

        Button("Start Servers Only") {
          Task { await controller.start() }
        }
        .buttonStyle(.plain)
        .font(.system(size: 11))
        .foregroundStyle(.secondary)
        .disabled(controller.binaryMatch == nil)
      }
    }
  }

  private var restartBanner: some View {
    HStack {
      Text("Preset or settings changed.")
        .font(.system(size: 11))
        .foregroundStyle(.secondary)
      Spacer()
      Button("Apply & Restart") {
        Task { await controller.restart() }
      }
      .controlSize(.small)
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 6)
    .background(Color.accentColor.opacity(0.1), in: RoundedRectangle(cornerRadius: 7))
  }

  private var servicesCard: some View {
    Group {
      if controller.isLoading {
        TimelineView(.periodic(from: .now, by: 0.5)) { context in
          servicesCardContent(now: context.date)
        }
      } else {
        servicesCardContent(now: Date())
      }
    }
  }

  private func servicesCardContent(now: Date) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      serviceRow(controller.llmState, now: now)
      serviceRow(controller.sttState, now: now)
      Divider()
      memoryRow
    }
    .padding(10)
    .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 8))
    .overlay(
      RoundedRectangle(cornerRadius: 8)
        .strokeBorder(Color(nsColor: .separatorColor).opacity(0.5), lineWidth: 0.5)
    )
  }

  private func serviceRow(_ state: ServerInstanceState, now: Date) -> some View {
    HStack(spacing: 8) {
      Circle()
        .fill(phaseColor(state.phase))
        .frame(width: 7, height: 7)
      Text(state.tag.rawValue)
        .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
        .frame(width: 28, alignment: .leading)
      VStack(alignment: .leading, spacing: 1) {
        Text(state.modelLabel)
          .font(.system(size: 11.5))
          .lineLimit(1)
        Text(":\(state.publicPort)")
          .font(.system(size: 10, design: .monospaced))
          .foregroundStyle(.secondary)
      }
      Spacer()
      Text(phaseText(state, now: now))
        .font(.system(size: 11))
        .foregroundStyle(state.phase == .failed ? .red : .secondary)
        .monospacedDigit()
    }
  }

  private var memoryRow: some View {
    let resolved = controller.resolvedPreset
    let ramGb = Int((Double(controller.physicalMemoryBytes) / 1_073_741_824).rounded())
    return HStack(spacing: 6) {
      Image(systemName: "memorychip")
        .font(.system(size: 11))
        .foregroundStyle(headroomColor)
      if let eval = controller.headroom {
        Text(
          String(
            format: "~%.1f GB AI · %.1f GB free",
            resolved.estimatedTotalWiredGb,
            eval.projectedFreeGb
          )
        )
        .font(.system(size: 11))
        .foregroundStyle(headroomColor)
        .monospacedDigit()
      } else {
        Text("\(ramGb) GB RAM · custom model")
          .font(.system(size: 11))
          .foregroundStyle(.secondary)
      }
      Spacer()
      if let eval = controller.headroom, eval.level != .ok {
        Text(eval.level == .critical ? "Tight" : "Low")
          .font(.system(size: 10, weight: .semibold))
          .foregroundStyle(headroomColor)
      }
    }
  }

  private var headroomColor: Color {
    switch controller.headroom?.level {
    case .critical: .red
    case .warn: .orange
    case .ok, .none: .secondary
    }
  }

  private var presetPicker: some View {
    let resolved = controller.resolvedPreset
    return VStack(alignment: .leading, spacing: 5) {
      Picker(
        "Preset",
        selection: Binding(
          get: { controller.settings.preset },
          set: { choice in
            var next = controller.settings
            next.preset = choice
            controller.updateSettings(next)
          }
        )
      ) {
        ForEach(LocalAiPresetChoice.allCases) { choice in
          Text(choice.displayName).tag(choice)
        }
      }
      .pickerStyle(.segmented)
      .labelsHidden()

      Text(
        "\(resolved.name.displayName)\(resolved.isAuto ? " (auto)" : "") · \(resolved.llm.shortLabel) + \(resolved.stt.shortLabel)"
      )
      .font(.system(size: 10.5))
      .foregroundStyle(.secondary)
      .lineLimit(1)
    }
  }

  private var quickToggles: some View {
    VStack(alignment: .leading, spacing: 6) {
      Toggle(
        "Offline Mode (cached models only)",
        isOn: Binding(
          get: { controller.settings.offlineMode },
          set: { value in
            var next = controller.settings
            next.offlineMode = value
            controller.updateSettings(next)
          }
        )
      )
      .font(.system(size: 12))
      .toggleStyle(.checkbox)

      Toggle(
        "Launch at Login",
        isOn: Binding(
          get: { ui.launchAtLogin },
          set: setLaunchAtLogin
        )
      )
      .font(.system(size: 12))
      .toggleStyle(.checkbox)

      if let loginItemMessage = ui.loginItemMessage {
        Text(loginItemMessage)
          .font(.system(size: 10.5))
          .foregroundStyle(.orange)
      }
    }
  }

  private var footer: some View {
    HStack(spacing: 12) {
      Button("Logs") {
        openUtilityWindow(id: "logs")
      }
      .buttonStyle(.plain)
      .font(.system(size: 11.5))
      .foregroundStyle(.secondary)

      Button("Settings…") {
        openUtilityWindow(id: "settings")
      }
      .buttonStyle(.plain)
      .font(.system(size: 11.5))
      .foregroundStyle(.secondary)

      Spacer()

      Button("Quit") {
        NSApp.terminate(nil)
      }
      .buttonStyle(.plain)
      .font(.system(size: 11.5))
      .foregroundStyle(.secondary)
      .keyboardShortcut("q")
    }
  }

  private func openConsole() {
    BrowserLauncher.open(
      url: controller.settings.broadcastLaunchUrl(),
      browserBundleId: controller.settings.browserBundleId
    )
  }

  private func openUtilityWindow(id: String) {
    openWindow(id: id)
    NSApp.activate(ignoringOtherApps: true)
  }

  private func setLaunchAtLogin(_ enabled: Bool) {
    ui.loginItemMessage = nil
    do {
      if enabled {
        try SMAppService.mainApp.register()
      } else {
        try SMAppService.mainApp.unregister()
      }
      ui.launchAtLogin = SMAppService.mainApp.status == .enabled
    } catch {
      ui.launchAtLogin = SMAppService.mainApp.status == .enabled
      ui.loginItemMessage = "Move app to /Applications to enable Launch at Login."
    }
  }

  private func phaseColor(_ phase: ServerPhase) -> Color {
    switch phase {
    case .ready: .green
    case .downloading, .loading, .restarting: .orange
    case .failed: .red
    case .sleeping, .stopped: .secondary
    }
  }

  private func phaseText(_ state: ServerInstanceState, now: Date) -> String {
    switch state.phase {
    case .stopped: "Stopped"
    case .sleeping: "Sleeping"
    case .failed: "Failed"
    case .ready:
      if let readySeconds = state.readySeconds {
        String(format: "Ready (%.1fs)", readySeconds)
      } else {
        "Ready"
      }
    case .downloading:
      elapsedLabel("Downloading…", since: state.startedAt, now: now)
    case .loading:
      elapsedLabel("Loading…", since: state.startedAt, now: now)
    case .restarting:
      "Restarting…"
    }
  }

  private func elapsedLabel(_ prefix: String, since startedAt: Date?, now: Date) -> String {
    guard let startedAt else { return prefix }
    let elapsed = max(0, now.timeIntervalSince(startedAt))
    return String(format: "%@ %.1fs", prefix, elapsed)
  }
}
