param([Parameter(Mandatory = $true)][uri]$Destination)

$ErrorActionPreference = 'Stop'
$proxy = [System.Net.WebRequest]::GetSystemWebProxy().GetProxy($Destination)
if ($null -eq $proxy -or $proxy.Equals($Destination)) {
    [Console]::WriteLine('DIRECT')
} else {
    [Console]::WriteLine($proxy.AbsoluteUri)
}
