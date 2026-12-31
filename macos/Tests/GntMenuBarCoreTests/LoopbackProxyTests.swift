import Foundation
import Network
import Testing
@testable import GntMenuBarCore

final class LockedBox<Value>: @unchecked Sendable {
  private let lock = NSLock()
  private var storage: Value

  init(_ initial: Value) { self.storage = initial }

  var value: Value {
    lock.withLock { storage }
  }

  func withValue<R>(_ body: (inout Value) -> R) -> R {
    lock.withLock { body(&storage) }
  }
}

@Suite("LoopbackProxy")
struct LoopbackProxyTests {
  private static let allowedOrigin = "https://good-news-translator.juyoung-m-yoo.workers.dev"

  @Test func rejectsCrossOriginDnsRebindingAndMultiHeaders() async throws {
    let proxy = LoopbackProxy(
      tag: .llm,
      listenPort: 0,
      upstreamPortProvider: { 1 },
      allowedOrigins: [Self.allowedOrigin],
      getPhase: { .ready }
    )
    let port = try await proxy.start()
    defer { proxy.stop() }

    for raw in [
      "GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\nOrigin: https://evil.example\r\nConnection: close\r\n\r\n",
      "GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\nOrigin: null\r\nConnection: close\r\n\r\n",
      "GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\nSec-Fetch-Site: cross-site\r\nConnection: close\r\n\r\n",
      "GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\nOrigin: \(Self.allowedOrigin)\r\nOrigin: https://evil.example\r\nConnection: close\r\n\r\n",
      "GET /health HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n",
    ] {
      let res = try await sendRawHttp(port: port, request: raw)
      #expect(res.hasPrefix("HTTP/1.1 403"))
    }
  }

  @Test func rejectsRequestSmugglingAndMalformedFramingWithoutCrashing() async throws {
    let proxy = LoopbackProxy(
      tag: .llm,
      listenPort: 0,
      upstreamPortProvider: { 1 },
      allowedOrigins: [Self.allowedOrigin],
      getPhase: { .ready }
    )
    let port = try await proxy.start()
    defer { proxy.stop() }

    for raw in [
      // Bare LF header injection
      "GET /health HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\nX-Test: a\nInjected: b\r\nConnection: close\r\n\r\n",
      // Duplicate Host header
      "GET /health HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\nHost: evil.example\r\nConnection: close\r\n\r\n",
      // Query-only target (previously trapped on split[0])
      "GET ? HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\nConnection: close\r\n\r\n",
      // Dual Transfer-Encoding CL.TE smuggling
      "POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\nTransfer-Encoding: identity\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n0\r\n\r\n",
      // Unsupported Transfer-Encoding
      "POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\nTransfer-Encoding: gzip\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
      // Empty chunk size line (previously trapped on split[0])
      "POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n\r\n0\r\n\r\n",
    ] {
      let res = try await sendRawHttp(port: port, request: raw)
      #expect(res.hasPrefix("HTTP/1.1 400"))
    }

    // Huge chunk size must return 413 rather than overflowing Int addition
    let overflowRes = try await sendRawHttp(
      port: port,
      request: "POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n1\r\na\r\n7fffffffffffffff\r\n"
    )
    #expect(overflowRes.hasPrefix("HTTP/1.1 413"))
  }

  @Test func respondsToOptionsWithCorsAndPnaHeaders() async throws {
    let proxy = LoopbackProxy(
      tag: .stt,
      listenPort: 0,
      upstreamPortProvider: { 1 },
      allowedOrigins: [Self.allowedOrigin],
      getPhase: { .loading }
    )
    let port = try await proxy.start()
    defer { proxy.stop() }

    var req = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/v1/audio/transcriptions")!)
    req.httpMethod = "OPTIONS"
    req.setValue(Self.allowedOrigin, forHTTPHeaderField: "Origin")
    req.setValue("POST", forHTTPHeaderField: "Access-Control-Request-Method")
    let (_, res) = try await LoopbackNetwork.localHealthSession.data(for: req)
    let http = try #require(res as? HTTPURLResponse)
    #expect(http.statusCode == 204)
    #expect(http.value(forHTTPHeaderField: "Access-Control-Allow-Origin") == Self.allowedOrigin)
    #expect(http.value(forHTTPHeaderField: "Access-Control-Allow-Private-Network") == "true")
    #expect(http.value(forHTTPHeaderField: "X-Gnt-Local-Ai") == "STT")
  }

  @Test func returns503WhileDownloadingAnd502WhenStopped() async throws {
    let deadPort = try LoopbackNetwork.pickFreeLoopbackPorts(count: 1)[0]
    let phaseBox = LockedBox<ServerPhase>(.downloading)
    let proxy = LoopbackProxy(
      tag: .llm,
      listenPort: 0,
      upstreamPortProvider: { deadPort },
      allowedOrigins: [Self.allowedOrigin],
      getPhase: { phaseBox.value }
    )
    let port = try await proxy.start()
    defer { proxy.stop() }

    let (dlData, dlRes) = try await LoopbackNetwork.localHealthSession.data(
      from: URL(string: "http://127.0.0.1:\(port)/v1/models")!
    )
    let dlHttp = try #require(dlRes as? HTTPURLResponse)
    #expect(dlHttp.statusCode == 503)
    #expect(dlHttp.value(forHTTPHeaderField: "X-Gnt-Local-Ai") == "LLM")
    #expect(String(decoding: dlData, as: UTF8.self).contains("Downloading models"))

    phaseBox.withValue { $0 = .stopped }
    let (_, stopRes) = try await LoopbackNetwork.localHealthSession.data(
      from: URL(string: "http://127.0.0.1:\(port)/v1/models")!
    )
    #expect((stopRes as? HTTPURLResponse)?.statusCode == 502)
  }

  @Test func forwardsSinglePacketJsonAndSseStreamWithIdleCallback() async throws {
    let upstream = try await StubUpstream.start()
    defer { upstream.stop() }

    let idleCalls = LockedBox((begins: 0, ends: 0))
    let proxy = LoopbackProxy(
      tag: .llm,
      listenPort: 0,
      upstreamPortProvider: { Int(upstream.port) },
      allowedOrigins: [Self.allowedOrigin],
      getPhase: { .ready },
      onInferenceRequest: {
        idleCalls.withValue { $0.begins += 1 }
        return { idleCalls.withValue { $0.ends += 1 } }
      }
    )
    let port = try await proxy.start()
    defer { proxy.stop() }

    // Small single-packet response with immediate Connection: close
    let (healthData, healthRes) = try await LoopbackNetwork.localHealthSession.data(
      from: URL(string: "http://127.0.0.1:\(port)/health")!
    )
    #expect((healthRes as? HTTPURLResponse)?.statusCode == 200)
    #expect(String(decoding: healthData, as: UTF8.self) == "{\"status\":\"ok\"}")

    // Streaming SSE POST response
    var req = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/v1/chat/completions")!)
    req.httpMethod = "POST"
    req.setValue(Self.allowedOrigin, forHTTPHeaderField: "Origin")
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = Data("{\"stream\":true}".utf8)

    let (data, res) = try await LoopbackNetwork.localHealthSession.data(for: req)
    let http = try #require(res as? HTTPURLResponse)
    #expect(http.statusCode == 200)
    #expect(http.value(forHTTPHeaderField: "Access-Control-Allow-Origin") == Self.allowedOrigin)
    #expect(http.value(forHTTPHeaderField: "X-Gnt-Local-Ai") == "LLM")
    let body = String(decoding: data, as: UTF8.self)
    #expect(body.contains("data: {\"delta\":\"hi\"}"))
    #expect(body.contains("data: [DONE]"))
    #expect(idleCalls.value.begins == 1)
    #expect(idleCalls.value.ends == 1)
  }

  private func sendRawHttp(port: UInt16, request: String) async throws -> String {
    let queue = DispatchQueue(label: "test.raw-http")
    let conn = NWConnection(
      host: .ipv4(.loopback),
      port: NWEndpoint.Port(rawValue: port)!,
      using: .tcp
    )
    defer { conn.cancel() }
    return try await withCheckedThrowingContinuation { continuation in
      let once = OnceFlag()
      conn.stateUpdateHandler = { state in
        if case .ready = state {
          conn.send(content: Data(request.utf8), completion: .contentProcessed { error in
            if let error {
              if once.claim() { continuation.resume(throwing: error) }
              return
            }
            conn.receive(minimumIncompleteLength: 1, maximumLength: 8192) { data, _, _, recvError in
              guard once.claim() else { return }
              if let recvError {
                continuation.resume(throwing: recvError)
              } else {
                continuation.resume(returning: String(decoding: data ?? Data(), as: UTF8.self))
              }
            }
          })
        } else if case .failed(let error) = state {
          if once.claim() { continuation.resume(throwing: error) }
        }
      }
      conn.start(queue: queue)
    }
  }
}

private final class StubUpstream: @unchecked Sendable {
  private let listener: NWListener
  let port: UInt16

  private init(listener: NWListener, port: UInt16) {
    self.listener = listener
    self.port = port
  }

  static func start() async throws -> StubUpstream {
    let params = NWParameters.tcp
    params.allowLocalEndpointReuse = true
    params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
    let listener = try NWListener(using: params)
    let queue = DispatchQueue(label: "test.stub-upstream")
    listener.newConnectionHandler = { conn in
      conn.start(queue: queue)
      conn.receive(minimumIncompleteLength: 1, maximumLength: 8192) { data, _, _, _ in
        let reqText = String(decoding: data ?? Data(), as: UTF8.self)
        if reqText.hasPrefix("GET /health ") {
          let payload = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 15\r\nConnection: close\r\n\r\n{\"status\":\"ok\"}"
          conn.send(
            content: Data(payload.utf8),
            contentContext: .finalMessage,
            isComplete: true,
            completion: .contentProcessed { _ in conn.cancel() }
          )
          return
        }
        let headers = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n"
        conn.send(content: Data(headers.utf8), completion: .contentProcessed { _ in
          conn.send(content: Data("data: {\"delta\":\"hi\"}\n\n".utf8), completion: .contentProcessed { _ in
            conn.send(
              content: Data("data: [DONE]\n\n".utf8),
              contentContext: .finalMessage,
              isComplete: true,
              completion: .contentProcessed { _ in conn.cancel() }
            )
          })
        })
      }
    }
    let port: UInt16 = try await withCheckedThrowingContinuation { continuation in
      let once = OnceFlag()
      listener.stateUpdateHandler = { state in
        if case .ready = state {
          if once.claim() { continuation.resume(returning: listener.port!.rawValue) }
        } else if case .failed(let error) = state {
          if once.claim() { continuation.resume(throwing: error) }
        }
      }
      listener.start(queue: queue)
    }
    return StubUpstream(listener: listener, port: port)
  }

  func stop() {
    listener.cancel()
  }
}
