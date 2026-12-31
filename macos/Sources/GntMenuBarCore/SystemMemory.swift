import Darwin
import Foundation

public enum MemoryHeadroomLevel: String, Equatable, Sendable {
  case ok
  case warn
  case critical
}

public struct WiredMemorySnapshot: Equatable, Sendable {
  public let wireLimitBytes: UInt64
  public let currentWiredBytes: UInt64

  public init(wireLimitBytes: UInt64, currentWiredBytes: UInt64) {
    self.wireLimitBytes = wireLimitBytes
    self.currentWiredBytes = currentWiredBytes
  }
}

public struct WiredHeadroomEvaluation: Equatable, Sendable {
  public let availableGb: Double
  public let projectedFreeGb: Double
  public let limitGb: Double
  public let currentGb: Double
  public let level: MemoryHeadroomLevel
}

public enum SystemMemory {
  public static let warnThresholdGb = 4.0
  public static let criticalThresholdGb = 2.0

  public static func physicalMemoryBytes() -> UInt64 {
    ProcessInfo.processInfo.physicalMemory
  }

  public static func evaluateWiredHeadroom(
    wireLimitBytes: UInt64,
    currentWiredBytes: UInt64,
    estimatedAiGb: Double
  ) -> WiredHeadroomEvaluation {
    let limitGb = Double(wireLimitBytes) / 1e9
    let currentGb = Double(currentWiredBytes) / 1e9
    let availableGb = limitGb - currentGb
    let projectedFreeGb = availableGb - estimatedAiGb
    let level: MemoryHeadroomLevel
    if projectedFreeGb < criticalThresholdGb {
      level = .critical
    } else if projectedFreeGb < warnThresholdGb {
      level = .warn
    } else {
      level = .ok
    }
    return WiredHeadroomEvaluation(
      availableGb: availableGb,
      projectedFreeGb: projectedFreeGb,
      limitGb: limitGb,
      currentGb: currentGb,
      level: level
    )
  }

  public static func readWiredSnapshot() -> WiredMemorySnapshot? {
    var wireLimit: UInt64 = 0
    var size = MemoryLayout<UInt64>.size
    guard sysctlbyname("vm.global_user_wire_limit", &wireLimit, &size, nil, 0) == 0,
          wireLimit > 0
    else {
      return nil
    }

    let host = mach_host_self()
    defer { mach_port_deallocate(mach_task_self_, host) }

    var pageSize: vm_size_t = 0
    guard host_page_size(host, &pageSize) == KERN_SUCCESS, pageSize > 0 else {
      return nil
    }

    var stats = vm_statistics64()
    var count = mach_msg_type_number_t(MemoryLayout<vm_statistics64_data_t>.stride / MemoryLayout<integer_t>.stride)
    let result = withUnsafeMutablePointer(to: &stats) { pointer in
      pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { intPointer in
        host_statistics64(host, HOST_VM_INFO64, intPointer, &count)
      }
    }
    guard result == KERN_SUCCESS else {
      return nil
    }

    let wiredBytes = UInt64(stats.wire_count) * UInt64(pageSize)
    return WiredMemorySnapshot(wireLimitBytes: wireLimit, currentWiredBytes: wiredBytes)
  }
}
