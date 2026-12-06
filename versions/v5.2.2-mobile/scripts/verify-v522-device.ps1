[CmdletBinding()]
param(
    [switch]$CapturePortraitAuction,
    [switch]$CapturePortraitPlay,
    [switch]$BaselineOnly
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$mobile = Split-Path -Parent $PSScriptRoot
$repo = [IO.Path]::GetFullPath((Join-Path $mobile '../..'))
$evidence = Join-Path $repo 'artifacts/v522-qwen'
$apkChecksum = Join-Path $mobile 'release/BridgeLab-v5.2.2-mobile-android.apk.sha256'
if (!$BaselineOnly -and !(Test-Path -LiteralPath $apkChecksum -PathType Leaf)) { throw 'The verified Android APK is not ready.' }

$adb = 'C:\Users\ThinkPad\AppData\Local\Android\Sdk\platform-tools\adb.exe'
$serial = 'emulator-5554'
$avd = (& $adb -s $serial emu avd name | Select-Object -First 1).Trim()
if ($avd -ne 'BridgeLab_API34') { throw "Unexpected Android emulator $avd." }
$airplane = (& $adb -s $serial shell settings get global airplane_mode_on).Trim()
$wifi = (& $adb -s $serial shell settings get global wifi_on).Trim()
$env:PYTHONUTF8 = '1'
$pythonArgs = @('-B', (Join-Path $PSScriptRoot 'verify-v522-emulator.py'), '--serial', $serial,
    '--output', (Join-Path $evidence 'android-emulator'))
if ($CapturePortraitAuction) { $pythonArgs += '--capture-portrait-auction' }
if ($CapturePortraitPlay) { $pythonArgs += '--capture-portrait-play' }
if ($BaselineOnly) { $pythonArgs += '--baseline-only' }
$logName = if ($BaselineOnly) { 'ANDROID-BASELINE.log' } else { 'ANDROID-EMULATOR.log' }
$receiptName = if ($BaselineOnly) { 'BASELINE.json' } else { 'ANDROID-EMULATOR.json' }
$log = Join-Path $evidence $logName
try {
    if ($airplane -ne '1') { & $adb -s $serial shell cmd connectivity airplane-mode enable }
    & $adb -s $serial shell svc wifi disable
    Start-Sleep -Seconds 2
    try { & python @pythonArgs *> $log }
    catch {
        Get-Content -LiteralPath $log -Tail 25
        throw
    }
    Get-Content -LiteralPath (Join-Path $evidence "android-emulator/$receiptName")
} finally {
    if ($airplane -ne '1') { & $adb -s $serial shell cmd connectivity airplane-mode disable }
    if ($wifi -eq '0') { & $adb -s $serial shell svc wifi disable }
    else { & $adb -s $serial shell svc wifi enable }
}
