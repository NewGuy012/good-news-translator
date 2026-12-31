import AppKit
import GntMenuBarCore
import Observation
import SwiftUI

@MainActor
@Observable
final class LogsViewState {
  var selectedSource: LogSource?
  var copied = false
}

struct LogsView: View {
  @Bindable var controller: LlamaServerController
  @Bindable var ui: LogsViewState

  private var filteredLogs: [LogEntry] {
    controller.logs.filter { ui.selectedSource == nil || $0.source == ui.selectedSource }
  }

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 10) {
        Picker("Filter", selection: $ui.selectedSource) {
          Text("All").tag(Optional<LogSource>.none)
          ForEach(LogSource.allCases) { source in
            Text(source.rawValue).tag(Optional(source))
          }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .frame(maxWidth: 340)

        Spacer()

        Button(ui.copied ? "Copied" : "Copy Logs") {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(
            controller.formattedLogsText(filter: ui.selectedSource),
            forType: .string
          )
          ui.copied = true
          Task {
            try? await Task.sleep(for: .seconds(1.5))
            ui.copied = false
          }
        }
        .controlSize(.small)

        Button("Clear") {
          controller.clearLogs()
        }
        .controlSize(.small)
      }
      .padding(10)

      Divider()

      ScrollViewReader { proxy in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 2) {
            if filteredLogs.isEmpty {
              Text("No logs yet. Start the servers to view live output.")
                .font(.system(size: 12))
                .foregroundStyle(.secondary)
                .padding(16)
            } else {
              ForEach(filteredLogs) { entry in
                HStack(alignment: .top, spacing: 8) {
                  Text(Self.timeFormatter.string(from: entry.timestamp))
                    .foregroundStyle(.secondary)
                    .frame(width: 62, alignment: .leading)
                  Text("[\(entry.source.rawValue)]")
                    .fontWeight(.semibold)
                    .foregroundStyle(color(for: entry.source))
                    .frame(width: 58, alignment: .leading)
                  Text(entry.message)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .font(.system(size: 11, design: .monospaced))
                .textSelection(.enabled)
                .padding(.horizontal, 10)
                .padding(.vertical, 1)
                .id(entry.id)
              }
            }
          }
          .padding(.vertical, 6)
        }
        .background(Color(nsColor: .textBackgroundColor))
        .onChange(of: filteredLogs.last?.id) { _, lastId in
          if let lastId {
            proxy.scrollTo(lastId, anchor: .bottom)
          }
        }
      }
    }
    .frame(minWidth: 560, minHeight: 320)
  }

  private func color(for source: LogSource) -> Color {
    switch source {
    case .llm: .blue
    case .stt: .teal
    case .proxy: .orange
    case .system: .secondary
    }
  }

  private static let timeFormatter: DateFormatter = {
    let f = DateFormatter()
    f.dateFormat = "HH:mm:ss"
    return f
  }()
}
