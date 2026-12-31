import Foundation

public struct LlamaBinaryMatch: Equatable, Sendable {
  public enum Source: String, Equatable, Sendable {
    case custom
    case homebrew
    case localBin
    case pathEnv
    case llamaMacOS

    public var displayName: String {
      switch self {
      case .custom: "Custom"
      case .homebrew: "Homebrew"
      case .localBin: "Local Bin"
      case .pathEnv: "PATH"
      case .llamaMacOS: "Llama app"
      }
    }
  }

  public let path: String
  public let source: Source

  public init(path: String, source: Source) {
    self.path = path
    self.source = source
  }
}

public enum BinaryLocator {
  public static let binaryName = "llama-server"

  public static func locate(
    customPath: String = "",
    pathEnv: String? = ProcessInfo.processInfo.environment["PATH"],
    homeDirectory: URL = FileManager.default.homeDirectoryForCurrentUser,
    standardCandidates: [(String, LlamaBinaryMatch.Source)] = defaultStandardCandidates(),
    llamaSearchRoots: [URL]? = nil
  ) -> LlamaBinaryMatch? {
    let fm = FileManager.default

    if let custom = Presets.trimmedNonEmpty(customPath) {
      let expanded = (custom as NSString).expandingTildeInPath
      if fm.isExecutableFile(atPath: expanded) {
        return LlamaBinaryMatch(path: expanded, source: .custom)
      }
      return nil
    }

    for (path, source) in standardCandidates where fm.isExecutableFile(atPath: path) {
      return LlamaBinaryMatch(path: path, source: source)
    }

    let localBin = homeDirectory.appendingPathComponent(".local/bin/\(binaryName)").path
    if fm.isExecutableFile(atPath: localBin) {
      return LlamaBinaryMatch(path: localBin, source: .localBin)
    }

    if let pathEnv, !pathEnv.isEmpty {
      for dir in pathEnv.split(separator: ":") where !dir.isEmpty {
        let candidate = URL(fileURLWithPath: String(dir)).appendingPathComponent(binaryName).path
        if fm.isExecutableFile(atPath: candidate) {
          return LlamaBinaryMatch(path: candidate, source: .pathEnv)
        }
      }
    }

    let roots = llamaSearchRoots ?? defaultLlamaSearchRoots(homeDirectory: homeDirectory)
    for root in roots {
      if let found = findExecutable(named: binaryName, under: root, maxDepth: 4) {
        return LlamaBinaryMatch(path: found, source: .llamaMacOS)
      }
    }

    return nil
  }

  public static func defaultStandardCandidates() -> [(String, LlamaBinaryMatch.Source)] {
    [
      ("/opt/homebrew/bin/\(binaryName)", .homebrew),
      ("/usr/local/bin/\(binaryName)", .homebrew),
    ]
  }

  public static func defaultLlamaSearchRoots(homeDirectory: URL) -> [URL] {
    [
      homeDirectory.appendingPathComponent("Library/Application Support/Llama", isDirectory: true),
      URL(fileURLWithPath: "/Applications/Llama.app/Contents", isDirectory: true),
      URL(fileURLWithPath: "/Applications/LlamaBarn.app/Contents", isDirectory: true),
      homeDirectory.appendingPathComponent("Applications/Llama.app/Contents", isDirectory: true),
      homeDirectory.appendingPathComponent("Applications/LlamaBarn.app/Contents", isDirectory: true),
    ]
  }

  static func findExecutable(named name: String, under root: URL, maxDepth: Int) -> String? {
    let fm = FileManager.default
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: root.path, isDirectory: &isDir), isDir.boolValue else {
      return nil
    }
    var queue: [(url: URL, depth: Int)] = [(root, 0)]
    var index = 0
    while index < queue.count {
      let current = queue[index]
      index += 1
      guard let entries = try? fm.contentsOfDirectory(
        at: current.url,
        includingPropertiesForKeys: [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey],
        options: [.skipsHiddenFiles]
      ) else {
        continue
      }
      // Prefer lexicographically sorted entries so results are deterministic across filesystems.
      for entry in entries.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
        if entry.lastPathComponent == name && fm.isExecutableFile(atPath: entry.path) {
          return entry.path
        }
        guard current.depth < maxDepth else { continue }
        let values = try? entry.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        if values?.isDirectory == true && values?.isSymbolicLink != true {
          queue.append((entry, current.depth + 1))
        }
      }
    }
    return nil
  }
}
