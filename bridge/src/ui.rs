//! Native Windows front end. Only the message-loop thread owns HWNDs. The window
//! procedure queues commands, so nested Windows calls never reborrow UI state.
use crate::segger::install;
use jlink_bridge::{Action, Device, SharedView, View};
use std::{
    mem::{size_of, zeroed},
    os::windows::ffi::OsStrExt,
    ptr::{null, null_mut},
    sync::mpsc::Sender,
    time::Instant,
};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::*,
        Graphics::Gdi::*,
        System::{LibraryLoader::GetModuleHandleW, Registry::*, Threading::CreateMutexW},
        UI::{
            Controls::{Dialogs::*, *},
            Input::KeyboardAndMouse::{EnableWindow, GetFocus, SetFocus, VK_ESCAPE, VK_RETURN},
            Shell::*,
            WindowsAndMessaging::*,
        },
    },
};

const CLASS: *const u16 = w!("DSH.JLinkBridge.Main.v1");
const TITLE: *const u16 = w!("J-Link Bridge");
const TRAY: u32 = WM_APP + 1;
const COMMAND: u32 = WM_APP + 2;
const SYNC: usize = 1;
const USB: usize = 2;
const OPEN: usize = 10;
const HIDE: usize = 11;
const EXIT: usize = 12;
const STARTUP: usize = 13;
const HEAD: usize = 14;
const INFO: usize = 15;
const STATUS: usize = 16;
const SELECT: usize = 17;
const FOOT: usize = 18;
const RECREATE: usize = 19;
const SHOW_MENU: usize = 20;
static TASKBAR: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
// Contiguous groups are switched together after pairing / forgetting.
const CODE: usize = 100;
const PASTE: usize = 101;
const COMPUTER: usize = 102;
const PAIR: usize = 103;
const CODE_LABEL: usize = 104;
const COMPUTER_LABEL: usize = 105;
const HELP: usize = 106;
const SHARE: usize = 200;
const REFRESH: usize = 201;
const LIST: usize = 202;
const LABEL: usize = 203;
const SAVE: usize = 204;
const FORGET: usize = 205;
const PROBES: usize = 206;
const LABEL_HINT: usize = 207;
const RELAY: usize = 208;
const SERVER_HINT: usize = 209;
const SERVER_PATH: usize = 210;
const BROWSE: usize = 211;
const APPLY_PATH: usize = 212;
const AUTO: usize = 213;

fn shown_dir(view: &View) -> String {
    view.server_dir
        .as_ref()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn not_ready(view: &View) -> bool {
    view.sharing
        && !view.devices.is_empty()
        && view
            .devices
            .iter()
            .all(|d| d.port.is_none() && d.status != "使用中")
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

unsafe fn warn(hwnd: HWND, s: &str) {
    MessageBoxW(hwnd, wide(s).as_ptr(), TITLE, MB_OK | MB_ICONWARNING);
}
unsafe fn confirm(hwnd: HWND, s: &str) -> bool {
    MessageBoxW(
        hwnd,
        wide(s).as_ptr(),
        TITLE,
        MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2,
    ) == IDYES
}

pub struct Instance(HANDLE);
impl Drop for Instance {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

fn tray_launch() -> bool {
    std::env::args_os().skip(1).any(|s| s == "--tray")
}

pub fn claim_instance() -> Option<Instance> {
    unsafe {
        let handle = CreateMutexW(null(), 0, w!("Local\\DSH.JLinkBridge.v1"));
        if handle.is_null() {
            warn(
                null_mut(),
                "无法确认 J-Link Bridge 是否已运行，程序已停止。",
            );
            return None;
        }
        let instance = Instance(handle);
        if GetLastError() != ERROR_ALREADY_EXISTS {
            return Some(instance);
        }
        if !tray_launch() {
            // A concurrent first launch may still be creating its window.
            for _ in 0..20 {
                let hwnd = FindWindowW(CLASS, null());
                if !hwnd.is_null() {
                    let mut pid = 0;
                    GetWindowThreadProcessId(hwnd, &mut pid);
                    if pid != 0 {
                        AllowSetForegroundWindow(pid);
                    }
                    PostMessageW(hwnd, COMMAND, OPEN, 0);
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        }
        None
    }
}

const RUN: *const u16 = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
const VALUE: *const u16 = w!("DSH.JLinkBridge");
unsafe fn startup_enabled() -> bool {
    let mut bytes = 0;
    RegGetValueW(
        HKEY_CURRENT_USER,
        RUN,
        VALUE,
        RRF_RT_REG_SZ,
        null_mut(),
        null_mut(),
        &mut bytes,
    ) == ERROR_SUCCESS
}
// Only called from a direct checkbox click. Do not invoke a shell or elevate.
unsafe fn startup(enable: bool) -> bool {
    if !enable {
        return matches!(
            RegDeleteKeyValueW(HKEY_CURRENT_USER, RUN, VALUE),
            ERROR_SUCCESS | ERROR_FILE_NOT_FOUND
        );
    }
    let Ok(path) = std::env::current_exe() else {
        return false;
    };
    let cmd: Vec<u16> = [b'"' as u16]
        .into_iter()
        .chain(path.as_os_str().encode_wide())
        .chain(wide("\" --tray"))
        .collect();
    cmd.len() <= 260
        && RegSetKeyValueW(
            HKEY_CURRENT_USER,
            RUN,
            VALUE,
            REG_SZ,
            cmd.as_ptr().cast(),
            (cmd.len() * 2) as u32,
        ) == ERROR_SUCCESS
}

unsafe extern "system" fn procedure(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        TRAY => match lp as u32 {
            WM_LBUTTONDBLCLK | WM_USER | 0x401 => {
                // NIN_SELECT, NIN_KEYSELECT
                PostMessageW(hwnd, COMMAND, OPEN, 0);
            }
            WM_RBUTTONUP | WM_CONTEXTMENU => {
                PostMessageW(hwnd, COMMAND, SHOW_MENU, 0);
            }
            _ => (),
        },
        WM_CLOSE => {
            PostMessageW(hwnd, COMMAND, HIDE, 0);
        }
        WM_COMMAND if wp >> 16 == BN_CLICKED as usize => {
            PostMessageW(hwnd, COMMAND, wp & 0xffff, 0);
        }
        WM_NOTIFY if lp != 0 => {
            let n = &*(lp as *const NMHDR);
            if n.idFrom == LIST && n.code == LVN_ITEMCHANGED {
                PostMessageW(hwnd, COMMAND, SELECT, 0);
            }
        }
        WM_DEVICECHANGE => {
            SetTimer(hwnd, USB, 750, None);
            return 1;
        }
        _ if msg != 0 && TASKBAR.get() == Some(&msg) => {
            PostMessageW(hwnd, COMMAND, RECREATE, 0);
        }
        WM_DESTROY => PostQuitMessage(0),
        _ => return DefWindowProcW(hwnd, msg, wp, lp),
    }
    0
}

struct Ui {
    hwnd: HWND,
    font: HFONT,
    title_font: HFONT,
    dpi: i32,
    tray: NOTIFYICONDATAW,
    in_tray: bool,
    current: View,
    selected: Option<(String, String)>,
    pairing: Option<Instant>,
    tx: Sender<Action>,
}

impl Ui {
    fn px(&self, n: i32) -> i32 {
        (n * self.dpi + 48) / 96
    }
    unsafe fn control(&self, id: usize) -> HWND {
        GetDlgItem(self.hwnd, id as i32)
    }
    unsafe fn text(&self, id: usize, s: &str) {
        SetWindowTextW(self.control(id), wide(s).as_ptr());
    }
    unsafe fn read(&self, id: usize) -> String {
        let h = self.control(id);
        let mut buf = vec![0; GetWindowTextLengthW(h) as usize + 1];
        let n = GetWindowTextW(h, buf.as_mut_ptr(), buf.len() as i32);
        String::from_utf16_lossy(&buf[..n as usize])
            .trim()
            .to_owned()
    }
    unsafe fn enable(&self, id: usize, yes: bool) {
        EnableWindow(self.control(id), yes as i32);
    }
    unsafe fn clear_code(&self) {
        self.text(CODE, "");
        SendMessageW(self.control(CODE), EM_EMPTYUNDOBUFFER, 0, 0);
    }
    unsafe fn layout(&self, height: i32) -> Result<(), ()> {
        const STATIC: *const u16 = w!("STATIC");
        const BUTTON: *const u16 = w!("BUTTON");
        const EDIT: *const u16 = w!("EDIT");
        const NO_PREFIX: u32 = 0x80; // SS_NOPREFIX: host and labels may contain '&'.
        let add = |id: usize, class, title: &str, style, (x, y, w, h)| {
            let edge = if class == EDIT || class == WC_LISTVIEWW {
                WS_EX_CLIENTEDGE
            } else {
                0
            };
            let child = CreateWindowExW(
                edge,
                class,
                wide(title).as_ptr(),
                WS_CHILD | style,
                self.px(x),
                self.px(y),
                self.px(w),
                self.px(h),
                self.hwnd,
                id as HMENU,
                GetModuleHandleW(null()),
                null(),
            );
            if child.is_null() {
                return Err(());
            }
            let font = if id == HEAD {
                self.title_font
            } else {
                self.font
            };
            SendMessageW(child, WM_SETFONT, font as usize, 0);
            Ok(())
        };
        let label = |id, title: &str, rect| add(id, STATIC, title, NO_PREFIX, rect);
        let btn = |id, title: &str, rect| add(id, BUTTON, title, WS_TABSTOP, rect);
        let edit = WS_TABSTOP | ES_AUTOHSCROLL as u32;
        label(HEAD, "", (24, 18, 446, 32))?;
        label(INFO, "", (24, 54, 576, 46))?;
        label(
            CODE_LABEL,
            "临时配对码（输入内容已隐藏）",
            (24, 106, 576, 23),
        )?;
        add(
            CODE,
            EDIT,
            "",
            edit | ES_PASSWORD as u32,
            (24, 134, 468, 30),
        )?;
        btn(PASTE, "粘贴", (502, 132, 98, 34))?;
        label(COMPUTER_LABEL, "电脑名称", (24, 182, 576, 22))?;
        add(COMPUTER, EDIT, "", edit, (24, 210, 576, 30))?;
        label(
            HELP,
            "只在局域网内直连，不经过公网中继。配对后需另行开启探针共享。",
            (24, 256, 576, 44),
        )?;
        add(
            PAIR,
            BUTTON,
            "配对",
            WS_TABSTOP | BS_DEFPUSHBUTTON as u32,
            (460, 302, 140, 40),
        )?;
        btn(SHARE, "开启共享", (466, 16, 134, 36))?;
        add(
            RELAY,
            EDIT,
            "",
            WS_TABSTOP | ES_READONLY as u32 | ES_AUTOHSCROLL as u32,
            (24, 99, 576, 26),
        )?;
        label(SERVER_HINT, "服务路径", (24, 140, 76, 25))?;
        add(SERVER_PATH, EDIT, "", edit, (100, 134, 256, 30))?;
        btn(BROWSE, "浏览…", (364, 132, 68, 34))?;
        btn(APPLY_PATH, "保存", (438, 132, 62, 34))?;
        btn(AUTO, "自动查找", (506, 132, 94, 34))?;
        label(PROBES, "", (24, 183, 466, 25))?;
        btn(REFRESH, "刷新", (502, 173, 98, 34))?;
        add(
            LIST,
            WC_LISTVIEWW,
            "",
            WS_TABSTOP | LVS_REPORT | LVS_SINGLESEL | LVS_SHOWSELALWAYS | LVS_NOSORTHEADER,
            (24, 213, 576, height - 423),
        )?;
        label(LABEL_HINT, "探针标签", (24, height - 192, 92, 25))?;
        add(LABEL, EDIT, "", edit, (116, height - 196, 376, 30))?;
        btn(SAVE, "保存标签", (502, height - 198, 98, 34))?;
        label(STATUS, "", (24, height - 148, 576, 62))?;
        add(
            STARTUP,
            BUTTON,
            "当前用户登录时启动，仅在托盘运行",
            WS_TABSTOP | BS_AUTOCHECKBOX as u32,
            (24, height - 79, 346, 32),
        )?;
        btn(FORGET, "解除配对…", (374, height - 77, 112, 36))?;
        btn(HIDE, "隐藏到托盘", (494, height - 77, 106, 36))?;
        label(FOOT, "", (24, height - 32, 576, 24))?;
        for id in [HEAD, INFO, STATUS, STARTUP, HIDE, FOOT] {
            ShowWindow(self.control(id), SW_SHOWNA);
        }
        for (id, max) in [
            (CODE, 2048),
            (COMPUTER, 32),
            (LABEL, 32),
            (SERVER_PATH, 1024),
        ] {
            let h = self.control(id);
            SendMessageW(h, EM_LIMITTEXT, max, 0);
            SendMessageW(
                h,
                EM_SETMARGINS,
                (EC_LEFTMARGIN | EC_RIGHTMARGIN) as usize,
                (self.px(6) * 65537) as isize,
            );
        }
        self.text(COMPUTER, &std::env::var("COMPUTERNAME").unwrap_or_default());
        SendMessageW(
            self.control(STARTUP),
            BM_SETCHECK,
            startup_enabled() as usize,
            0,
        );
        let list = self.control(LIST);
        SendMessageW(
            list,
            LVM_SETEXTENDEDLISTVIEWSTYLE,
            0,
            (LVS_EX_FULLROWSELECT | LVS_EX_DOUBLEBUFFER) as isize,
        );
        for (i, (title, width)) in [
            ("序列号 (SN)", 140),
            ("标签", 176),
            ("端口", 78),
            ("状态", 156),
        ]
        .into_iter()
        .enumerate()
        {
            let mut text = wide(title);
            let col = LVCOLUMNW {
                mask: LVCF_WIDTH | LVCF_TEXT,
                cx: self.px(width),
                pszText: text.as_mut_ptr(),
                ..zeroed()
            };
            if SendMessageW(list, LVM_INSERTCOLUMNW, i, &col as *const _ as isize) == -1 {
                return Err(());
            }
        }
        Ok(())
    }

    unsafe fn rows(&self, devices: &[Device]) {
        let list = self.control(LIST);
        let mut index = 0;
        SendMessageW(list, LVM_DELETEALLITEMS, 0, 0);
        for (i, d) in devices.iter().enumerate() {
            if self.selected.as_ref().is_some_and(|(sn, _)| sn == &d.sn) {
                index = i;
            }
            let port = d.port.map(|p| p.to_string()).unwrap_or_else(|| "—".into());
            let name = if d.name.is_empty() {
                "未命名"
            } else {
                &d.name
            };
            for (j, value) in [d.sn.as_str(), name, port.as_str(), d.status.as_str()]
                .into_iter()
                .enumerate()
            {
                let mut text = wide(value);
                let item = LVITEMW {
                    mask: LVIF_TEXT,
                    iItem: i as i32,
                    iSubItem: j as i32,
                    pszText: text.as_mut_ptr(),
                    ..zeroed()
                };
                let msg = if j == 0 {
                    LVM_INSERTITEMW
                } else {
                    LVM_SETITEMTEXTW
                };
                SendMessageW(list, msg, i, &item as *const _ as isize);
            }
        }
        if !devices.is_empty() {
            let flags = LVIS_SELECTED | LVIS_FOCUSED;
            let item = LVITEMW {
                state: flags,
                stateMask: flags,
                ..zeroed()
            };
            SendMessageW(list, LVM_SETITEMSTATE, index, &item as *const _ as isize);
            SendMessageW(list, LVM_ENSUREVISIBLE, index, 0);
        }
    }

    unsafe fn selection(&mut self) {
        let index = SendMessageW(
            self.control(LIST),
            LVM_GETNEXTITEM,
            usize::MAX,
            LVNI_SELECTED as isize,
        );
        let selected = self
            .current
            .devices
            .get(index as usize)
            .map(|d| (d.sn.clone(), d.name.clone()));
        // Status changes and USB rescans should not erase unsaved edits.
        if self.selected != selected {
            self.text(LABEL, selected.as_ref().map_or("", |(_, s)| s.as_str()));
            self.selected = selected;
        }
        self.enable(LABEL, self.selected.is_some());
        self.enable(SAVE, self.selected.is_some());
    }

    unsafe fn icon(&mut self) {
        let state = match &self.current {
            v if !v.paired => "未配对",
            v if !v.connected => "局域网未连接",
            v if not_ready(v) => "局域网已连接 · 共享未就绪",
            v if v.sharing => "局域网已连接 · 共享已开启",
            _ => "局域网已连接 · 共享已暂停",
        };
        let tip = wide(&format!("J-Link Bridge · {state}"));
        self.tray.szTip[..tip.len()].copy_from_slice(&tip);
        if self.in_tray && Shell_NotifyIconW(NIM_MODIFY, &self.tray) != 0 {
            return;
        }
        self.in_tray = Shell_NotifyIconW(NIM_ADD, &self.tray) != 0;
        if !self.in_tray {
            self.text(HIDE, "退出");
            self.text(FOOT, "托盘暂不可用。关闭窗口将退出 J-Link Bridge。");
            ShowWindow(self.hwnd, SW_SHOWNA);
        } else {
            self.text(HIDE, "隐藏到托盘");
            self.text(
                FOOT,
                "关闭窗口后继续运行。双击托盘图标可重新打开，右键可退出。",
            );
        }
    }

    unsafe fn paint(&mut self, v: View, initial: bool) {
        let switched = initial || v.paired != self.current.paired;
        if switched {
            self.clear_code();
            for id in CODE..=HELP {
                ShowWindow(self.control(id), if v.paired { SW_HIDE } else { SW_SHOWNA });
            }
            for id in SHARE..=AUTO {
                ShowWindow(self.control(id), if v.paired { SW_SHOWNA } else { SW_HIDE });
            }
        }
        if v.paired {
            let link = if v.connected {
                "局域网直连"
            } else {
                "局域网未连接"
            };
            let share = if !v.connected && v.sharing {
                "共享已暂停，重连后恢复"
            } else if not_ready(&v) {
                "共享未就绪"
            } else if v.sharing {
                "共享已开启"
            } else {
                "共享已暂停"
            };
            self.text(HEAD, &format!("{link}  ·  {share}"));
            self.text(
                SHARE,
                if v.sharing {
                    "暂停共享"
                } else {
                    "开启共享…"
                },
            );
            let relay = if v.relay.is_empty() {
                "未配置"
            } else {
                &v.relay
            };
            self.text(
                INFO,
                &format!("DSH 服务：{}\r\n本机：{}", v.host, v.computer),
            );
            self.text(RELAY, &format!("中继（预留，未启用）：{relay}"));
            if switched
                || v.server_dir != self.current.server_dir
                || v.manual_server != self.current.manual_server
            {
                self.text(SERVER_PATH, &shown_dir(&v));
            }
            for id in [BROWSE, APPLY_PATH, AUTO] {
                self.enable(id, !v.sharing);
            }
            SendMessageW(
                self.control(SERVER_PATH),
                EM_SETREADONLY,
                v.sharing as usize,
                0,
            );
            let mode = if v.manual_server { "手动" } else { "自动" };
            self.text(
                PROBES,
                &format!(
                    "本机探针（{}）   ·   {mode}  {}",
                    v.devices.len(),
                    v.server_label
                ),
            );
            if switched || self.current.devices != v.devices {
                self.rows(&v.devices);
            }
        } else {
            self.text(HEAD, "配对 DeepSeek Harness (DSH)");
            self.text(
                INFO,
                concat!(
                    "在 DSH 会话底部点 J-Link → 电脑与线路 → 生成并复制配对码。\r\n",
                    "配对码包含服务地址，有效期 2 分钟，请勿转发。"
                ),
            );
        }
        self.text(STATUS, &v.message);
        if switched || v.message != self.current.message {
            self.pairing = None;
            self.enable(PAIR, true);
        }
        let icon_change = switched
            || self.current.connected != v.connected
            || self.current.sharing != v.sharing
            || not_ready(&self.current) != not_ready(&v);
        self.current = v;
        if self.current.paired {
            self.selection();
        } else {
            self.selected = None;
        }
        if icon_change {
            self.icon();
        }
        if switched && GetForegroundWindow() == self.hwnd {
            SetFocus(self.control(if self.current.paired { LIST } else { CODE }));
        }
    }

    unsafe fn menu(&self) {
        let menu = CreatePopupMenu();
        if menu.is_null() {
            return;
        }
        AppendMenuW(menu, MF_STRING, OPEN, w!("打开 J-Link Bridge"));
        if self.current.paired {
            AppendMenuW(menu, MF_STRING, REFRESH, w!("刷新探针"));
            AppendMenuW(
                menu,
                MF_STRING,
                SHARE,
                if self.current.sharing {
                    w!("暂停共享")
                } else {
                    w!("开启共享…")
                },
            );
        }
        AppendMenuW(menu, MF_SEPARATOR, 0, null());
        AppendMenuW(menu, MF_STRING, EXIT, w!("退出"));
        let mut p = zeroed();
        GetCursorPos(&mut p);
        SetForegroundWindow(self.hwnd);
        let id = TrackPopupMenu(
            menu,
            TPM_RIGHTBUTTON | TPM_RETURNCMD | TPM_NONOTIFY,
            p.x,
            p.y,
            0,
            self.hwnd,
            null(),
        );
        DestroyMenu(menu);
        PostMessageW(self.hwnd, WM_NULL, 0, 0);
        if id != 0 {
            PostMessageW(self.hwnd, COMMAND, id as usize, 0);
        }
    }

    unsafe fn send(&self, action: Action) {
        if self.tx.send(action).is_err() {
            self.text(STATUS, "后台服务已停止，请退出后重新启动 J-Link Bridge。");
        }
    }

    unsafe fn browse(&self) {
        let mut file = [0u16; 1025];
        let dir = wide(&shown_dir(&self.current));
        let mut dialog = OPENFILENAMEW {
            lStructSize: size_of::<OPENFILENAMEW>() as u32,
            hwndOwner: self.hwnd,
            lpstrFile: file.as_mut_ptr(),
            nMaxFile: file.len() as u32,
            lpstrInitialDir: if dir.len() > 1 { dir.as_ptr() } else { null() },
            lpstrFilter: w!("J-Link Remote Server CL\0JLinkRemoteServerCL.exe\0"),
            lpstrTitle: w!("选择 SEGGER 安装目录中的 JLinkRemoteServerCL.exe"),
            Flags: OFN_EXPLORER
                | OFN_NOCHANGEDIR
                | OFN_FILEMUSTEXIST
                | OFN_PATHMUSTEXIST
                | OFN_DONTADDTORECENT
                | OFN_NODEREFERENCELINKS,
            ..zeroed()
        };
        if GetOpenFileNameW(&mut dialog) != 0 {
            self.text(
                SERVER_PATH,
                &String::from_utf16_lossy(
                    &file[..file.iter().position(|c| *c == 0).unwrap_or(file.len())],
                ),
            );
            SetFocus(self.control(APPLY_PATH));
        } else if CommDlgExtendedError() != 0 {
            warn(
                self.hwnd,
                "打开文件选择器失败。也可以直接粘贴 SEGGER 安装目录或完整文件路径。",
            );
        }
    }

    unsafe fn command(&mut self, id: usize) {
        match id {
            OPEN => {
                ShowWindow(self.hwnd, SW_RESTORE);
                SetForegroundWindow(self.hwnd);
                if !self.current.paired {
                    SetFocus(self.control(CODE));
                }
            }
            SHOW_MENU => self.menu(),
            RECREATE => {
                self.in_tray = false;
                self.icon();
            }
            HIDE if self.in_tray => {
                self.clear_code();
                ShowWindow(self.hwnd, SW_HIDE);
            }
            EXIT | HIDE => {
                PostQuitMessage(0);
            }
            STARTUP => {
                let checked =
                    SendMessageW(self.control(STARTUP), BM_GETCHECK, 0, 0) == BST_CHECKED as isize;
                if !startup(checked) {
                    SendMessageW(
                        self.control(STARTUP),
                        BM_SETCHECK,
                        startup_enabled() as usize,
                        0,
                    );
                    warn(
                        self.hwnd,
                        "无法更改当前用户的登录启动项，请检查注册表权限和程序路径长度。",
                    );
                }
            }
            PASTE if !self.current.paired => {
                let code = self.control(CODE);
                SetFocus(code);
                SendMessageW(code, EM_SETSEL, 0, -1);
                SendMessageW(code, WM_PASTE, 0, 0);
                SendMessageW(code, EM_EMPTYUNDOBUFFER, 0, 0);
            }
            PAIR if !self.current.paired && self.pairing.is_none() => {
                let computer = self.read(COMPUTER);
                if computer.is_empty() {
                    self.text(STATUS, "请输入电脑名称。");
                    SetFocus(self.control(COMPUTER));
                    return;
                }
                let code = self.read(CODE);
                if code.is_empty() {
                    self.text(STATUS, "请粘贴 DSH 网页中的临时配对码。");
                    SetFocus(self.control(CODE));
                    return;
                }
                self.clear_code();
                self.enable(PAIR, false);
                self.pairing = Some(Instant::now());
                self.text(STATUS, "正在配对，请稍候…");
                self.send(Action::Pair { code, computer });
            }
            SELECT if self.current.paired => self.selection(),
            SAVE if self.current.paired => {
                if let Some((sn, previous)) = &self.selected {
                    let name = self.read(LABEL);
                    if &name != previous {
                        self.send(Action::Rename {
                            sn: sn.clone(),
                            name,
                            previous: previous.clone(),
                        });
                    }
                }
            }
            REFRESH if self.current.paired => self.send(Action::Refresh),
            BROWSE if self.current.paired && !self.current.sharing => self.browse(),
            AUTO if self.current.paired && !self.current.sharing
                && (!self.current.manual_server || confirm(self.hwnd, "清除手动指定的服务路径，恢复自动查找？不会删除文件或解除配对。")) => {
                self.text(SERVER_PATH, &shown_dir(&self.current));
                self.send(Action::SetServer(None));
            }
            APPLY_PATH if self.current.paired && !self.current.sharing => {
                let Some(path) = install::cli_path(&self.read(SERVER_PATH)) else {
                    warn(self.hwnd, "请粘贴本地 SEGGER 安装目录或 JLinkRemoteServerCL.exe 的完整路径，不要附加命令参数。");
                    return;
                };
                if confirm(self.hwnd, &format!("保存以下命令行服务？\n\n{}\n\n仅选择你信任的 SEGGER 安装。保存不会启动服务，开启共享后才会运行。", path.display())) {
                    self.send(Action::SetServer(Some(path)));
                }
            }
            SHARE if self.current.paired => {
                if self.current.sharing {
                    self.send(Action::SetSharing(false));
                } else if self.read(SERVER_PATH) != shown_dir(&self.current) &&
                    install::cli_path(&self.read(SERVER_PATH)).is_none_or(|path| Some(path) != install::cli_path(&shown_dir(&self.current))) {
                    warn(self.hwnd, "服务路径有未保存的更改。请先点“保存”，或点“自动查找”取消修改。");
                } else if confirm(
                    self.hwnd,
                    &format!(
                        concat!(
                    "允许 DSH（{}）通过局域网使用本机探针？\n\n",
                    "请确认 Windows 网络为“专用网络”，并在 Windows 防火墙中仅允许 DSH 内网主机",
                     "访问 SEGGER 官方 J-Link Remote Server（TCP 19020、19022–19051）。实际端口见探针列表。\n\n",
                     "不会自动放宽防火墙，不使用公网中继。授权会保存在本机，重连后恢复，可随时暂停。确认已设置并开启共享？"
                ),
                        self.current.host
                    ),
                ) {
                    self.send(Action::SetSharing(true));
                }
            }
            FORGET if self.current.paired && confirm(
                    self.hwnd,
                    "解除本机与 DSH 的配对并停止共享？\n再次连接需要从网页复制新的配对码。",
                ) => {
                    self.send(Action::Forget);
            }
            _ => (),
        }
    }

    unsafe fn messages(&mut self, view: &SharedView) {
        let mut msg: MSG = zeroed();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            match msg.message {
                COMMAND if msg.hwnd == self.hwnd => self.command(msg.wParam),
                WM_TIMER if msg.hwnd == self.hwnd && msg.wParam == USB => {
                    KillTimer(self.hwnd, USB);
                    self.send(Action::Refresh);
                }
                WM_TIMER if msg.hwnd == self.hwnd && msg.wParam == SYNC => {
                    // Read the in-memory snapshot only. Never hold the lock across a Win32 call.
                    let change = view
                        .try_lock()
                        .ok()
                        .and_then(|v| (*v != self.current).then(|| v.clone()));
                    if let Some(v) = change {
                        self.paint(v, false);
                    }
                    // Identical consecutive failures may not change the worker snapshot.
                    if self.pairing.is_some_and(|t| t.elapsed().as_secs() >= 12) {
                        self.pairing = None;
                        self.enable(PAIR, true);
                        self.text(
                            STATUS,
                            if self.current.message.is_empty() {
                                "尚未完成配对，请检查局域网连接和配对码有效期。"
                            } else {
                                &self.current.message
                            },
                        );
                    }
                }
                WM_KEYDOWN if msg.wParam == VK_ESCAPE as usize => self.command(HIDE),
                WM_KEYDOWN
                    if msg.wParam == VK_RETURN as usize
                        && GetFocus() == self.control(SERVER_PATH) =>
                {
                    self.command(APPLY_PATH)
                }
                WM_KEYDOWN
                    if msg.wParam == VK_RETURN as usize
                        && [CODE, COMPUTER, LABEL]
                            .iter()
                            .any(|id| self.control(*id) == GetFocus()) =>
                {
                    self.command(if self.current.paired { SAVE } else { PAIR });
                }
                _ => {
                    if IsDialogMessageW(self.hwnd, &msg) == 0 {
                        TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                }
            }
        }
    }
}

unsafe fn window(view: SharedView, tx: Sender<Action>) -> Result<(), ()> {
    SetProcessDPIAware();
    let instance = GetModuleHandleW(null());
    // Win32 MAKEINTRESOURCEW(1): this is a numeric resource ID, not a pointer to a string.
    let mut icon = LoadIconW(instance, std::ptr::without_provenance(1));
    if icon.is_null() {
        icon = LoadIconW(null_mut(), IDI_APPLICATION);
    }
    let class = WNDCLASSW {
        lpfnWndProc: Some(procedure),
        hInstance: instance,
        hIcon: icon,
        hCursor: LoadCursorW(null_mut(), IDC_ARROW),
        hbrBackground: (COLOR_BTNFACE + 1) as HBRUSH,
        lpszClassName: CLASS,
        ..zeroed()
    };
    let common = INITCOMMONCONTROLSEX {
        dwSize: size_of::<INITCOMMONCONTROLSEX>() as u32,
        dwICC: ICC_LISTVIEW_CLASSES,
    };
    if InitCommonControlsEx(&common) == 0 || RegisterClassW(&class) == 0 {
        return Err(());
    }
    TASKBAR.get_or_init(|| RegisterWindowMessageW(w!("TaskbarCreated")));
    let dc = GetDC(null_mut());
    let dpi = GetDeviceCaps(dc, LOGPIXELSY as i32).max(96);
    ReleaseDC(null_mut(), dc);
    let mut work: RECT = zeroed();
    if SystemParametersInfoW(SPI_GETWORKAREA, 0, (&mut work as *mut RECT).cast(), 0) == 0 {
        work.right = GetSystemMetrics(SM_CXSCREEN);
        work.bottom = GetSystemMetrics(SM_CYSCREEN);
    }
    let height = ((work.bottom - work.top) * 96 / dpi - 64).clamp(500, 568);
    let style = WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN;
    let mut area = RECT {
        left: 0,
        top: 0,
        right: (624 * dpi + 48) / 96,
        bottom: (height * dpi + 48) / 96,
    };
    AdjustWindowRect(&mut area, style, 0);
    let width = area.right - area.left;
    let outer = area.bottom - area.top;
    let hwnd = CreateWindowExW(
        0,
        CLASS,
        TITLE,
        style,
        work.left + ((work.right - work.left - width) / 2).max(0),
        work.top + ((work.bottom - work.top - outer) / 2).max(0),
        width,
        outer,
        null_mut(),
        null_mut(),
        instance,
        null(),
    );
    if hwnd.is_null() {
        return Err(());
    }
    let make_font = |size: i32, weight| {
        CreateFontW(
            -(size * dpi + 48) / 96,
            0,
            0,
            0,
            weight,
            0,
            0,
            0,
            DEFAULT_CHARSET as u32,
            0,
            0,
            0,
            0,
            w!("Microsoft YaHei UI"),
        )
    };
    let mut ui = Ui {
        hwnd,
        font: make_font(15, 400),
        title_font: make_font(21, 600),
        dpi,
        tray: NOTIFYICONDATAW {
            cbSize: size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: hwnd,
            uID: 1,
            uFlags: NIF_ICON | NIF_MESSAGE | NIF_TIP,
            uCallbackMessage: TRAY,
            hIcon: icon,
            ..zeroed()
        },
        in_tray: false,
        current: View::default(),
        selected: None,
        pairing: None,
        tx,
    };
    let ready = ui.layout(height).is_ok() && SetTimer(hwnd, SYNC, 500, None) != 0;
    if ready {
        let initial = view.lock().unwrap_or_else(|p| p.into_inner()).clone();
        let hidden = tray_launch();
        ui.paint(initial, true);
        if !hidden {
            ShowWindow(hwnd, SW_SHOW);
            if GetForegroundWindow() == hwnd {
                SetFocus(ui.control(if ui.current.paired { LIST } else { CODE }));
            }
        }
        ui.messages(&view);
        Shell_NotifyIconW(NIM_DELETE, &ui.tray);
    }
    DestroyWindow(hwnd);
    DeleteObject(ui.font);
    DeleteObject(ui.title_font);
    ready.then_some(()).ok_or(())
}

pub fn run(view: SharedView, tx: Sender<Action>) {
    unsafe {
        if window(view, tx.clone()).is_err() {
            warn(null_mut(), "无法初始化 J-Link Bridge 窗口，程序将退出。");
        }
    }
    let _ = tx.send(Action::Quit);
}
