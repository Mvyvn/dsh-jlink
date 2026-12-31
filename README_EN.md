[![DSH J-Link Session Selector · Local USB and direct LAN](https://cdn.jsdelivr.net/gh/Mvyvn/dsh-jlink@aae41d74155bdfa94c4d9960b19a05e34c649498/artwork/cover.jpg)](artwork/cover.jpg)

<p align="center">
  <a href="https://github.com/deepseek-ai/deepseek-harness"><img alt="DeepSeek Harness Web" src="https://img.shields.io/badge/DSH-Web-4D6BFE?style=flat-square"></a>
  <a href="https://github.com/Mvyvn/dsh-jlink/releases/tag/v1.1.1"><img alt="Selector 1.1.1" src="https://img.shields.io/badge/Selector-1.1.1-08796e?style=flat-square"></a>
  <a href="bridge/README.md"><img alt="Windows Bridge 0.1.1 preview" src="https://img.shields.io/badge/Bridge-0.1.1%20preview-92621a?style=flat-square"></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <b>English</b>　｜　<a href="#install">Install</a> · <a href="#windows-bridge">Windows Bridge</a> · <a href="https://github.com/Mvyvn/dsh-jlink/releases/tag/v1.1.1">Downloads &amp; checksums</a>
</p>

# J-Link session selector for DSH

One J-Link is wired to your motor bench. Another is on the sensor board across the room. Pick a probe below the composer in each [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) session instead of pasting a serial number into every conversation.

**Names follow the serial. Selections stay with the session.** The plugin gives the AI the relevant USB serial or direct LAN endpoint. Selecting a probe does not attach, reset, flash, or reserve hardware.

[![Illustration with fictional data: a local USB probe and a sensor board selected over the LAN.](https://cdn.jsdelivr.net/gh/Mvyvn/dsh-jlink@v1.1.1/artwork/guide-en.png)](artwork/guide-en.png)

## Install

Use **DSH Web on Linux**, tested with `0.3.0-rc.3`. The host must be able to read `/sys/bus/usb/devices` even when all probes are on Windows. Sessions using a separate remote tool execution host are not supported.

In **Plugins → Add plugin**, install and enable the GitHub repository:

```text
https://github.com/Mvyvn/dsh-jlink
```

Alternatively, download the [1.1.1 plugin archive](https://github.com/Mvyvn/dsh-jlink/releases/download/v1.1.1/mvyvn-dsh-jlink-1.1.1.tgz) to the Linux host and run the following in the download directory:

```bash
dsh plugin --profile web add ./mvyvn-dsh-jlink-1.1.1.tgz
```

Pick one method. Remove the old `@local/jlink-selector` bundle before installing this one. Restart or refresh if prompted, then look for **J-Link** at the bottom left of a writable main session.

## Pick a probe

| Where is the probe? | What to do |
| :-- | :-- |
| **On the Linux host** | Open **J-Link → DSH host USB**, match the serial, name the probe with the pencil, and select the row. No Bridge required. |
| **On a Windows PC** | Download [Bridge 0.1.1 for Windows x64](https://github.com/Mvyvn/dsh-jlink/releases/download/v1.1.1/J-Link-Bridge-Windows-x64-v0.1.1.zip). Follow the steps below, then select the row under **Direct LAN**. |

To check the session without touching hardware, ask:

> Report only this session’s selected J-Link, connection type and status. Do not connect, debug, reset or flash.

Subagents follow the main session. A new fork starts with no selection. Always check the wiring: a probe serial cannot identify the board attached to it.

## Windows Bridge

Use a **trusted private IPv4 subnet**. On Windows 10/11 x64, install the USB driver and [SEGGER software](https://www.segger.com/downloads/jlink/) separately. [Remote Server CL](https://kb.segger.com/J-Link_Remote_Server) needs `-USB` support (V8.20 or newer). This unsigned preview includes no SEGGER binaries. The tray app’s UI is in Chinese.

1. **Pair.** In **J-Link → Computers & routes**, choose a private address that the Linux DSH server actually listens on. A loopback-only listener behind a web proxy is insufficient. Generate the single-use code over HTTPS and paste it into Bridge within two minutes. Click **配对**. Never share the code in chat.
2. **Restrict inbound traffic.** Sharing starts paused. On Windows, allow only the actual `JLinkRemoteServerCL.exe` on the Private profile, from **the single private IP of the DSH host**. Limit inbound TCP to `19020,19022-19051` (excluding `19021`) or a smaller required set. Check for broader existing rules.
3. **Enable sharing.** Confirm the DSH address and click **开启共享**. Wait for a port beside the probe before selecting it in DSH. Sharing covers all recognized probes with unique serials, including newly attached ones, and resumes across reconnects and restarts. When idle, click **暂停共享** to pause it.

> [!WARNING]
> Windows connects to DSH for management. Probe traffic runs in the opposite direction. Management authentication and encryption **do not protect SEGGER’s data ports**. Never forward them to the internet or disable the firewall. No public relay is used.

**Known issue:** Some Windows systems enumerate the probe but report “服务未监听” (not listening) or “服务未就绪” (not ready). Verify the installed Remote Server path, process and listening port using the [read-only PowerShell checks](bridge/README.md#服务未监听或网页显示服务未就绪). A reported listener does not verify firewall reachability or the target board.

## Behavior and privacy

- **Busy is advisory.** Another saved selection alone does not trigger it. On Linux the plugin looks for a recognized same-user SEGGER process belonging to another running session with a matching open USB device or established TCP connection. Short operations or external programs can be missed.
- **No silent fallback.** An offline selection stays visible. An address change requires reselection. Conflicting serials or endpoints clear affected choices. Forgetting an offline probe removes its name, history and associated selections, not the PC pairing.
- **Model visibility.** The session context includes the serial, status and applicable private endpoint. The `local_jlink` tool can list probes and rename them on request, but cannot select a probe, pair a computer or change routes. Lists may include labels, serials and addresses. Keep secrets out of labels.

<details>
<summary><b>Development and testing</b></summary>

The repository root is a ready-to-use DSH bundle. The [Rust companion](bridge/) builds separately. With Linux, a DSH-compatible Node.js and stable Rust, run:

```bash
node --test test/*.test.js
cargo test --manifest-path bridge/Cargo.toml --locked
cargo clippy --manifest-path bridge/Cargo.toml --locked --all-targets -- -D warnings
```

Point `DSH_INSTALL_DIR` at the DSH installation root to include the host and Node ↔ Rust loopback checks. Host tests use temporary storage and read cached USB descriptors, skipping the physical descriptor check if no unambiguous probe is present. Tests do not flash targets. The end-to-end path from a physical Windows PC to a target board remains unverified.

</details>

---

[Report an issue](https://github.com/Mvyvn/dsh-jlink/issues/new) with versions and redacted status text. Remove serials, hostnames, addresses and codes. This independent community plugin is not affiliated with DeepSeek or SEGGER.
