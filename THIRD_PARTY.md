# 第三方组件

本项目的非商业使用限制只适用于 Fold Desk 原创部分。第三方组件沿用上游条款。

- [noVNC](https://github.com/novnc/noVNC) 的键码表位于 `site/vendor/novnc/core/input/keysym.js`。保留来源、作者和 MPL 2.0 等许可文件，构建时将其复制到 APK。
- [ZXing](https://github.com/zxing/zxing)、[Java-WebSocket](https://github.com/TooTallNate/Java-WebSocket)、[SLF4J](https://www.slf4j.org/) 的许可证在 `android-live/vendor/`。构建使用经固定 SHA-256 校验的 Maven Central 包。
- Android 构建工具 TypeScript 使用 npm 锁文件。可选的华为推送依赖由构建者自行取得和配置，参见 [Push Kit](https://developer.huawei.com/consumer/cn/hms/huawei-pushkit/)。
- Windows 端使用 CPython、PyInstaller、aiortc、PyAV 等组件。版本见 `host/direct-requirements.lock`，运行依赖校验值见 `host/direct-requirements.txt`。构建脚本收集相关许可证。
- WebView2、QRCoder 和可选虚拟显示驱动的依赖来源见 [Windows 构建说明](desktop/BUILD.md)。驱动许可见 `desktop/display/LICENSE-MttVDD.txt`。不分发驱动、微软运行时或音频设备安装程序。
