import GntMenuBarCore
import Observation
import SwiftUI

@MainActor
@Observable
final class SettingsViewState {
  var draft: AppSettings
  var browsers: [BrowserOption] = []
  var ctxText: String
  var savedNote = false

  init(settings: AppSettings) {
    self.draft = settings
    self.ctxText = settings.llmCtxSize.map(String.init) ?? ""
  }
}

struct SettingsView: View {
  @Bindable var controller: LlamaServerController
  @Bindable var ui: SettingsViewState

  var body: some View {
    VStack(spacing: 0) {
      TabView {
        generalTab
          .tabItem { Label("General", systemImage: "gear") }
        modelsTab
          .tabItem { Label("Models & Ports", systemImage: "cpu") }
      }
      .padding(14)

      Divider()

      HStack {
        Button("Reset Defaults") {
          ui.draft = AppSettings()
          ui.ctxText = ""
          persist()
        }
        Spacer()
        if ui.savedNote {
          Text("Saved")
            .font(.caption)
            .foregroundStyle(.secondary)
        }
        if !ui.draft.hasValidPorts {
          Text("Ports must differ (1–65535).")
            .font(.caption)
            .foregroundStyle(.red)
        } else if ui.draft.validatedBroadcastUrl() == nil {
          Text("Enter an http:// or https:// URL.")
            .font(.caption)
            .foregroundStyle(.red)
        }
        Button("Save") {
          persist()
        }
        .buttonStyle(.borderedProminent)
        .disabled(!ui.draft.hasValidPorts || ui.draft.validatedBroadcastUrl() == nil)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 10)
    }
    .frame(width: 490, height: 430)
    .onAppear {
      ui.draft = controller.settings
      ui.ctxText = controller.settings.llmCtxSize.map(String.init) ?? ""
      ui.browsers = BrowserLauncher.detectedBrowsers()
    }
  }

  private var generalTab: some View {
    Form {
      Section("Broadcast Console") {
        TextField("Console URL", text: $ui.draft.broadcastUrl)
          .textFieldStyle(.roundedBorder)
        HStack(spacing: 8) {
          Button("Production") {
            ui.draft.broadcastUrl = AppSettings.defaultBroadcastUrl
          }
          .controlSize(.small)
          Button("Local Dev (:8787)") {
            ui.draft.broadcastUrl = "http://localhost:8787/host"
          }
          .controlSize(.small)
        }
        Picker(
          "Open In",
          selection: Binding(
            get: { ui.draft.browserBundleId ?? "" },
            set: { ui.draft.browserBundleId = $0.isEmpty ? nil : $0 }
          )
        ) {
          Text("System Default").tag("")
          ForEach(ui.browsers) { browser in
            Text(browser.name).tag(browser.id)
          }
        }
      }

      Section("llama-server Binary") {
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
              Text("Not found")
                .foregroundStyle(.orange)
            }
          }
          Spacer()
          Button("Choose…") {
            if let path = BrowserLauncher.chooseExecutable(title: "Select llama-server") {
              ui.draft.customLlamaBinaryPath = path
            }
          }
          .controlSize(.small)
          if !ui.draft.customLlamaBinaryPath.isEmpty {
            Button("Auto") {
              ui.draft.customLlamaBinaryPath = ""
            }
            .controlSize(.small)
          }
        }
      }

      Section("Idle Power Management") {
        Stepper(
          "Sleep after idle: \(ui.draft.idleSleepMinutes == 0 ? "Off" : "\(ui.draft.idleSleepMinutes) min")",
          value: $ui.draft.idleSleepMinutes,
          in: 0...AppSettings.maxIdleMinutes,
          step: 5
        )
        Stepper(
          "Auto-exit after idle: \(ui.draft.idleExitMinutes == 0 ? "Off" : "\(ui.draft.idleExitMinutes) min")",
          value: $ui.draft.idleExitMinutes,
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
          TextField("LLM Port", value: $ui.draft.llmPort, format: .number.grouping(.never))
            .textFieldStyle(.roundedBorder)
          TextField("STT Port", value: $ui.draft.sttPort, format: .number.grouping(.never))
            .textFieldStyle(.roundedBorder)
        }
      }

      Section("LLM Overrides (blank = preset default)") {
        TextField("HF Repo (e.g. unsloth/gemma-4-26B-A4B-it-GGUF:Q8_0)", text: $ui.draft.customLlmRepo)
          .textFieldStyle(.roundedBorder)
        HStack {
          TextField("Local .gguf path", text: $ui.draft.customLlmModelPath)
            .textFieldStyle(.roundedBorder)
          Button("Browse…") {
            if let path = BrowserLauncher.chooseGgufFile(title: "Select LLM GGUF") {
              ui.draft.customLlmModelPath = path
            }
          }
          .controlSize(.small)
        }
        HStack {
          TextField("Context Size (2048)", text: $ui.ctxText)
            .textFieldStyle(.roundedBorder)
          Picker("KV Cache", selection: $ui.draft.llmKvType) {
            ForEach(KvCacheType.allCases) { kv in
              Text(kv.rawValue).tag(kv)
            }
          }
        }
        HStack {
          triStatePicker("Disable Thinking", value: $ui.draft.customDisableThinking)
          triStatePicker("SWA Full", value: $ui.draft.customSwaFull)
        }
      }

      Section("STT Overrides (blank = preset default)") {
        TextField("HF Repo", text: $ui.draft.customSttRepo)
          .textFieldStyle(.roundedBorder)
        HStack {
          TextField("Local .gguf path", text: $ui.draft.customSttModelPath)
            .textFieldStyle(.roundedBorder)
          Button("Browse…") {
            if let path = BrowserLauncher.chooseGgufFile(title: "Select STT GGUF") {
              ui.draft.customSttModelPath = path
            }
          }
          .controlSize(.small)
        }
      }
    }
    .formStyle(.grouped)
  }

  private func triStatePicker(_ title: String, value: Binding<Bool?>) -> some View {
    Picker(
      title,
      selection: Binding(
        get: {
          switch value.wrappedValue {
          case .none: 0
          case .some(true): 1
          case .some(false): 2
          }
        },
        set: { tag in
          value.wrappedValue = tag == 0 ? nil : tag == 1
        }
      )
    ) {
      Text("Auto").tag(0)
      Text("On").tag(1)
      Text("Off").tag(2)
    }
  }

  private func persist() {
    let trimmedCtx = ui.ctxText.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmedCtx.isEmpty {
      ui.draft.llmCtxSize = nil
    } else if let parsed = Int(trimmedCtx) {
      ui.draft.llmCtxSize = max(AppSettings.minCtxSize, min(AppSettings.maxCtxSize, parsed))
      ui.ctxText = String(ui.draft.llmCtxSize!)
    }
    controller.updateSettings(ui.draft)
    ui.savedNote = true
    Task {
      try? await Task.sleep(for: .seconds(1.5))
      ui.savedNote = false
    }
  }
}
