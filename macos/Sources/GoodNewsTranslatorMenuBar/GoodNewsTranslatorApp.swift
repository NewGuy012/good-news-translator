import AppKit
import GntMenuBarCore
import SwiftUI

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
  weak var controller: LlamaServerController?

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.setActivationPolicy(.accessory)
  }

  func applicationWillTerminate(_ notification: Notification) {
    controller?.shutdownBlocking()
  }
}

@main
struct GoodNewsTranslatorApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
  private let controller: LlamaServerController
  private let popoverState = PopoverViewState()
  private let settingsState: SettingsViewState
  private let logsState = LogsViewState()

  init() {
    let ctrl = LlamaServerController()
    controller = ctrl
    settingsState = SettingsViewState(settings: ctrl.settings)
    appDelegate.controller = ctrl
  }

  var body: some Scene {
    MenuBarExtra {
      MenuBarPopoverView(controller: controller, ui: popoverState)
    } label: {
      Image(nsImage: StatusBarIcon.image(for: StatusBarIcon.state(for: controller)))
        .accessibilityLabel("Good News Translator")
    }
    .menuBarExtraStyle(.window)

    Window("Settings", id: "settings") {
      SettingsView(controller: controller, ui: settingsState)
    }
    .windowResizability(.contentSize)
    .defaultPosition(.center)

    Window("Server Logs", id: "logs") {
      LogsView(controller: controller, ui: logsState)
    }
    .defaultSize(width: 740, height: 480)
    .defaultPosition(.center)
  }
}
