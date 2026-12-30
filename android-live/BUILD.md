# Android 直连版构建

目标 API 35，最低 API 26。使用 Node.js、JDK 17、Android SDK Platform 35 与 Build Tools、Python 3.12 和 PowerShell 7。在仓库根目录运行下列命令，将示例路径换成自己的 SDK 目录。

```powershell
npm ci --prefix android
python tools/fetch_android.py
$env:ANDROID_HOME = 'C:\Android\Sdk'
$env:JAVA_HOME = 'C:\Java\jdk-17'
$staging = Join-Path $PWD 'out'
New-Item -ItemType Directory -Force -Path $staging | Out-Null
./android-live/build.ps1 -UnsignedForTesting -Jdk $env:JAVA_HOME -BuildTools "$env:ANDROID_HOME/build-tools/35.0.0" -AndroidJar "$env:ANDROID_HOME/platforms/android-35/android.jar" -WorkDirectory "$staging/stage" -OutputApk "$staging/fold-unsigned.apk"
```

未签名文件只用于检查。要安装，请用自己的签名证书和 [Android 官方签名工具](https://developer.android.com/studio/publish/app-signing)。切勿将签名口令或密钥提交到仓库。使用不同证书的 APK 无法直接覆盖同包名的旧应用。

`ui/` 是手机界面源码，`site/` 保留构建和回归所用的镜像与第三方键码表。变更手机页面时要同步两处。运行 `node android/bundle.cjs --live --site site --out out/live.html` 可单独生成离线页面。安装 playwright-core 并准备浏览器，设置 FOLDDESK_TEST_BROWSER 后可用 `node tests/layout_schemes.cjs out/live.html` 运行模拟回归。

默认构建不包含个人华为项目。需要厂商推送时，请自行在供应商平台注册应用、配置签名和依赖，并按 `android-live/hms/prepare.py` 的参数构建。服务端密钥不得进入客户端。
