import AppKit
import GntMenuBarCore
import Observation
import SwiftUI

@MainActor
@Observable
final class LogsViewState {
  var selectedSource: LogSource?
  var copied = false
  @ObservationIgnored private var copyResetTask: Task<Void, Never>?

  func flashCopied() {
    copied = true
    copyResetTask?.cancel()
    copyResetTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(1.5))
      guard !Task.isCancelled else { return }
      self?.copied = false
    }
  }
}

struct LogsView: View {
  @Bindable var controller: LlamaServerController
  @Bindable var ui: LogsViewState

  var body: some View {
    let entries = controller.logs.filter { ui.selectedSource == nil || $0.source == ui.selectedSource }
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 8) {
        Picker("Source", selection: $ui.selectedSource) {
          Text("All").tag(Optional<LogSource>.none)
          ForEach(LogSource.allCases) { source in
            Text(source.rawValue).tag(Optional(source))
          }
        }
        .pickerStyle(.segmented)
        .labelsHidden()

        toolbarIconButton(systemImage: ui.copied ? "checkmark" : "doc.on.doc", help: "Copy visible logs") {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(
            controller.formattedLogsText(filter: ui.selectedSource),
            forType: .string
          )
          ui.flashCopied()
        }

        toolbarIconButton(systemImage: "trash", help: "Clear log buffer") {
          controller.clearLogs()
        }
      }
      .padding(.horizontal, 12)
      .padding(.top, 2)
      .padding(.bottom, 8)

      ScrollViewReader { proxy in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 2) {
            if entries.isEmpty {
              ContentUnavailableView(
                "No Log Output",
                systemImage: "text.alignleft",
                description: Text("Start the local AI servers to view live output.")
              )
              .frame(maxWidth: .infinity, minHeight: 260)
            } else {
              ForEach(entries) { entry in
                HStack(alignment: .top, spacing: 8) {
                  Text(Self.timeFormatter.string(from: entry.timestamp))
                    .foregroundStyle(.tertiary)
                    .frame(width: 54, alignment: .leading)
                  Text(entry.source.rawValue)
                    .fontWeight(.semibold)
                    .foregroundStyle(color(for: entry.source))
                    .frame(width: 44, alignment: .leading)
                  Text(entry.message)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .font(.system(size: 10.5, design: .monospaced))
                .textSelection(.enabled)
                .padding(.horizontal, 12)
                .padding(.vertical, 1)
                .id(entry.id)
              }
            }
          }
          .padding(.vertical, 4)
        }
        .frame(height: 300)
        .onChange(of: entries.last?.id) { _, lastId in
          if let lastId {
            proxy.scrollTo(lastId, anchor: .bottom)
          }
        }
      }
    }
  }

  private func toolbarIconButton(
    systemImage: String,
    help: String,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Image(systemName: systemImage)
        .font(.system(size: 11, weight: .medium))
        .foregroundStyle(.secondary)
        .frame(width: 24, height: 22)
        .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
    }
    .buttonStyle(.plain)
    .help(help)
    .accessibilityLabel(help)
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
