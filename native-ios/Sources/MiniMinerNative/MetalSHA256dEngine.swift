import Foundation
import Metal

enum MetalMinerError: Error, LocalizedError {
    case noDevice, missingKernel, bufferAllocation, commandBuffer
    case commandExecution(String)
    var errorDescription: String? {
        switch self {
        case .noDevice: return "Metal is unavailable on this iPhone."
        case .missingKernel: return "SHA-256d Metal kernel was not compiled into the app."
        case .bufferAllocation: return "Metal could not allocate the requested work buffers."
        case .commandBuffer: return "Metal could not create a command buffer."
        case .commandExecution(let detail): return "Metal command failed: \(detail)"
        }
    }
}
struct MetalBatchResult {
    let hashesProcessed: Int
    let candidateNonces: [UInt32]
    let elapsedSeconds: Double
    var hashesPerSecond: Double { elapsedSeconds > 0 ? Double(hashesProcessed) / elapsedSeconds : 0 }
}
final class MetalSHA256dEngine {
    private let device: MTLDevice
    private let queue: MTLCommandQueue
    private let pipeline: MTLComputePipelineState
    init(device: MTLDevice? = MTLCreateSystemDefaultDevice()) throws {
        guard let device else { throw MetalMinerError.noDevice }
        self.device = device
        guard let queue = device.makeCommandQueue(),
              let library = device.makeDefaultLibrary(),
              let function = library.makeFunction(name: "sha256d_nonce_scan") else { throw MetalMinerError.missingKernel }
        self.queue = queue
        self.pipeline = try device.makeComputePipelineState(function: function)
    }
    private func makeBuffer<T>(from values: [T]) -> MTLBuffer? {
        values.withUnsafeBytes { raw in
            guard let address = raw.baseAddress else { return nil }
            return device.makeBuffer(bytes: address, length: raw.count, options: .storageModeShared)
        }
    }
    func runBatch(midstate: [UInt32], headerTailWords: [UInt32], targetWords: [UInt32],
                  nonceStart: UInt32, nonceCount: Int) throws -> MetalBatchResult {
        guard midstate.count == 8, headerTailWords.count == 3, targetWords.count == 8,
              nonceCount > 0, nonceCount <= Int(UInt32.max) else { throw MetalMinerError.bufferAllocation }
        let start = DispatchTime.now().uptimeNanoseconds
        guard let midBuffer = makeBuffer(from: midstate),
              let tailBuffer = makeBuffer(from: headerTailWords),
              let targetBuffer = makeBuffer(from: targetWords),
              let countBuffer = device.makeBuffer(length: MemoryLayout<UInt32>.stride, options: .storageModeShared),
              let candidatesBuffer = device.makeBuffer(length: MemoryLayout<UInt32>.stride * 255, options: .storageModeShared),
              let command = queue.makeCommandBuffer(),
              let encoder = command.makeComputeCommandEncoder() else { throw MetalMinerError.bufferAllocation }
        countBuffer.contents().storeBytes(of: UInt32(0), as: UInt32.self)
        var base = nonceStart
        var count = UInt32(nonceCount)
        encoder.setComputePipelineState(pipeline)
        encoder.setBuffer(midBuffer, offset: 0, index: 0)
        encoder.setBuffer(tailBuffer, offset: 0, index: 1)
        encoder.setBuffer(targetBuffer, offset: 0, index: 2)
        encoder.setBuffer(countBuffer, offset: 0, index: 3)
        encoder.setBuffer(candidatesBuffer, offset: 0, index: 4)
        encoder.setBytes(&base, length: MemoryLayout<UInt32>.stride, index: 5)
        encoder.setBytes(&count, length: MemoryLayout<UInt32>.stride, index: 6)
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
        let found = min(Int(countBuffer.contents().load(as: UInt32.self)), 255)
        let values = candidatesBuffer.contents().bindMemory(to: UInt32.self, capacity: 255)
        let candidates = (0..<found).map { values[$0] }
        return MetalBatchResult(hashesProcessed: nonceCount, candidateNonces: candidates, elapsedSeconds: elapsed)
    }
}
