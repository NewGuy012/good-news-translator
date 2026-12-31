import Foundation
import Network
import Testing
@testable import GntMenuBarCore

@Suite("LoopbackProxy")
struct LoopbackProxyTests {
  private static let allowedOrigin = "https://good-news-translator.juyoung-m-yoo.workers.dev"

  @Test func rejectsCrossOriginAndDnsRebinding() async throws {
    let proxy = LoopbackProxy(
      tag: .llm,
      listenPort: 0,
      upstreamPortProvider: { 1 },
      allowedOrigins: [Self.allowedOrigin],
      getPhase: { .ready }
    )
    let port = try await proxy.start()
    defer { proxy.stop() }

    var badOriginReq = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/v1/models")!)
    badOriginReq.setValue("https://evil.example", forHTTPHeaderField: "Origin")
    let (_, badOriginRes) = try await URLSession.shared.data(for: badOriginReq)
    #expect((badOriginRes as? HTTPURLResponse)?.statusCode == 403)

    let badHostRaw = try await sendRawHttp(
      port: port,
      request: "GET /health HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n"
    )
    #expect(badHostRaw.hasPrefix("HTTP/1.1 403"))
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
    let (_, res) = try await URLSession.shared.data(for: req)
    let http = try #require(res as? HTTPURLResponse)
    #expect(http.statusCode == 204)
    #expect(http.value(forHTTPHeaderField: "Access-Control-Allow-Origin") == Self.allowedOrigin)
    #expect(http.value(forHTTPHeaderField: "Access-Control-Allow-Private-Network") == "true")
    #expect(http.value(forHTTPHeaderField: "X-Gnt-Local-Ai") == "STT")
  }

  @Test func returns503WhileDownloadingAnd502WhenStopped() async throws {
    let deadPort = try LoopbackNetwork.pickFreeLoopbackPorts(count: 1)[0]
    let phaseBox = PhaseState(.downloading)
    let proxy = LoopbackProxy(
      tag: .llm,
      listenPort: 0,
      upstreamPortProvider: { deadPort },
      allowedOrigins: [Self.allowedOrigin],
      getPhase: { phaseBox.current }
    )
    let port = try await proxy.start()
    defer { proxy.stop() }

    let (dlData, dlRes) = try await URLSession.shared.data(
      from: URL(string: "http://127.0.0.1:\(port)/v1/models")!
    )
    let dlHttp = try #require(dlRes as? HTTPURLResponse)
    #expect(dlHttp.statusCode == 503)
    #expect(dlHttp.value(forHTTPHeaderField: "X-Gnt-Local-Ai") == "LLM")
    #expect(String(decoding: dlData, as: UTF8.self).contains("Downloading models"))

    phaseBox.set(.stopped)
    let (_, stopRes) = try await URLSession.shared.data(
      from: URL(string: "http://127.0.0.1:\(port)/v1/models")!
    )
    #expect((stopRes as? HTTPURLResponse)?.statusCode == 502)
  }

  @Test func forwardsPostAndSseStreamAndTriggersIdleCallback() async throws {
    let upstream = try await StubSseUpstream.start()
    defer { upstream.stop() }

    let idleCalls = FlagCounter()
    let proxy = LoopbackProxy(
      tag: .llm,
      listenPort: 0,
      upstreamPortProvider: { Int(upstream.port) },
      allowedOrigins: [Self.allowedOrigin],
      getPhase: { .ready },
      onInferenceRequest: {
        idleCalls.begin()
        return { idleCalls.end() }
      }
    )
    let port = try await proxy.start()
    defer { proxy.stop() }

    var req = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/v1/chat/completions")!)
    req.httpMethod = "POST"
    req.setValue(Self.allowedOrigin, forHTTPHeaderField: "Origin")
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = Data("{\"stream\":true}".utf8)

    let (data, res) = try await URLSession.shared.data(for: req)
    let http = try #require(res as? HTTPURLResponse)
    #expect(http.statusCode == 200)
    #expect(http.value(forHTTPHeaderField: "Access-Control-Allow-Origin") == Self.allowedOrigin)
    #expect(http.value(forHTTPHeaderField: "X-Gnt-Local-Ai") == "LLM")
    let body = String(decoding: data, as: UTF8.self)
    #expect(body.contains("data: {\"delta\":\"hi\"}"))
    #expect(body.contains("data: [DONE]"))
    #expect(idleCalls.begins == 1)
    #expect(idleCalls.ends == 1)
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
      conn.stateUpdateHandler = { state in
        if case .ready = state {
          conn.send(content: Data(request.utf8), completion: .contentProcessed { error in
            if let error {
              continuation.resume(throwing: error)
              return
            }
            conn.receive(minimumIncompleteLength: 1, maximumLength: 8192) { data, _, _, recvError in
              if let recvError {
                continuation.resume(throwing: recvError)
              } else {
                continuation.resume(returning: String(decoding: data ?? Data(), as: UTF8.self))
              }
            }
          })
        } else if case .failed(let error) = state {
          continuation.resume(throwing: error)
        }
      }
      conn.start(queue: queue)
    }
  }
}

private final class PhaseState: @unchecked Sendable {
  private let lock = NSLock()
  private var phase: ServerPhase
  init(_ initial: ServerPhase) { self.phase = initial }
  var current: ServerPhase {
    lock.lock(); defer { lock.unlock() }
    return phase
  }
  func set(_ next: ServerPhase) {
    lock.lock(); phase = next; lock.unlock()
  }
}

private final class FlagCounter: @unchecked Sendable {
  private let lock = NSLock()
  private var _begins = 0
  private var _ends = 0
  func begin() { lock.lock(); _begins += 1; lock.unlock() }
  func end() { lock.lock(); _ends += 1; lock.unlock() }
  var begins: Int { lock.lock(); defer { lock.unlock() }; return _begins }
  var ends: Int { lock.lock(); defer { lock.unlock() }; return _ends }
}

private final class StubSseUpstream: @unchecked Sendable {
  private let listener: NWListener
  private let queue = DispatchQueue(label: "test.sse-upstream")
  let port: UInt16

  private init(listener: NWListener, port: UInt16) {
    self.listener = listener
    self.port = port
  }

  static func start() async throws -> StubSseUpstream {
    let params = NWParameters.tcp
    params.allowLocalEndpointReuse = true
    params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
    let listener = try NWListener(using: params)
    let queue = DispatchQueue(label: "test.sse-upstream.init")
    listener.newConnectionHandler = { conn in
      conn.start(queue: queue)
      conn.receive(minimumIncompleteLength: 1, maximumLength: 8192) { _, _, _, _ in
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
      listener.stateUpdateHandler = { state in
        if case .ready = state {
          continuation.resume(returning: listener.port!.rawValue)
        } else if case .failed(let error) = state {
          continuation.resume(throwing: error)
        }
      }
      listener.start(queue: queue)
    }
    return StubSseUpstream(listener: listener, port: port)
  }

  func stop() {
    listener.cancel()
  }
}
