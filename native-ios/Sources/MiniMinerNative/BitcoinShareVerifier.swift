import CryptoKit
import Foundation

enum BitcoinShareVerifier {
    static func digest(nonce: UInt32, headerPrefix: Data) -> Data? {
        guard headerPrefix.count == 76 else { return nil }
        var header = headerPrefix
        var littleEndianNonce = nonce.littleEndian
        withUnsafeBytes(of: &littleEndianNonce) { header.append(contentsOf: $0) }
        let first = SHA256.hash(data: header)
        let second = SHA256.hash(data: Data(first))
        return Data(second)
    }

    static func verify(nonce: UInt32, headerPrefix: Data, expectedDigestHex: String) -> Bool {
        guard let actual = digest(nonce: nonce, headerPrefix: headerPrefix) else { return false }
        return actual.map { String(format: "%02x", $0) }.joined() == expectedDigestHex.lowercased()
    }

    static func meetsTarget(nonce: UInt32, headerPrefix: Data, targetBigEndian: Data) -> Bool {
        guard targetBigEndian.count == 32,
              let digest = digest(nonce: nonce, headerPrefix: headerPrefix) else { return false }
        let numericHash = Data(digest.reversed())
        return numericHash.lexicographicallyPrecedes(targetBigEndian) || numericHash == targetBigEndian
    }
}

extension Data {
    init?(hex: String) {
        guard hex.count.isMultiple(of: 2) else { return nil }
        var data = Data(capacity: hex.count / 2)
        var index = hex.startIndex
        while index < hex.endIndex {
            let next = hex.index(index, offsetBy: 2)
            guard let byte = UInt8(hex[index..<next], radix: 16) else { return nil }
            data.append(byte)
            index = next
        }
        self = data
    }
}
