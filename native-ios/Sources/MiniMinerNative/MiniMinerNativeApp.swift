import SwiftUI

@main
struct MiniMinerNativeApp: App {
    @StateObject private var miner = MinerController()

    var body: some Scene {
        WindowGroup {
            DashboardView()
                .environmentObject(miner)
                .preferredColorScheme(.dark)
                .onAppear { UIApplication.shared.isIdleTimerDisabled = true }
                .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
        }
    }
}
