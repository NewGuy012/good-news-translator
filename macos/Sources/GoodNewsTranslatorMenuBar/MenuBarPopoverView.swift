import AppKit
import GntMenuBarCore
import Observation
import SwiftUI

enum PopoverPage: String, CaseIterable, Identifiable, Equatable {
  case main
  case logs
  case settings

  var id: String { rawValue }

  var symbolName: String {
    switch self {
    case .main: "waveform"
    case .logs: "text.alignleft"
    case .settings: "gearshape"
    }
  }

  var helpText: String {
    switch self {
    case .main: "Overview"
    case .logs: "Server Logs (⌘L)"
    case .settings: "Settings (⌘,)"
    }
  }
}

@MainActor
@Observable
final class PopoverViewState {
  var page: PopoverPage = .main
  var hover = MenuHoverState()
  var copiedBrewCommand = false
}

struct MenuBarPopoverView: View {
  @Bindable var controller: LlamaServerController
  @Bindable var ui: PopoverViewState
  @Bindable var settingsUI: SettingsViewState
  @Bindable var logsUI: LogsViewState
  let withFilePicker: (() -> String?) -> String?

  private let tiers: [ResolvedPresetName] = [.light, .balanced, .best]

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      headerRow

      MenuHairlineDivider()

      Group {
        switch ui.page {
        case .main:
          mainPage
        case .settings:
          SettingsView(
            controller: controller,
            ui: settingsUI,
            withFilePicker: withFilePicker
          )
        case .logs:
          LogsView(
            controller: controller,
            ui: logsUI
          )
        }
      }
    }
    .padding(.vertical, 8)
    .frame(width: pageWidth)
    .animation(.easeInOut(duration: 0.16), value: ui.page)
    .onAppear {
      ui.hover.hoveredId = nil
      controller.refreshEnvironment()
    }
    .onDisappear {
      ui.hover.hoveredId = nil
    }
  }

  private var pageWidth: CGFloat {
    switch ui.page {
    case .main: 340
    case .settings: 372
    case .logs: 456
    }
  }

  private func navigate(to page: PopoverPage) {
    ui.hover.hoveredId = nil
    ui.page = page
  }

  private var headerRow: some View {
    HStack(alignment: .center, spacing: 6) {
      VStack(alignment: .leading, spacing: 1) {
        Text("Good News Translator")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(.primary)
          .lineLimit(1)
        Text(headerSubtitle)
          .font(.system(size: 11))
          .foregroundStyle(headerSubtitleColor)
          .lineLimit(1)
      }

      Spacer(minLength: 8)

      headerTabStrip

      quitHeaderButton

      Toggle(
        "Local AI Server",
        isOn: Binding(
          get: { controller.isRunning || controller.externalInstance != nil },
          set: { enabled in
            guard controller.externalInstance == nil else { return }
            Task {
              if enabled {
                await controller.start()
              } else {
                await controller.stop()
              }
            }
          }
        )
      )
      .toggleStyle(.switch)
      .controlSize(.small)
      .labelsHidden()
      .disabled(
        controller.externalInstance != nil ||
          (!controller.isRunning && controller.binaryMatch == nil)
      )
      .help(controller.isRunning ? "Stop local AI servers" : "Start local AI servers")
    }
    .padding(.horizontal, 14)
    .padding(.top, 2)
    .padding(.bottom, 2)
  }

  private var headerTabStrip: some View {
    HStack(spacing: 2) {
      headerTabButton(.main)
      headerTabButton(.logs)
        .keyboardShortcut("l")
      headerTabButton(.settings)
        .keyboardShortcut(",")
    }
    .padding(2)
    .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
  }

  private func headerTabButton(_ tab: PopoverPage) -> some View {
    let isActive = ui.page == tab
    let hoverId = "tab-\(tab.rawValue)"
    let isHovered = ui.hover.hoveredId == hoverId
    return Button {
      navigate(to: tab)
    } label: {
      Image(systemName: tab.symbolName)
        .font(.system(size: 11, weight: isActive ? .semibold : .regular))
        .foregroundStyle(isActive ? Color.primary : Color.secondary)
        .frame(width: 24, height: 21)
        .background(
          RoundedRectangle(cornerRadius: 5, style: .continuous)
            .fill(
              isActive
                ? Color.primary.opacity(0.14)
                : isHovered
                  ? Color.primary.opacity(0.07)
                  : Color.clear
            )
        )
    }
    .buttonStyle(.plain)
    .help(tab.helpText)
    .accessibilityLabel(tab.helpText)
    .onHover { inside in
      if inside {
        ui.hover.hoveredId = hoverId
      } else if ui.hover.hoveredId == hoverId {
        ui.hover.hoveredId = nil
      }
    }
  }

  private var mainPage: some View {
    VStack(alignment: .leading, spacing: 0) {
      if controller.binaryMatch == nil && controller.externalInstance == nil {
        missingBinaryCallout
      }
      if let external = controller.externalInstance {
        externalNotice(external)
      }
      if let error = controller.lastError, !controller.isRunning {
        errorNotice(error)
      }
      if controller.needsRestartForConfigChange {
        restartNotice
      }

      primaryActionRows

      if shouldShowActiveServices {
        MenuHairlineDivider()
        activeServicesSection
      }

      MenuHairlineDivider()

      presetSection
        .padding(.bottom, 4)
    }
  }

  private var headerSubtitle: String {
    if let external = controller.externalInstance {
      return switch external {
      case .ready(let port): "Running externally (:\(String(port)))"
      case .loading(let port): "Starting externally (:\(String(port)))"
      }
    }
    if controller.lastError != nil && !controller.isRunning { return "Attention needed" }
    if controller.llmState.phase == .downloading || controller.sttState.phase == .downloading {
      return "Downloading models…"
    }
    if controller.llmState.phase == .loading || controller.sttState.phase == .loading {
      return "Loading models…"
    }
    if controller.llmState.phase == .restarting || controller.sttState.phase == .restarting {
      return "Restarting…"
    }
    if controller.isSleeping && controller.isReady { return "Sleeping · wakes automatically" }
    if controller.isReady { return "Ready" }
    return "Off"
  }

  private var headerSubtitleColor: Color {
    if controller.lastError != nil && !controller.isRunning { return .red }
    if controller.isLoading { return .orange }
    if controller.isReady && !controller.isSleeping { return .green }
    if case .ready = controller.externalInstance { return .green }
    return .secondary
  }

  private var missingBinaryCallout: some View {
    VStack(alignment: .leading, spacing: 6) {
      Label("llama-server not found", systemImage: "exclamationmark.triangle.fill")
        .font(.system(size: 11.5, weight: .semibold))
        .foregroundStyle(.orange)
      Text("Install with Homebrew or locate an existing binary (e.g. Llama.app).")
        .font(.system(size: 11))
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
      HStack(spacing: 8) {
        Button(ui.copiedBrewCommand ? "Copied" : "Copy brew command") {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString("brew install llama.cpp", forType: .string)
          ui.copiedBrewCommand = true
          Task {
            try? await Task.sleep(for: .seconds(1.5))
            ui.copiedBrewCommand = false
          }
        }
        .buttonStyle(.link)
        .font(.system(size: 11))

        Button("Choose Binary…") {
          if let path = withFilePicker({ BrowserLauncher.chooseExecutable(title: "Select llama-server") }) {
            var next = controller.settings
            next.customLlamaBinaryPath = path
            controller.updateSettings(next)
          }
        }
        .buttonStyle(.link)
        .font(.system(size: 11))
      }
    }
    .padding(.horizontal, 14)
    .padding(.bottom, 8)
  }

  private func externalNotice(_ state: ExternalInstanceState) -> some View {
    let port: Int = switch state {
    case .ready(let p), .loading(let p): p
    }
    return Text("Managed by another local-ai process on port \(String(port)).")
      .font(.system(size: 11))
      .foregroundStyle(.secondary)
      .padding(.horizontal, 14)
      .padding(.bottom, 8)
  }

  private func errorNotice(_ message: String) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(message)
        .font(.system(size: 11))
        .foregroundStyle(.red)
        .lineLimit(2)
        .fixedSize(horizontal: false, vertical: true)
      Button("View Logs…") {
        navigate(to: .logs)
      }
      .buttonStyle(.link)
      .font(.system(size: 11))
    }
    .padding(.horizontal, 14)
    .padding(.bottom, 8)
  }

  private var restartNotice: some View {
    HStack {
      Text("Changes apply on restart.")
        .font(.system(size: 11))
        .foregroundStyle(.secondary)
      Spacer()
      Button("Restart Now") {
        Task { await controller.restart() }
      }
      .buttonStyle(.link)
      .font(.system(size: 11, weight: .medium))
    }
    .padding(.horizontal, 14)
    .padding(.bottom, 8)
  }

  private var primaryActionRows: some View {
    VStack(spacing: 4) {
      if controller.isRunning || controller.externalInstance != nil {
        MenuActionRow(
          id: "open-console",
          hover: ui.hover,
          title: "Open Broadcast Console",
          systemImage: "safari",
          trailingSymbol: "arrow.up.right",
          isTinted: true
        ) {
          openConsole()
        }
        if controller.isSleeping {
          MenuActionRow(
            id: "wake",
            hover: ui.hover,
            title: controller.isWaking ? "Waking Local AI…" : "Wake Local AI",
            systemImage: "bolt.fill",
            isDisabled: controller.isWaking
          ) {
            Task { await controller.wakeIfSleeping() }
          }
        }
      } else {
        MenuActionRow(
          id: "start-broadcast",
          hover: ui.hover,
          title: "Start Broadcast",
          systemImage: "dot.radiowaves.left.and.right",
          trailingSymbol: "arrow.up.right",
          isTinted: true,
          isDisabled: controller.binaryMatch == nil
        ) {
          Task {
            await controller.start(openConsoleOnStart: openConsole)
          }
        }
      }
    }
  }

  private var shouldShowActiveServices: Bool {
    controller.isRunning ||
      controller.llmState.phase == .failed ||
      controller.sttState.phase == .failed
  }

  private var activeServicesSection: some View {
    VStack(alignment: .leading, spacing: 2) {
      MenuSectionHeader(title: "Services")
      if controller.isLoading {
        TimelineView(.periodic(from: .now, by: 0.5)) { context in
          VStack(spacing: 2) {
            serviceRow(title: "Translation", state: controller.llmState, now: context.date)
            serviceRow(title: "Speech-to-Text", state: controller.sttState, now: context.date)
          }
        }
      } else {
        serviceRow(title: "Translation", state: controller.llmState, now: Date())
        serviceRow(title: "Speech-to-Text", state: controller.sttState, now: Date())
      }
    }
  }

  private func serviceRow(title: String, state: ServerInstanceState, now: Date) -> some View {
    HStack(spacing: 8) {
      statusIndicator(for: state.phase)
        .frame(width: 14, height: 14, alignment: .center)
      VStack(alignment: .leading, spacing: 0.5) {
        Text(title)
          .font(.system(size: 12.5))
          .foregroundStyle(.primary)
        Text(state.modelLabel)
          .font(.system(size: 10.5))
          .foregroundStyle(.secondary)
          .lineLimit(1)
      }
      Spacer(minLength: 8)
      Text(phaseLabel(state, now: now))
        .font(.system(size: 11))
        .foregroundStyle(state.phase == .failed ? .red : .secondary)
        .monospacedDigit()
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 3)
    .help("127.0.0.1:\(String(state.publicPort))")
  }

  @ViewBuilder
  private func statusIndicator(for phase: ServerPhase) -> some View {
    if phase.isTransientLoading {
      ProgressView()
        .controlSize(.mini)
    } else {
      let color: Color = switch phase {
      case .ready: .green
      case .failed: .red
      case .sleeping, .stopped: .secondary.opacity(0.6)
      case .downloading, .loading, .restarting: .orange
      }
      Circle()
        .fill(color)
        .frame(width: 6.5, height: 6.5)
    }
  }

  private var presetSection: some View {
    let recommended = Presets.selectDefaultPreset(physicalMemoryBytes: controller.physicalMemoryBytes)
    let activeName = controller.resolvedPreset.name
    let hasCustomWeights = !controller.settings.hasKnownWeights

    return VStack(alignment: .leading, spacing: 1) {
      MenuSectionHeader(title: hasCustomWeights ? "Preset (Custom Override)" : "Preset")

      ForEach(tiers) { tier in
        let preset = presetFor(tier)
        let isSelected = activeName == tier
        let isRecommended = recommended == tier
        let eval = controller.memorySnapshot.map {
          SystemMemory.evaluateWiredHeadroom(
            wireLimitBytes: $0.wireLimitBytes,
            currentWiredBytes: $0.currentWiredBytes,
            estimatedAiGb: preset.estimatedTotalWiredGb
          )
        }
        let sizeColor: Color = switch eval?.level {
        case .critical: .red
        case .warn: .orange
        case .ok, .none: .secondary
        }

        MenuRowButton(id: "preset-\(tier.rawValue)", hover: ui.hover) {
          selectPreset(tier, recommended: recommended)
        } content: {
          HStack(alignment: .center, spacing: 7) {
            Image(systemName: "checkmark")
              .font(.system(size: 11.5, weight: .semibold))
              .foregroundStyle(.primary)
              .opacity(isSelected ? 1 : 0)
              .frame(width: 14, alignment: .center)

            VStack(alignment: .leading, spacing: 1) {
              HStack(spacing: 5) {
                Text(tier.displayName)
                  .font(.system(size: 12.5, weight: isSelected ? .medium : .regular))
                  .foregroundStyle(.primary)
                if isRecommended {
                  Text(controller.settings.preset == .auto ? "Auto" : "Recommended")
                    .font(.system(size: 9.5, weight: .medium))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 1)
                    .background(Color.primary.opacity(0.08), in: Capsule())
                }
              }
              Text("\(preset.llm.shortLabel) · \(preset.stt.shortLabel)")
                .font(.system(size: 10.5))
                .foregroundStyle(.secondary)
                .lineLimit(1)
            }

            Spacer(minLength: 6)

            Text(String(format: "~%.1f GB", preset.estimatedTotalWiredGb))
              .font(.system(size: 11))
              .foregroundStyle(sizeColor)
              .monospacedDigit()
          }
        }
      }

      if let headroomNote {
        Text(headroomNote.text)
          .font(.system(size: 10.5))
          .foregroundStyle(headroomNote.color)
          .padding(.horizontal, 14)
          .padding(.top, 5)
          .padding(.bottom, 1)
      }
    }
  }

  private var headroomNote: (text: String, color: Color)? {
    if let eval = controller.headroom {
      if eval.projectedFreeGb < 0 {
        return (
          String(format: "Exceeds wired limit by %.1f GB — choose a lighter preset.", abs(eval.projectedFreeGb)),
          .red
        )
      }
      let color: Color = switch eval.level {
      case .critical: .red
      case .warn: .orange
      case .ok: .secondary
      }
      return (String(format: "%.1f GB wired headroom remaining", eval.projectedFreeGb), color)
    }
    let ramGb = Int((Double(controller.physicalMemoryBytes) / 1_073_741_824).rounded())
    return ("\(String(ramGb)) GB unified memory · custom weights active", .secondary)
  }

  private func selectPreset(_ tier: ResolvedPresetName, recommended: ResolvedPresetName) {
    var next = controller.settings
    if tier == recommended {
      next.preset = .auto
    } else {
      next.preset = switch tier {
      case .light: .light
      case .balanced: .balanced
      case .best: .best
      }
    }
    controller.updateSettings(next)
  }

  private func presetFor(_ tier: ResolvedPresetName) -> ResolvedPreset {
    let choice: LocalAiPresetChoice = switch tier {
    case .light: .light
    case .balanced: .balanced
    case .best: .best
    }
    return Presets.resolve(choice: choice, physicalMemoryBytes: controller.physicalMemoryBytes)
  }

  private func phaseLabel(_ state: ServerInstanceState, now: Date) -> String {
    switch state.phase {
    case .stopped: "Off"
    case .sleeping: "Sleeping"
    case .failed: "Failed"
    case .ready:
      if let readySeconds = state.readySeconds {
        String(format: "Ready · %.1fs", readySeconds)
      } else {
        "Ready"
      }
    case .downloading:
      elapsedLabel("Downloading", since: state.startedAt, now: now)
    case .loading:
      elapsedLabel("Loading", since: state.startedAt, now: now)
    case .restarting:
      "Restarting…"
    }
  }

  private func elapsedLabel(_ prefix: String, since startedAt: Date?, now: Date) -> String {
    guard let startedAt else { return "\(prefix)…" }
    let elapsed = max(0, now.timeIntervalSince(startedAt))
    return String(format: "%@ %.1fs", prefix, elapsed)
  }

  private var quitHeaderButton: some View {
    let isHovered = ui.hover.hoveredId == "quit"
    return Button {
      NSApp.terminate(nil)
    } label: {
      Image(systemName: "power")
        .font(.system(size: 10.5, weight: .semibold))
        .foregroundStyle(Color.red.opacity(0.88))
        .frame(width: 24, height: 24)
        .background(
          RoundedRectangle(cornerRadius: 6, style: .continuous)
            .fill(Color.red.opacity(isHovered ? 0.22 : 0.12))
        )
        .overlay(
          RoundedRectangle(cornerRadius: 6, style: .continuous)
            .strokeBorder(Color.red.opacity(isHovered ? 0.36 : 0.24), lineWidth: 0.75)
        )
    }
    .buttonStyle(.plain)
    .keyboardShortcut("q")
    .help("Quit Good News Translator (⌘Q)")
    .accessibilityLabel("Quit Good News Translator")
    .onHover { inside in
      if inside {
        ui.hover.hoveredId = "quit"
      } else if ui.hover.hoveredId == "quit" {
        ui.hover.hoveredId = nil
      }
    }
  }

  private func openConsole() {
    BrowserLauncher.open(
      url: controller.settings.broadcastLaunchUrl(),
      browserBundleId: controller.settings.browserBundleId
    )
  }
}
