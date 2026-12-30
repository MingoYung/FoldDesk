[CmdletBinding()]
param([Parameter(Mandatory)][string]$Dependencies,[Parameter(Mandatory)][string]$Payload,
      [Parameter(Mandatory)][string]$Msi,[string]$Python='py')
$ErrorActionPreference='Stop'
$dest=(Resolve-Path -LiteralPath $Payload).Path
& (Join-Path $PSScriptRoot '..\cli\build.ps1') -OutputDirectory $dest -SyncUiGuide
& (Join-Path $PSScriptRoot '..\build.ps1') -Dependencies $Dependencies -OutputDirectory $dest
& (Join-Path $PSScriptRoot '..\display\build.ps1') -Payload $dest
$loader=Join-Path $Dependencies 'MicrosoftEdgeWebview2Setup.exe'
$signature=Get-AuthenticodeSignature -LiteralPath $loader
if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notlike 'CN=Microsoft Corporation,*'){throw 'Microsoft WebView2 bootstrapper signature mismatch'}
Copy-Item -LiteralPath $loader -Destination $dest -Force
$compiler=Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:exe /platform:x64 /codepage:65001 /optimize+ /r:System.Management.dll /r:System.Web.Extensions.dll /r:Microsoft.CSharp.dll ('/r:'+(Join-Path $dest 'Microsoft.Web.WebView2.Core.dll')) ('/out:'+(Join-Path $dest 'Fold Desk Setup Tasks.exe')) (Join-Path $PSScriptRoot 'SetupTasks.cs')
if($LASTEXITCODE){throw 'Could not compile installation helper'}
& $compiler /nologo /target:exe /platform:x64 /codepage:65001 /optimize+ ('/out:'+(Join-Path $dest 'FoldDeskAudio.exe')) (Join-Path $PSScriptRoot '..\audio\Audio.cs') (Join-Path $PSScriptRoot '..\audio\InputPolicy.cs') (Join-Path $PSScriptRoot '..\audio\RemoteInput.cs') (Join-Path $PSScriptRoot '..\audio\CaptureSessions.cs')
if($LASTEXITCODE){throw 'Could not compile audio helper'}
if($Python -eq 'py'){& py -3.12 -B (Join-Path $PSScriptRoot 'build_msi.py') $dest $Msi}
else {& $Python -B (Join-Path $PSScriptRoot 'build_msi.py') $dest $Msi}
if($LASTEXITCODE){throw 'Could not create Windows Installer'}
Get-FileHash -LiteralPath $Msi

