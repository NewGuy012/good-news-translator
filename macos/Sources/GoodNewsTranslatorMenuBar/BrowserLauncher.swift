import AppKit
import Foundation

struct BrowserOption: Identifiable, Equatable, Sendable {
  let id: String
  let name: String
}

@MainActor
enum BrowserLauncher {
  private static let knownBrowsers: [(bundleId: String, name: String)] = [
    ("com.google.Chrome", "Google Chrome"),
    ("com.microsoft.edgemac", "Microsoft Edge"),
    ("com.brave.Browser", "Brave"),
    ("company.thebrowser.Browser", "Arc"),
    ("com.apple.Safari", "Safari"),
  ]

  static func detectedBrowsers() -> [BrowserOption] {
    knownBrowsers.compactMap { entry in
      guard NSWorkspace.shared.urlForApplication(withBundleIdentifier: entry.bundleId) != nil else {
        return nil
      }
      return BrowserOption(id: entry.bundleId, name: entry.name)
    }
  }

  static func open(url: URL, browserBundleId: String?) {
    if let bundleId = browserBundleId,
       !bundleId.isEmpty,
       let appURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId)
    {
      let config = NSWorkspace.OpenConfiguration()
      config.activates = true
      NSWorkspace.shared.open([url], withApplicationAt: appURL, configuration: config) { _, error in
        if error != nil {
          Task { @MainActor in
            NSWorkspace.shared.open(url)
          }
        }
      }
      return
    }
    NSWorkspace.shared.open(url)
  }

  static func chooseFile(title: String, showsHiddenFiles: Bool = false) -> String? {
    let panel = NSOpenPanel()
    panel.title = title
    panel.canChooseFiles = true
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = false
    panel.showsHiddenFiles = showsHiddenFiles
    NSApp.activate(ignoringOtherApps: true)
    return panel.runModal() == .OK ? panel.url?.path : nil
  }
}
