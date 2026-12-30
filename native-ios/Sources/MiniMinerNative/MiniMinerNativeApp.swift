import SwiftUI
import UIKit

@main
struct MiniMinerNativeApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var miner = MinerController()

    var body: some Scene {
        WindowGroup {
            DashboardView()
                .environmentObject(miner)
                .preferredColorScheme(.dark)
                .onAppear { miner.runSelfTest() }
                .onDisappear {
                    UIApplication.shared.isIdleTimerDisabled = false
                    miner.stop()
                }
                .onChange(of: scenePhase) { phase in
                    if phase != .active {
                        UIApplication.shared.isIdleTimerDisabled = false
                        miner.stop()
                    }
                }
        }
    }
}
