# BridgeLab Android v5.2.2

Build 100 packages the v5.2.2 Web frontend. The Android application ID is `cn.bridgelab.v03mobile` and the local WebView origin is `http://127.0.0.1:51893`. The APK uses the same signing certificate as v5.2.1 build 99 for an in-place upgrade.

Run `scripts/build-v522.ps1` from PowerShell 7 after the desktop build publishes `artifacts/v522-qwen/WEB-READY.json`. The script checks the Flutter wrapper, compares the packaged Web assets with the recorded desktop hashes, verifies the Android version and signing certificate, and writes the APK and SHA-256 checksum to `release/`. Build 99 and its checksum are in `versions/v5.2.1-mobile/release/model-compatibility/`.

Run `scripts/verify-v522-device.ps1` on the dedicated `BridgeLab_API34` emulator to verify the offline upgrade. Package and emulator verification records are in `artifacts/v522-qwen/`.
