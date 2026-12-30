import XCTest
@testable import MiniMinerNative

final class MetalSHA256dEngineTests: XCTestCase {
    func testGenesisNonceMatchesExactTargetAndFailsOneBelow() throws {
        #if targetEnvironment(simulator)
        throw XCTSkip("Metal nonce-scan correctness is validated on physical iPhone hardware; simulator GPU behavior is not representative.")
        #endif
        let engine = try MetalSHA256dEngine()
        let midstate: [UInt32] = [
            0xbc909a33, 0x6358bff0, 0x90ccac7d, 0x1e59caa8,
            0xc3c8d8e9, 0x4f0103c8, 0x96b18736, 0x4719f91b
        ]
        let tail: [UInt32] = [0x4b1e5e4a, 0x29ab5f49, 0xffff001d]
        let exactTarget: [UInt32] = [
            0x00000000, 0x0019d668, 0x9c085ae1, 0x65831e93,
            0x4ff763ae, 0x46a2a6c1, 0x72b3f1b6, 0x0a8ce26f
        ]
        let oneBelow: [UInt32] = [
            0x00000000, 0x0019d668, 0x9c085ae1, 0x65831e93,
            0x4ff763ae, 0x46a2a6c1, 0x72b3f1b6, 0x0a8ce26e
        ]
        let nonce: UInt32 = 0x7c2bac1d
        let accepted = try engine.runBatch(midstate: midstate, headerTailWords: tail,
                                           targetWords: exactTarget, nonceStart: nonce, nonceCount: 1)
        XCTAssertTrue(accepted.candidateNonces.contains(nonce))
        let rejected = try engine.runBatch(midstate: midstate, headerTailWords: tail,
                                           targetWords: oneBelow, nonceStart: nonce, nonceCount: 1)
        XCTAssertFalse(rejected.candidateNonces.contains(nonce))
    }
}
