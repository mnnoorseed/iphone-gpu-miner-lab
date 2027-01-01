# Mini Miner Native

Native iOS Bitcoin SHA-256d miner for Mini Miner V3. The app is isolated in `native-ios/`; it does not modify V1, V2, or the V3 web miner.

## Implemented

- SwiftUI dashboard with live hashrate, GPU, thermal state, pool job, share difficulty, accepted/rejected/unknown shares.
- Native Metal SHA-256d nonce-scan kernel with bounded, adaptive nonce batches.
- Genesis block GPU self-test with exact-target and one-below-target boundary checks.
- CPU SHA-256d verification of every GPU candidate before pool submission.
- Authenticated V3 Worker WebSocket relay connection; device credentials stored in the iOS Keychain. Before opening the socket, the app authenticates to the Worker and verifies that the server confirms PPLNS over TLS on the approved endpoint; Solo or unverified configurations are blocked.
- Stratum V1 subscribe, authorize, difficulty, extranonce, job assembly and share submission for the configured Public Pool relay.
- Foreground-only mining. The app stops mining when it leaves the active scene.
- Thermal governor: nominal 100% workload, fair 80%, serious 50%, critical stops mining.
- Optional manual external-fan indicator. iOS does not provide a universal API to read or control third-party fans.
- Five-second on-device Metal benchmark, available only after the Genesis self-test passes.
- Heartbeat and disconnect detection for the pool WebSocket.
- CI builds an unsigned IPA artifact after simulator build and unit tests.

## Build

Requires macOS, Xcode 15 or newer, and XcodeGen:

```sh
cd native-ios
xcodegen generate
xcodebuild -project MiniMinerNative.xcodeproj -scheme MiniMinerNative -destination 'generic/platform=iOS Simulator' build
```

The GitHub Actions workflow also archives an unsigned iOS app and packages it as an IPA artifact. Use your own Apple signing software, certificate and provisioning profile before installing it on an iPhone. No signing credentials are stored in this repository.

## First installation and device validation

1. Install the signed IPA on the iPhone.
2. Open the app and run the built-in Genesis self-test.
3. Enter the V3 device ID and credential provisioned by the Owner Console.
4. Connect and authorize; wait for a Stratum job and assigned share difficulty.
5. Run the short Metal benchmark with the phone cool and unplugged.
6. Start mining only while the app is foregrounded. Verify accepted-share accounting and run a sustained thermal test before treating the measured hashrate as stable.

The first device run is a required validation step: simulator CI cannot validate A-series GPU performance, real iPhone thermal behaviour, or a live pool share acceptance.

## Safety and platform limits

The app does not claim unrestricted background mining. iOS may suspend applications outside the foreground, so mining stops when the app becomes inactive. Thermal protection uses Apple's public `ProcessInfo.thermalState`; it does not estimate battery or skin temperature. An external cooling fan may improve heat transfer, but cannot override iOS thermal protection.

No pool credentials, device credentials, payout secrets, signing keys or certificates belong in source control.


## Device installation and signing

The CI artifact is an **unsigned** IPA. It proves that the iOS device archive and Metal library package successfully, but iOS will not install it until it is signed with an Apple development or ad-hoc distribution identity and a provisioning profile that includes the target iPhone's UDID.

Do not put Apple certificates, passwords, provisioning profiles, or device credentials in the repository. The signed-build workflow uses GitHub Actions secrets:
- `IOS_CERTIFICATE_BASE64`: base64-encoded `.p12` signing certificate.
- `IOS_CERTIFICATE_PASSWORD`: password for the `.p12`.
- `IOS_PROVISIONING_PROFILE_BASE64`: base64-encoded development or ad-hoc `.mobileprovision`.
- `IOS_TEAM_ID`: Apple Developer Team ID.
- `IOS_DEVICE_UDID`: optional fallback for the registered iPhone UDID; it can instead be supplied when manually dispatching the signing workflow.

The profile must cover `com.miniminer.native` and include the iPhone's registered UDID. Choose a development profile for personal Xcode-device installation or an ad-hoc profile for registered-device distribution. A physical iPhone test remains mandatory: simulator CI cannot validate Metal GPU execution, pool authorization, accepted shares, sustained hashrate, or thermal behavior.


To trigger automatic signed packaging after adding the secrets, push any native app or signing-workflow update to `native/ios-standalone`. The signing workflow safely skips signing when the required materials are absent. The `development` profile is the default; an `ad-hoc` export can be selected from a manual workflow dispatch when the workflow is available on the default branch.
