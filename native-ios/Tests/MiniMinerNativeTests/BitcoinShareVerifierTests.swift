import XCTest
@testable import MiniMinerNative

final class BitcoinShareVerifierTests: XCTestCase {
    private let genesisPrefix = Data(hex:
        "01000000" +
        String(repeating: "00", count: 32) +
        "3ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a" +
        "29ab5f49ffff001d"
    )!

    func testGenesisSHA256dVector() {
        XCTAssertEqual(genesisPrefix.count, 76)
        XCTAssertTrue(BitcoinShareVerifier.verify(
            nonce: 0x7c2bac1d,
            headerPrefix: genesisPrefix,
            expectedDigestHex: "6fe28c0ab6f1b372c1a6a246ae63f74f931e8365e15a089c68d6190000000000"
        ))
    }

    func testGenesisHashMeetsDifficultyOneTarget() {
        let target = Data(hex: "00000000ffff0000000000000000000000000000000000000000000000000000")!
        XCTAssertTrue(BitcoinShareVerifier.meetsTarget(
            nonce: 0x7c2bac1d, headerPrefix: genesisPrefix, targetBigEndian: target
        ))
    }


    func testGenesisFirstBlockMidstate() {
        let expected: [UInt32] = [
            0xbc909a33, 0x6358bff0, 0x90ccac7d, 0x1e59caa8,
            0xc3c8d8e9, 0x4f0103c8, 0x96b18736, 0x4719f91b
        ]
        XCTAssertEqual(SHA256Midstate.compute(genesisPrefix.prefix(64)), expected)
    }


    func testNativeStratumWorkAssemblyAndDifficultyTarget() throws {
        let manager = NativeStratumWorkManager()
        try manager.acceptSubscribe([[], "", 8])
        _ = try manager.acceptNotification(method: "mining.set_difficulty", params: [NSNumber(value: 8192)])
        _ = try manager.acceptNotification(method: "mining.notify", params: [
            "job-1",
            String(repeating: "00", count: 32),
            "00",
            "00",
            [String](),
            "20000000",
            "ffff001d",
            "65000000",
            true
        ])
        let work = try manager.buildWork(extranonce2Counter: 0)
        XCTAssertEqual(work.headerPrefix.count, 76)
        XCTAssertEqual(work.extranonce2, "0000000000000000")
        XCTAssertEqual(work.shareDifficulty, 8192)
        XCTAssertEqual(work.targetWords[0], 0)
        XCTAssertEqual(work.targetWords[1], 0x0007fff8)
        XCTAssertEqual(Array(work.targetWords[2...7]), [UInt32](repeating: 0, count: 6))
        XCTAssertEqual(work.midstate.count, 8)
    }

    func testStratumDifficultySupportsFractionsAndLargeIntegers() throws {
        func target(for difficulty: Double) throws -> [UInt32] {
            let manager = NativeStratumWorkManager()
            try manager.acceptSubscribe([[], "abcd", 8])
            _ = try manager.acceptNotification(method: "mining.set_difficulty",
                                               params: [NSNumber(value: difficulty)])
            _ = try manager.acceptNotification(method: "mining.notify", params: [
                "job", String(repeating: "00", count: 32), "00", "00", [String](),
                "20000000", "ffff001d", "65000000", true
            ])
            return try manager.buildWork(extranonce2Counter: 0).targetWords
        }

        XCTAssertEqual(try target(for: 0.5), [
            0x00000001, 0xfffe0000, 0, 0, 0, 0, 0, 0
        ])
        XCTAssertEqual(try target(for: 1.25), [
            0x00000000, 0xcccc0000, 0, 0, 0, 0, 0, 0
        ])
        XCTAssertEqual(try target(for: 4_294_967_296), [
            0, 0, 0xffff0000, 0, 0, 0, 0, 0
        ])
        XCTAssertEqual(try target(for: 1_000_000_000_000), [
            0, 0, 0x0119787e, 0x99468e32, 0xf6e0e71c, 0xef78ee03, 0x4b5f8a09, 0x44d68076
        ])
    }

    func testNativeMerkleAssemblyMatchesRawDigestBranchChainingVector() throws {
        let manager = NativeStratumWorkManager()
        try manager.acceptSubscribe([[], "cc", 1])
        _ = try manager.acceptNotification(method: "mining.set_difficulty", params: [NSNumber(value: 1)])
        _ = try manager.acceptNotification(method: "mining.notify", params: [
            "merkle-job",
            String(repeating: "00", count: 32),
            "aa",
            "bb",
            [String](repeating: String(repeating: "11", count: 32), count: 1),
            "20000000",
            "1d00ffff",
            "65abcdef",
            true
        ])
        let work = try manager.buildWork(extranonce2Counter: 0)
        XCTAssertEqual(
            Data(work.headerPrefix[36..<68]),
            Data(hex: "2c7c87e1476a03ad874d36e795408cedc91090077c6b489595bdad0114566f5d")!
        )
        XCTAssertEqual(Data(work.headerPrefix[0..<4]), Data(hex: "00000020")!)
        XCTAssertEqual(Data(work.headerPrefix[68..<72]), Data(hex: "efcdab65")!)
        XCTAssertEqual(Data(work.headerPrefix[72..<76]), Data(hex: "ffff001d")!)
    }

    func testInvalidHeaderPrefixIsRejected() {
        XCTAssertNil(BitcoinShareVerifier.digest(nonce: 0, headerPrefix: Data(repeating: 0, count: 75)))
    }
}
