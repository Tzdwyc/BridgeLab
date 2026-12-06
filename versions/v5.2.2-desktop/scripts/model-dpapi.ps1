param([Parameter(Mandatory=$true)][ValidateSet('Protect','Unprotect')][string]$Mode)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
[byte[]]$inputBytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
[byte[]]$entropy = [Text.Encoding]::UTF8.GetBytes('BridgeLab Cloud Model Windows v1')
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
if ($Mode -eq 'Protect') {
    $output = [Security.Cryptography.ProtectedData]::Protect($inputBytes, $entropy, $scope)
} else {
    $output = [Security.Cryptography.ProtectedData]::Unprotect($inputBytes, $entropy, $scope)
}
[Console]::Out.Write([Convert]::ToBase64String($output))
