import SwiftUI

struct DashboardView: View {
    @EnvironmentObject private var miner: MinerController

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 18) {
                    VStack(spacing: 6) {
                        Text("MINI MINER").font(.system(size: 13, weight: .bold, design: .rounded)).tracking(3).foregroundStyle(.cyan)
                        Text("NATIVE").font(.system(size: 34, weight: .black, design: .rounded))
                        Text("Bitcoin SHA-256d · Metal compute").font(.subheadline).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity).padding(.top, 22)

                    metricCard {
                        VStack(spacing: 5) {
                            Text(miner.hashrate > 0 ? String(format: "%.2f MH/s", miner.hashrate / 1_000_000) : "—")
                                .font(.system(size: 42, weight: .bold, design: .rounded).monospacedDigit())
                            Text("HASHRATE").font(.caption.weight(.semibold)).tracking(2).foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity).padding(.vertical, 12)
                    }

                    HStack(spacing: 12) {
                        metricTile("GPU", value: miner.gpuName, symbol: "cpu")
                        metricTile("ENGINE", value: miner.engineStatus, symbol: "memorychip")
                    }
                    HStack(spacing: 12) {
                        metricTile("SHA-256d TEST", value: miner.selfTestStatus, symbol: "checkmark.shield")
                        metricTile("THERMAL", value: miner.thermalLabel, symbol: "thermometer.medium", tint: miner.thermalColor)
                    }

                    metricCard {
                        VStack(alignment: .leading, spacing: 10) {
                            Label("V3 pool connection", systemImage: "network").font(.headline)
                            TextField("V3 Worker HTTPS URL", text: $miner.apiBase)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                                .keyboardType(.URL).textFieldStyle(.roundedBorder)
                            TextField("Device ID", text: $miner.deviceID)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                                .textFieldStyle(.roundedBorder)
                            SecureField("Device credential", text: $miner.deviceCredential)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                                .textFieldStyle(.roundedBorder)
                            HStack {
                                Text("Relay").foregroundStyle(.secondary)
                                Spacer()
                                Text(miner.poolStatus).fontWeight(.semibold)
                            }
                            HStack {
                                Text("Share difficulty").foregroundStyle(.secondary)
                                Spacer()
                                Text(miner.poolDifficulty).monospacedDigit()
                            }
                            Text(miner.currentJobStatus).font(.caption).foregroundStyle(.secondary)
                            HStack {
                                Text("Accepted shares").foregroundStyle(.secondary)
                                Spacer()
                                Text(String(miner.acceptedShares)).monospacedDigit()
                            }
                            HStack {
                                Text("Rejected shares").foregroundStyle(.secondary)
                                Spacer()
                                Text(String(miner.rejectedShares)).monospacedDigit()
                            }
                            HStack {
                                Text("Unknown shares").foregroundStyle(.secondary)
                                Spacer()
                                Text(String(miner.unknownShares)).monospacedDigit()
                            }
                            if !miner.diagnosticEvents.isEmpty {
                                Divider().overlay(.white.opacity(0.12))
                                Label("Recent pool diagnostics", systemImage: "text.alignleft")
                                    .font(.subheadline.weight(.semibold))
                                ForEach(Array(miner.diagnosticEvents.prefix(12).enumerated()), id: \.offset) { _, event in
                                    Text(event)
                                        .font(.system(.caption2, design: .monospaced))
                                        .foregroundStyle(.secondary)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .textSelection(.enabled)
                                }
                            }
                            Button(action: miner.connectPool) {
                                Label("Connect and authorize", systemImage: "bolt.horizontal.circle")
                                    .frame(maxWidth: .infinity).padding(.vertical, 8)
                            }
                            .buttonStyle(.borderedProminent).tint(.cyan)
                            Button(action: miner.disconnectPool) {
                                Label("Disconnect pool", systemImage: "xmark.circle")
                                    .frame(maxWidth: .infinity).padding(.vertical, 6)
                            }
                            .buttonStyle(.bordered).tint(.secondary)
                            .disabled(miner.poolStatus == "Not connected" || miner.poolStatus == "Disconnected")
                            Button(action: miner.start) {
                                Label(miner.isMining ? "Mining active" : "Start Bitcoin mining", systemImage: "play.fill")
                                    .frame(maxWidth: .infinity).padding(.vertical, 8)
                            }
                            .buttonStyle(.borderedProminent).tint(.green)
                            .disabled(!miner.canStartMining)
                            Button(action: miner.stop) {
                                Label("Stop mining", systemImage: "stop.fill")
                                    .frame(maxWidth: .infinity).padding(.vertical, 8)
                            }
                            .buttonStyle(.bordered).tint(.red).disabled(!miner.isMining)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }

                    metricCard {
                        Toggle(isOn: Binding(
                            get: { miner.coolingAssistEnabled },
                            set: { miner.setCoolingAssist($0) }
                        )) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("External cooling assist").font(.headline)
                                Text("Manual indicator only; iOS cannot detect or control a universal external fan.")
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                        }.tint(.cyan)
                    }

                    metricCard {
                        VStack(alignment: .leading, spacing: 8) {
                            Label("Device protection", systemImage: "shield.lefthalf.filled").font(.headline)
                            Text(miner.warning).font(.footnote).foregroundStyle(.secondary)
                            Text("Workload ceilings: nominal 100%, fair 80%, serious 50%; critical thermal state stops mining.")
                                .font(.footnote).foregroundStyle(.secondary)
                            Text("iOS reports a thermal state, not the iPhone's internal temperature in °C. External fan status is a manual indicator; fan control is not available without a supported accessory protocol.")
                                .font(.footnote).foregroundStyle(.secondary)
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }

                    metricCard {
                        VStack(alignment: .leading, spacing: 8) {
                            Label("Native GPU benchmark", systemImage: "speedometer").font(.headline)
                            Text(miner.benchmarkStatus).font(.footnote).foregroundStyle(.secondary)
                            Button(action: miner.runBenchmark) {
                                Label(miner.isBenchmarking ? "Benchmark running..." : "Run 5-second benchmark", systemImage: "play.fill")
                                    .frame(maxWidth: .infinity).padding(.vertical, 8)
                            }
                            .buttonStyle(.borderedProminent).tint(.cyan)
                            .disabled(miner.selfTestStatus != "Genesis vector passed" || miner.isBenchmarking || miner.isMining)
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }

                    Text("Foreground-only native mining · V3 authenticated relay")
                        .font(.caption2).foregroundStyle(.tertiary).padding(.bottom, 18)
                }
                .padding(.horizontal, 18)
            }
            .background(Color(red: 0.035, green: 0.055, blue: 0.085))
            .toolbar(.hidden, for: .navigationBar)
        }
    }

    private func metricCard<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        content().padding(16).background(.white.opacity(0.055), in: RoundedRectangle(cornerRadius: 18))
            .overlay(RoundedRectangle(cornerRadius: 18).stroke(.white.opacity(0.08), lineWidth: 1))
    }

    private func metricTile(_ title: String, value: String, symbol: String, tint: Color = .cyan) -> some View {
        metricCard {
            VStack(alignment: .leading, spacing: 9) {
                Label(title, systemImage: symbol).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                Text(value).font(.system(size: 15, weight: .semibold)).lineLimit(2).minimumScaleFactor(0.75)
                    .foregroundStyle(tint)
            }.frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
        }
    }
}
