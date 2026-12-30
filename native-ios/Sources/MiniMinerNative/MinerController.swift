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
    @Published private(set) var warning = "Native Metal compute engine is under development."

    private var thermalObserver: NSObjectProtocol?
    private let device = MTLCreateSystemDefaultDevice()
    private var poolClient: V3PoolRelayClient?
    private let workManager = NativeStratumWorkManager()
    private var poolSubscribed = false
    private var pendingPoolNotifications: [(String, [Any])] = []

    init() {
        gpuName = device?.name ?? "Metal unavailable"
        engineStatus = device == nil ? "Metal unavailable" : "Metal device detected"
        refreshThermalState()
        thermalObserver = NotificationCenter.default.addObserver(
            forName: ProcessInfo.thermalStateDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in self?.refreshThermalState() }
        }
    }

    deinit {
        if let thermalObserver { NotificationCenter.default.removeObserver(thermalObserver) }
    }

    func setCoolingAssist(_ enabled: Bool) {
        coolingAssistEnabled = enabled
        refreshThermalState()
    }

    func connectPool() {
        guard !deviceID.isEmpty, !deviceCredential.isEmpty else {
            warning = "Enter the V3 device ID and credential provisioned by the Owner Console."
            return
        }
        guard deviceID.range(of: "^[0-9a-fA-F-]{36}$", options: .regularExpression) != nil,
              deviceCredential.range(of: "^[0-9a-fA-F]{64}$", options: .regularExpression) != nil else {
            warning = "Device ID or credential format is invalid."
            return
        }
        poolStatus = "Connecting to authenticated V3 relay"
        Task {
            do {
                try V3CredentialStore.save(V3DeviceConfiguration(apiBase: apiBase, deviceID: deviceID, credential: deviceCredential))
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
                poolStatus = "Authorized through V3 relay"
                warning = "Pool connection is ready. Mining remains disabled until the native mining loop is validated."
            } catch {
                poolStatus = "Connection failed"
                warning = error.localizedDescription
                poolClient?.disconnect()
                poolClient = nil
                poolSubscribed = false
            }
        }
    }

    private func handlePoolNotification(method: String, params: [Any]) {
        do {
            let changed = try workManager.acceptNotification(method: method, params: params)
            if method == "mining.set_difficulty", let difficulty = workManager.currentDifficulty {
                poolDifficulty = String(difficulty)
            }
            if changed || workManager.hasJob, workManager.currentDifficulty != nil {
                let work = try workManager.buildWork(extranonce2Counter: 0)
                currentJobStatus = "Job " + work.jobID + " · generation " + String(work.generation)
                poolStatus = "Authorized · job ready"
            }
        } catch {
            warning = "Pool work notification: " + error.localizedDescription
        }
    }

    func runSelfTest() {
        guard device != nil else { selfTestStatus = "Metal unavailable"; return }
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
    }

    func runBenchmark() {
        guard selfTestStatus == "Genesis vector passed", device != nil, !isBenchmarking else { return }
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
                            Thread.sleep(forTimeInterval: batchElapsed * 0.25)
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
            } else {
                benchmarkStatus = "Benchmark failed or thermal stop"
            }
        }
    }

    func start() {
        guard device != nil else {
            warning = "This device does not expose a Metal GPU."
            return
        }
        warning = "Mining is not enabled yet. SHA-256d kernel and relay integration must pass validation first."
    }

    func stop() {
        isMining = false
        hashrate = 0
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
        if coolingAssistEnabled {
            warning = "Cooling assist profile enabled. iOS does not expose a universal external-fan sensor or fan-control API."
        } else if state == .nominal {
            warning = "Native Metal compute engine is under development."
        }
    }
}
