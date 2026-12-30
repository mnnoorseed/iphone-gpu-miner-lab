import CryptoKit
import Foundation

struct NativeStratumWork: Sendable {
    let jobID: String
    let generation: UInt64
    let extranonce2: String
    let ntime: String
    let headerPrefix: Data
    let midstate: [UInt32]
    let shareTarget: Data
    let targetWords: [UInt32]
    let shareDifficulty: UInt64
}

enum NativeStratumError: Error, LocalizedError {
    case invalidMessage(String)
    case subscriptionRequired
    case difficultyRequired
    case unsupportedDifficulty
    case extranonceExhausted
    var errorDescription: String? {
        switch self {
        case .invalidMessage(let message): return message
        case .subscriptionRequired: return "Pool subscription is incomplete."
        case .difficultyRequired: return "The pool has not assigned a share difficulty."
        case .unsupportedDifficulty: return "This native build currently requires a positive integer pool share difficulty."
        case .extranonceExhausted: return "The Stratum extranonce2 range is exhausted."
        }
    }
}

final class NativeStratumWorkManager {
    private struct Job {
        let id: String
        let prevhash: String
        let coinbase1: String
        let coinbase2: String
        let branches: [String]
        let version: String
        let nbits: String
        let ntime: String
        let cleanJobs: Bool
        let generation: UInt64
    }

    private var extranonce1: String?
    private var extranonce2Size: Int?
    private var difficulty: UInt64?
    private var job: Job?
    private var generation: UInt64 = 0

    var hasJob: Bool { job != nil }
    var currentDifficulty: UInt64? { difficulty }
    var currentGeneration: UInt64? { job?.generation }

    func acceptSubscribe(_ result: [Any]) throws {
        guard result.count >= 3,
              result[0] is [Any],
              let extra1 = result[1] as? String,
              let sizeNumber = result[2] as? NSNumber else {
            throw NativeStratumError.invalidMessage("Invalid mining.subscribe result.")
        }
        guard Self.isHex(extra1), (1...8).contains(sizeNumber.intValue) else {
            throw NativeStratumError.invalidMessage("Unsupported pool extranonce parameters.")
        }
        extranonce1 = extra1.lowercased()
        extranonce2Size = sizeNumber.intValue
        difficulty = nil
        generation &+= 1
        job = nil
    }

    @discardableResult
    func acceptNotification(method: String, params: [Any]) throws -> Bool {
        switch method {
        case "mining.set_difficulty":
            guard let value = params.first as? NSNumber else {
                throw NativeStratumError.invalidMessage("Invalid mining.set_difficulty notification.")
            }
            let raw = value.doubleValue
            guard raw.isFinite, raw >= 1, raw <= Double(UInt32.max), raw.rounded() == raw else {
                throw NativeStratumError.unsupportedDifficulty
            }
            difficulty = UInt64(raw)
            if let current = job {
                generation &+= 1
                job = Job(id: current.id, prevhash: current.prevhash,
                          coinbase1: current.coinbase1, coinbase2: current.coinbase2,
                          branches: current.branches, version: current.version,
                          nbits: current.nbits, ntime: current.ntime,
                          cleanJobs: current.cleanJobs, generation: generation)
            }
            return false
        case "mining.set_extranonce":
            guard params.count == 2,
                  let extra1 = params[0] as? String,
                  let size = params[1] as? NSNumber,
                  Self.isHex(extra1), (1...8).contains(size.intValue) else {
                throw NativeStratumError.invalidMessage("Invalid mining.set_extranonce notification.")
            }
            extranonce1 = extra1.lowercased()
            extranonce2Size = size.intValue
            generation &+= 1
            job = nil
            return true
        case "mining.notify":
            guard params.count >= 9,
                  let id = params[0] as? String, !id.isEmpty,
                  let prevhash = params[1] as? String,
                  let coinbase1 = params[2] as? String,
                  let coinbase2 = params[3] as? String,
                  let branches = params[4] as? [String],
                  let version = params[5] as? String,
                  let nbits = params[6] as? String,
                  let ntime = params[7] as? String,
                  let clean = params[8] as? Bool else {
                throw NativeStratumError.invalidMessage("Invalid mining.notify notification.")
            }
            guard Self.isHex(prevhash, bytes: 32),
                  Self.isHex(coinbase1), Self.isHex(coinbase2),
                  branches.count <= 64, branches.allSatisfy({ Self.isHex($0, bytes: 32) }),
                  Self.isHex(version, bytes: 4), Self.isHex(nbits, bytes: 4),
                  Self.isHex(ntime, bytes: 4) else {
                throw NativeStratumError.invalidMessage("Malformed Stratum job fields.")
            }
            generation &+= 1
            job = Job(id: id, prevhash: prevhash.lowercased(),
                      coinbase1: coinbase1.lowercased(), coinbase2: coinbase2.lowercased(),
                      branches: branches.map { $0.lowercased() }, version: version.lowercased(),
                      nbits: nbits.lowercased(), ntime: ntime.lowercased(),
                      cleanJobs: clean, generation: generation)
            return true
        default:
            return false
        }
    }

    func buildWork(extranonce2Counter: UInt64) throws -> NativeStratumWork {
        guard let job, let extranonce1, let extranonce2Size else {
            throw NativeStratumError.subscriptionRequired
        }
        guard let difficulty else { throw NativeStratumError.difficultyRequired }
        if extranonce2Size < 8 {
            let limit = UInt64(1) << UInt64(extranonce2Size * 8)
            guard extranonce2Counter < limit else { throw NativeStratumError.extranonceExhausted }
        }
        let extranonce2 = String(format: "%0*llx", extranonce2Size * 2, extranonce2Counter)
        guard let coinbase1 = Data(hex: job.coinbase1),
              let extra1 = Data(hex: extranonce1),
              let extra2 = Data(hex: extranonce2),
              let coinbase2 = Data(hex: job.coinbase2),
              let prevhash = Data(hex: job.prevhash),
              let version = Data(hex: job.version),
              let ntime = Data(hex: job.ntime),
              let nbits = Data(hex: job.nbits) else {
            throw NativeStratumError.invalidMessage("Could not decode Stratum job hex.")
        }

        var coinbase = coinbase1
        coinbase.append(extra1)
        coinbase.append(extra2)
        coinbase.append(coinbase2)
        var merkle = Self.doubleSHA256(coinbase)
        for branchHex in job.branches {
            guard let branch = Data(hex: branchHex) else {
                throw NativeStratumError.invalidMessage("Invalid Merkle branch.")
            }
            var branchInput = merkle
            branchInput.append(branch)
            merkle = Self.doubleSHA256(branchInput)
        }

        let headerPrevhash = Self.wordSwap(prevhash)
        var prefix = Self.reverse(version)
        prefix.append(headerPrevhash)
        prefix.append(merkle)
        prefix.append(Self.reverse(ntime))
        prefix.append(Self.reverse(nbits))
        guard prefix.count == 76 else {
            throw NativeStratumError.invalidMessage("Assembled Bitcoin header prefix is not 76 bytes.")
        }
        let targetWords = Self.shareTargetWords(difficulty: difficulty)
        var targetData = Data()
        for word in targetWords {
            var bigEndian = word.bigEndian
            withUnsafeBytes(of: &bigEndian) { targetData.append(contentsOf: $0) }
        }
        return NativeStratumWork(jobID: job.id, generation: job.generation,
                                 extranonce2: extranonce2, ntime: job.ntime,
                                 headerPrefix: prefix,
                                 midstate: SHA256Midstate.compute(prefix.prefix(64)),
                                 shareTarget: targetData, targetWords: targetWords,
                                 shareDifficulty: difficulty)
    }

    private static func shareTargetWords(difficulty: UInt64) -> [UInt32] {
        var words: [UInt32] = [0x00000000, 0xffff0000, 0, 0, 0, 0, 0, 0]
        var remainder: UInt64 = 0
        for index in words.indices {
            let dividend = (remainder << 32) | UInt64(words[index])
            words[index] = UInt32(dividend / difficulty)
            remainder = dividend % difficulty
        }
        return words
    }

    private static func doubleSHA256(_ data: Data) -> Data {
        let first = SHA256.hash(data: data)
        return Data(SHA256.hash(data: Data(first)))
    }

    private static func reverse(_ data: Data) -> Data { Data(data.reversed()) }

    private static func wordSwap(_ data: Data) -> Data {
        var output = Data()
        for offset in stride(from: 0, to: data.count, by: 4) {
            output.append(contentsOf: data[offset..<(offset + 4)].reversed())
        }
        return output
    }

    private static func isHex(_ value: String, bytes: Int? = nil) -> Bool {
        guard value.count.isMultiple(of: 2),
              bytes == nil || value.count == bytes! * 2 else { return false }
        return value.unicodeScalars.allSatisfy {
            (48...57).contains(Int($0.value)) || (65...70).contains(Int($0.value)) || (97...102).contains(Int($0.value))
        }
    }
}

