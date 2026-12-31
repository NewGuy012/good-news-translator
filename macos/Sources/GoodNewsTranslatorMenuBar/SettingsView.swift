import GntMenuBarCore
import Observation
import ServiceManagement
import SwiftUI

enum SettingsTab: String, CaseIterable, Identifiable {
  case general = "General"
  case models = "Models"
  var id: String { rawValue }
}

@MainActor
@Observable
final class SettingsViewState {
  var selectedTab: SettingsTab = .general
  var draft: AppSettings
  var browsers: [BrowserOption] = []
  var llmPortText: String
  var sttPortText: String
  var ctxText: String
  var launchAtLogin = SMAppService.mainApp.status == .enabled
  var loginItemMessage: String?

  init(settings: AppSettings) {
    self.draft = settings
    self.llmPortText = String(settings.llmPort)
    self.sttPortText = String(settings.sttPort)
    self.ctxText = settings.llmCtxSize.map(String.init) ?? ""
  }

  var portsValid: Bool {
    guard let llm = Int(llmPortText.trimmingCharacters(in: .whitespaces)),
          let stt = Int(sttPortText.trimmingCharacters(in: .whitespaces))
    else {
      return false
    }
    return (1...65_535).contains(llm) && (1...65_535).contains(stt) && llm != stt
  }

  func sync(from settings: AppSettings) {
    draft = settings
    llmPortText = String(settings.llmPort)
    sttPortText = String(settings.sttPort)
    ctxText = settings.llmCtxSize.map(String.init) ?? ""
    launchAtLogin = SMAppService.mainApp.status == .enabled
  }
}

struct SettingsView: View {
  @Bindable var controller: LlamaServerController
  @Bindable var ui: SettingsViewState

  var body: some View {
    Group {
      switch ui.selectedTab {
      case .general:
        generalTab
      case .models:
        modelsTab
      }
    }
    .frame(width: 472, height: 436)
    .navigationTitle("Settings")
    .toolbarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .principal) {
        Picker("Section", selection: $ui.selectedTab) {
          ForEach(SettingsTab.allCases) { tab in
            Text(tab.rawValue).tag(tab)
          }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .frame(width: 196)
      }
    }
    .onAppear {
      ui.sync(from: controller.settings)
      ui.browsers = BrowserLauncher.detectedBrowsers()
    }
  }

  private var generalTab: some View {
    Form {
      Section("Startup & Network") {
        Toggle(
          "Launch at Login",
          isOn: Binding(
            get: { ui.launchAtLogin },
            set: setLaunchAtLogin
          )
        )
        .toggleStyle(.switch)

        if let msg = ui.loginItemMessage {
          Text(msg)
            .font(.caption)
            .foregroundStyle(.orange)
        }

        Toggle(
          "Offline Mode",
          isOn: autoSaveBinding(\.offlineMode)
        )
        .toggleStyle(.switch)
        .help("Use cached models only and prevent downloads.")
      }

      Section("Broadcast Console") {
        VStack(alignment: .leading, spacing: 6) {
          TextField("Console URL", text: broadcastUrlBinding)
            .textFieldStyle(.roundedBorder)
          if ui.draft.validatedBroadcastUrl() == nil {
            Text("Enter a valid http:// or https:// URL.")
              .font(.caption)
              .foregroundStyle(.red)
          }
          HStack(spacing: 10) {
            Button("Use Production") {
              ui.draft.broadcastUrl = AppSettings.defaultBroadcastUrl
              controller.updateSettings(ui.draft)
            }
            .buttonStyle(.link)
            .font(.caption)
            Button("Use Local Dev (8787)") {
              ui.draft.broadcastUrl = "http://localhost:8787/host"
              controller.updateSettings(ui.draft)
            }
            .buttonStyle(.link)
            .font(.caption)
          }
        }

        Picker(
          "Open In",
          selection: Binding(
            get: { ui.draft.browserBundleId ?? "" },
            set: { value in
              ui.draft.browserBundleId = value.isEmpty ? nil : value
              controller.updateSettings(ui.draft)
            }
          )
        ) {
          Text("System Default").tag("")
          ForEach(ui.browsers) { browser in
            Text(browser.name).tag(browser.id)
          }
        }
      }

      Section("Engine") {
        HStack {
          VStack(alignment: .leading, spacing: 2) {
            if let match = BinaryLocator.locate(customPath: ui.draft.customLlamaBinaryPath) {
              Text(match.path)
                .font(.system(size: 11, design: .monospaced))
                .lineLimit(1)
                .truncationMode(.middle)
              Text("Source: \(match.source.displayName)")
                .font(.caption)
                .foregroundStyle(.secondary)
            } else {
              Text("llama-server not found")
                .font(.caption)
                .foregroundStyle(.orange)
            }
          }
          Spacer()
          Button("Choose…") {
            if let path = BrowserLauncher.chooseExecutable(title: "Select llama-server") {
              ui.draft.customLlamaBinaryPath = path
              controller.updateSettings(ui.draft)
            }
          }
          .controlSize(.small)
          if !ui.draft.customLlamaBinaryPath.isEmpty {
            Button("Auto") {
              ui.draft.customLlamaBinaryPath = ""
              controller.updateSettings(ui.draft)
            }
            .controlSize(.small)
          }
        }
      }

      Section("Power") {
        Stepper(
          "Sleep when idle: \(ui.draft.idleSleepMinutes == 0 ? "Off" : "\(String(ui.draft.idleSleepMinutes)) min")",
          value: autoSaveBinding(\.idleSleepMinutes),
          in: 0...AppSettings.maxIdleMinutes,
          step: 5
        )
        Stepper(
          "Quit servers when idle: \(ui.draft.idleExitMinutes == 0 ? "Off" : "\(String(ui.draft.idleExitMinutes)) min")",
          value: autoSaveBinding(\.idleExitMinutes),
          in: 0...AppSettings.maxIdleMinutes,
          step: 5
        )
      }
    }
    .formStyle(.grouped)
  }

  private var modelsTab: some View {
    Form {
      Section("Loopback Ports") {
        HStack {
          LabeledContent("LLM") {
            TextField("8080", text: portBinding(isLlm: true))
              .textFieldStyle(.roundedBorder)
              .frame(width: 84)
              .monospacedDigit()
          }
          Spacer()
          LabeledContent("STT") {
            TextField("8081", text: portBinding(isLlm: false))
              .textFieldStyle(.roundedBorder)
              .frame(width: 84)
              .monospacedDigit()
          }
        }
        if !ui.portsValid {
          Text("Enter two distinct ports between 1 and 65535.")
            .font(.caption)
            .foregroundStyle(.red)
        }
      }

      Section("Translation Override") {
        TextField("Hugging Face repo (optional)", text: autoSaveBinding(\.customLlmRepo))
          .textFieldStyle(.roundedBorder)
        HStack {
          TextField("Local .gguf path (optional)", text: autoSaveBinding(\.customLlmModelPath))
            .textFieldStyle(.roundedBorder)
          Button("Browse…") {
            if let path = BrowserLauncher.chooseGgufFile(title: "Select LLM GGUF") {
              ui.draft.customLlmModelPath = path
              controller.updateSettings(ui.draft)
            }
          }
          .controlSize(.small)
        }
        HStack {
          TextField("Context size (default 2048)", text: ctxBinding)
            .textFieldStyle(.roundedBorder)
            .monospacedDigit()
          Picker("KV Cache", selection: autoSaveBinding(\.llmKvType)) {
            ForEach(KvCacheType.allCases) { kv in
              Text(kv.rawValue).tag(kv)
            }
          }
        }
        HStack {
          triStatePicker("Disable Thinking", keyPath: \.customDisableThinking)
          triStatePicker("SWA Full", keyPath: \.customSwaFull)
        }
      }

      Section("Speech-to-Text Override") {
        TextField("Hugging Face repo (optional)", text: autoSaveBinding(\.customSttRepo))
          .textFieldStyle(.roundedBorder)
        HStack {
          TextField("Local .gguf path (optional)", text: autoSaveBinding(\.customSttModelPath))
            .textFieldStyle(.roundedBorder)
          Button("Browse…") {
            if let path = BrowserLauncher.chooseGgufFile(title: "Select STT GGUF") {
              ui.draft.customSttModelPath = path
              controller.updateSettings(ui.draft)
            }
          }
          .controlSize(.small)
        }
      }

      Section {
        Button("Reset All Settings to Defaults", role: .destructive) {
          controller.resetSettingsToDefaults()
          ui.sync(from: controller.settings)
        }
      }
    }
    .formStyle(.grouped)
  }

  private func autoSaveBinding<T>(_ keyPath: WritableKeyPath<AppSettings, T>) -> Binding<T> {
    Binding(
      get: { ui.draft[keyPath: keyPath] },
      set: { value in
        ui.draft[keyPath: keyPath] = value
        controller.updateSettings(ui.draft)
      }
    )
  }

  private var broadcastUrlBinding: Binding<String> {
    Binding(
      get: { ui.draft.broadcastUrl },
      set: { value in
        ui.draft.broadcastUrl = value
        if ui.draft.validatedBroadcastUrl() != nil {
          controller.updateSettings(ui.draft)
        }
      }
    )
  }

  private func portBinding(isLlm: Bool) -> Binding<String> {
    Binding(
      get: { isLlm ? ui.llmPortText : ui.sttPortText },
      set: { value in
        if isLlm { ui.llmPortText = value } else { ui.sttPortText = value }
        if ui.portsValid,
           let llm = Int(ui.llmPortText.trimmingCharacters(in: .whitespaces)),
           let stt = Int(ui.sttPortText.trimmingCharacters(in: .whitespaces))
        {
          ui.draft.llmPort = llm
          ui.draft.sttPort = stt
          controller.updateSettings(ui.draft)
        }
      }
    )
  }

  private var ctxBinding: Binding<String> {
    Binding(
      get: { ui.ctxText },
      set: { value in
        ui.ctxText = value
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
          ui.draft.llmCtxSize = nil
          controller.updateSettings(ui.draft)
        } else if let parsed = Int(trimmed) {
          ui.draft.llmCtxSize = max(AppSettings.minCtxSize, min(AppSettings.maxCtxSize, parsed))
          controller.updateSettings(ui.draft)
        }
      }
    )
  }

  private func triStatePicker(_ title: String, keyPath: WritableKeyPath<AppSettings, Bool?>) -> some View {
    Picker(
      title,
      selection: Binding(
        get: {
          switch ui.draft[keyPath: keyPath] {
          case .none: 0
          case .some(true): 1
          case .some(false): 2
          }
        },
        set: { tag in
          ui.draft[keyPath: keyPath] = tag == 0 ? nil : tag == 1
          controller.updateSettings(ui.draft)
        }
      )
    ) {
      Text("Auto").tag(0)
      Text("On").tag(1)
      Text("Off").tag(2)
    }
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
      ui.loginItemMessage = "Move the app to /Applications to enable Launch at Login."
    }
  }
}
