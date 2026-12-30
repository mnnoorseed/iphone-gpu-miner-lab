# Mini Miner Native

Native iOS client for Mini Miner V3. This target is intentionally isolated from V1, V2 and the V3 web client.

## Current milestone

- SwiftUI iOS application scaffold.
- Metal device discovery and a first SHA-256d nonce-scan kernel.\n- Genesis block GPU self-test is run at app launch.
- iOS thermal-state monitoring.
- Thermal workload ceilings: nominal 100%, fair 80%, serious 50%, critical 0% and stop (the mining engine is not yet enabled).
- Manual external-fan indicator (iOS cannot universally detect/control third-party fans).\n- On-device 5-second Metal benchmark, gated by successful Genesis self-test. iOS does not expose a universal fan telemetry/control API.
- XcodeGen project specification.

## Build

Requires macOS, Xcode 15 or newer, and XcodeGen:

```sh
cd native-ios
xcodegen generate
xcodebuild -project MiniMinerNative.xcodeproj -scheme MiniMinerNative -destination 'generic/platform=iOS Simulator' build
```

For a physical-device IPA, select your Apple development team and signing identity in Xcode, then archive for iOS Device. The repository does not contain signing certificates or provisioning profiles.

## Mining safety and platform limits

The application must remain foregrounded for sustained compute. iOS may suspend an app after it leaves the foreground; this project will not claim unrestricted background mining. Thermal protection is based on Apple's public ProcessInfo thermal state, not guessed skin or battery temperatures. A cooling fan can improve heat transfer but does not override iOS thermal protection.

No pool credentials, device credentials, payout secrets, signing keys or certificates belong in source control.
