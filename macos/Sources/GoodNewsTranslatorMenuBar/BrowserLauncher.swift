import AppKit
import Foundation

public struct BrowserOption: Identifiable, Equatable, Sendable {
  public let id: String
  public let name: String
  public let appURL: URL
}

@MainActor
public enum BrowserLauncher {
  private static let knownBrowsers: [(bundleId: String, name: String)] = [
    ("com.google.Chrome", "Google Chrome"),
    ("com.microsoft.edgemac", "Microsoft Edge"),
    ("com.brave.Browser", "Brave"),
    ("company.thebrowser.Browser", "Arc"),
    ("com.apple.Safari", "Safari"),
  ]

  public static func detectedBrowsers() -> [BrowserOption] {
    knownBrowsers.compactMap { entry in
      guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: entry.bundleId) else {
        return nil
      }
      return BrowserOption(id: entry.bundleId, name: entry.name, appURL: url)
    }
  }

  public static func open(url: URL, browserBundleId: String?) {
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

  public static func chooseExecutable(title: String) -> String? {
    let panel = NSOpenPanel()
    panel.title = title
    panel.canChooseFiles = true
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = false
    panel.showsHiddenFiles = true
    NSApp.activate(ignoringOtherApps: true)
    return panel.runModal() == .OK ? panel.url?.path : nil
  }

  public static func chooseGgufFile(title: String) -> String? {
    let panel = NSOpenPanel()
    panel.title = title
    panel.canChooseFiles = true
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = false
    NSApp.activate(ignoringOtherApps: true)
    return panel.runModal() == .OK ? panel.url?.path : nil
  }
}
