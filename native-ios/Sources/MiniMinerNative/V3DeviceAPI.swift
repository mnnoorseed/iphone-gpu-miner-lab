import Foundation

enum V3DeviceAPIError: Error, LocalizedError {
    case invalidURL
    case rejected(Int, String)
    case poolModeMismatch
    var errorDescription: String? {
        switch self {
        case .invalidURL: return "The V3 device API URL is invalid."
        case .rejected(let status, let message): return "V3 device API request failed (HTTP \(status)): \(message)"
        case .poolModeMismatch: return "V3 relay is not verified for Public Pool PPLNS over TLS. Mining is blocked."
        }
    }
}

struct V3DeviceAPI: Sendable {
    let configuration: V3DeviceConfiguration

    func verifyPPLNSConfiguration() async throws {
        guard var components = URLComponents(string: configuration.apiBase),
              components.scheme?.lowercased() == "https",
              components.host?.lowercased() == "mini-miner-v3-worker.noor-dood.workers.dev",
              (components.port == nil || components.port == 443),
              components.user == nil, components.password == nil else {
            throw V3DeviceAPIError.invalidURL
        }
        components.path = "/api/v3/device/pool/config"
        components.query = nil
        components.fragment = nil
        guard let url = components.url else { throw V3DeviceAPIError.invalidURL }

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.timeoutInterval = 15
        request.setValue("Bearer " + configuration.credential, forHTTPHeaderField: "authorization")
        request.setValue(configuration.deviceID, forHTTPHeaderField: "x-mini-miner-device")

        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let status = (response as? HTTPURLResponse)?.statusCode ?? -1
            let message = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String ?? "PPLNS configuration could not be verified"
            throw V3DeviceAPIError.rejected(status, message)
        }
        guard let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              payload["ok"] as? Bool == true,
              payload["poolMode"] as? String == "PPLNS",
              payload["host"] as? String == "public-pool.io",
              (payload["port"] as? NSNumber)?.intValue == 14333,
              payload["transport"] as? String == "TLS" else {
            throw V3DeviceAPIError.poolModeMismatch
        }
    }

    func reportProfile(maxBatchSize: Int, thermalState: String,
                       benchmarkHashes: Int? = nil, benchmarkElapsedMs: Double? = nil) async throws {
        guard var components = URLComponents(string: configuration.apiBase),
              components.scheme?.lowercased() == "https",
              components.host?.lowercased() == "mini-miner-v3-worker.noor-dood.workers.dev",
              (components.port == nil || components.port == 443),
              components.user == nil, components.password == nil else {
            throw V3DeviceAPIError.invalidURL
        }
        components.path = "/api/v3/device/profile"
        components.query = nil
        components.fragment = nil
        guard let url = components.url else { throw V3DeviceAPIError.invalidURL }

        var body: [String: Any] = [
            "maxBatchSize": maxBatchSize,
            "backend": "native-arm64",
            "hardwareConcurrency": ProcessInfo.processInfo.processorCount,
            "thermalState": thermalState
        ]
        if let hashes = benchmarkHashes, let elapsedMs = benchmarkElapsedMs {
            body["benchmark"] = ["hashes": hashes, "elapsedMs": elapsedMs]
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 15
        request.setValue("Bearer " + configuration.credential, forHTTPHeaderField: "authorization")
        request.setValue(configuration.deviceID, forHTTPHeaderField: "x-mini-miner-device")
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])

        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let status = (response as? HTTPURLResponse)?.statusCode ?? -1
            let message = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String ?? "Unknown server response"
            throw V3DeviceAPIError.rejected(status, message)
        }
    }
}
