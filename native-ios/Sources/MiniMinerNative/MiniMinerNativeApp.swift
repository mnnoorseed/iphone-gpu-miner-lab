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
                .onAppear {
                    UIApplication.shared.isIdleTimerDisabled = true
                    miner.runSelfTest()
                }
                .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
                .onChange(of: scenePhase) { phase in
                    if phase == .active {
                        UIApplication.shared.isIdleTimerDisabled = true
                    } else {
                        UIApplication.shared.isIdleTimerDisabled = false
                        miner.stop()
                    }
                }
        }
    }
}
