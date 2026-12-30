[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [switch]$SyncUiGuide
)
$ErrorActionPreference = 'Stop'
$dest = (New-Item -ItemType Directory -Force -Path $OutputDirectory).FullName
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$cliSource = Join-Path $PSScriptRoot 'FoldDeskNotify.cs'
$guideSource = Join-Path $PSScriptRoot '..\HarnessGuideText.cs'
$outExe = Join-Path $dest 'folddesk-notify.exe'

$argsForCsc = @(
    '/nologo',
    '/target:exe',
    '/platform:x64',
    '/optimize+',
    '/codepage:65001',
    ('/out:' + $outExe),
    '/r:System.Web.Extensions.dll',
    $cliSource,
    (Join-Path $PSScriptRoot 'AutoEvents.cs'),
    $guideSource
)

& $compiler @argsForCsc
if ($LASTEXITCODE -ne 0) { throw 'Fold Desk Harness CLI compilation failed.' }

if ($SyncUiGuide) {
    $uiDataPath = Join-Path $PSScriptRoot '..\ui\harness-guide-data.js'
    $prevOut = [Console]::OutputEncoding
    try {
        [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
        $guideLines = & $outExe guide --exe-path 'C:\Program Files\FoldDesk\folddesk-notify.exe'
        if ($LASTEXITCODE -ne 0) { throw 'Could not generate Harness guide from folddesk-notify.exe.' }
        $guideText = ($guideLines -join "`n") + "`n"
    } finally {
        [Console]::OutputEncoding = $prevOut
    }
    $jsonText = ConvertTo-Json -InputObject $guideText -Compress
    $jsContent = @(
        '// Generated directly from desktop/cli/FoldDeskNotify.cs + desktop/HarnessGuideText.cs.',
        '// Do not hand-edit; run desktop/cli/build.ps1 -SyncUiGuide to regenerate.',
        '(function () {',
        '  window.FOLD_DESK_HARNESS_GUIDE = {',
        '    version: "0.6.33",',
        '    defaultCliPath: "C:\\Program Files\\FoldDesk\\folddesk-notify.exe",',
        '    text: ' + $jsonText,
        '  };',
        '})();',
        ''
    ) -join "`n"
    [System.IO.File]::WriteAllText($uiDataPath, $jsContent, [System.Text.UTF8Encoding]::new($false))
}

Get-FileHash -LiteralPath $outExe -Algorithm SHA256
