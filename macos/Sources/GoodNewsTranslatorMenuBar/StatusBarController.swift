import AppKit
import GntMenuBarCore
import Observation
import SwiftUI

@MainActor
final class StatusBarController: NSObject, NSPopoverDelegate {
  private let controller: LlamaServerController
  private let popoverState = PopoverViewState()
  private let settingsState: SettingsViewState
  private let logsState = LogsViewState()

  private let statusItem: NSStatusItem
  private let popover = NSPopover()
  private var settingsWindow: NSWindow?
  private var logsWindow: NSWindow?
  private var lastIconState: StatusBarIcon.VisualState?
  private var eventMonitor: Any?

  init(controller: LlamaServerController) {
    self.controller = controller
    self.settingsState = SettingsViewState(settings: controller.settings)
    self.statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    super.init()

    let rootView = MenuBarPopoverView(
      controller: controller,
      ui: popoverState,
      onOpenLogs: { [weak self] in self?.openLogsWindow() },
      onOpenSettings: { [weak self] in self?.openSettingsWindow() }
    )
    let hosting = NSHostingController(rootView: rootView)
    hosting.sizingOptions = .preferredContentSize

    popover.behavior = .transient
    popover.animates = true
    popover.contentViewController = hosting
    popover.delegate = self

    if let button = statusItem.button {
      button.target = self
      button.action = #selector(togglePopover(_:))
      button.sendAction(on: [.leftMouseUp, .rightMouseUp])
      button.toolTip = "Good News Translator"
      button.setAccessibilityLabel("Good News Translator")
    }

    observeIconState()
  }

  @objc private func togglePopover(_ sender: AnyObject?) {
    if popover.isShown {
      popover.performClose(sender)
      return
    }
    guard let button = statusItem.button else { return }
    controller.refreshEnvironment()
    popoverState.hover.hoveredId = nil
    popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
    popover.contentViewController?.view.window?.makeKey()
    startOutsideClickMonitor()
  }

  func popoverDidClose(_ notification: Notification) {
    popoverState.hover.hoveredId = nil
    stopOutsideClickMonitor()
  }

  func openSettingsWindow() {
    popover.performClose(nil)
    if let window = settingsWindow {
      settingsState.sync(from: controller.settings)
      window.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
      return
    }
    let hosting = NSHostingController(rootView: SettingsView(controller: controller, ui: settingsState))
    let window = NSWindow(contentViewController: hosting)
    window.title = "Settings"
    window.styleMask = [.titled, .closable, .miniaturizable]
    window.toolbarStyle = .unified
    window.isReleasedWhenClosed = false
    window.center()
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    settingsWindow = window
  }

  func openLogsWindow() {
    popover.performClose(nil)
    if let window = logsWindow {
      window.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
      return
    }
    let hosting = NSHostingController(rootView: LogsView(controller: controller, ui: logsState))
    let window = NSWindow(contentViewController: hosting)
    window.title = "Server Logs"
    window.styleMask = [.titled, .closable, .miniaturizable, .resizable]
    window.toolbarStyle = .unified
    window.setContentSize(NSSize(width: 740, height: 480))
    window.contentMinSize = NSSize(width: 600, height: 340)
    window.isReleasedWhenClosed = false
    window.center()
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    logsWindow = window
  }

  private func observeIconState() {
    let nextState = withObservationTracking {
      StatusBarIcon.state(for: controller)
    } onChange: { [weak self] in
      Task { @MainActor [weak self] in
        self?.observeIconState()
      }
    }
    if nextState != lastIconState {
      lastIconState = nextState
      statusItem.button?.image = StatusBarIcon.image(for: nextState)
    }
  }

  private func startOutsideClickMonitor() {
    stopOutsideClickMonitor()
    eventMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
      Task { @MainActor [weak self] in
        guard let self, self.popover.isShown else { return }
        self.popover.performClose(nil)
      }
    }
  }

  private func stopOutsideClickMonitor() {
    if let eventMonitor {
      NSEvent.removeMonitor(eventMonitor)
      self.eventMonitor = nil
    }
  }
}
