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
  let withFilePicker: (() -> String?) -> String?

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Picker("Section", selection: $ui.selectedTab) {
        ForEach(SettingsTab.allCases) { tab in
          Text(tab.rawValue).tag(tab)
        }
      }
      .pickerStyle(.segmented)
      .labelsHidden()
      .padding(.horizontal, 14)
      .padding(.bottom, 8)
      .padding(.top, 2)

      ScrollView {
        Group {
          switch ui.selectedTab {
          case .general:
            generalTab
          case .models:
            modelsTab
          }
        }
        .padding(.horizontal, 14)
        .padding(.bottom, 6)
      }
      .frame(maxHeight: 410)
    }
    .onAppear {
      ui.sync(from: controller.settings)
      ui.browsers = BrowserLauncher.detectedBrowsers()
    }
  }

  private var generalTab: some View {
    VStack(alignment: .leading, spacing: 14) {
      sectionBlock("Startup & Network") {
        settingToggle("Launch at Login", isOn: Binding(get: { ui.launchAtLogin }, set: setLaunchAtLogin))
        if let msg = ui.loginItemMessage {
          Text(msg)
            .font(.system(size: 10.5))
            .foregroundStyle(.orange)
        }
        settingToggle("Offline Mode", isOn: autoSaveBinding(\.offlineMode))
      }

      sectionBlock("Broadcast Console") {
        VStack(alignment: .leading, spacing: 4) {
          Text("Console URL")
            .font(.system(size: 11.5))
            .foregroundStyle(.secondary)
          TextField("https://…/host", text: broadcastUrlBinding)
            .textFieldStyle(.roundedBorder)
            .labelsHidden()
            .font(.system(size: 11.5))
          if ui.draft.validatedBroadcastUrl() == nil {
            Text("Enter a valid http:// or https:// URL.")
              .font(.system(size: 10.5))
              .foregroundStyle(.red)
          }
          HStack(spacing: 10) {
            Button("Production") {
              ui.draft.broadcastUrl = AppSettings.defaultBroadcastUrl
              controller.updateSettings(ui.draft)
            }
            .buttonStyle(.link)
            .font(.system(size: 11))
            Button("Local Dev (8787)") {
              ui.draft.broadcastUrl = "http://localhost:8787/host"
              controller.updateSettings(ui.draft)
            }
            .buttonStyle(.link)
            .font(.system(size: 11))
          }
        }

        HStack {
          Text("Open In")
            .font(.system(size: 12.5))
          Spacer()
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
          .labelsHidden()
          .frame(maxWidth: 164)
        }
      }

      sectionBlock("Engine") {
        HStack(alignment: .center, spacing: 8) {
          VStack(alignment: .leading, spacing: 1) {
            if let match = BinaryLocator.locate(customPath: ui.draft.customLlamaBinaryPath) {
              Text(match.path)
                .font(.system(size: 10.5, design: .monospaced))
                .lineLimit(1)
                .truncationMode(.middle)
              Text("Source: \(match.source.displayName)")
                .font(.system(size: 10.5))
                .foregroundStyle(.secondary)
            } else {
              Text("llama-server not found")
                .font(.system(size: 11))
                .foregroundStyle(.orange)
            }
          }
          Spacer()
          Button("Choose…") {
            if let path = withFilePicker({ BrowserLauncher.chooseExecutable(title: "Select llama-server") }) {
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

      sectionBlock("Power") {
        Stepper(
          value: autoSaveBinding(\.idleSleepMinutes),
          in: 0...AppSettings.maxIdleMinutes,
          step: 5
        ) {
          HStack {
            Text("Sleep when idle")
              .font(.system(size: 12.5))
            Spacer()
            Text(ui.draft.idleSleepMinutes == 0 ? "Off" : "\(String(ui.draft.idleSleepMinutes)) min")
              .font(.system(size: 11.5))
              .foregroundStyle(.secondary)
              .monospacedDigit()
          }
        }
        Stepper(
          value: autoSaveBinding(\.idleExitMinutes),
          in: 0...AppSettings.maxIdleMinutes,
          step: 5
        ) {
          HStack {
            Text("Quit servers when idle")
              .font(.system(size: 12.5))
            Spacer()
            Text(ui.draft.idleExitMinutes == 0 ? "Off" : "\(String(ui.draft.idleExitMinutes)) min")
              .font(.system(size: 11.5))
              .foregroundStyle(.secondary)
              .monospacedDigit()
          }
        }
      }
    }
  }

  private var modelsTab: some View {
    VStack(alignment: .leading, spacing: 14) {
      sectionBlock("Loopback Ports") {
        HStack(spacing: 12) {
          labeledField("LLM Port", placeholder: "8080", text: portBinding(isLlm: true))
          labeledField("STT Port", placeholder: "8081", text: portBinding(isLlm: false))
        }
        if !ui.portsValid {
          Text("Enter two distinct ports between 1 and 65535.")
            .font(.system(size: 10.5))
            .foregroundStyle(.red)
        }
      }

      sectionBlock("Translation Override") {
        labeledField("Hugging Face repo", placeholder: "Preset default", text: autoSaveBinding(\.customLlmRepo))
        VStack(alignment: .leading, spacing: 3) {
          Text("Local .gguf path")
            .font(.system(size: 11))
            .foregroundStyle(.secondary)
          HStack(spacing: 6) {
            TextField("Optional", text: autoSaveBinding(\.customLlmModelPath))
              .textFieldStyle(.roundedBorder)
              .labelsHidden()
              .font(.system(size: 11))
            Button("Browse…") {
              if let path = withFilePicker({ BrowserLauncher.chooseGgufFile(title: "Select LLM GGUF") }) {
                ui.draft.customLlmModelPath = path
                controller.updateSettings(ui.draft)
              }
            }
            .controlSize(.small)
          }
        }
        HStack(spacing: 12) {
          labeledField("Context size", placeholder: "2048", text: ctxBinding)
          VStack(alignment: .leading, spacing: 3) {
            Text("KV Cache")
              .font(.system(size: 11))
              .foregroundStyle(.secondary)
            Picker("KV Cache", selection: autoSaveBinding(\.llmKvType)) {
              ForEach(KvCacheType.allCases) { kv in
                Text(kv.rawValue).tag(kv)
              }
            }
            .labelsHidden()
          }
        }
        HStack(spacing: 12) {
          triStatePicker("Disable Thinking", keyPath: \.customDisableThinking)
          triStatePicker("SWA Full", keyPath: \.customSwaFull)
        }
      }

      sectionBlock("Speech-to-Text Override") {
        labeledField("Hugging Face repo", placeholder: "Preset default", text: autoSaveBinding(\.customSttRepo))
        VStack(alignment: .leading, spacing: 3) {
          Text("Local .gguf path")
            .font(.system(size: 11))
            .foregroundStyle(.secondary)
          HStack(spacing: 6) {
            TextField("Optional", text: autoSaveBinding(\.customSttModelPath))
              .textFieldStyle(.roundedBorder)
              .labelsHidden()
              .font(.system(size: 11))
            Button("Browse…") {
              if let path = withFilePicker({ BrowserLauncher.chooseGgufFile(title: "Select STT GGUF") }) {
                ui.draft.customSttModelPath = path
                controller.updateSettings(ui.draft)
              }
            }
            .controlSize(.small)
          }
        }
      }

      Divider().opacity(0.6)

      HStack {
        Spacer()
        Button("Reset All Settings to Defaults", role: .destructive) {
          controller.resetSettingsToDefaults()
          ui.sync(from: controller.settings)
        }
        .buttonStyle(.link)
        .font(.system(size: 11.5))
        .foregroundStyle(Color.red.opacity(0.88))
        Spacer()
      }
      .padding(.bottom, 2)
    }
  }

  private func sectionBlock<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(title)
        .font(.system(size: 11, weight: .semibold))
        .foregroundStyle(.secondary)
      VStack(alignment: .leading, spacing: 8) {
        content()
      }
    }
  }

  private func settingToggle(_ title: String, isOn: Binding<Bool>) -> some View {
    HStack {
      Text(title)
        .font(.system(size: 12.5))
      Spacer()
      Toggle(title, isOn: isOn)
        .toggleStyle(.switch)
        .controlSize(.small)
        .labelsHidden()
    }
  }

  private func labeledField(_ title: String, placeholder: String, text: Binding<String>) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(title)
        .font(.system(size: 11))
        .foregroundStyle(.secondary)
      TextField(placeholder, text: text)
        .textFieldStyle(.roundedBorder)
        .labelsHidden()
        .font(.system(size: 11.5))
        .monospacedDigit()
    }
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
    VStack(alignment: .leading, spacing: 3) {
      Text(title)
        .font(.system(size: 11))
        .foregroundStyle(.secondary)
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
      .labelsHidden()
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
