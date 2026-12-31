import AppKit
import GntMenuBarCore

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
  private let controller = LlamaServerController()
  private var statusBarController: StatusBarController?

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.setActivationPolicy(.accessory)
    statusBarController = StatusBarController(controller: controller)
  }

  func applicationWillTerminate(_ notification: Notification) {
    controller.shutdownBlocking()
  }
}

@MainActor
@main
enum GoodNewsTranslatorMain {
  static func main() {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    withExtendedLifetime(delegate) {
      app.run()
    }
  }
}
