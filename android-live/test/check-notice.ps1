param(
    [Parameter(Mandatory)][string]$Jdk,
    [Parameter(Mandatory)][string]$WorkDirectory
)
$ErrorActionPreference = 'Stop'
$android = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$src = Join-Path $android 'src/cn/folddesk/live'
$out = (New-Item -Type Directory -Force -Path (Join-Path $WorkDirectory 'notice-jvm-tests')).FullName
$ks = Join-Path $out 'synth-test.p12'
if (Test-Path -LiteralPath $ks) { Remove-Item -LiteralPath $ks -Force }

$keytool = Join-Path $Jdk 'bin/keytool.exe'
$javac = Join-Path $Jdk 'bin/javac.exe'
$java = Join-Path $Jdk 'bin/java.exe'

& $keytool -genkeypair -alias synth -keyalg EC -groupname secp256r1 -sigalg SHA256withECDSA `
    -validity 2 -keystore $ks -storetype PKCS12 -storepass synthpass -keypass synthpass `
    -dname 'CN=FoldDesk Synthetic Test' | Out-Null
if ($LASTEXITCODE) { throw 'Synthetic test keystore creation failed' }

$sources = @('PinnedHttps.java', 'NoticeTransport.java') | ForEach-Object { Join-Path $src $_ }
$tests = Join-Path $PSScriptRoot 'NoticeCases.java'
& $javac -encoding UTF-8 --release 8 -d $out @sources $tests
if ($LASTEXITCODE) { throw 'NoticeCases did not compile' }
& $java '-Djava.awt.headless=true' -cp $out cn.folddesk.live.NoticeCases $ks synthpass
if ($LASTEXITCODE) { throw 'NoticeCases failed' }
