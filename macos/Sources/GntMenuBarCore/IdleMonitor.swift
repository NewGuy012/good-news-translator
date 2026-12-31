import Foundation

public enum RestartDecision: Equatable, Sendable {
  case allow(delaySeconds: TimeInterval)
  case deny
}

public struct RestartTracker: Sendable {
  public let maxRestarts: Int
  public let windowSeconds: TimeInterval
  private var timestamps: [Date] = []

  public init(maxRestarts: Int = 3, windowSeconds: TimeInterval = 60) {
    self.maxRestarts = maxRestarts
    self.windowSeconds = windowSeconds
  }

  public mutating func recordAttempt(now: Date = Date()) -> RestartDecision {
    let cutoff = now.addingTimeInterval(-windowSeconds)
    timestamps.removeAll { $0 < cutoff }
    guard timestamps.count < maxRestarts else {
      return .deny
    }
    timestamps.append(now)
    let delay = pow(2.0, Double(timestamps.count - 1))
    return .allow(delaySeconds: delay)
  }
}

public final class IdleMonitor: @unchecked Sendable {
  private let lock = NSLock()
  private let queue = DispatchQueue(label: "dev.goodnewstranslator.idle-monitor")
  private let timeoutSeconds: TimeInterval
  private let onIdle: @Sendable () -> Void

  private var armed = false
  private var stopped = false
  private var inFlight = 0
  private var timer: DispatchWorkItem?

  public init(timeoutSeconds: TimeInterval, onIdle: @escaping @Sendable () -> Void) {
    self.timeoutSeconds = timeoutSeconds
    self.onIdle = onIdle
  }

  deinit {
    stop()
  }

  public func arm() {
    lock.withLock {
      guard !stopped, !armed else { return }
      armed = true
      scheduleLocked()
    }
  }

  public func beginRequest() -> @Sendable () -> Void {
    lock.withLock {
      inFlight += 1
      clearTimerLocked()
    }

    let once = OnceFlag()
    return { [weak self] in
      guard once.claim(), let self else { return }
      self.lock.withLock {
        self.inFlight = max(0, self.inFlight - 1)
        if self.inFlight == 0 {
          self.scheduleLocked()
        }
      }
    }
  }

  public func stop() {
    lock.withLock {
      stopped = true
      clearTimerLocked()
    }
  }

  private func clearTimerLocked() {
    timer?.cancel()
    timer = nil
  }

  private func scheduleLocked() {
    clearTimerLocked()
    guard armed, !stopped, inFlight == 0, timeoutSeconds > 0 else { return }
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      let shouldFire = self.lock.withLock { () -> Bool in
        self.timer = nil
        guard self.armed && !self.stopped && self.inFlight == 0 else { return false }
        self.stopped = true
        return true
      }
      if shouldFire {
        self.onIdle()
      }
    }
    timer = work
    queue.asyncAfter(deadline: .now() + timeoutSeconds, execute: work)
  }
}

final class OnceFlag: @unchecked Sendable {
  private let lock = NSLock()
  private var claimed = false

  func claim() -> Bool {
    lock.withLock {
      if claimed { return false }
      claimed = true
      return true
    }
  }
}
