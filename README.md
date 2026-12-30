# Fold Desk

用折叠屏 Android 手机操作配对的 Windows 电脑。支持触控、悬浮键、文件与图片传输、按需语音、后台短时保持和任务提醒。

**仅限非商业使用** · [协议条款](https://polyformproject.org/licenses/noncommercial/1.0.0) · [第三方组件](THIRD_PARTY.md)

## 分支

- [main](https://github.com/MingoYung/FoldDesk/tree/main) 保存公开基线。
- [android](https://github.com/MingoYung/FoldDesk/tree/android) 同步开发 Android 与 Windows 两端。两端需使用兼容版本。
- [harmonyos](https://github.com/MingoYung/FoldDesk/tree/harmonyos) 为未来原生鸿蒙开发预留。目前没有鸿蒙安装包。

## 使用边界

在信任的网络和自己的设备上配对。离开前台时停麦，手动断开后不自动恢复。厂商任务推送为可选功能。请勿将配对码、聊天记录、截图、设备令牌或开发者密钥放入 Issue、日志或仓库。

公开版本从源文件重新创建历史。没有个人主机地址、专用信令代理的信任指纹、签名密钥、华为项目凭据、配对状态或个人安装包。未配置专用信令时保持该通道禁用，不放宽校验。请先使用局域网直连。

## 构建

| 路径 | 内容 |
| --- | --- |
| [android-live](android-live/BUILD.md) | Android 原生外壳、媒体、通知与 APK 打包 |
| ui、site、android | 内置 WebView 界面、第三方键码和离线构建工具 |
| [desktop](desktop/BUILD.md) | Windows 窗口、托盘、音频、通知和安装包 |
| host | Windows 端已配对连接、音视频和输入服务 |
| tests | 回环、模拟设备、桌面选择器与界面测试 |

在 Windows x64 上使用 Python 3.12。Windows MSI 需要单独准备 [Virtual Display Driver 26.12.3](https://github.com/VirtualDrivers/Virtual-Display-Driver/releases/tag/26.12.3) 里的 `VirtualDisplayDriver-x64.Driver.Only.zip`，放入 `desktop/display/`。构建脚本会校验原始文件。请在干净的测试目录中构建，避免把私人文件放入安装包。
