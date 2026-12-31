import Darwin
import Foundation
import Network

public enum ExternalInstanceState: Equatable, Sendable {
  case ready(port: Int)
  case loading(port: Int)
}

public enum LoopbackProxyError: LocalizedError, Sendable {
  case invalidPort(Int)
  case bindFailed(port: Int, message: String)
  case portAllocationFailed

  public var errorDescription: String? {
    switch self {
    case .invalidPort(let port):
      "Invalid port \(port)."
    case .bindFailed(let port, let message):
      "Could not bind 127.0.0.1:\(port) (\(message)). Stop the process using it or change the port in Settings."
    case .portAllocationFailed:
      "Could not allocate free loopback ports."
    }
  }
}

private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate, Sendable {
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest
  ) async -> URLRequest? {
    nil
  }
}

public enum LoopbackNetwork {
  /// Ephemeral, non-redirecting session for loopback /health probes so redirects or caches are never followed.
  public static let localHealthSession: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.urlCache = nil
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    return URLSession(configuration: config, delegate: NoRedirectDelegate(), delegateQueue: nil)
  }()

  public static func isLoopbackHostHeader(_ rawHost: String?) -> Bool {
    guard let rawHost else { return true }
    let host = rawHost.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if host.isEmpty { return true }
    if host == "localhost" || host == "127.0.0.1" || host == "[::1]" {
      return true
    }
    for prefix in ["localhost:", "127.0.0.1:", "[::1]:"] where host.hasPrefix(prefix) {
      let portPart = host.dropFirst(prefix.count)
      return !portPart.isEmpty && portPart.allSatisfy(\.isNumber)
    }
    return false
  }

  /// Holds all probes open until all ports are assigned so returned ports are distinct.
  public static func pickFreeLoopbackPorts(count: Int) throws -> [Int] {
    var fds: [Int32] = []
    var ports: [Int] = []
    defer {
      for fd in fds { close(fd) }
    }
    for _ in 0..<count {
      let fd = socket(AF_INET, SOCK_STREAM, 0)
      guard fd >= 0 else { throw LoopbackProxyError.portAllocationFailed }
      fds.append(fd)

      var addr = sockaddr_in()
      addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
      addr.sin_family = sa_family_t(AF_INET)
      addr.sin_port = 0
      addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))

      let bindResult = withUnsafePointer(to: &addr) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
          bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
      }
      guard bindResult == 0 else { throw LoopbackProxyError.portAllocationFailed }

      var bound = sockaddr_in()
      var len = socklen_t(MemoryLayout<sockaddr_in>.size)
      let nameResult = withUnsafeMutablePointer(to: &bound) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
          getsockname(fd, sockPtr, &len)
        }
      }
      guard nameResult == 0 else { throw LoopbackProxyError.portAllocationFailed }
      ports.append(Int(UInt16(bigEndian: bound.sin_port)))
    }
    return ports
  }

  public static func probeExistingLocalAi(port: Int) async -> ExternalInstanceState? {
    guard let url = URL(string: "http://127.0.0.1:\(port)/health") else { return nil }
    var req = URLRequest(url: url)
    req.timeoutInterval = 1.0
    do {
      let (_, response) = try await localHealthSession.data(for: req)
      guard let http = response as? HTTPURLResponse,
            http.value(forHTTPHeaderField: "X-Gnt-Local-Ai") != nil
      else {
        return nil
      }
      return http.statusCode == 503 ? .loading(port: port) : .ready(port: port)
    } catch {
      return nil
    }
  }
}

private struct ProxyConfig: Sendable {
  let tag: ServerTag
  let upstreamPortProvider: @Sendable () -> Int
  let allowedOrigins: Set<String>
  let getPhase: @Sendable () -> ServerPhase
  let onInferenceRequest: @Sendable () -> @Sendable () -> Void
  let onLog: (@Sendable (String) -> Void)?
}

public final class LoopbackProxy: @unchecked Sendable {
  fileprivate static let maxHeaderBytes = 64 * 1024
  fileprivate static let maxBodyBytes = 32 * 1024 * 1024
  private static let maxConcurrentSessions = 64
  private static let proxyAllowHeaders = "content-type, authorization"
  private static let proxyAllowMethods = "GET, POST, OPTIONS"
  private static let corsMaxAge = "600"

  private static let stripRequestHeaders: Set<String> = [
    "host",
    "origin",
    "accept-encoding",
    "connection",
    "keep-alive",
    "proxy-connection",
    "te",
    "transfer-encoding",
    "upgrade",
    "content-length",
    "expect",
    // Strip Sec-Fetch-* after verifying Origin so llama-server accepts proxied requests.
    "sec-fetch-site",
    "sec-fetch-mode",
    "sec-fetch-dest",
  ]

  private static let stripResponseHeaders: Set<String> = [
    "access-control-allow-origin",
    "access-control-allow-methods",
    "access-control-allow-headers",
    "access-control-allow-credentials",
    "access-control-allow-private-network",
    "access-control-max-age",
    "cross-origin-resource-policy",
    "vary",
    "connection",
    "keep-alive",
    "proxy-connection",
  ]

  public let tag: ServerTag
  public let requestedPort: Int

  private let config: ProxyConfig
  private let queue: DispatchQueue
  private let lock = NSLock()
  private var listener: NWListener?
  private var sessions: [UUID: ProxySession] = [:]

  public init(
    tag: ServerTag,
    listenPort: Int,
    upstreamPortProvider: @escaping @Sendable () -> Int,
    allowedOrigins: Set<String>,
    getPhase: @escaping @Sendable () -> ServerPhase,
    onInferenceRequest: @escaping @Sendable () -> @Sendable () -> Void = { {} },
    onLog: (@Sendable (String) -> Void)? = nil
  ) {
    self.tag = tag
    self.requestedPort = listenPort
    self.config = ProxyConfig(
      tag: tag,
      upstreamPortProvider: upstreamPortProvider,
      allowedOrigins: allowedOrigins,
      getPhase: getPhase,
      onInferenceRequest: onInferenceRequest,
      onLog: onLog
    )
    self.queue = DispatchQueue(label: "dev.goodnewstranslator.proxy.\(tag.rawValue.lowercased())")
  }

  public func start() async throws -> UInt16 {
    guard (0...65_535).contains(requestedPort),
          let nwPort = NWEndpoint.Port(rawValue: UInt16(requestedPort))
    else {
      throw LoopbackProxyError.invalidPort(requestedPort)
    }

    let params = NWParameters.tcp
    params.allowLocalEndpointReuse = true
    params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: nwPort)

    let listener = try NWListener(using: params)
    storeListener(listener)

    return try await withCheckedThrowingContinuation { continuation in
      let once = OnceFlag()
      listener.stateUpdateHandler = { [weak self] state in
        guard let self else {
          if once.claim() {
            continuation.resume(throwing: LoopbackProxyError.bindFailed(port: 0, message: "deallocated"))
          }
          return
        }
        switch state {
        case .ready:
          let boundPort = listener.port?.rawValue ?? UInt16(self.requestedPort)
          if once.claim() {
            continuation.resume(returning: boundPort)
          }
        case .failed(let error):
          listener.cancel()
          if once.claim() {
            continuation.resume(
              throwing: LoopbackProxyError.bindFailed(
                port: self.requestedPort,
                message: error.localizedDescription
              )
            )
          }
        case .cancelled:
          if once.claim() {
            continuation.resume(
              throwing: LoopbackProxyError.bindFailed(port: self.requestedPort, message: "cancelled")
            )
          }
        default:
          break
        }
      }

      listener.newConnectionHandler = { [weak self] connection in
        self?.accept(connection)
      }

      listener.start(queue: self.queue)
    }
  }

  public func stop() {
    let (activeListener, activeSessions) = lock.withLock {
      let currentListener = listener
      listener = nil
      let currentSessions = Array(sessions.values)
      sessions.removeAll()
      return (currentListener, currentSessions)
    }

    activeListener?.cancel()
    if !activeSessions.isEmpty {
      // Confine session cancellation to the proxy serial queue so ProxySession state has no data races.
      queue.async {
        for session in activeSessions {
          session.cancel()
        }
      }
    }
  }

  private func storeListener(_ next: NWListener) {
    lock.withLock { listener = next }
  }

  private func accept(_ connection: NWConnection) {
    let id = UUID()
    let session = ProxySession(
      id: id,
      client: connection,
      queue: queue,
      config: config,
      onFinish: { [weak self] sessionId in
        self?.removeSession(sessionId)
      }
    )
    let accepted = lock.withLock { () -> Bool in
      guard sessions.count < Self.maxConcurrentSessions else { return false }
      sessions[id] = session
      return true
    }
    guard accepted else {
      connection.cancel()
      return
    }
    session.start()
  }

  private func removeSession(_ id: UUID) {
    lock.withLock { _ = sessions.removeValue(forKey: id) }
  }

  fileprivate static func buildCorsHeaders(origin: String?, tag: ServerTag) -> [(String, String)] {
    var headers: [(String, String)] = [
      ("Cross-Origin-Resource-Policy", "cross-origin"),
      ("X-Gnt-Local-Ai", tag.rawValue),
    ]
    if let origin {
      headers.append(("Access-Control-Allow-Origin", origin))
      headers.append(("Vary", "Origin"))
      headers.append(("Access-Control-Allow-Methods", proxyAllowMethods))
      headers.append(("Access-Control-Allow-Headers", proxyAllowHeaders))
      headers.append(("Access-Control-Allow-Private-Network", "true"))
      headers.append(("Access-Control-Max-Age", corsMaxAge))
    }
    return headers
  }

  fileprivate static func makeHttpResponse(
    status: Int,
    reason: String,
    headers: [(String, String)],
    body: Data = Data()
  ) -> Data {
    var head = "HTTP/1.1 \(status) \(reason)\r\n"
    var hasContentLength = false
    for (name, value) in headers {
      if name.lowercased() == "content-length" { hasContentLength = true }
      head += "\(name): \(value)\r\n"
    }
    if !hasContentLength && status != 204 && status != 304 {
      head += "Content-Length: \(body.count)\r\n"
    }
    head += "Connection: close\r\n\r\n"
    var out = Data(head.utf8)
    out.append(body)
    return out
  }

  fileprivate static func stripHeader(_ name: String, isRequest: Bool) -> Bool {
    let lower = name.lowercased()
    return isRequest ? stripRequestHeaders.contains(lower) : stripResponseHeaders.contains(lower)
  }
}

private struct ParsedRequestHead {
  let method: String
  let target: String
  let path: String
  let headers: [(name: String, value: String)]

  func firstHeader(_ lowerName: String) -> String? {
    headers.first { $0.name.lowercased() == lowerName }?.value
  }

  func allHeaders(_ lowerName: String) -> [String] {
    headers.compactMap { $0.name.lowercased() == lowerName ? $0.value : nil }
  }
}

private final class ProxySession: @unchecked Sendable {
  private static let headerDelimiter = Data([0x0d, 0x0a, 0x0d, 0x0a])
  private static let crlf = Data([0x0d, 0x0a])
  private static let requestReadTimeoutSeconds: TimeInterval = 30
  private static let ows = CharacterSet(charactersIn: " \t")

  private let id: UUID
  private let client: NWConnection
  private let queue: DispatchQueue
  private let config: ProxyConfig
  private let onFinish: @Sendable (UUID) -> Void

  private var upstream: NWConnection?
  private var readTimer: DispatchWorkItem?
  private var requestBuffer = Data()
  private var upstreamBuffer = Data()
  private var finished = false
  private var closing = false
  private var sentUpstreamHeaders = false
  private var finishInference: (@Sendable () -> Void)?

  init(
    id: UUID,
    client: NWConnection,
    queue: DispatchQueue,
    config: ProxyConfig,
    onFinish: @escaping @Sendable (UUID) -> Void
  ) {
    self.id = id
    self.client = client
    self.queue = queue
    self.config = config
    self.onFinish = onFinish
  }

  func start() {
    client.stateUpdateHandler = { [weak self] state in
      guard let self else { return }
      if case .failed = state { self.cancel() }
      if case .cancelled = state { self.cancel() }
    }
    let timer = DispatchWorkItem { [weak self] in
      self?.sendText(status: 408, reason: "Request Timeout", message: "Request timeout")
    }
    readTimer = timer
    queue.asyncAfter(deadline: .now() + Self.requestReadTimeoutSeconds, execute: timer)
    client.start(queue: queue)
    readRequestHead()
  }

  func cancel() {
    guard !finished else { return }
    finished = true
    clearReadTimer()
    let done = finishInference
    finishInference = nil
    done?()
    upstream?.cancel()
    upstream = nil
    client.cancel()
    onFinish(id)
  }

  private func clearReadTimer() {
    readTimer?.cancel()
    readTimer = nil
  }

  private func sendAndClose(_ data: Data) {
    guard !finished, !closing else { return }
    closing = true
    clearReadTimer()
    client.send(
      content: data,
      contentContext: .finalMessage,
      isComplete: true,
      completion: .contentProcessed { [weak self] _ in
        self?.cancel()
      }
    )
  }

  private func sendText(
    status: Int,
    reason: String,
    headers: [(String, String)] = [],
    message: String
  ) {
    sendAndClose(
      LoopbackProxy.makeHttpResponse(
        status: status,
        reason: reason,
        headers: headers + [("Content-Type", "text/plain")],
        body: Data(message.utf8)
      )
    )
  }

  private func readRequestHead() {
    client.receive(minimumIncompleteLength: 1, maximumLength: 16_384) { [weak self] data, _, isComplete, error in
      guard let self, !self.finished else { return }
      if let data, !data.isEmpty {
        self.requestBuffer.append(data)
      }
      if let range = self.requestBuffer.range(of: Self.headerDelimiter) {
        let headData = self.requestBuffer.subdata(in: self.requestBuffer.startIndex..<range.lowerBound)
        if headData.count > LoopbackProxy.maxHeaderBytes {
          self.sendText(status: 431, reason: "Request Header Fields Too Large", message: "Headers too large")
          return
        }
        let leftover = self.requestBuffer.subdata(in: range.upperBound..<self.requestBuffer.endIndex)
        self.requestBuffer = Data()
        self.handleRequestHead(headData, initialBody: leftover)
        return
      }
      if self.requestBuffer.count > LoopbackProxy.maxHeaderBytes {
        self.sendText(status: 431, reason: "Request Header Fields Too Large", message: "Headers too large")
        return
      }
      if error != nil || isComplete {
        self.cancel()
        return
      }
      self.readRequestHead()
    }
  }

  private func handleRequestHead(_ headData: Data, initialBody: Data) {
    guard let head = parseRequestHead(headData) else {
      sendText(status: 400, reason: "Bad Request", message: "Malformed HTTP request")
      return
    }

    let hosts = head.allHeaders("host")
    if hosts.count > 1 {
      sendText(status: 400, reason: "Bad Request", message: "Duplicate Host header")
      return
    }
    if !LoopbackNetwork.isLoopbackHostHeader(hosts.first) {
      sendText(status: 403, reason: "Forbidden", message: "Forbidden host")
      return
    }

    let origins = head.allHeaders("origin")
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
    if origins.count > 1 {
      sendText(status: 403, reason: "Forbidden", message: "Forbidden origin")
      return
    }
    let origin = origins.first
    let secFetchSite = head.firstHeader("sec-fetch-site")?.lowercased()
    if let origin {
      if !config.allowedOrigins.contains(origin) {
        sendText(status: 403, reason: "Forbidden", message: "Forbidden origin")
        return
      }
    } else if secFetchSite == "cross-site" {
      sendText(status: 403, reason: "Forbidden", message: "Forbidden origin")
      return
    }

    let corsHeaders = LoopbackProxy.buildCorsHeaders(origin: origin, tag: config.tag)
    if head.method == "OPTIONS" {
      sendAndClose(
        LoopbackProxy.makeHttpResponse(status: 204, reason: "No Content", headers: corsHeaders)
      )
      return
    }

    guard head.method == "GET" || head.method == "HEAD" || head.method == "POST" else {
      sendText(status: 405, reason: "Method Not Allowed", headers: corsHeaders, message: "Method not allowed")
      return
    }

    let transferEncodings = head.allHeaders("transfer-encoding")
      .flatMap { $0.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces).lowercased() } }
      .filter { !$0.isEmpty }
    let hasChunked = transferEncodings == ["chunked"]
    let contentLengths = head.allHeaders("content-length")

    if !transferEncodings.isEmpty {
      guard hasChunked && contentLengths.isEmpty else {
        sendText(status: 400, reason: "Bad Request", headers: corsHeaders, message: "Invalid Transfer-Encoding")
        return
      }
    }

    if head.method == "GET" || head.method == "HEAD" {
      forwardToUpstream(head: head, body: Data(), corsHeaders: corsHeaders)
      return
    }

    if hasChunked {
      readChunkedBody(buffer: initialBody) { [weak self] result in
        guard let self, !self.finished else { return }
        switch result {
        case .success(let body):
          self.forwardToUpstream(head: head, body: body, corsHeaders: corsHeaders)
        case .failure(.tooLarge):
          self.sendText(status: 413, reason: "Payload Too Large", headers: corsHeaders, message: "Request body too large")
        case .failure(.malformed):
          self.sendText(status: 400, reason: "Bad Request", headers: corsHeaders, message: "Malformed chunked request body")
        case .failure(.closed):
          self.cancel()
        }
      }
      return
    }

    if contentLengths.count > 1 && Set(contentLengths).count > 1 {
      sendText(status: 400, reason: "Bad Request", headers: corsHeaders, message: "Conflicting Content-Length headers")
      return
    }

    guard let rawLen = contentLengths.first else {
      forwardToUpstream(head: head, body: Data(), corsHeaders: corsHeaders)
      return
    }
    guard let expectedLength = Int(rawLen), expectedLength >= 0 else {
      sendText(status: 400, reason: "Bad Request", headers: corsHeaders, message: "Invalid Content-Length")
      return
    }
    guard expectedLength <= LoopbackProxy.maxBodyBytes else {
      sendText(status: 413, reason: "Payload Too Large", headers: corsHeaders, message: "Request body too large")
      return
    }

    readFixedBody(expectedLength: expectedLength, buffer: initialBody) { [weak self] body in
      guard let self, !self.finished else { return }
      guard let body else {
        self.cancel()
        return
      }
      self.forwardToUpstream(head: head, body: body, corsHeaders: corsHeaders)
    }
  }

  private enum BodyError: Error {
    case tooLarge
    case malformed
    case closed
  }

  private func readFixedBody(
    expectedLength: Int,
    buffer: Data,
    completion: @escaping @Sendable (Data?) -> Void
  ) {
    if buffer.count >= expectedLength {
      completion(Data(buffer.prefix(expectedLength)))
      return
    }
    client.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [weak self] data, _, isComplete, error in
      guard let self, !self.finished else { return }
      var next = buffer
      if let data, !data.isEmpty {
        next.append(data)
      }
      if next.count >= expectedLength {
        completion(Data(next.prefix(expectedLength)))
        return
      }
      if error != nil || isComplete {
        completion(nil)
        return
      }
      self.readFixedBody(expectedLength: expectedLength, buffer: next, completion: completion)
    }
  }

  private func readChunkedBody(
    buffer: Data,
    decoded: Data = Data(),
    completion: @escaping @Sendable (Result<Data, BodyError>) -> Void
  ) {
    var cursor = buffer
    var out = decoded
    while true {
      guard let lineRange = cursor.range(of: Self.crlf) else { break }
      let lineData = cursor.subdata(in: cursor.startIndex..<lineRange.lowerBound)
      guard let line = String(data: lineData, encoding: .ascii) else {
        completion(.failure(.malformed))
        return
      }
      let hexSlice = line.firstIndex(of: ";").map { line[..<$0] } ?? line[...]
      let hexPart = hexSlice.trimmingCharacters(in: .whitespaces)
      guard !hexPart.isEmpty, let chunkSize = Int(hexPart, radix: 16), chunkSize >= 0 else {
        completion(.failure(.malformed))
        return
      }
      let afterSizeIndex = lineRange.upperBound
      if chunkSize == 0 {
        let trailing = cursor.subdata(in: afterSizeIndex..<cursor.endIndex)
        if trailing.starts(with: Self.crlf) || trailing.range(of: Self.headerDelimiter) != nil {
          completion(.success(out))
          return
        }
        break
      }
      guard chunkSize <= LoopbackProxy.maxBodyBytes - out.count else {
        completion(.failure(.tooLarge))
        return
      }
      let available = cursor.distance(from: afterSizeIndex, to: cursor.endIndex)
      if available < chunkSize + 2 { break }
      let chunkEnd = cursor.index(afterSizeIndex, offsetBy: chunkSize)
      let trailerEnd = cursor.index(chunkEnd, offsetBy: 2)
      guard cursor[chunkEnd..<trailerEnd] == Self.crlf else {
        completion(.failure(.malformed))
        return
      }
      out.append(cursor[afterSizeIndex..<chunkEnd])
      cursor = Data(cursor[trailerEnd..<cursor.endIndex])
    }

    if cursor.count > LoopbackProxy.maxBodyBytes - out.count {
      completion(.failure(.tooLarge))
      return
    }
    let remaining = cursor
    let decodedSoFar = out
    client.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [weak self] data, _, isComplete, error in
      guard let self, !self.finished else { return }
      var next = remaining
      if let data, !data.isEmpty {
        next.append(data)
      }
      if error != nil || (isComplete && (data == nil || data?.isEmpty == true)) {
        completion(.failure(.closed))
        return
      }
      self.readChunkedBody(buffer: next, decoded: decodedSoFar, completion: completion)
    }
  }

  private func forwardToUpstream(
    head: ParsedRequestHead,
    body: Data,
    corsHeaders: [(String, String)]
  ) {
    // Disarm request-read timeout before streaming long-lived SSE inference responses.
    clearReadTimer()

    // Only non-/health POST inference requests reset the idle-exit timer.
    if head.method == "POST" && head.path != "/health" {
      finishInference = config.onInferenceRequest()
    }

    let upstreamPort = config.upstreamPortProvider()
    guard (1...65_535).contains(upstreamPort),
          let nwPort = NWEndpoint.Port(rawValue: UInt16(upstreamPort))
    else {
      sendUnavailable(corsHeaders: corsHeaders)
      return
    }

    var reqString = "\(head.method) \(head.target) HTTP/1.1\r\n"
    reqString += "Host: 127.0.0.1:\(upstreamPort)\r\n"
    for header in head.headers where !LoopbackProxy.stripHeader(header.name, isRequest: true) {
      reqString += "\(header.name): \(header.value)\r\n"
    }
    if head.method == "POST" || !body.isEmpty {
      reqString += "Content-Length: \(body.count)\r\n"
    }
    reqString += "Connection: close\r\n\r\n"

    var mutablePayload = Data(reqString.utf8)
    mutablePayload.append(body)
    let payload = mutablePayload

    let conn = NWConnection(host: .ipv4(.loopback), port: nwPort, using: .tcp)
    upstream = conn

    conn.stateUpdateHandler = { [weak self] state in
      guard let self, !self.finished else { return }
      switch state {
      case .ready:
        self.watchClientDisconnect()
        conn.send(content: payload, completion: .contentProcessed { [weak self] error in
          guard let self, !self.finished else { return }
          if error != nil {
            self.sendUnavailable(corsHeaders: corsHeaders)
            return
          }
          self.readUpstreamHead(method: head.method, corsHeaders: corsHeaders)
        })
      case .waiting, .failed:
        // Loopback ECONNREFUSED surfaces as .waiting in Network.framework; fail fast so clients see 503/502.
        if !self.sentUpstreamHeaders {
          self.sendUnavailable(corsHeaders: corsHeaders)
        } else {
          self.cancel()
        }
      default:
        break
      }
    }
    conn.start(queue: queue)
  }

  /// Watches client FIN/RST during streaming so aborting fetch frees llama-server's single slot immediately.
  private func watchClientDisconnect() {
    client.receive(minimumIncompleteLength: 1, maximumLength: 1024) { [weak self] _, _, isComplete, error in
      guard let self, !self.finished else { return }
      if error != nil || isComplete {
        self.cancel()
        return
      }
      self.watchClientDisconnect()
    }
  }

  private func sendUnavailable(corsHeaders: [(String, String)]) {
    let phase = config.getPhase()
    let isLoading = phase.isTransientLoading
    let status = isLoading ? 503 : 502
    let reason = isLoading ? "Service Unavailable" : "Bad Gateway"
    let message = Presets.unavailableMessage(for: phase)
    let json = (try? JSONSerialization.data(withJSONObject: ["error": ["message": message]])) ?? Data()
    config.onLog?("upstream unavailable (status \(status), phase \(phase.rawValue))")
    sendAndClose(
      LoopbackProxy.makeHttpResponse(
        status: status,
        reason: reason,
        headers: corsHeaders + [("Content-Type", "application/json")],
        body: json
      )
    )
  }

  private func readUpstreamHead(
    method: String,
    corsHeaders: [(String, String)]
  ) {
    guard let upstream else { return }
    upstream.receive(minimumIncompleteLength: 1, maximumLength: 16_384) { [weak self] data, _, isComplete, error in
      guard let self, !self.finished else { return }
      if let data, !data.isEmpty {
        self.upstreamBuffer.append(data)
      }
      if let range = self.upstreamBuffer.range(of: Self.headerDelimiter) {
        let headData = self.upstreamBuffer.subdata(in: self.upstreamBuffer.startIndex..<range.lowerBound)
        if headData.count > LoopbackProxy.maxHeaderBytes {
          self.sendUnavailable(corsHeaders: corsHeaders)
          return
        }
        let bodyStart = self.upstreamBuffer.subdata(in: range.upperBound..<self.upstreamBuffer.endIndex)
        self.upstreamBuffer = Data()
        guard let rewritten = self.rewriteUpstreamHead(headData, corsHeaders: corsHeaders) else {
          self.sendUnavailable(corsHeaders: corsHeaders)
          return
        }
        self.sentUpstreamHeaders = true
        let noBody = method == "HEAD" || rewritten.statusCode == 204 || rewritten.statusCode == 304
        var firstPacket = rewritten.data
        if !noBody && !bodyStart.isEmpty {
          firstPacket.append(bodyStart)
        }
        if noBody || isComplete || error != nil {
          self.sendAndClose(firstPacket)
          return
        }
        self.client.send(content: firstPacket, completion: .contentProcessed { [weak self] sendError in
          guard let self, !self.finished else { return }
          if sendError != nil {
            self.cancel()
            return
          }
          self.pipeUpstreamBody()
        })
        return
      }
      if self.upstreamBuffer.count > LoopbackProxy.maxHeaderBytes {
        self.sendUnavailable(corsHeaders: corsHeaders)
        return
      }
      if error != nil || isComplete {
        self.sendUnavailable(corsHeaders: corsHeaders)
        return
      }
      self.readUpstreamHead(method: method, corsHeaders: corsHeaders)
    }
  }

  private func pipeUpstreamBody() {
    guard let upstream else {
      cancel()
      return
    }
    upstream.receive(minimumIncompleteLength: 1, maximumLength: 32_768) { [weak self] data, _, isComplete, error in
      guard let self, !self.finished else { return }
      if let data, !data.isEmpty {
        if isComplete || error != nil {
          self.sendAndClose(data)
          return
        }
        self.client.send(content: data, completion: .contentProcessed { [weak self] sendError in
          guard let self, !self.finished else { return }
          if sendError != nil {
            self.cancel()
            return
          }
          self.pipeUpstreamBody()
        })
        return
      }
      if isComplete || error != nil {
        self.sendAndClose(Data())
        return
      }
      self.pipeUpstreamBody()
    }
  }

  private static func isValidHeaderName(_ s: Substring) -> Bool {
    guard !s.isEmpty else { return false }
    return s.utf8.allSatisfy { b in
      (b >= 0x30 && b <= 0x39) ||
      (b >= 0x41 && b <= 0x5a) ||
      (b >= 0x61 && b <= 0x7a) ||
      b == 0x21 || b == 0x23 || b == 0x24 || b == 0x25 || b == 0x26 ||
      b == 0x27 || b == 0x2a || b == 0x2b || b == 0x2d || b == 0x2e ||
      b == 0x5e || b == 0x5f || b == 0x60 || b == 0x7c || b == 0x7e
    }
  }

  private static func hasControlChars(_ s: Substring, allowTab: Bool) -> Bool {
    s.utf8.contains { b in
      b == 0x7f || (b < 0x20 && !(allowTab && b == 0x09))
    }
  }

  private func parseRequestHead(_ data: Data) -> ParsedRequestHead? {
    guard let raw = String(data: data, encoding: .isoLatin1) else { return nil }
    let lines = raw.components(separatedBy: "\r\n")
    guard let requestLine = lines.first, !Self.hasControlChars(requestLine[...], allowTab: false) else {
      return nil
    }
    let parts = requestLine.split(separator: " ", omittingEmptySubsequences: false)
    guard parts.count == 3,
          Self.isValidHeaderName(parts[0]),
          !parts[1].isEmpty,
          parts[2] == "HTTP/1.1" || parts[2] == "HTTP/1.0"
    else {
      return nil
    }
    let method = String(parts[0]).uppercased()
    let rawTarget = String(parts[1])
    let target: String
    let path: String
    if rawTarget.hasPrefix("/") {
      target = rawTarget
      path = rawTarget.firstIndex(of: "?").map { String(rawTarget[..<$0]) } ?? rawTarget
    } else if rawTarget.hasPrefix("http://") || rawTarget.hasPrefix("https://"),
              let comps = URLComponents(string: rawTarget)
    {
      let encodedPath = comps.percentEncodedPath.isEmpty ? "/" : comps.percentEncodedPath
      let encodedQuery = comps.percentEncodedQuery.map { "?\($0)" } ?? ""
      target = encodedPath + encodedQuery
      path = comps.path.isEmpty ? "/" : comps.path
    } else if method == "OPTIONS" && rawTarget == "*" {
      target = "*"
      path = "*"
    } else {
      return nil
    }

    var headers: [(String, String)] = []
    for line in lines.dropFirst() {
      guard !line.isEmpty,
            !Self.hasControlChars(line[...], allowTab: true),
            let colon = line.firstIndex(of: ":")
      else {
        return nil
      }
      let rawName = line[..<colon]
      guard Self.isValidHeaderName(rawName) else { return nil }
      let value = line[line.index(after: colon)...].trimmingCharacters(in: Self.ows)
      headers.append((String(rawName), value))
    }
    return ParsedRequestHead(method: method, target: target, path: path, headers: headers)
  }

  private func rewriteUpstreamHead(
    _ data: Data,
    corsHeaders: [(String, String)]
  ) -> (statusCode: Int, data: Data)? {
    guard let raw = String(data: data, encoding: .isoLatin1) else { return nil }
    let lines = raw.components(separatedBy: "\r\n")
    guard let statusLine = lines.first, statusLine.hasPrefix("HTTP/1.") else { return nil }
    let statusParts = statusLine.split(separator: " ", omittingEmptySubsequences: true)
    guard statusParts.count >= 2, let statusCode = Int(statusParts[1]) else { return nil }

    var out = "\(statusLine)\r\n"
    for line in lines.dropFirst() where !line.isEmpty {
      guard let colon = line.firstIndex(of: ":") else { continue }
      let name = line[..<colon].trimmingCharacters(in: .whitespaces)
      let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
      if LoopbackProxy.stripHeader(name, isRequest: false) { continue }
      out += "\(name): \(value)\r\n"
    }
    for (name, value) in corsHeaders {
      out += "\(name): \(value)\r\n"
    }
    out += "Connection: close\r\n\r\n"
    return (statusCode, Data(out.utf8))
  }
}
