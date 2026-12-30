param(
    [Parameter(Mandatory)][string]$Jdk,
    [Parameter(Mandatory)][string]$WorkDirectory
)
$ErrorActionPreference = 'Stop'
$android = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$src = Join-Path $android 'src/cn/folddesk/live'
$zxing = Join-Path $android 'vendor/zxing-core-3.5.4.jar'
$out = (New-Item -Type Directory -Force -Path (Join-Path $WorkDirectory 'qr-tests')).FullName
$tests = Join-Path $PSScriptRoot 'ScanCases.java'
$sources = @('PinnedHttps.java', 'ScanCode.java', 'ScanDecoder.java') | ForEach-Object { Join-Path $src $_ }
& (Join-Path $Jdk 'bin/javac.exe') -encoding UTF-8 --release 8 -cp $zxing -d $out @sources $tests
if ($LASTEXITCODE) { throw 'QR tests did not compile' }
& (Join-Path $Jdk 'bin/java.exe') '-Djava.awt.headless=true' -cp ($out + [IO.Path]::PathSeparator + $zxing) cn.folddesk.live.ScanCases
if ($LASTEXITCODE) { throw 'QR test failed' }
