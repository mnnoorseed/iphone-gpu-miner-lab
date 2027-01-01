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
    let shareDifficulty: Double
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
        case .unsupportedDifficulty: return "The pool share difficulty is outside the supported numeric range or precision."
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
    private var difficultyValue: Double?
    private var difficultyNumerator: UInt64?
    private var difficultyDenominator: UInt32?
    private var job: Job?
    private var generation: UInt64 = 0

    var hasJob: Bool { job != nil }
    var currentDifficulty: Double? { difficultyValue }
    var currentGeneration: UInt64? { job?.generation }

    func acceptSubscribe(_ result: [Any]) throws {
        guard result.count >= 3,
              result[0] is [Any],
              let extra1 = result[1] as? String,
              let sizeNumber = result[2] as? NSNumber else {
            throw NativeStratumError.invalidMessage("Invalid mining.subscribe result.")
        }
        guard Self.isHex(extra1), (1...16).contains(sizeNumber.intValue) else {
            throw NativeStratumError.invalidMessage("Unsupported pool extranonce parameters.")
        }
        extranonce1 = extra1.lowercased()
        extranonce2Size = sizeNumber.intValue
        difficultyValue = nil
        difficultyNumerator = nil
        difficultyDenominator = nil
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
            guard raw.isFinite, raw > 0,
                  let fraction = Self.difficultyFraction(raw) else {
                throw NativeStratumError.unsupportedDifficulty
            }
            difficultyValue = raw
            difficultyNumerator = fraction.numerator
            difficultyDenominator = fraction.denominator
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
                  Self.isHex(extra1), (1...16).contains(size.intValue) else {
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
        guard let difficultyValue, let difficultyNumerator, let difficultyDenominator else {
            throw NativeStratumError.difficultyRequired
        }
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
        // Stratum's Merkle digest is serialized into the Bitcoin header in little-endian order.
        prefix.append(Self.reverse(merkle))
        prefix.append(Self.reverse(ntime))
        prefix.append(Self.reverse(nbits))
        guard prefix.count == 76 else {
            throw NativeStratumError.invalidMessage("Assembled Bitcoin header prefix is not 76 bytes.")
        }
        let targetWords = Self.shareTargetWords(numerator: difficultyNumerator, denominator: difficultyDenominator)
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
                                 shareDifficulty: difficultyValue)
    }

    // Convert the JSON number's decimal representation to an exact rational.
    // The denominator is capped at UInt32 because the 256-bit target multiply
    // uses 32-bit limbs; ordinary Stratum decimal difficulties fit comfortably.
    private static func difficultyFraction(_ value: Double) -> (numerator: UInt64, denominator: UInt32)? {
        let text = String(value).lowercased()
        let scientific = text.split(separator: "e", maxSplits: 1, omittingEmptySubsequences: false)
        let mantissa = String(scientific[0])
        let exponent = scientific.count > 1 ? Int(scientific[1]) : 0
        guard let exponent else { return nil }
        let parts = mantissa.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count <= 2 else { return nil }
        let fractionDigits = parts.count == 2 ? parts[1].count : 0
        let digits = parts.joined()
        guard !digits.isEmpty, var numerator = UInt64(digits) else { return nil }
        var denominator: UInt64 = 1
        let scale = exponent - fractionDigits
        func powerOfTen(_ count: Int) -> UInt64? {
            guard count >= 0, count <= 19 else { return nil }
            var result: UInt64 = 1
            for _ in 0..<count {
                let (next, overflow) = result.multipliedReportingOverflow(by: 10)
                if overflow { return nil }
                result = next
            }
            return result
        }
        if scale >= 0 {
            guard let multiplier = powerOfTen(scale) else { return nil }
            let (scaled, overflow) = numerator.multipliedReportingOverflow(by: multiplier)
            guard !overflow else { return nil }
            numerator = scaled
        } else {
            guard let divisor = powerOfTen(-scale) else { return nil }
            denominator = divisor
        }
        guard numerator > 0 else { return nil }
        var a = numerator, b = denominator
        while b != 0 { let remainder = a % b; a = b; b = remainder }
        numerator /= a
        denominator /= a
        guard denominator <= UInt64(UInt32.max) else { return nil }
        return (numerator, UInt32(denominator))
    }

    private static func shareTargetWords(numerator: UInt64, denominator: UInt32) -> [UInt32] {
        // Bitcoin difficulty-one target in big-endian 32-bit limbs.
        let difficultyOne: [UInt32] = [0x00000000, 0xffff0000, 0, 0, 0, 0, 0, 0]
        // Compute floor(diff1Target * denominator / numerator) in 288 bits.
        var product = [UInt32](repeating: 0, count: 9)
        var carry: UInt64 = 0
        for index in stride(from: 7, through: 0, by: -1) {
            let value = UInt64(difficultyOne[index]) * UInt64(denominator) + carry
            product[index + 1] = UInt32(truncatingIfNeeded: value)
            carry = value >> 32
        }
        product[0] = UInt32(carry)

        var quotient = [UInt32](repeating: 0, count: 9)
        var remainder: UInt64 = 0
        for index in 0..<9 {
            // Long division in base 2^32. dividingFullWidth safely handles
            // a 96-bit (remainder * 2^32 + limb) dividend.
            let high = remainder >> 32
            let low = (remainder << 32) | UInt64(product[index])
            let division = numerator.dividingFullWidth((high: high, low: low))
            quotient[index] = UInt32(division.quotient)
            remainder = division.remainder
        }

        // Clamp targets above uint256 and prevent a zero target after flooring.
        if quotient[0] != 0 { return [UInt32](repeating: UInt32.max, count: 8) }
        var result = Array(quotient[1...8])
        if result.allSatisfy({ $0 == 0 }) { result[7] = 1 }
        return result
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

