[CmdletBinding()]
param([Parameter(Mandatory)][string]$Dependencies,[Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$deps = (Resolve-Path -LiteralPath $Dependencies).Path
$dest = (New-Item -ItemType Directory -Force -Path $OutputDirectory).FullName
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$web = Join-Path $deps 'webview'
$qr = Join-Path $deps 'qrcoder'
$binFiles = @((Join-Path $web 'lib\net462\Microsoft.Web.WebView2.Core.dll'),
              (Join-Path $web 'lib\net462\Microsoft.Web.WebView2.WinForms.dll'),
              (Join-Path $qr 'lib\net40\QRCoder.dll'))
$notice = New-Item -ItemType Directory -Force -Path (Join-Path $dest 'notices')
foreach($path in $binFiles){Copy-Item -LiteralPath $path -Destination $dest -Force}
Copy-Item -LiteralPath (Join-Path $web 'runtimes\win-x64\native\WebView2Loader.dll') -Destination $dest -Force
Copy-Item -LiteralPath (Join-Path $qr 'LICENSE.txt') -Destination (Join-Path $notice 'QRCoder.txt') -Force
Copy-Item -LiteralPath (Join-Path $web 'LICENSE.txt') -Destination (Join-Path $notice 'WebView2.txt') -Force
Copy-Item -LiteralPath (Join-Path $web 'NOTICE.txt') -Destination (Join-Path $notice 'WebView2-notice.txt') -Force
$argsForCsc = @('/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',
    ('/out:'+(Join-Path $dest 'Fold Desk.exe')),('/win32icon:'+(Join-Path $PSScriptRoot 'Fold Desk.ico')),
    ('/resource:'+(Join-Path $PSScriptRoot 'Fold Desk.ico')+',FoldDesk.AppIcon'),
    ('/win32manifest:'+(Join-Path $PSScriptRoot 'desktop.manifest')),
    '/r:System.Windows.Forms.dll','/r:System.Drawing.dll','/r:System.Management.dll','/r:System.Web.Extensions.dll','/r:Microsoft.CSharp.dll')
foreach($assembly in @('UIAutomationClient','UIAutomationTypes','WindowsBase')){
    $argsForCsc+=('/r:'+(Join-Path (Split-Path $compiler) ('WPF\'+$assembly+'.dll')))
}
foreach($assembly in $binFiles){$argsForCsc+=('/r:'+$assembly)}
foreach($source in (Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.cs')){$argsForCsc+=$source.FullName}
& $compiler @argsForCsc
if($LASTEXITCODE -ne 0){throw 'Windows desktop compilation failed'}
if(Test-Path -LiteralPath (Join-Path $PSScriptRoot 'ui\index.html')){
    $ui=New-Item -ItemType Directory -Force -Path (Join-Path $dest 'ui')
    Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'ui') | Copy-Item -Destination $ui -Recurse -Force
}

