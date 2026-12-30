param([Parameter(Mandatory)][string]$Payload)
$ErrorActionPreference='Stop'
$folder=(New-Item -ItemType Directory -Force -Path (Join-Path $Payload 'Display')).FullName
$archive=Join-Path $PSScriptRoot 'VirtualDisplayDriver-x64.Driver.Only.zip'
if((Get-FileHash -LiteralPath $archive).Hash -ne '9238068C6288E05445381E7BFB111D71E1A554D44F5F9293D5156D181C83C066'){throw 'Driver archive mismatch'}
Expand-Archive -LiteralPath $archive -DestinationPath $folder -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'LICENSE-MttVDD.txt') -Destination $folder
foreach($file in 'MttVDD.cat','MttVDD.dll'){
    $signature=Get-AuthenticodeSignature -LiteralPath (Join-Path $folder $file)
    if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notlike 'CN=SignPath Foundation,*'){throw "Signature mismatch $file"}
}
$path=Join-Path $folder 'vdd_settings.xml'
[xml]$xml=Get-Content -LiteralPath $path -Raw -Encoding UTF8
$modes=$xml.vdd_settings.resolutions
$xml.vdd_settings.logging.SendLogsThroughPipe="false"
$xml.vdd_settings.global.RemoveAll()
foreach($pair in '1760x1920','1920x1760','1920x840','840x1920','1600x1200','1200x1600','1080x1920'){
    $w,$h=$pair.Split('x')
    $item=$modes.resolution[0].CloneNode($true)
    $item.width=$w;$item.height=$h
    $null=$modes.AppendChild($item)
}
$xml.Save($path)
$compiler=Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$exe=Join-Path $Payload 'FoldDeskDisplay.exe'
& $compiler /nologo /target:exe /platform:x64 /codepage:65001 /optimize+ /r:System.Windows.Forms.dll /r:Microsoft.CSharp.dll ('/out:'+$exe) (Join-Path $PSScriptRoot 'Display.cs')
if($LASTEXITCODE){throw 'Could not compile virtual display helper'}
