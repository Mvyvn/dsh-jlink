[![DSH J-Link 会话选择器 · 本机 USB 与局域网直连](https://cdn.jsdelivr.net/gh/Mvyvn/dsh-jlink@aae41d74155bdfa94c4d9960b19a05e34c649498/artwork/cover.jpg)](artwork/cover.jpg)

<p align="center">
  <a href="https://github.com/deepseek-ai/deepseek-harness"><img alt="DeepSeek Harness Web" src="https://img.shields.io/badge/DSH-Web-4D6BFE?style=flat-square"></a>
  <a href="https://github.com/Mvyvn/dsh-jlink/releases/tag/v1.1.1"><img alt="会话选择器 1.1.1" src="https://img.shields.io/badge/Selector-1.1.1-08796e?style=flat-square"></a>
  <a href="bridge/README.md"><img alt="Windows Bridge 0.1.1 预览版" src="https://img.shields.io/badge/Bridge-0.1.1%20preview-92621a?style=flat-square"></a>
</p>

<p align="center">
  <b>简体中文</b> · <a href="README_EN.md">English</a>　｜　<a href="#安装插件">安装插件</a> · <a href="bridge/README.md">Windows 指南</a> · <a href="https://github.com/Mvyvn/dsh-jlink/releases/tag/v1.1.1">下载与校验</a>
</p>

# DSH J-Link 会话选择器

一支 J-Link 接着电机台，另一支接着传感器板。打开两个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 会话，在各自的输入框下选好探针，就不用每次都把序列号贴进对话了。

**名称按序列号共享，选择按会话保存。** 选中后，插件把对应的 USB 序列号或局域网地址提示给 AI。选择本身不会连接、复位或烧录目标板，也不会独占探针。

[![操作示意：从本机 USB 和局域网探针中，按序列号选择传感器板。图中设备与地址均为示例。](https://cdn.jsdelivr.net/gh/Mvyvn/dsh-jlink@v1.1.1/artwork/guide-zh.png)](artwork/guide-zh.png)

## 安装插件

适用于 **Linux 上的 DSH Web**，已用 `0.3.0-rc.3` 验证。即使探针接在 Windows 上，Linux 主机也要能读取 `/sys/bus/usb/devices`。本版不支持将会话工具切到其他执行主机后继续使用本机选择器。

在 DSH 的 **插件 → 添加插件** 中使用这个 GitHub 地址，按提示安装并启用：

```text
https://github.com/Mvyvn/dsh-jlink
```

也可以下载 [插件包 1.1.1](https://github.com/Mvyvn/dsh-jlink/releases/download/v1.1.1/mvyvn-dsh-jlink-1.1.1.tgz)，在 Linux 主机的下载目录中执行：

```bash
dsh plugin --profile web add ./mvyvn-dsh-jlink-1.1.1.tgz
```

两种方式任选其一。按 DSH 提示重启或刷新后，在可输入的主会话左下角找 **J-Link**。若已安装旧的 `@local/jlink-selector`，请先移除旧包，不要同时加载两份。

## 第一次选择

| 探针插在哪里？ | 怎么选？ |
| :-- | :-- |
| **Linux 主机** | 不用装 Bridge。点 **J-Link → DSH 本机 USB**，核对 SN，点铅笔命名，再点设备行。 |
| **同一私网的 Windows 电脑** | 另装 [Bridge 0.1.1 · Windows x64](https://github.com/Mvyvn/dsh-jlink/releases/download/v1.1.1/J-Link-Bridge-Windows-x64-v0.1.1.zip)，按下方步骤配对，再从 **局域网直连** 选择。 |

想确认选对了，又不想动板子？可以直接问：

> 只列出这个会话选中的 J-Link、连接方式和状态。不要连接、调试、复位或烧录。

子代理跟随主会话；新分叉的会话从未选择开始。换板前先核对接线，探针序列号不能证明它接的是哪块板。

## Windows 局域网直连

**只在可信、同一 IPv4 私网子网内使用。** Windows 10/11 x64 需要另装 [SEGGER 驱动和软件包](https://www.segger.com/downloads/jlink/)，包括支持 `-USB` 的 [Remote Server CL](https://kb.segger.com/J-Link_Remote_Server)（V8.20 起）。Bridge 是未签名的预览版，不包含 SEGGER 软件。

1. **配对。** 在 DSH 的 **J-Link → 电脑与线路** 选择 Linux 主机实际监听的私网地址，生成两分钟有效的一次性配对码。在 Windows Bridge 中粘贴并配对。建议从 HTTPS 网页生成，切勿把码发进聊天。只监听回环地址或只有网页反向代理不够。
2. **限制访问。** 首次配对默认暂停共享。按 [防火墙指南](bridge/README.md) 将 Windows 入站规则限定为专用网络、实际的 `JLinkRemoteServerCL.exe` 和 **DSH 主机的单个私网 IP**。TCP 端口为 `19020,19022-19051`，不含 `19021`；可进一步缩小到所需端口。
3. **开启共享。** 在 Bridge 确认地址并开启共享。等探针行显示端口，再回到 DSH 选择。共享覆盖所有能识别且 SN 唯一的探针，包括以后插入的设备；重连或重启后会恢复。不再需要时先确认没有任务，再暂停共享。

> [!WARNING]
> 管理连接从 Windows 到 DSH，探针数据走反方向。管理连接的认证和加密**不保护 SEGGER 数据端口**。不要关闭防火墙或做公网端口映射。本版不连接公网中继。

**已知问题：** 部分 Windows 环境能列出探针，但持续显示“服务未监听 / 服务未就绪”。已配对不代表服务已启动；有端口也不代表防火墙已放行或目标板已响应。参见 [检查进程与监听端口](bridge/README.md#服务未监听或网页显示服务未就绪)。

## 会话行为与隐私

- **占用提醒不是锁。** 另一个会话仅仅选中同一支探针，不会触发提醒。Linux 上会按需检查同用户的已知 SEGGER 进程、实际打开的 USB 设备或 TCP 连接及会话归属。短操作、外部工具和不可读的进程可能漏检。
- **离线不换板。** 已选探针掉线时保留提醒，不改选其他设备。地址变化后要重选；SN 或端点冲突会取消相关选择。对已离线探针执行“忘记”会清除该 SN 的名称、历史和相关会话选择，不解除电脑配对。
- **AI 能看到什么？** 会话提示包含选中的 SN、状态及适用的私网端点。`local_jlink` 工具可列出探针信息、按要求改名，不能切换探针、配对或修改线路。列表可能包含标签、序列号和地址，不要在标签中写秘密。

<details>
<summary><b>开发与测试</b></summary>

仓库根目录就是 DSH 插件，无构建脚本。Windows 伴侣是独立的 [Rust 项目](bridge/README.md#构建与验证范围)。在与 DSH 兼容的 Node.js、Rust 稳定版和 Linux 环境下，从根目录运行：

```bash
node --test test/*.test.js
cargo test --manifest-path bridge/Cargo.toml --locked
cargo clippy --manifest-path bridge/Cargo.toml --locked --all-targets -- -D warnings
```

设置 `DSH_INSTALL_DIR` 为 DSH 安装根目录可包含宿主和 Node ↔ Rust 回环互通测试。宿主测试使用临时存储并读取内核缓存的 USB 描述符；没有可识别的实体探针时，会跳过对应检查。测试不会烧录目标。Windows 真机至目标板的端到端链路尚未完成验证。

</details>

---

[反馈问题](https://github.com/Mvyvn/dsh-jlink/issues/new)时请附版本和脱敏后的状态，遮住 SN、主机名、地址与配对码。本项目是独立社区插件，不隶属于 DeepSeek 或 SEGGER。
