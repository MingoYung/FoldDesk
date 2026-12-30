# 构建 Windows 版 Fold Desk

Windows x64，.NET Framework 4.8，64 位 CPython 3.12。原生 WinForms 通过 WebView2 承载本地界面，QRCoder 在本机生成二维码。Python 媒体主机打包为独立可执行文件；两者通过父子进程的管道管理会话。管理接口无需额外的网络端口。

桌面和媒体主机为 0.6.12，适配 0.6.12 手机端。桌面使用一体式窗口，可拖动、缩放、最大化、还原和关闭到托盘。公共信令和物理网卡绑定的实现位于 `host/discovery.py`，可选的本机物理网络许可协议位于 `host/physical_lease.py`。如果系统配置了专用放行，受保护的发行路径和精确的 SHA-256 都需要匹配。本地 MSI 使用个人构建标识，Windows 可能显示未知发布者。

1. 在专用 Python 环境安装 host/direct-requirements.lock 中的版本。运行 host/build-direct.ps1，传入 -Python、-WorkDirectory 和 -OutputDirectory。输出目录作为专用应用打包目录，必须包含 FoldDeskHost.exe。
2. 将以下两个官方 NuGet 包校验后分别展开到一个依赖目录的 webview、qrcoder 子目录。
3. 将微软 WebView2 Evergreen Bootstrapper 保存到依赖目录下的 MicrosoftEdgeWebview2Setup.exe。打包脚本会核验 Authenticode 签名。缺少运行时的新电脑需要联网安装微软运行时。
4. 运行 desktop/setup/package.ps1，传入 -Dependencies 依赖目录、-Payload 应用打包目录、-Msi 输出文件名。此目录内的文件会进入安装包，请使用专用目录。Windows 安装数据库由 Python 3.12 自带的 msilib 创建。
5. 安装后应能从桌面或开始菜单打开 Fold Desk。可在系统的已安装应用中卸载。共享的微软运行时和 VB-Audio 驱动由各自厂商管理。

| 包 | 本次发行使用的 SHA-256 |
| --- | --- |
| Microsoft.Web.WebView2 1.0.4370.26 | 1C0DACAC84B70109B3FD42F90C53A0BA942ABC3A87590D7A4E0CCD86E4A06CF4 |
| QRCoder 1.9.0 | 555F647CF2CC5EE79D1AE9823EA559CB51E7AF6B8F2AA5FAF66CB15F55FD59E4 |
| 微软 WebView2 引导程序（随本次 MSI 分发的文件） | 73A3C800E8F46029116BEBD78E617A8036510FADB4D09F0285535B6B009EBCAC |

依赖来源与使用条款见 [WebView2 SDK](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4370.26)、[QRCoder](https://www.nuget.org/packages/QRCoder/1.9.0) 和 [微软 WebView2 分发说明](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)。安装包的 notices 目录包含 SDK 与二维码库的许可证。

媒体主机使用既有的本机用户证书目录及手机授权。发布新的媒体宿主时，可按新发行哈希更新本机的专用许可。

从普通用户 PowerShell 用已安装运行依赖的 Python 执行 `python tests/managed_worker.py "C:\Program Files\FoldDesk\FoldDeskHost.exe"` 可复测真实打包主机。测试只绑定本机回环的临时端口，配对和证书保存在独立的临时目录。

在项目根目录用同一个 Python 执行 `python tests/paired_discovery.py --sustained` 可重跑公共信令协议的隔离验收。夹具在本机模拟信令服务，两端使用真实 WebRTC 和合成视频，录入设备为测试替身。四次已配对会话中，最后一次依次在人为指定的三个码率上各持续 20 秒，输出每段的实际解码帧数。

`python tests/session_recovery.py` 用同一只回环 UDP 端口复验放弃协商、无控制心跳、关闭卡住、客户端取消和正常活跃会话保护。


## 0.6.7 布局副本

`host/layout_backups.py` 在已有 HTTPS 监听上处理固定的 /layouts 路径。读写均校验已配对手机和当前连接状态。最多保留 32 份，写入暂存文件后再次校验会话并原子替换。数据用当前账户的 [Windows DPAPI](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata) 保护，存放在主机状态目录下的 layouts-v1.dpapi。重新配对后仍可从新手机找回。独立 JSON 文件由手机端使用[系统文件选择器](https://developer.android.com/training/data-storage/shared/documents-files)导入导出。

从源码目录用已安装主机依赖的 Python 运行 `python -B tests/layouts_tls.py <JDK 的 bin 目录>`。测试只使用临时目录、临时配对和本机回环。


## 0.6.12 视频文件剪贴板

配对会话的既有视频上传接口接受单个可选的 X-FoldDesk-Video-Action 请求头，取值为 save、copy 或 paste。省略时只保存。仅校验成功并完成改名的本地文件可写入 CF_HDROP，响应中的 clipboard 字段表示复制或请求粘贴的结果。测试入口为 tests/video_tls.py 和 tests/phone_image.py。

## 0.6.10 提醒时机与录屏布局

单独的 `DesktopRecord` 允许进入加密布局备份。通知接口沿用配对和证书校验，手机可用 `events` 列表指定 done、fail、start、progress，默认只选 done，旧客户端不传此字段时沿用原有行为。手机未选择的事件在电脑端标记为 `filtered`，退出码 12，`phoneConfirmed=false`，无需重试。收到确认才标记为 `delivered`。可用 `python -B tests/harness_notice_qa.py --cli <编译的通知程序>` 在临时目录验证。

## 0.6.9 声音和通知

安装脚本用系统 C# 编译器将 audio/Audio.cs 编译为 FoldDeskAudio.exe，随主机放入程序目录。未启用时不运行。--probe 只能查询虚拟线、设备格式及回环初始化能力。按需检测读取指定虚拟线的 [Windows 音频会话状态](https://learn.microsoft.com/en-us/windows/win32/api/audiopolicy/nf-audiopolicy-iaudiosessioncontrol-getstate)，不打开物理麦克风。电脑播放音频通过 [WASAPI 回环](https://learn.microsoft.com/en-us/windows/win32/coreaudio/loopback-recording) 或 [进程回环](https://learn.microsoft.com/en-us/samples/microsoft/windows-classic-samples/applicationloopbackaudio-sample/) 传给会话，后者排除媒体主机进程树。声音组件不联网、不持有配对密钥。进程回环不支持时会停止回传并提示，切换设备后需要重新选择。强制终止正在临时静音的声音进程可能需要用户手动恢复音量。

运行 tests/audio_routes.py 进行模拟音源的并发收发、异常退出和协议回归。通知接入参见 [Codex 事件](https://developers.openai.com/codex/hooks) 和 [Antigravity 事件](https://antigravity.google/docs/hooks)。注册成功、处理器启用、电脑入队、手机系统接收须分别核对。

## 0.6.8 无屏组件

打包脚本从固定 SHA-256 的 [VirtualDrivers 26.12.3](https://github.com/VirtualDrivers/Virtual-Display-Driver/releases/tag/26.12.3) 原始压缩包展开纯驱动，核验 CAT 和 DLL 的 SignPath Foundation 签名，保留 MIT 许可。只扩充随包的显示模式配置，未修改签名文件。启用后设置受保护的配置目录，并仅为当前交互用户登记无触发器、固定程序的按需任务。停用会删除任务和自有配置指向，保留 Windows 已暂存的驱动包。已有其他同款配置时不接管。Windows 的[单次安装确认](https://learn.microsoft.com/en-us/windows-hardware/drivers/install/signature-categories-and-driver-installation)和[软件设备权限](https://learn.microsoft.com/en-us/windows/win32/api/swdevice/nf-swdevice-swdevicecreate)由操作系统管理。会话结束关闭[软件设备句柄](https://learn.microsoft.com/en-us/windows/win32/api/swdevice/nf-swdevice-swdeviceclose)。

tests/virtual_screen.py 模拟设备生命周期，tests/video_tls.py 需要 JDK bin 目录、ffmpeg 和打包机的 Python 依赖。在测试电脑上另行拔线前请先保留恢复手段。
