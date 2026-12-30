import Foundation

enum V3PoolSocketError: Error, LocalizedError {
    case invalidEndpoint
    case disconnected
    case timeout
    case protocolFailure(String)
    var errorDescription: String? {
        switch self {
        case .invalidEndpoint: return "The V3 Worker URL is invalid."
        case .disconnected: return "The V3 pool relay disconnected."
        case .timeout: return "The Stratum request timed out."
        case .protocolFailure(let message): return message
        }
    }
}

@MainActor
final class V3PoolRelayClient {
    private var session: URLSession?
    private var socket: URLSessionWebSocketTask?
    private var receiveTask: Task<Void, Never>?
    private var heartbeatTask: Task<Void, Never>?
    private var nextRequestID = 1
    private var pending: [Int: CheckedContinuation<Any, Error>] = [:]
    var onNotification: (@MainActor (String, [Any]) -> Void)?
    var onDisconnect: (@MainActor (Error) -> Void)?

    var isConnected: Bool { socket?.state == .running }

    func connect(apiBase: String, deviceID: String, credential: String) async throws {
        guard let base = URLComponents(string: apiBase),
              let scheme = base.scheme?.lowercased(),
              scheme == "https",
              let host = base.host,
              host.lowercased() == "mini-miner-v3-worker.noor-dood.workers.dev",
              (base.port == nil || base.port == 443),
              base.user == nil, base.password == nil else {
            throw V3PoolSocketError.invalidEndpoint
        }
        var endpoint = base
        endpoint.scheme = "wss"
        endpoint.path = "/api/v3/device/pool/socket"
        endpoint.query = nil
        endpoint.fragment = nil
        guard let url = endpoint.url else { throw V3PoolSocketError.invalidEndpoint }
        let protocols = [
            "mini-miner-v3",
            "mini-miner-v3-auth.\(deviceID).\(credential.lowercased())"
        ]
        let newSession = URLSession(configuration: .ephemeral)
        let task = newSession.webSocketTask(with: url, protocols: protocols)
        session = newSession
        socket = task
        task.resume()
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            task.sendPing { error in
                if let error { continuation.resume(throwing: error) }
                else { continuation.resume() }
            }
        }
        receiveTask = Task { await receiveLoop() }
        heartbeatTask = Task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 25_000_000_000)
                guard !Task.isCancelled, let socket = self.socket, socket.state == .running else { return }
                do { try await self.sendPing(socket) }
                catch { self.handleTransportFailure(error); return }
            }
        }
    }

    func subscribe() async throws -> [Any] {
        guard let result = try await request(method: "mining.subscribe", params: ["MiniMinerNative/1.0"]) as? [Any] else {
            throw V3PoolSocketError.protocolFailure("Invalid mining.subscribe response.")
        }
        return result
    }

    func authorize(workerName: String) async throws -> Bool {
        guard let result = try await request(method: "mining.authorize", params: [workerName, "x"]) as? Bool else {
            throw V3PoolSocketError.protocolFailure("Invalid mining.authorize response.")
        }
        return result
    }

    func submit(workerName: String, jobID: String, extranonce2: String, ntime: String, nonce: String) async throws -> Bool {
        guard let result = try await request(method: "mining.submit", params: [workerName, jobID, extranonce2, ntime, nonce], timeout: 60) as? Bool else {
            throw V3PoolSocketError.protocolFailure("Invalid mining.submit response.")
        }
        return result
    }

    func request(method: String, params: [Any], timeout: TimeInterval = 15) async throws -> Any {
        guard let socket, socket.state == .running else { throw V3PoolSocketError.disconnected }
        let requestID = nextRequestID
        nextRequestID += 1
        let object: [String: Any] = ["id": requestID, "method": method, "params": params]
        let data = try JSONSerialization.data(withJSONObject: object, options: [.fragmentsAllowed, .sortedKeys])
        guard let json = String(data: data, encoding: .utf8) else {
            throw V3PoolSocketError.protocolFailure("Could not encode Stratum request.")
        }
        return try await withCheckedThrowingContinuation { continuation in
            pending[requestID] = continuation
            Task { @MainActor in
                do { try await socket.send(.string(json + "\n")) }
                catch { self.failRequest(requestID, error: error) }
            }
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: UInt64(max(1, timeout) * 1_000_000_000))
                self.failRequest(requestID, error: V3PoolSocketError.timeout)
            }
        }
    }

    func disconnect() {
        receiveTask?.cancel()
        receiveTask = nil
        heartbeatTask?.cancel()
        heartbeatTask = nil
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        session?.invalidateAndCancel()
        session = nil
        let waiting = pending.values
        pending.removeAll()
        for continuation in waiting { continuation.resume(throwing: V3PoolSocketError.disconnected) }
    }

    private func receiveLoop() async {
        while !Task.isCancelled, let socket {
            do {
                let message = try await socket.receive()
                let text: String
                switch message {
                case .string(let value): text = value
                case .data(let data): text = String(decoding: data, as: UTF8.self)
                @unknown default: continue
                }
                for line in text.split(whereSeparator: \.isNewline) {
                    processLine(String(line))
                }
            } catch {
                handleTransportFailure(error)
                return
            }
        }
    }

    private func sendPing(_ socket: URLSessionWebSocketTask) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            socket.sendPing { error in
                if let error { continuation.resume(throwing: error) }
                else { continuation.resume() }
            }
        }
    }

    private func handleTransportFailure(_ error: Error) {
        let waiting = pending.values
        pending.removeAll()
        for continuation in waiting { continuation.resume(throwing: error) }
        socket?.cancel(with: .abnormalClosure, reason: nil)
        socket = nil
        session?.invalidateAndCancel()
        session = nil
        heartbeatTask?.cancel()
        heartbeatTask = nil
        onDisconnect?(error)
    }

    private func processLine(_ line: String) {
        guard let data = line.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        if let id = object["id"] as? Int, let continuation = pending.removeValue(forKey: id) {
            if let error = object["error"], !(error is NSNull) {
                continuation.resume(throwing: V3PoolSocketError.protocolFailure("Stratum error: \(error)"))
            } else if let result = object["result"] {
                continuation.resume(returning: result)
            } else {
                continuation.resume(throwing: V3PoolSocketError.protocolFailure("Stratum response has no result."))
            }
            return
        }
        if let method = object["method"] as? String, let params = object["params"] as? [Any] {
            onNotification?(method, params)
        }
    }

    private func failRequest(_ id: Int, error: Error) {
        guard let continuation = pending.removeValue(forKey: id) else { return }
        continuation.resume(throwing: error)
    }

}
