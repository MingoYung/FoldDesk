param(
    [Parameter(Mandatory)][string]$Python,
    [Parameter(Mandatory)][string]$WorkDirectory,
    [Parameter(Mandatory)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
$intermediate = New-Item -ItemType Directory -Force -Path $WorkDirectory
$destination = New-Item -ItemType Directory -Force -Path $OutputDirectory
$py = (Resolve-Path -LiteralPath $Python).Path
# Keep one stable executable name for the narrow outbound firewall exception.
$arguments = @(
    '-B', '-m', 'PyInstaller', '--onefile', '--console', '--noconfirm', '--noupx',
    '--name', 'FoldDeskHost', '--workpath', $intermediate.FullName,
    '--specpath', $intermediate.FullName, '--distpath', $destination.FullName,
    '--icon', (Join-Path $PSScriptRoot '../ui/launcher.png'),
    '--version-file', (Join-Path $PSScriptRoot 'version.txt'),
    '--hidden-import', 'mss.windows', '--hidden-import', 'dxgi_capture',
    '--hidden-import', 'native_stream', '--hidden-import', 'PIL.Image', '--collect-all', 'av',
    '--collect-all', '_sounddevice_data', '--collect-all', 'aiortc'
)
foreach ($line in (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'direct-requirements.txt'))) {
    if ($line -match '^([\w.-]+)==') { $arguments += @('--copy-metadata', $Matches[1]) }
}
$pythonLicense = & $py -B -c "import sys; from pathlib import Path; print(Path(sys.base_prefix) / 'LICENSE.txt')"
$arguments += @('--add-data', "$pythonLicense;licenses")
& $py @arguments (Join-Path $PSScriptRoot 'direct_host.py')
if ($LASTEXITCODE -ne 0) { throw 'Windows host build failed.' }
$item = Get-Item -LiteralPath (Join-Path $destination.FullName 'FoldDeskHost.exe')
Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256
