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
      settingsUI: settingsState,
      logsUI: logsState,
      withFilePicker: { [weak self] picker in
        self?.runWithSuspendedDismiss(picker)
      }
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
    controller.setMemoryPollingActive(true)
    popoverState.hover.hoveredId = nil
    popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
    popover.contentViewController?.view.window?.makeKey()
    startOutsideClickMonitor()
  }

  func popoverDidClose(_ notification: Notification) {
    controller.setMemoryPollingActive(false)
    popoverState.hover.hoveredId = nil
    popoverState.page = .main
    stopOutsideClickMonitor()
  }

  /// Keeps the popover open while NSOpenPanel is active instead of closing as transient.
  private func runWithSuspendedDismiss(_ picker: () -> String?) -> String? {
    let prevBehavior = popover.behavior
    popover.behavior = .applicationDefined
    stopOutsideClickMonitor()
    defer {
      popover.behavior = prevBehavior
      if popover.isShown {
        startOutsideClickMonitor()
      }
    }
    return picker()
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
