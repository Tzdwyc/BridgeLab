[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$mobile = Split-Path -Parent $PSScriptRoot
$repo = [IO.Path]::GetFullPath((Join-Path $mobile '../..'))
$evidence = Join-Path $repo 'artifacts/v522-qwen'
$ready = Join-Path $evidence 'WEB-READY.json'
$release = Join-Path $mobile 'release'
$archiveName = 'BridgeLab-v5.2.2-mobile-android.apk'
$archive = Join-Path $release $archiveName
$androidToolchain = 'C:\Users\ThinkPad\AppData\Local\Android\Sdk'
$flutter = 'E:\flutter_windows_3.41.9-stable\flutter'
$env:JAVA_HOME = 'E:\AndroidStudio\jbr'
$env:ANDROID_HOME = $androidToolchain
$env:ANDROID_SDK_ROOT = $androidToolchain
$env:PUB_CACHE = 'C:\Users\ThinkPad\AppData\Local\Pub\Cache'
$env:GRADLE_USER_HOME = 'C:\Users\ThinkPad\.gradle'
$env:FLUTTER_SUPPRESS_ANALYTICS = 'true'
$env:CI = 'true'
$env:PUB_HOSTED_URL = 'https://pub.flutter-io.cn'
$env:FLUTTER_STORAGE_BASE_URL = 'https://storage.flutter-io.cn'
$env:PATH = "$flutter\bin;$env:JAVA_HOME\bin;$env:PATH"

if (!(Test-Path -LiteralPath $ready -PathType Leaf)) { throw 'Desktop WEB-READY.json is required before Android packaging.' }
if ((Test-Path -LiteralPath $archive) -or (Test-Path -LiteralPath (Join-Path $evidence 'ANDROID-PACKAGE.json'))) {
    throw 'An Android release or verification record already exists.'
}
$gradle = Get-ChildItem -LiteralPath (Join-Path $env:GRADLE_USER_HOME 'wrapper/dists/gradle-8.14-all') -Filter gradle.bat -Recurse -File | Select-Object -First 1
if (!$gradle) { throw 'The cached Gradle distribution is missing.' }

$predecessor = Join-Path $repo 'versions/v5.2.1-mobile/release/model-compatibility/BridgeLab-v5.2.1-mobile-android.apk'
$predecessorHash = 'cfb000e21605dc0c1931508617d24309f605c0bdf661d96e4108e5c5adb4bcbe'
if ((Get-FileHash -LiteralPath $predecessor -Algorithm SHA256).Hash -ine $predecessorHash) { throw 'Unexpected stable v5.2.1 build 99 APK.' }
$buildTools = Get-ChildItem -LiteralPath (Join-Path $androidToolchain 'build-tools') -Directory | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
$aapt = Join-Path $buildTools.FullName 'aapt.exe'
$signer = Join-Path $buildTools.FullName 'apksigner.bat'
$signaturePattern = 'certificate SHA-256 digest: ([a-f0-9]{64})$'
function Get-ApkSigner($report) {
    if ($report -notcontains 'Number of signers: 1') { throw 'Expected a single APK signer.' }
    $certificates = @($report | Select-String -Pattern $signaturePattern | ForEach-Object { $_.Matches[0].Groups[1].Value } | Sort-Object -Unique)
    if ($certificates.Count -ne 1) { throw 'The APK signer could not be identified.' }
    $certificates[0]
}
$previousSignature = & $signer verify --verbose --print-certs $predecessor
$oldCertificate = Get-ApkSigner $previousSignature

$stage = Join-Path $PSScriptRoot 'stage-v522-web.py'
& python $stage
Push-Location $mobile
try {
    & "$flutter\bin\flutter.bat" --no-version-check pub get --offline --enforce-lockfile
    & "$flutter\bin\flutter.bat" --no-version-check analyze --no-pub
    & "$flutter\bin\flutter.bat" --no-version-check test --no-pub --concurrency=1
    Push-Location (Join-Path $mobile 'android')
    try {
        # Gradle is invoked directly for the offline build. Flutter normally updates this field before running Gradle.
        $propertiesPath = 'local.properties'
        $properties = Get-Content -LiteralPath $propertiesPath -Raw
        $versionCodePattern = '(?m)^flutter\.versionCode=\d+'
        if ([regex]::Matches($properties, $versionCodePattern).Count -ne 1) { throw 'Expected one generated Flutter build number.' }
        $updatedProperties = $properties -replace $versionCodePattern, 'flutter.versionCode=100' -replace '(?m)^flutter\.versionName=[^\r\n]+', 'flutter.versionName=5.2.2'
        if ($updatedProperties -cne $properties) {
            Set-Content -LiteralPath $propertiesPath -Value $updatedProperties -NoNewline -Encoding utf8
        }
        & $gradle.FullName assembleRelease --offline --init-script '..\scripts\mobile-repositories.gradle' '-Ptarget-platform=android-arm,android-arm64,android-x64' '-Ptarget=lib/main.dart' '-Pbuild-mode=release'
    } finally { Pop-Location }
} finally { Pop-Location }

$built = Join-Path $mobile 'build/app/outputs/flutter-apk/app-release.apk'
if (!(Test-Path -LiteralPath $built -PathType Leaf)) { throw 'Gradle output APK is missing.' }
$badging = & $aapt dump badging $built
if (!($badging -match "^package: name='cn.bridgelab.v03mobile' versionCode='100' versionName='5.2.2'")) { throw 'Unexpected v5.2.2 application identity.' }
if (!($badging -contains "application-label:'BridgeLab v5.2.2'")) { throw 'Unexpected v5.2.2 launcher label.' }
$signature = & $signer verify --verbose --print-certs $built
if ((Get-ApkSigner $signature) -ine $oldCertificate) { throw 'The APK signer differs from v5.2.1 build 99.' }

& python $stage --apk $built --signing $oldCertificate
$signature | Set-Content -LiteralPath (Join-Path $evidence 'ANDROID-SIGNATURE.txt') -Encoding utf8
$badging | Set-Content -LiteralPath (Join-Path $evidence 'ANDROID-BADGING.txt') -Encoding utf8
New-Item -ItemType Directory -Path $release -Force | Out-Null
Copy-Item -LiteralPath $built -Destination $archive
$apkHash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
$originalHash = (Get-FileHash -LiteralPath $built -Algorithm SHA256).Hash.ToLowerInvariant()
if ($apkHash -ne $originalHash) { throw 'Android release copy differs from the verified APK.' }
"$apkHash  $archiveName" | Set-Content -LiteralPath "$archive.sha256" -Encoding ascii
Write-Host "$apkHash  $archive"
