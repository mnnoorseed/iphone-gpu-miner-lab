import Foundation
import Metal
import SwiftUI
import UIKit

@MainActor
final class MinerController: ObservableObject {
    @Published private(set) var engineStatus = "Checking Metal"
    @Published var apiBase = "https://mini-miner-v3-worker.noor-dood.workers.dev"
    @Published var deviceID = ""
    @Published var deviceCredential = ""
    @Published private(set) var poolStatus = "Not connected"
    @Published private(set) var poolDifficulty = "—"
    @Published private(set) var currentJobStatus = "Waiting for job"
    @Published private(set) var acceptedShares = 0
    @Published private(set) var rejectedShares = 0
    @Published private(set) var unknownShares = 0
    @Published private(set) var diagnosticEvents: [String] = []
    @Published private(set) var selfTestStatus = "Not run"
    @Published private(set) var benchmarkStatus = "Not run"
    @Published private(set) var isBenchmarking = false
    @Published private(set) var gpuName = "—"
    @Published private(set) var thermalLabel = "Unknown"
    @Published private(set) var thermalWorkloadScale = 1.0
    @Published private(set) var thermalColor: Color = .secondary
    @Published private(set) var isMining = false
    @Published private(set) var hashrate = 0.0
    @Published private(set) var coolingAssistEnabled = false
    @Published private(set) var warning = "Run the Genesis SHA-256d self-test before mining."

    private var thermalObserver: NSObjectProtocol?
    private let device = MTLCreateSystemDefaultDevice()
    var canStartMining: Bool {
        selfTestStatus == "Genesis vector passed" && poolClient?.isConnected == true &&
        workManager.hasJob && workManager.currentDifficulty != nil && !isMining && !isBenchmarking &&
        ProcessInfo.processInfo.thermalState != .critical
    }
    private var thermalStateName: String {
        switch ProcessInfo.processInfo.thermalState {
        case .nominal: return "nominal"
        case .fair: return "fair"
        case .serious: return "serious"
        case .critical: return "critical"
        @unknown default: return "unknown"
        }
    }
    private var poolClient: V3PoolRelayClient?
    private let workManager = NativeStratumWorkManager()
    private var miningTask: Task<Void, Never>?
    private var poolSubscribed = false
    private var pendingPoolNotifications: [(String, [Any])] = []

    init() {
        gpuName = device?.name ?? "Metal unavailable"
        engineStatus = device == nil ? "Metal unavailable" : "Metal device detected"
        if let saved = V3CredentialStore.load() {
            apiBase = saved.apiBase
            deviceID = saved.deviceID
            deviceCredential = saved.credential
        }
        refreshThermalState()
        thermalObserver = NotificationCenter.default.addObserver(
            forName: ProcessInfo.thermalStateDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in self?.refreshThermalState() }
        }
    }


    private func recordDiagnostic(_ message: String) {
        let stamp = DateFormatter.localizedString(from: Date(), dateStyle: .none, timeStyle: .medium)
        diagnosticEvents.insert("\(stamp)  \(message)", at: 0)
        if diagnosticEvents.count > 30 { diagnosticEvents.removeLast(diagnosticEvents.count - 30) }
    }

    func setCoolingAssist(_ enabled: Bool) {
        coolingAssistEnabled = enabled
        refreshThermalState()
    }

    func connectPool() {
        guard poolClient?.isConnected != true else { return }
        poolClient?.disconnect()
        pendingPoolNotifications.removeAll()
        poolSubscribed = false
        guard !deviceID.isEmpty, !deviceCredential.isEmpty else {
            warning = "Enter the V3 device ID and credential provisioned by the Owner Console."
            return
        }
        guard deviceID.range(of: "^[0-9a-fA-F-]{36}$", options: .regularExpression) != nil,
              deviceCredential.range(of: "^[0-9a-fA-F]{64}$", options: .regularExpression) != nil else {
            warning = "Device ID or credential format is invalid."
            return
        }
        diagnosticEvents.removeAll()
        recordDiagnostic("Starting authenticated V3 relay connection.")
        poolStatus = "Connecting to authenticated V3 relay"
        Task {
            do {
                let configuration = V3DeviceConfiguration(apiBase: apiBase, deviceID: deviceID, credential: deviceCredential)
                let deviceAPI = V3DeviceAPI(configuration: configuration)
                poolStatus = "Verifying PPLNS-only relay"
                try await deviceAPI.verifyPPLNSConfiguration()
                try V3CredentialStore.save(configuration)
                let client = V3PoolRelayClient()
                poolClient = client
                client.onNotification = { [weak self] method, params in
                    guard let self else { return }
                    if !self.poolSubscribed {
                        self.pendingPoolNotifications.append((method, params))
                        return
                    }
                    self.handlePoolNotification(method: method, params: params)
                }
                client.onDisconnect = { [weak self] error in
                    guard let self else { return }
                    self.stop()
                    self.poolStatus = "Disconnected"
                    self.recordDiagnostic("Relay disconnected: " + error.localizedDescription)
                    self.warning = "Pool relay disconnected: " + error.localizedDescription
                }
                try await client.connect(apiBase: apiBase, deviceID: deviceID, credential: deviceCredential)
                let subscription = try await client.subscribe()
                try workManager.acceptSubscribe(subscription)
                poolSubscribed = true
                let queued = pendingPoolNotifications
                pendingPoolNotifications.removeAll()
                for (method, params) in queued {
                    handlePoolNotification(method: method, params: params)
                }
                let worker = "native-" + String(deviceID.prefix(8))
                guard try await client.authorize(workerName: worker) else {
                    throw V3PoolSocketError.protocolFailure("Public Pool rejected worker authorization.")
                }
                poolStatus = workManager.hasJob && workManager.currentDifficulty != nil
                    ? "Authorized · job ready" : "Authorized · waiting for job"
                recordDiagnostic("Stratum subscription and worker authorization succeeded.")
                try? await deviceAPI.reportProfile(maxBatchSize: 65_536, thermalState: thermalStateName)
                warning = "Pool connection authorized. Native mining is available after the GPU self-test passes."
            } catch {
                poolStatus = "Connection failed"
                warning = error.localizedDescription
                recordDiagnostic("Connection failed: " + error.localizedDescription)
                poolClient?.disconnect()
                poolClient = nil
                poolSubscribed = false
            }
        }
    }

    func disconnectPool() {
        stop()
        poolClient?.disconnect()
        poolClient = nil
        poolSubscribed = false
        pendingPoolNotifications.removeAll()
        poolStatus = "Disconnected"
        currentJobStatus = "Waiting for job"
    }

    private func handlePoolNotification(method: String, params: [Any]) {
        do {
            _ = try workManager.acceptNotification(method: method, params: params)
            if method == "mining.set_difficulty", let difficulty = workManager.currentDifficulty {
                poolDifficulty = String(difficulty)
                recordDiagnostic("Pool assigned share difficulty \(difficulty).")
            }
            if workManager.hasJob, workManager.currentDifficulty != nil {
                let work = try workManager.buildWork(extranonce2Counter: 0)
                currentJobStatus = "Job " + work.jobID + " · generation " + String(work.generation)
                if method == "mining.notify" { recordDiagnostic("New pool job \(work.jobID), generation \(work.generation), difficulty \(work.shareDifficulty).") }
                if isMining { poolStatus = "Mining · job updated" }
                else { poolStatus = "Authorized · job ready" }
            }
        } catch {
            warning = "Pool work notification: " + error.localizedDescription
            recordDiagnostic("Invalid pool notification (\(method)): " + error.localizedDescription)
        }
    }

    func runSelfTest() {
        guard selfTestStatus == "Not run" else { return }
        guard device != nil else { selfTestStatus = "Metal unavailable"; return }
        #if targetEnvironment(simulator)
        selfTestStatus = "Physical-device test required"
        return
        #else
        selfTestStatus = "Running Genesis vector"
        Task {
            do {
                let passed = try await Task.detached(priority: .userInitiated) { () throws -> Bool in
                    let engine = try MetalSHA256dEngine()
                    let midstate: [UInt32] = [0xbc909a33, 0x6358bff0, 0x90ccac7d, 0x1e59caa8, 0xc3c8d8e9, 0x4f0103c8, 0x96b18736, 0x4719f91b]
                    let tail: [UInt32] = [0x4b1e5e4a, 0x29ab5f49, 0xffff001d]
                    let exactTarget: [UInt32] = [0x00000000, 0x0019d668, 0x9c085ae1, 0x65831e93, 0x4ff763ae, 0x46a2a6c1, 0x72b3f1b6, 0x0a8ce26f]
                    let oneBelowTarget: [UInt32] = [0x00000000, 0x0019d668, 0x9c085ae1, 0x65831e93, 0x4ff763ae, 0x46a2a6c1, 0x72b3f1b6, 0x0a8ce26e]
                    let prefix = Data(hex: "0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a29ab5f49ffff001d")!
                    let exactResult = try engine.runBatch(midstate: midstate, headerTailWords: tail, targetWords: exactTarget,
                                                          nonceStart: 0x7c2bac1d, nonceCount: 1)
                    guard exactResult.candidateNonces.contains(0x7c2bac1d) else { return false }
                    let belowResult = try engine.runBatch(midstate: midstate, headerTailWords: tail, targetWords: oneBelowTarget,
                                                          nonceStart: 0x7c2bac1d, nonceCount: 1)
                    guard !belowResult.candidateNonces.contains(0x7c2bac1d) else { return false }
                    return BitcoinShareVerifier.verify(
                        nonce: 0x7c2bac1d,
                        headerPrefix: prefix,
                        expectedDigestHex: "6fe28c0ab6f1b372c1a6a246ae63f74f931e8365e15a089c68d6190000000000"
                    )
                }.value
                selfTestStatus = passed ? "Genesis vector passed" : "Genesis vector FAILED"
                if !passed { warning = "Metal SHA-256d self-test failed. Mining remains disabled." }
            } catch {
                selfTestStatus = "Self-test error"
                warning = error.localizedDescription
            }
        }
        #endif
    }

    func runBenchmark() {
        guard selfTestStatus == "Genesis vector passed", device != nil, !isBenchmarking, !isMining else { return }
        guard ProcessInfo.processInfo.thermalState != .serious,
              ProcessInfo.processInfo.thermalState != .critical else {
            benchmarkStatus = "Cooling required before benchmark"
            return
        }
        isBenchmarking = true
        benchmarkStatus = "Running 5-second GPU benchmark"
        Task {
            let result = await Task.detached(priority: .userInitiated) { () -> (hashes: Int, seconds: Double, stoppedForThermal: Bool) in
                do {
                    let engine = try MetalSHA256dEngine()
                    let midstate: [UInt32] = [0xbc909a33, 0x6358bff0, 0x90ccac7d, 0x1e59caa8, 0xc3c8d8e9, 0x4f0103c8, 0x96b18736, 0x4719f91b]
                    let tail: [UInt32] = [0x4b1e5e4a, 0x29ab5f49, 0xffff001d]
                    let zeroTarget = [UInt32](repeating: 0, count: 8)
                    let started = DispatchTime.now().uptimeNanoseconds
                    var hashes = 0
                    var nonce: UInt32 = 0
                    var thermalStop = false
                    while Double(DispatchTime.now().uptimeNanoseconds - started) / 1_000_000_000 < 5 {
                        let thermal = ProcessInfo.processInfo.thermalState
                        if thermal == .serious || thermal == .critical {
                            thermalStop = true
                            break
                        }
                        let batchStarted = DispatchTime.now().uptimeNanoseconds
                        let batch = try engine.runBatch(midstate: midstate, headerTailWords: tail,
                                                         targetWords: zeroTarget, nonceStart: nonce,
                                                         nonceCount: 65_536)
                        let batchElapsed = Double(DispatchTime.now().uptimeNanoseconds - batchStarted) / 1_000_000_000
                        hashes += batch.hashesProcessed
                        nonce &+= 65_536
                        if thermal == .fair {
                            try? await Task.sleep(nanoseconds: UInt64(max(0, batchElapsed * 250_000_000)))
                        }
                    }
                    let elapsed = Double(DispatchTime.now().uptimeNanoseconds - started) / 1_000_000_000
                    return (hashes, elapsed, thermalStop)
                } catch {
                    return (0, 0, true)
                }
            }.value
            isBenchmarking = false
            if result.seconds > 0 {
                hashrate = Double(result.hashes) / result.seconds
                benchmarkStatus = result.stoppedForThermal ? "Stopped by thermal protection" : String(format: "%.2f MH/s", hashrate / 1_000_000)
                let configuration = V3DeviceConfiguration(apiBase: apiBase, deviceID: deviceID, credential: deviceCredential)
                try? await V3DeviceAPI(configuration: configuration).reportProfile(
                    maxBatchSize: 65_536, thermalState: thermalStateName,
                    benchmarkHashes: result.hashes, benchmarkElapsedMs: result.seconds * 1000
                )
            } else {
                benchmarkStatus = "Benchmark failed or thermal stop"
            }
        }
    }

    func start() {
        guard selfTestStatus == "Genesis vector passed" else {
            warning = "Mining is locked until the Metal Genesis self-test passes."
            return
        }
        guard let poolClient, poolClient.isConnected,
              workManager.hasJob, workManager.currentDifficulty != nil else {
            warning = "Connect and authorize with Public Pool, then wait for a valid Stratum job."
            return
        }
        guard !isMining, !isBenchmarking else { return }
        do {
            let engine = try MetalSHA256dEngine(device: device)
            isMining = true
            UIApplication.shared.isIdleTimerDisabled = true
            acceptedShares = 0
            rejectedShares = 0
            diagnosticEvents.removeAll()
            recordDiagnostic("Mining started.")
            unknownShares = 0
            hashrate = 0
            poolStatus = "Mining · foreground"
            warning = "Mining active. iOS thermal protection remains enabled."
            miningTask = Task { await runMiningLoop(engine: engine) }
        } catch {
            warning = error.localizedDescription
            poolStatus = "Mining engine error"
        }
    }

    func stop() {
        miningTask?.cancel()
        miningTask = nil
        isMining = false
        UIApplication.shared.isIdleTimerDisabled = false
        hashrate = 0
        if poolClient?.isConnected == true {
            poolStatus = workManager.hasJob && workManager.currentDifficulty != nil
                ? "Authorized · job ready" : "Authorized · waiting for job"
        }
    }

    private func runMiningLoop(engine: MetalSHA256dEngine) async {
        var currentWork: NativeStratumWork?
        var extranonce2Counter: UInt64 = 0
        var nextNonce: UInt64 = 0
        var sessionHashes: UInt64 = 0
        var profileHashes = 0
        var profileStarted = DispatchTime.now().uptimeNanoseconds
        var batchSize = 65_536
        let sessionStarted = DispatchTime.now().uptimeNanoseconds
        var lastRateUpdate = sessionStarted
        do {
            while isMining && !Task.isCancelled {
                guard let client = poolClient, client.isConnected else {
                    throw V3PoolSocketError.disconnected
                }
                if workManager.hasJob, workManager.currentDifficulty != nil {
                    if currentWork?.generation != workManager.currentGeneration {
                        let refreshed = try workManager.buildWork(extranonce2Counter: extranonce2Counter)
                        if currentWork == nil || currentWork?.jobID != refreshed.jobID ||
                           currentWork?.headerPrefix != refreshed.headerPrefix {
                            nextNonce = 0
                        }
                        currentWork = refreshed
                        currentJobStatus = "Job " + refreshed.jobID + " · diff " + String(refreshed.shareDifficulty)
                    }
                    guard let work = currentWork else { continue }
                    if nextNonce >= 0x1_0000_0000 {
                        guard extranonce2Counter < UInt64.max else {
                            throw NativeStratumError.extranonceExhausted
                        }
                        extranonce2Counter += 1
                        nextNonce = 0
                        currentWork = try workManager.buildWork(extranonce2Counter: extranonce2Counter)
                        continue
                    }

                    let count = min(batchSize, Int(0x1_0000_0000 - nextNonce))
                    let nonceStart = UInt32(nextNonce)
                    let headerWords = Self.headerTailWords(work.headerPrefix)
                    let batchStarted = DispatchTime.now().uptimeNanoseconds
                    let batch = try await Task.detached(priority: .userInitiated) {
                        try engine.runBatch(midstate: work.midstate,
                                            headerTailWords: headerWords,
                                            targetWords: work.targetWords,
                                            nonceStart: nonceStart,
                                            nonceCount: count)
                    }.value
                    guard isMining && !Task.isCancelled else { break }
                    guard workManager.currentGeneration == work.generation else { continue }
                    let dispatchSeconds = Double(DispatchTime.now().uptimeNanoseconds - batchStarted) / 1_000_000_000

                    for candidate in batch.candidateNonces {
                        guard isMining && !Task.isCancelled else { break }
                        guard workManager.currentGeneration == work.generation else { break }
                        guard UInt64(candidate) >= nextNonce,
                              UInt64(candidate) < nextNonce + UInt64(count) else { continue }
                        guard BitcoinShareVerifier.meetsTarget(nonce: candidate,
                                                               headerPrefix: work.headerPrefix,
                                                               targetBigEndian: work.shareTarget) else {
                            continue
                        }
                        do {
                            let accepted = try await client.submit(
                                workerName: "native-" + String(deviceID.prefix(8)),
                                jobID: work.jobID,
                                extranonce2: work.extranonce2,
                                ntime: work.ntime,
                                nonce: String(format: "%08x", candidate)
                            )
                            if accepted {
                                acceptedShares += 1
                                recordDiagnostic("ACCEPTED share · job=\(work.jobID) diff=\(work.shareDifficulty) nonce=\(String(format: "%08x", candidate)).")
                            } else {
                                rejectedShares += 1
                                recordDiagnostic("REJECTED share (pool returned false without an error object) · job=\(work.jobID) diff=\(work.shareDifficulty) ntime=\(work.ntime) nonce=\(String(format: "%08x", candidate)) extranonce2=\(work.extranonce2).")
                            }
                        } catch let submitError as V3PoolSocketError {
                            switch submitError {
                            case .timeout:
                                unknownShares += 1
                                recordDiagnostic("Share acknowledgement timed out; outcome unknown · job=\(work.jobID) nonce=\(String(format: "%08x", candidate)).")
                                warning = "Share acknowledgement timed out; status is unknown. Nonce will not be resubmitted."
                            case .protocolFailure(let message):
                                rejectedShares += 1
                                recordDiagnostic("POOL REJECTION · job=\(work.jobID) diff=\(work.shareDifficulty) ntime=\(work.ntime) nonce=\(String(format: "%08x", candidate)) extranonce2=\(work.extranonce2) · \(message)")
                                warning = "Pool rejected share: " + message
                            case .disconnected:
                                unknownShares += 1
                                recordDiagnostic("Relay disconnected during share submission; outcome unknown.")
                                throw submitError
                            case .invalidEndpoint:
                                throw submitError
                            }
                        } catch {
                            unknownShares += 1
                            recordDiagnostic("Share submission transport error; outcome unknown: " + error.localizedDescription)
                            warning = "Share submission transport error; status is unknown. Nonce will not be resubmitted."
                            if !client.isConnected { throw error }
                        }
                    }

                    if workManager.currentGeneration != work.generation { continue }
                    nextNonce += UInt64(count)
                    sessionHashes += UInt64(count)
                    profileHashes += count
                    let now = DispatchTime.now().uptimeNanoseconds
                    if now - lastRateUpdate >= 1_000_000_000 {
                        let elapsed = Double(now - sessionStarted) / 1_000_000_000
                        if elapsed > 0 { hashrate = Double(sessionHashes) / elapsed }
                        lastRateUpdate = now
                    }
                    let profileElapsedMs = Double(now - profileStarted) / 1_000_000
                    if profileElapsedMs >= 60_000 {
                        let configuration = V3DeviceConfiguration(apiBase: apiBase, deviceID: deviceID, credential: deviceCredential)
                        let telemetryBatchSize = batchSize
                        let telemetryThermalState = thermalStateName
                        let telemetryHashes = profileHashes
                        let telemetryElapsedMs = profileElapsedMs
                        Task {
                            try? await V3DeviceAPI(configuration: configuration).reportProfile(
                                maxBatchSize: telemetryBatchSize, thermalState: telemetryThermalState,
                                benchmarkHashes: telemetryHashes, benchmarkElapsedMs: telemetryElapsedMs
                            )
                        }
                        profileHashes = 0
                        profileStarted = DispatchTime.now().uptimeNanoseconds
                    }

                    if dispatchSeconds > 0.22, batchSize > 4_096 {
                        batchSize = max(4_096, batchSize * 4 / 5)
                    } else if dispatchSeconds < 0.075, batchSize < 1_048_576 {
                        batchSize = min(1_048_576, batchSize * 5 / 4)
                    }

                    let scale = max(0, min(1, thermalWorkloadScale))
                    if scale == 0 {
                        stop()
                        break
                    } else if scale < 1 {
                        let idleFraction = (1.0 / scale) - 1.0
                        let idleSeconds = dispatchSeconds * idleFraction
                        let idleNanoseconds = UInt64(max(0, idleSeconds) * 1_000_000_000.0)
                        try? await Task.sleep(nanoseconds: idleNanoseconds)
                    }
                } else {
                    try? await Task.sleep(nanoseconds: 250_000_000)
                }
            }
        } catch {
            warning = "Mining stopped: " + error.localizedDescription
            poolStatus = poolClient?.isConnected == true ? "Mining stopped" : "Disconnected"
            stop()
        }
        if !isMining { miningTask = nil }
    }

    private static func headerTailWords(_ prefix: Data) -> [UInt32] {
        guard prefix.count == 76 else { return [] }
        let bytes = Array(prefix.suffix(12))
        var words: [UInt32] = []
        words.reserveCapacity(3)
        for offset in [0, 4, 8] {
            let byte0 = UInt32(bytes[offset])
            let byte1 = UInt32(bytes[offset + 1])
            let byte2 = UInt32(bytes[offset + 2])
            let byte3 = UInt32(bytes[offset + 3])
            let word = (byte0 << 24) | (byte1 << 16) | (byte2 << 8) | byte3
            words.append(word)
        }
        return words
    }

    private func refreshThermalState() {
        let state = ProcessInfo.processInfo.thermalState
        switch state {
        case .nominal:
            thermalLabel = "Nominal"
            thermalWorkloadScale = 1.0
            thermalColor = .green
        case .fair:
            thermalLabel = "Fair — 80% workload ceiling"
            thermalWorkloadScale = 0.8
            thermalColor = .yellow
        case .serious:
            thermalLabel = "Serious — 50% workload ceiling"
            thermalWorkloadScale = 0.5
            thermalColor = .orange
        case .critical:
            thermalLabel = "Critical — mining stopped"
            thermalWorkloadScale = 0.0
            thermalColor = .red
            stop()
        @unknown default:
            thermalLabel = "Unknown"
            thermalWorkloadScale = 0.5
            thermalColor = .secondary
        }
        switch state {
        case .critical:
            warning = "Critical iOS thermal state. Mining has been stopped."
        case .serious:
            warning = "Serious thermal state. GPU duty cycle is limited to 50%."
        case .fair:
            warning = "Fair thermal state. GPU duty cycle is limited to 80%."
        case .nominal:
            warning = coolingAssistEnabled
                ? "External fan marked active manually; iOS cannot verify its operation."
                : "Thermal state nominal. External cooling is optional."
        @unknown default:
            warning = "Thermal state unknown. Conservative 50% workload ceiling applied."
        }
    }
}
