[CmdletBinding()]
param (
    [string]$TailnetHost,
    [string]$TailnetLogin,
    [string[]]$PhoneIP
)

$ErrorActionPreference = 'Stop'
$registryPaths = @('HKCU:\SOFTWARE\Python\PythonCore\3.12\InstallPath',
                   'HKLM:\SOFTWARE\Python\PythonCore\3.12\InstallPath')
$candidates = @(foreach ($entry in $registryPaths) {
    if (Test-Path -LiteralPath $entry) {
        $key = Get-Item -LiteralPath $entry
        $key.GetValue('ExecutablePath')
        if ($key.GetValue('')) { Join-Path $key.GetValue('') 'python.exe' }
    }
})
$candidates += Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\python.exe'
$candidates += @(Get-Command python.exe -CommandType Application -ErrorAction SilentlyContinue |
    Where-Object { $_.Source -notlike '*\WindowsApps\*' } | ForEach-Object Source)
$python = $null
foreach ($candidate in ($candidates | Where-Object { $_ } | Select-Object -Unique)) {
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        & $candidate -ISB -c 'import sys; sys.exit(0 if sys.version_info[:2] == (3, 12) else 1)'
        if ($LASTEXITCODE -eq 0) {
            $python = $candidate
            break
        }
    }
}
$options = @('-ISB', (Join-Path $PSScriptRoot 'gateway.py'))
if ($TailnetHost) { $options += @('--tailnet-host', $TailnetHost) }
if ($TailnetLogin) { $options += @('--tailnet-login', $TailnetLogin) }
foreach ($address in $PhoneIP) { $options += @('--phone-ip', $address) }
if (-not $python) {
    $launcher = Get-Command py.exe -CommandType Application -ErrorAction SilentlyContinue
    if (-not $launcher) { throw 'Install Python 3.12 for Windows, then run this file again.' }
    $python = $launcher.Source
    $options = @('-3.12') + $options
}
& $python @options
exit $LASTEXITCODE
