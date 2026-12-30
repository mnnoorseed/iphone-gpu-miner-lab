import Foundation
import Metal

enum MetalMinerError: Error, LocalizedError {
    case noDevice
    case missingKernel
    case bufferAllocation
    case commandBuffer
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
              let function = library.makeFunction(name: "sha256d_nonce_scan") else {
            throw MetalMinerError.missingKernel
        }
        self.queue = queue
        self.pipeline = try device.makeComputePipelineState(function: function)
    }

    func runBatch(
        midstate: [UInt32],
        headerTailWords: [UInt32],
        targetWords: [UInt32],
        nonceStart: UInt32,
        nonceCount: Int
    ) throws -> MetalBatchResult {
        guard midstate.count == 8, headerTailWords.count == 3, targetWords.count == 8,
              nonceCount > 0, nonceCount <= Int(UInt32.max) else {
            throw MetalMinerError.bufferAllocation
        }

        let start = DispatchTime.now().uptimeNanoseconds
        var mid = midstate
        var tail = headerTailWords
        var target = targetWords
        var output = [UInt32](repeating: 0, count: 256)
        var base = nonceStart
        var count = UInt32(nonceCount)

        guard let midBuffer = device.makeBuffer(bytes: &mid, length: MemoryLayout<UInt32>.stride * mid.count),
              let tailBuffer = device.makeBuffer(bytes: &tail, length: MemoryLayout<UInt32>.stride * tail.count),
              let targetBuffer = device.makeBuffer(bytes: &target, length: MemoryLayout<UInt32>.stride * target.count),
              let outputBuffer = device.makeBuffer(bytes: &output, length: MemoryLayout<UInt32>.stride * output.count),
              let command = queue.makeCommandBuffer(),
              let encoder = command.makeComputeCommandEncoder() else {
            throw MetalMinerError.bufferAllocation
        }

        encoder.setComputePipelineState(pipeline)
        encoder.setBuffer(midBuffer, offset: 0, index: 0)
        encoder.setBuffer(tailBuffer, offset: 0, index: 1)
        encoder.setBuffer(targetBuffer, offset: 0, index: 2)
        encoder.setBuffer(outputBuffer, offset: 0, index: 3)
        encoder.setBytes(&base, length: MemoryLayout<UInt32>.stride, index: 4)
        encoder.setBytes(&count, length: MemoryLayout<UInt32>.stride, index: 5)

        let width = max(1, min(pipeline.threadExecutionWidth * 4, pipeline.maxTotalThreadsPerThreadgroup))
        encoder.dispatchThreads(
            MTLSize(width: nonceCount, height: 1, depth: 1),
            threadsPerThreadgroup: MTLSize(width: width, height: 1, depth: 1)
        )
        encoder.endEncoding()
        command.commit()
        command.waitUntilCompleted()

        if command.status == .error {
            throw MetalMinerError.commandExecution(command.error?.localizedDescription ?? "Unknown GPU error")
        }

        let finished = DispatchTime.now().uptimeNanoseconds
        let elapsed = Double(finished - start) / 1_000_000_000
        let values = outputBuffer.contents().bindMemory(to: UInt32.self, capacity: output.count)
        let found = min(Int(values[0]), 255)
        let candidates = (0..<found).map { values[$0 + 1] }
        return MetalBatchResult(hashesProcessed: nonceCount, candidateNonces: candidates, elapsedSeconds: elapsed)
    }
}
