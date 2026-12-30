import Foundation
import Metal

enum MetalMinerError: Error, LocalizedError {
    case noDevice, missingKernel, bufferAllocation, commandBuffer
    case invalidWorkParameters
    case commandExecution(String)
    var errorDescription: String? {
        switch self {
        case .noDevice: return "Metal is unavailable on this iPhone."
        case .missingKernel: return "SHA-256d Metal kernel was not compiled into the app."
        case .bufferAllocation: return "Metal could not allocate the requested work buffers."
        case .commandBuffer: return "Metal could not create a command buffer."
        case .invalidWorkParameters: return "Invalid SHA-256d work parameters."
        case .commandExecution(let detail): return "Metal command failed: \(detail)"
        }
    }
}
struct MetalBatchResult: Sendable {
    let hashesProcessed: Int
    let candidateNonces: [UInt32]
    let elapsedSeconds: Double
    var hashesPerSecond: Double { elapsedSeconds > 0 ? Double(hashesProcessed) / elapsedSeconds : 0 }
}
final class MetalSHA256dEngine: @unchecked Sendable {
    private let device: MTLDevice
    private let queue: MTLCommandQueue
    private let pipeline: MTLComputePipelineState
    private let midstateBuffer: MTLBuffer
    private let headerBuffer: MTLBuffer
    private let targetBuffer: MTLBuffer
    private let candidateCountBuffer: MTLBuffer
    private let candidateNoncesBuffer: MTLBuffer
    private let candidateCapacity = 255

    init(device: MTLDevice? = MTLCreateSystemDefaultDevice()) throws {
        guard let device else { throw MetalMinerError.noDevice }
        self.device = device
        guard let queue = device.makeCommandQueue(),
              let library = device.makeDefaultLibrary(),
              let function = library.makeFunction(name: "sha256d_nonce_scan") else {
            throw MetalMinerError.missingKernel
        }
        self.queue = queue
        self.pipeline = try device.makeComputePipelineState(function: function)
        guard let mid = device.makeBuffer(length: 8 * 4, options: .storageModeShared),
              let header = device.makeBuffer(length: 3 * 4, options: .storageModeShared),
              let target = device.makeBuffer(length: 8 * 4, options: .storageModeShared),
              let count = device.makeBuffer(length: 4, options: .storageModeShared),
              let candidates = device.makeBuffer(length: candidateCapacity * 4, options: .storageModeShared) else {
            throw MetalMinerError.bufferAllocation
        }
        self.midstateBuffer = mid
        self.headerBuffer = header
        self.targetBuffer = target
        self.candidateCountBuffer = count
        self.candidateNoncesBuffer = candidates
    }

    private func copyWords(_ words: [UInt32], to buffer: MTLBuffer) {
        words.withUnsafeBytes { raw in
            if let base = raw.baseAddress { buffer.contents().copyMemory(from: base, byteCount: raw.count) }
        }
    }

    func runBatch(midstate: [UInt32], headerTailWords: [UInt32], targetWords: [UInt32],
                  nonceStart: UInt32, nonceCount: Int) throws -> MetalBatchResult {
        guard midstate.count == 8, headerTailWords.count == 3, targetWords.count == 8,
              nonceCount > 0, nonceCount <= Int(UInt32.max),
              UInt64(nonceStart) + UInt64(nonceCount) <= UInt64(UInt32.max) + 1 else {
            throw MetalMinerError.invalidWorkParameters
        }
        let start = DispatchTime.now().uptimeNanoseconds
        copyWords(midstate, to: midstateBuffer)
        copyWords(headerTailWords, to: headerBuffer)
        copyWords(targetWords, to: targetBuffer)
        candidateCountBuffer.contents().storeBytes(of: UInt32(0), as: UInt32.self)

        guard let command = queue.makeCommandBuffer(),
              let encoder = command.makeComputeCommandEncoder() else {
            throw MetalMinerError.commandBuffer
        }
        var base = nonceStart
        var count = UInt32(nonceCount)
        encoder.setComputePipelineState(pipeline)
        encoder.setBuffer(midstateBuffer, offset: 0, index: 0)
        encoder.setBuffer(headerBuffer, offset: 0, index: 1)
        encoder.setBuffer(targetBuffer, offset: 0, index: 2)
        encoder.setBuffer(candidateCountBuffer, offset: 0, index: 3)
        encoder.setBuffer(candidateNoncesBuffer, offset: 0, index: 4)
        encoder.setBytes(&base, length: 4, index: 5)
        encoder.setBytes(&count, length: 4, index: 6)
        let width = max(1, min(pipeline.threadExecutionWidth * 4, pipeline.maxTotalThreadsPerThreadgroup))
        encoder.dispatchThreads(MTLSize(width: nonceCount, height: 1, depth: 1),
                                threadsPerThreadgroup: MTLSize(width: width, height: 1, depth: 1))
        encoder.endEncoding()
        command.commit()
        command.waitUntilCompleted()
        if command.status == .error {
            throw MetalMinerError.commandExecution(command.error?.localizedDescription ?? "Unknown GPU error")
        }
        let elapsed = Double(DispatchTime.now().uptimeNanoseconds - start) / 1_000_000_000
        let found = min(Int(candidateCountBuffer.contents().load(as: UInt32.self)), candidateCapacity)
        let values = candidateNoncesBuffer.contents().bindMemory(to: UInt32.self, capacity: candidateCapacity)
        let candidates = (0..<found).map { values[$0] }
        return MetalBatchResult(hashesProcessed: nonceCount, candidateNonces: candidates, elapsedSeconds: elapsed)
    }
}
