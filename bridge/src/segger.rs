//! Windows-only adapter. No J-Link API calls or network probes. LAN access
//! control belongs to the local operator/firewall, not to Remote Server.
#[path = "install.rs"]
pub mod install;
#[path = "segger_rules.rs"]
mod rules;

use jlink_bridge::Device;
use std::{
    collections::BTreeMap,
    ffi::{OsStr, OsString},
    fs, io,
    mem::{size_of, zeroed},
    os::windows::{
        ffi::OsStrExt,
        fs::MetadataExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    ptr::{null, null_mut},
    thread,
    time::Duration,
};
use windows_sys::{
    core::w,
    Win32::{
        Devices::{DeviceAndDriverInstallation::*, Properties::*},
        Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_NO_MORE_ITEMS, WAIT_TIMEOUT},
        NetworkManagement::IpHelper::*,
        Networking::WinSock::AF_INET,
        Storage::FileSystem::{
            GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
            FILE_ATTRIBUTE_REPARSE_POINT, VS_FIXEDFILEINFO,
        },
        System::{JobObjects::*, Threading::*},
    },
};

struct Devices(HDEVINFO);
impl Drop for Devices {
    fn drop(&mut self) {
        unsafe {
            SetupDiDestroyDeviceInfoList(self.0);
        }
    }
}

fn property(set: HDEVINFO, info: &SP_DEVINFO_DATA, key: &DEVPROPKEY) -> Option<String> {
    let mut text = [0u16; 512];
    let mut kind = 0;
    let ok = unsafe {
        SetupDiGetDevicePropertyW(
            set,
            info,
            key,
            &mut kind,
            text.as_mut_ptr().cast(),
            size_of_val(&text) as _,
            null_mut(),
            0,
        )
    };
    if ok == 0 || kind != DEVPROP_TYPE_STRING {
        return None;
    }
    Some(String::from_utf16_lossy(
        &text[..text.iter().position(|&c| c == 0)?],
    ))
}

fn usb() -> io::Result<BTreeMap<u32, usize>> {
    let handle = unsafe {
        SetupDiGetClassDevsW(
            null(),
            w!("USB"),
            null_mut(),
            DIGCF_PRESENT | DIGCF_ALLCLASSES,
        )
    };
    if handle == -1 {
        return Err(io::Error::last_os_error());
    }
    let set = Devices(handle);
    let mut nodes = Vec::new();
    for index in 0.. {
        let mut info: SP_DEVINFO_DATA = unsafe { zeroed() };
        info.cbSize = size_of::<SP_DEVINFO_DATA>() as _;
        if unsafe { SetupDiEnumDeviceInfo(set.0, index, &mut info) } == 0 {
            let err = io::Error::last_os_error();
            if err.raw_os_error() == Some(ERROR_NO_MORE_ITEMS as _) {
                break;
            }
            return Err(err);
        }
        let mut id = [0u16; 512];
        if unsafe {
            SetupDiGetDeviceInstanceIdW(set.0, &info, id.as_mut_ptr(), id.len() as _, null_mut())
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        let id = String::from_utf16_lossy(&id)
            .trim_end_matches('\0')
            .to_ascii_uppercase();
        if !id.starts_with(r"USB\VID_1366&PID_") {
            continue;
        }
        let is_link = [
            DEVPKEY_Device_BusReportedDeviceDesc,
            DEVPKEY_Device_DeviceDesc,
        ]
        .iter()
        .any(|key| {
            property(set.0, &info, key)
                .as_deref()
                .is_some_and(rules::link_description)
        });
        let parent = if id.contains("&MI_") {
            property(set.0, &info, &DEVPKEY_Device_Parent).map(|s| s.to_ascii_uppercase())
        } else {
            None
        };
        nodes.push((id, is_link, parent));
    }
    Ok(rules::probes(nodes))
}

fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain([0]).collect()
}

fn file_version(path: &Path) -> Option<VS_FIXEDFILEINFO> {
    let name = wide(path.as_os_str());
    unsafe {
        let size = GetFileVersionInfoSizeW(name.as_ptr(), null_mut());
        if !(1..=1_048_576).contains(&size) {
            return None;
        }
        let mut data = vec![0u8; size as usize];
        let mut ptr = null_mut();
        let mut len = 0;
        if GetFileVersionInfoW(name.as_ptr(), 0, size, data.as_mut_ptr().cast()) == 0
            || VerQueryValueW(data.as_ptr().cast(), w!("\\"), &mut ptr, &mut len) == 0
            || ptr.is_null()
            || len < size_of::<VS_FIXEDFILEINFO>() as u32
        {
            return None;
        }
        let info = ptr.cast::<VS_FIXEDFILEINFO>().read_unaligned();
        (info.dwSignature == 0xfeef04bd).then_some(info)
    }
}

fn plain(path: &Path, dir: bool) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| {
        m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
            && if dir { m.is_dir() } else { m.is_file() }
    })
}

struct Server {
    _job: OwnedHandle,
    process: OwnedHandle,
    pid: u32,
    port: u16,
}
impl Server {
    fn launch(exe: &Path, sn: u32, port: u16) -> Option<Self> {
        // https://kb.segger.com/J-Link_Remote_Server : direct mode by
        // default. Never pass -UseTunnel or any user-provided switches.
        let cwd = wide(exe.parent()?.as_os_str());
        let mut command = OsString::from("\"");
        command.push(exe);
        command.push(format!("\" -USB {sn} -Port {port}"));
        let mut command = wide(&command);
        let app = wide(exe.as_os_str());
        unsafe {
            let raw = CreateJobObjectW(null(), null());
            if raw.is_null() {
                return None;
            }
            let job = OwnedHandle::from_raw_handle(raw);
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                raw,
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of_val(&limits) as _,
            ) == 0
            {
                return None;
            }
            // Start suspended so even a bridge crash before assignment can't
            // leave a running listener outside the kill-on-close job.
            let mut startup: STARTUPINFOW = zeroed();
            startup.cb = size_of_val(&startup) as _;
            let mut pi: PROCESS_INFORMATION = zeroed();
            if CreateProcessW(
                app.as_ptr(),
                command.as_mut_ptr(),
                null(),
                null(),
                0,
                CREATE_NO_WINDOW | CREATE_SUSPENDED,
                null(),
                cwd.as_ptr(),
                &startup,
                &mut pi,
            ) == 0
            {
                return None;
            }
            let process = OwnedHandle::from_raw_handle(pi.hProcess);
            let _thread = OwnedHandle::from_raw_handle(pi.hThread);
            if AssignProcessToJobObject(raw, pi.hProcess) == 0
                || ResumeThread(pi.hThread) == u32::MAX
            {
                TerminateProcess(pi.hProcess, 1);
                return None;
            }
            Some(Self {
                _job: job,
                process,
                pid: pi.dwProcessId,
                port,
            })
        }
    }
    fn live(&self) -> bool {
        unsafe { WaitForSingleObject(self.process.as_raw_handle(), 0) == WAIT_TIMEOUT }
    }
}

// Only publish wildcard IPv4 listeners with a unique owning PID. Some
// single-client servers close their listener while serving an active client:
// do not interrupt that session, but do not advertise a missing listener.
#[derive(Default)]
struct Ports {
    listeners: BTreeMap<u16, u32>,
    active: std::collections::BTreeSet<(u16, u32)>,
}
fn tcp_ports() -> Result<Ports, String> {
    let mut bytes = 4096;
    for _ in 0..4 {
        let mut data = vec![0u32; (bytes as usize).div_ceil(4)];
        let status = unsafe {
            GetExtendedTcpTable(
                data.as_mut_ptr().cast(),
                &mut bytes,
                0,
                AF_INET as _,
                TCP_TABLE_OWNER_PID_ALL,
                0,
            )
        };
        if status == ERROR_INSUFFICIENT_BUFFER {
            continue;
        }
        if status != 0 {
            return Err(format!("无法读取监听端口 ({status})"));
        }
        let n = data[0] as usize;
        if n > size_of_val(&data[1..]) / size_of::<MIB_TCPROW_OWNER_PID>() {
            break;
        }
        // MIB_TCPTABLE_OWNER_PID is a DWORD count followed by DWORD-aligned rows.
        let rows = unsafe {
            std::slice::from_raw_parts(data[1..].as_ptr().cast::<MIB_TCPROW_OWNER_PID>(), n)
        };
        let mut ports = Ports::default();
        for row in rows {
            let port = u16::from_be(row.dwLocalPort as u16);
            if !(19020..=19051).contains(&port) {
                continue;
            }
            if row.dwState == MIB_TCP_STATE_ESTAB as u32 {
                ports.active.insert((port, row.dwOwningPid));
            }
            if row.dwState != MIB_TCP_STATE_LISTEN as u32 {
                continue;
            }
            let pid = if row.dwLocalAddr == 0 {
                row.dwOwningPid
            } else {
                0
            };
            ports
                .listeners
                .entry(port)
                .and_modify(|v| *v = 0)
                .or_insert(pid);
        }
        return Ok(ports);
    }
    Err("监听端口表变化，请刷新".into())
}

#[derive(Default)]
pub struct Manager {
    slots: BTreeMap<u32, u16>,
    servers: BTreeMap<u32, Server>,
    pub report: install::Report,
}
impl Manager {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn stop(&mut self) {
        self.servers.clear();
    }
    pub fn choose(&mut self, path: Option<PathBuf>) -> Result<(), &'static str> {
        if !self.servers.is_empty() {
            return Err("请先暂停共享。");
        }
        install::choose(path)?;
        self.report = install::locate().0;
        Ok(())
    }
    pub fn refresh(&mut self, sharing: bool) -> Result<Vec<Device>, String> {
        if !sharing {
            self.stop();
        }
        let result = self.update(sharing);
        if result.is_err() {
            self.stop();
        }
        result
    }
    fn update(&mut self, sharing: bool) -> Result<Vec<Device>, String> {
        let counts = usb().map_err(|e| format!("USB 枚举失败：{e}"))?;
        self.servers.retain(|sn, _| counts.get(sn) == Some(&1));
        let mut devices = Vec::new();
        let mut pending = Vec::new();
        let mut started = false;
        let mut ports = Ports::default();
        let need_server = sharing
            && counts
                .iter()
                .any(|(sn, &n)| n == 1 && !self.servers.contains_key(sn));
        let exe = if need_server || self.report.label.is_empty() {
            let (report, candidate) = install::locate();
            self.report = report;
            candidate
        } else {
            None
        };
        if sharing && counts.values().any(|&n| n == 1) {
            ports = tcp_ports()?;
        }
        for (sn, n) in counts {
            let mut device = Device {
                sn: sn.to_string(),
                ..Device::default()
            };
            if n > 1 {
                device.status = "序列号冲突".into();
                devices.extend(vec![device; n]);
                continue;
            }
            device.status = if !sharing {
                "已连接"
            } else if self.servers.contains_key(&sn) {
                "检查中"
            } else if let Some(exe) = &exe {
                match rules::slot(&mut self.slots, sn) {
                    None => "端口已用完",
                    Some(port) if ports.listeners.contains_key(&port) => "端口占用",
                    Some(port) => {
                        if let Some(server) = Server::launch(&exe.path, sn, port) {
                            self.servers.insert(sn, server);
                            started = true;
                            "启动中"
                        } else {
                            "服务启动失败"
                        }
                    }
                }
            } else {
                &self.report.label
            }
            .into();
            if self.servers.contains_key(&sn) {
                pending.push((sn, devices.len()));
            }
            devices.push(device);
        }
        // Batch startup delay across all probes, not per device.
        if started {
            for _ in 0..20 {
                thread::sleep(Duration::from_millis(50));
                ports = tcp_ports()?;
                if self
                    .servers
                    .values()
                    .all(|s| ports.listeners.contains_key(&s.port) || !s.live())
                {
                    break;
                }
            }
        }
        for (sn, i) in pending {
            let server = &self.servers[&sn];
            let owner = ports.listeners.get(&server.port);
            if owner == Some(&server.pid) && server.live() {
                devices[i].port = Some(server.port);
                devices[i].status = "共享中".into();
            } else if owner.is_none()
                && ports.active.contains(&(server.port, server.pid))
                && server.live()
            {
                devices[i].status = "使用中".into();
            } else {
                self.servers.remove(&sn);
                devices[i].status = "服务未监听".into();
            }
        }
        Ok(devices)
    }
}
impl Drop for Manager {
    fn drop(&mut self) {
        self.stop();
    }
}
