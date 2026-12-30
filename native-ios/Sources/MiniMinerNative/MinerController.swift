import Foundation
import Metal
import SwiftUI
import UIKit

@MainActor
final class MinerController: ObservableObject {
    @Published private(set) var engineStatus = "Checking Metal"
    @Published private(set) var gpuName = "—"
    @Published private(set) var thermalLabel = "Unknown"
    @Published private(set) var thermalColor: Color = .secondary
    @Published private(set) var isMining = false
    @Published private(set) var hashrate = 0.0
    @Published private(set) var coolingAssistEnabled = false
    @Published private(set) var warning = "Native Metal compute engine is under development."

    private var thermalObserver: NSObjectProtocol?
    private let device = MTLCreateSystemDefaultDevice()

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
            thermalColor = .green
        case .fair:
            thermalLabel = "Fair"
            thermalColor = .yellow
        case .serious:
            thermalLabel = "Serious — reduce GPU load"
            thermalColor = .orange
            if isMining { stop() }
        case .critical:
            thermalLabel = "Critical — mining stopped"
            thermalColor = .red
            stop()
        @unknown default:
            thermalLabel = "Unknown"
            thermalColor = .secondary
        }
        if coolingAssistEnabled {
            warning = "Cooling assist profile enabled. iOS does not expose a universal external-fan sensor or fan-control API."
        } else if state == .nominal {
            warning = "Native Metal compute engine is under development."
        }
    }
}
