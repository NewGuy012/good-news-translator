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
    ScrollViewReader { proxy in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 2) {
          if filteredLogs.isEmpty {
            ContentUnavailableView(
              "No Log Output",
              systemImage: "text.alignleft",
              description: Text("Start the local AI servers to view live output.")
            )
            .frame(maxWidth: .infinity, minHeight: 300)
          } else {
            ForEach(filteredLogs) { entry in
              HStack(alignment: .top, spacing: 10) {
                Text(Self.timeFormatter.string(from: entry.timestamp))
                  .foregroundStyle(.tertiary)
                  .frame(width: 58, alignment: .leading)
                Text(entry.source.rawValue)
                  .fontWeight(.semibold)
                  .foregroundStyle(color(for: entry.source))
                  .frame(width: 48, alignment: .leading)
                Text(entry.message)
                  .frame(maxWidth: .infinity, alignment: .leading)
              }
              .font(.system(size: 11, design: .monospaced))
              .textSelection(.enabled)
              .padding(.horizontal, 14)
              .padding(.vertical, 1.5)
              .id(entry.id)
            }
          }
        }
        .padding(.vertical, 8)
      }
      .background(Color(nsColor: .textBackgroundColor))
      .onChange(of: filteredLogs.last?.id) { _, lastId in
        if let lastId {
          proxy.scrollTo(lastId, anchor: .bottom)
        }
      }
    }
    .frame(minWidth: 600, minHeight: 340)
    .toolbar {
      ToolbarItem(placement: .principal) {
        Picker("Source", selection: $ui.selectedSource) {
          Text("All").tag(Optional<LogSource>.none)
          ForEach(LogSource.allCases) { source in
            Text(source.rawValue).tag(Optional(source))
          }
        }
        .pickerStyle(.segmented)
        .frame(maxWidth: 320)
      }

      ToolbarItemGroup(placement: .primaryAction) {
        Button {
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
        } label: {
          Label(ui.copied ? "Copied" : "Copy", systemImage: ui.copied ? "checkmark" : "doc.on.doc")
        }
        .help("Copy visible logs")

        Button {
          controller.clearLogs()
        } label: {
          Label("Clear", systemImage: "trash")
        }
        .help("Clear log buffer")
      }
    }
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
