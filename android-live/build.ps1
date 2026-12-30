[CmdletBinding()]
param (
    [Parameter(Mandatory)][string]$Jdk,
    [Parameter(Mandatory)][string]$BuildTools,
    [Parameter(Mandatory)][string]$AndroidJar,
    [string]$Keystore,
    [switch]$UnsignedForTesting,
    [string]$HuaweiRepository,
    [string]$HuaweiAppId,
    [string]$HuaweiCpId,
    [string]$Python = 'python',
    [Parameter(Mandatory)][string]$WorkDirectory,
    [string]$Alias = 'folddesk-preview',
    [string]$Node = 'node',
    [string]$OutputApk = (Join-Path $PSScriptRoot '..\..\Fold Desk.apk')
)

$ErrorActionPreference = 'Stop'
function Invoke-Checked([string]$Executable, [string[]]$Arguments) {
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable exited with code $LASTEXITCODE" }
}

$java = (Resolve-Path -LiteralPath (Join-Path $Jdk 'bin/java.exe')).Path
$javac = (Resolve-Path -LiteralPath (Join-Path $Jdk 'bin/javac.exe')).Path
$jar = (Resolve-Path -LiteralPath (Join-Path $Jdk 'bin/jar.exe')).Path
$aapt = (Resolve-Path -LiteralPath (Join-Path $BuildTools 'aapt2.exe')).Path
$d8 = (Resolve-Path -LiteralPath (Join-Path $BuildTools 'lib/d8.jar')).Path
$signer = (Resolve-Path -LiteralPath (Join-Path $BuildTools 'lib/apksigner.jar')).Path
$align = (Resolve-Path -LiteralPath (Join-Path $BuildTools 'zipalign.exe')).Path
$AndroidJar = (Resolve-Path -LiteralPath $AndroidJar).Path
if ($UnsignedForTesting) {
    if (!$PSBoundParameters.ContainsKey('OutputApk') -or $Keystore -or (Test-Path -LiteralPath $OutputApk)) {
        throw 'Testing requires a new explicit output and no signing key.'
    }
} else {
    if (!$Keystore) { throw 'Signing key required.' }
    $Keystore = (Resolve-Path -LiteralPath $Keystore).Path
}
if ((!$HuaweiRepository -and ($HuaweiAppId -or $HuaweiCpId)) -or ($HuaweiRepository -and !$HuaweiAppId)) {
    throw 'Specify both repository and public Huawei app ID for the optional variant.'
}
if (!$UnsignedForTesting -and $HuaweiAppId -eq '100000000') { throw 'Test ID may not be signed.' }
$manifest = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'AndroidManifest.xml')).Path
$source = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'src')).Path
$zxing = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'vendor/zxing-core-3.5.4.jar')).Path
if ((Get-FileHash -LiteralPath $zxing -Algorithm SHA256).Hash -ne '71DE5D89341B5FCF5DD89DA7F44E84D825D0E084CDF3EC77C9ABE26B0F0CEB13') {
    throw 'Bundled ZXing Core does not match the pinned artifact.'
}
$site = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../site')).Path
$networkDeps=[ordered]@{
    'Java-WebSocket-1.6.0.jar'='eae29213e4f16515639c28957200f011b3967fffcada1962cf0255d24919c22f'
    'slf4j-api-2.0.13.jar'='e7c2a48e8515ba1f49fa637d57b4e2f590b3f5bd97407ac699c3aa5efb1204a9'
    'slf4j-nop-2.0.13.jar'='8962a107b4a8bdf80b6c17e470cd3614ad3329643833ff5cf0c60c7dce9deaac'
}
$jars=@($zxing)
foreach($name in $networkDeps.Keys) {
    $lib=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot ('vendor/'+$name))).Path
    if((Get-FileHash -LiteralPath $lib).Hash -ne $networkDeps[$name]){throw "Dependency hash mismatch: $name"}
    $jars+=$lib
}

$stage = Join-Path $WorkDirectory ('apk-' + [guid]::NewGuid().ToString('N'))
$stage = (New-Item -ItemType Directory -Path $stage -Force).FullName
$assets = (New-Item -ItemType Directory -Path (Join-Path $stage 'assets')).FullName
$classes = (New-Item -ItemType Directory -Path (Join-Path $stage 'classes')).FullName
$dex = (New-Item -ItemType Directory -Path (Join-Path $stage 'dex')).FullName
if (-not (Test-Path -LiteralPath (Join-Path $site 'desk.html'))) { throw 'Missing phone control UI.' }
$merged = (New-Item -ItemType Directory -Path (Join-Path $stage 'ui')).FullName
Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot '../ui') -File | Copy-Item -Destination $merged
$symbols = New-Item -ItemType Directory -Path (Join-Path $merged 'vendor/novnc/core/input') -Force
Copy-Item -LiteralPath (Join-Path $site 'vendor/novnc/core/input/keysym.js') -Destination $symbols.FullName
Invoke-Checked $Node @((Join-Path $PSScriptRoot '../android/bundle.cjs'), '--live', '--site', $merged, '--out', (Join-Path $assets 'live.html'))
$licenses = New-Item -ItemType Directory -Path (Join-Path $assets 'licenses')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'vendor/ZXing-LICENSE.txt') -Destination $licenses.FullName
foreach($name in 'Java-WebSocket-LICENSE.txt','SLF4J-LICENSE.txt'){
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot ('vendor/'+$name)) -Destination $licenses.FullName
}
$upstream = Join-Path $site 'vendor/novnc'
Copy-Item -LiteralPath (Join-Path $upstream 'LICENSE.txt'), (Join-Path $upstream 'AUTHORS') -Destination $licenses.FullName
Copy-Item -LiteralPath (Join-Path $upstream 'docs') -Destination $licenses.FullName -Recurse

$unsigned = Join-Path $stage 'unsigned.apk'
$aligned = Join-Path $stage 'aligned.apk'
$signed = Join-Path $stage 'signed.apk'
$classJar = Join-Path $stage 'classes.jar'
if ($HuaweiRepository) {
    $hms = Join-Path $stage 'hms'
    $prepareArgs = @('-I','-B',(Join-Path $PSScriptRoot 'hms/prepare.py'),'--repository',$HuaweiRepository,
                     '--out',$hms,'--app-id',$HuaweiAppId)
    if ($HuaweiCpId) { $prepareArgs += @('--cp-id',$HuaweiCpId) }
    Invoke-Checked $Python $prepareArgs
    $manifest = Join-Path $hms 'AndroidManifest.xml'
    $jars += @(Get-ChildItem -LiteralPath (Join-Path $hms 'lib') -Filter '*.jar' -File | ForEach-Object FullName)
}
$resourceArgs = @('link', '--manifest', $manifest, '-I', $AndroidJar,
                  '--min-sdk-version', '26', '--target-sdk-version', '35',
                  '-A', $assets, '-o', $unsigned)
$resources = Join-Path $PSScriptRoot 'res'
if (Test-Path -LiteralPath $resources -PathType Container) {
    $compiled = Join-Path $stage 'resources.zip'
    Invoke-Checked $aapt @('compile', '--dir', $resources, '-o', $compiled)
    $resourceArgs += $compiled
}
if ($HuaweiRepository) {
    $gen = (New-Item -ItemType Directory -Path (Join-Path $stage 'generated')).FullName
    $pkgs = [IO.File]::ReadAllText((Join-Path $hms 'packages.txt'))
    $resourceArgs += @('-A',(Join-Path $hms 'assets'),'--java',$gen,'--extra-packages',$pkgs,'--auto-add-overlay')
    foreach ($dir in Get-ChildItem -LiteralPath (Join-Path $hms 'res') -Directory) {
        $compiled = Join-Path $stage ('sdk-' + $dir.Name + '.zip')
        Invoke-Checked $aapt @('compile','--dir',$dir.FullName,'-o',$compiled)
        $resourceArgs += @('-R',$compiled)
    }
}
Invoke-Checked $aapt $resourceArgs
$javaSources = @(Get-ChildItem -LiteralPath $source -Filter '*.java' -File -Recurse |
    ForEach-Object FullName)
if ($HuaweiRepository) {
    $javaSources += @(Get-ChildItem -LiteralPath $gen,(Join-Path $hms 'src'),(Join-Path $PSScriptRoot 'hms') -Filter '*.java' -File -Recurse |
        ForEach-Object FullName)
}
Invoke-Checked $javac (@('-encoding', 'UTF-8', '--release', '8',
    '-classpath', ((@($AndroidJar)+$jars) -join [IO.Path]::PathSeparator), '-d', $classes) + $javaSources)
Invoke-Checked $jar @('cMf', $classJar, '-C', $classes, '.')
Invoke-Checked $java (@('-cp', $d8, 'com.android.tools.r8.D8', '--release',
    '--min-api', '26', '--lib', $AndroidJar, '--output', $dex, $classJar) + $jars)
foreach ($file in Get-ChildItem -LiteralPath $dex -File -Filter 'classes*.dex') {
    Invoke-Checked $jar @('uMf', $unsigned, '-C', $dex, $file.Name)
}
Invoke-Checked $align @('-f', '4', $unsigned, $aligned)

if ($UnsignedForTesting) {
    Invoke-Checked $align @('-c','4',$aligned)
    [IO.File]::Copy($aligned,$OutputApk,$false)
    return
}

$prompted = -not $env:FOLDDESK_STOREPASS
try {
    if ($prompted) {
        $secret = Read-Host -AsSecureString 'Signing keystore password'
        $env:FOLDDESK_STOREPASS = ([pscredential]::new('signing', $secret)).GetNetworkCredential().Password
    }
    Invoke-Checked $java @('-jar', $signer, 'sign', '--ks', $Keystore, '--ks-key-alias', $Alias,
        '--ks-pass', 'env:FOLDDESK_STOREPASS', '--key-pass', 'env:FOLDDESK_STOREPASS',
        '--v1-signing-enabled', 'false', '--v2-signing-enabled', 'true', '--v3-signing-enabled', 'true',
        '--v4-signing-enabled', 'false', '--out', $signed, $aligned)
} finally {
    if ($prompted) { Remove-Item Env:FOLDDESK_STOREPASS -ErrorAction SilentlyContinue }
}
Invoke-Checked $align @('-c', '4', $signed)
Invoke-Checked $java @('-jar', $signer, 'verify', '--verbose', '--print-certs', $signed)
Invoke-Checked $aapt @('dump', 'badging', $signed)
Copy-Item -LiteralPath $signed -Destination $OutputApk -Force
Get-FileHash -LiteralPath $OutputApk -Algorithm SHA256
