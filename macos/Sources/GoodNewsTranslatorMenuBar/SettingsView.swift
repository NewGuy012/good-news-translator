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
  var browsers: [BrowserOption] = []
  var broadcastUrlText: String
  var llmPortText: String
  var sttPortText: String
  var ctxText: String
  var launchAtLogin = SMAppService.mainApp.status == .enabled
  var loginItemMessage: String?

  init(settings: AppSettings) {
    self.broadcastUrlText = settings.broadcastUrl
    self.llmPortText = String(settings.llmPort)
    self.sttPortText = String(settings.sttPort)
    self.ctxText = settings.llmCtxSize.map(String.init) ?? ""
  }

  var broadcastUrlValid: Bool {
    AppSettings(broadcastUrl: broadcastUrlText).validatedBroadcastUrl() != nil
  }

  var parsedPorts: (llm: Int, stt: Int)? {
    guard let llm = Int(llmPortText.trimmingCharacters(in: .whitespaces)),
          let stt = Int(sttPortText.trimmingCharacters(in: .whitespaces)),
          AppSettings.areValidPorts(llm: llm, stt: stt)
    else {
      return nil
    }
    return (llm, stt)
  }

  /// Outer nil means invalid text; `.some(nil)` means blank (use preset default).
  var parsedCtxSize: Int?? {
    let trimmed = ctxText.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return .some(nil) }
    guard let parsed = Int(trimmed),
          (AppSettings.minCtxSize...AppSettings.maxCtxSize).contains(parsed)
    else {
      return nil
    }
    return .some(parsed)
  }

  func sync(from settings: AppSettings) {
    broadcastUrlText = settings.broadcastUrl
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
        settingToggle("Offline Mode", isOn: settingBinding(\.offlineMode))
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
          if !ui.broadcastUrlValid {
            Text("Enter a valid http:// or https:// URL without embedded credentials.")
              .font(.system(size: 10.5))
              .foregroundStyle(.red)
          }
          HStack(spacing: 10) {
            Button("Production") {
              setBroadcastUrl(AppSettings.defaultBroadcastUrl)
            }
            .buttonStyle(.link)
            .font(.system(size: 11))
            Button("Local Dev (8787)") {
              setBroadcastUrl("http://localhost:8787/host")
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
              get: { controller.settings.browserBundleId ?? "" },
              set: { value in
                updateSetting { $0.browserBundleId = value.isEmpty ? nil : value }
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
            if let match = controller.binaryMatch {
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
            if let path = withFilePicker({
              BrowserLauncher.chooseFile(title: "Select llama-server", showsHiddenFiles: true)
            }) {
              updateSetting { $0.customLlamaBinaryPath = path }
            }
          }
          .controlSize(.small)
          if !controller.settings.customLlamaBinaryPath.isEmpty {
            Button("Auto") {
              updateSetting { $0.customLlamaBinaryPath = "" }
            }
            .controlSize(.small)
          }
        }
      }

      sectionBlock("Power") {
        idleStepper("Sleep when idle", keyPath: \.idleSleepMinutes)
        idleStepper("Quit servers when idle", keyPath: \.idleExitMinutes)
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
        if ui.parsedPorts == nil {
          Text("Enter two distinct ports between 1 and 65535.")
            .font(.system(size: 10.5))
            .foregroundStyle(.red)
        }
      }

      sectionBlock("Translation Override") {
        labeledField("Hugging Face repo", placeholder: "Preset default", text: settingBinding(\.customLlmRepo))
        ggufPathField(title: "Select LLM GGUF", keyPath: \.customLlmModelPath)
        HStack(spacing: 12) {
          labeledField("Context size", placeholder: "2048", text: ctxBinding)
          VStack(alignment: .leading, spacing: 3) {
            Text("KV Cache")
              .font(.system(size: 11))
              .foregroundStyle(.secondary)
            Picker("KV Cache", selection: settingBinding(\.llmKvType)) {
              ForEach(KvCacheType.allCases) { kv in
                Text(kv.rawValue).tag(kv)
              }
            }
            .labelsHidden()
          }
        }
        if ui.parsedCtxSize == nil {
          Text("Enter \(String(AppSettings.minCtxSize))–\(String(AppSettings.maxCtxSize)) or leave blank for preset default.")
            .font(.system(size: 10.5))
            .foregroundStyle(.red)
        }
        HStack(spacing: 12) {
          triStatePicker("Disable Thinking", keyPath: \.customDisableThinking)
          triStatePicker("SWA Full", keyPath: \.customSwaFull)
        }
      }

      sectionBlock("Speech-to-Text Override") {
        labeledField("Hugging Face repo", placeholder: "Preset default", text: settingBinding(\.customSttRepo))
        ggufPathField(title: "Select STT GGUF", keyPath: \.customSttModelPath)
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

  private func idleStepper(_ title: String, keyPath: WritableKeyPath<AppSettings, Int>) -> some View {
    let minutes = controller.settings[keyPath: keyPath]
    return Stepper(
      value: settingBinding(keyPath),
      in: 0...AppSettings.maxIdleMinutes,
      step: 5
    ) {
      HStack {
        Text(title)
          .font(.system(size: 12.5))
        Spacer()
        Text(minutes == 0 ? "Off" : "\(String(minutes)) min")
          .font(.system(size: 11.5))
          .foregroundStyle(.secondary)
          .monospacedDigit()
      }
    }
  }

  private func ggufPathField(title: String, keyPath: WritableKeyPath<AppSettings, String>) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      Text("Local .gguf path")
        .font(.system(size: 11))
        .foregroundStyle(.secondary)
      HStack(spacing: 6) {
        TextField("Optional", text: settingBinding(keyPath))
          .textFieldStyle(.roundedBorder)
          .labelsHidden()
          .font(.system(size: 11))
        Button("Browse…") {
          if let path = withFilePicker({ BrowserLauncher.chooseFile(title: title) }) {
            updateSetting { $0[keyPath: keyPath] = path }
          }
        }
        .controlSize(.small)
      }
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

  private func updateSetting(_ mutate: (inout AppSettings) -> Void) {
    var next = controller.settings
    mutate(&next)
    controller.updateSettings(next)
  }

  private func settingBinding<T>(_ keyPath: WritableKeyPath<AppSettings, T>) -> Binding<T> {
    Binding(
      get: { controller.settings[keyPath: keyPath] },
      set: { value in updateSetting { $0[keyPath: keyPath] = value } }
    )
  }

  private func setBroadcastUrl(_ url: String) {
    ui.broadcastUrlText = url
    updateSetting { $0.broadcastUrl = url }
  }

  private var broadcastUrlBinding: Binding<String> {
    Binding(
      get: { ui.broadcastUrlText },
      set: { value in
        ui.broadcastUrlText = value
        if ui.broadcastUrlValid {
          updateSetting { $0.broadcastUrl = value }
        }
      }
    )
  }

  private func portBinding(isLlm: Bool) -> Binding<String> {
    Binding(
      get: { isLlm ? ui.llmPortText : ui.sttPortText },
      set: { value in
        if isLlm { ui.llmPortText = value } else { ui.sttPortText = value }
        if let ports = ui.parsedPorts {
          updateSetting {
            $0.llmPort = ports.llm
            $0.sttPort = ports.stt
          }
        }
      }
    )
  }

  private var ctxBinding: Binding<String> {
    Binding(
      get: { ui.ctxText },
      set: { value in
        ui.ctxText = value
        if let validCtx = ui.parsedCtxSize {
          updateSetting { $0.llmCtxSize = validCtx }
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
            switch controller.settings[keyPath: keyPath] {
            case .none: 0
            case .some(true): 1
            case .some(false): 2
            }
          },
          set: { tag in
            updateSetting { $0[keyPath: keyPath] = tag == 0 ? nil : tag == 1 }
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
      ui.loginItemMessage = enabled
        ? "Move the app to /Applications to enable Launch at Login."
        : error.localizedDescription
    }
  }
}
