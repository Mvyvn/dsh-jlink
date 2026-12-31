//! Locate SEGGER's command-line server without running it, opening a probe or
//! following PATH. The GUI can identify a folder but is never a launch target.
use super::{file_version, plain, rules, wide};
use crate::store::{self, ServerPin};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    fs::{self, File},
    io::Read,
    os::windows::{ffi::OsStringExt, fs::OpenOptionsExt},
    path::{Component, Path, PathBuf, Prefix},
    ptr::null_mut,
};
use windows_sys::Win32::{
    Storage::FileSystem::{GetBinaryTypeW, GetDriveTypeW, FILE_SHARE_READ},
    System::WindowsProgramming::{DRIVE_FIXED, SCS_32BIT_BINARY, SCS_64BIT_BINARY},
    UI::Shell::{SHGetFolderPathW, CSIDL_PROFILE, CSIDL_PROGRAM_FILES, CSIDL_PROGRAM_FILESX86},
};

const CLI: &str = "JLinkRemoteServerCL.exe";
const GUI: &str = "JLinkRemoteServer.exe";
const MISSING: &str = "未找到命令行服务";
const GUI_ONLY: &str = "仅找到图形版";
const USER_INSTALL: &str = "待确认用户安装";
const BAD_PATH: &str = "路径不可用";
const REPLACED: &str = "服务文件已变更";
const INVALID: &str = "服务文件无效";
const PREF_ERROR: &str = "服务设置不可读";

#[derive(Default)]
pub struct Report {
    pub label: String,
    pub dir: Option<PathBuf>,
    pub manual: bool,
    pub issue: Option<&'static str>,
}

pub fn help(issue: &str) -> &'static str {
    match issue {
        USER_INSTALL => "发现当前用户安装的服务。请先暂停共享，核对“服务路径”中建议的目录，再点“保存”。",
        GUI_ONLY => "该目录只有图形版，未找到 JLinkRemoteServerCL.exe。请先暂停共享，再选择命令行服务所在目录。",
        rules::TOO_OLD => "命令行服务低于 V8.20，不能按 SN 选择。请在暂停共享时选择较新的版本。",
        rules::UNKNOWN => "无法确认该命令行程序支持按 SN 选择（-USB），未启动。请选用完整的 V8.20 或更高版本。",
        REPLACED => "所选服务文件已变更。请先暂停共享，核对软件来源后重新选择。",
        BAD_PATH => "服务路径无效或不可读。请从本机固定磁盘的真实安装目录重新选择，不支持网络盘或目录链接。",
        INVALID => "不是可用的 Windows 命令行服务。请选择原装的 JLinkRemoteServerCL.exe。",
        PREF_ERROR => "无法读取本机服务设置。请先暂停共享，再点“自动查找”或重新选择。",
        _ => "未找到 JLinkRemoteServerCL.exe。暂停共享后，在“服务路径”填安装目录或完整文件路径，再点“保存”。",
    }
}

// Explorer's “Copy as path” includes quotes. Do not expand variables, accept
// arguments, access a network location, or interpret the field as a command.
pub fn cli_path(input: &str) -> Option<PathBuf> {
    let raw = input.trim();
    let text = raw
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(raw);
    if text.contains(['"', '\0']) || text.chars().any(char::is_control) {
        return None;
    }
    let selected = Path::new(text);
    if !selected.is_absolute()
        || !matches!(selected.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
    {
        return None;
    }
    let name = selected.file_name()?.to_str()?;
    if name.eq_ignore_ascii_case(CLI) || name.eq_ignore_ascii_case(GUI) {
        Some(selected.with_file_name(CLI))
    } else if name.to_ascii_lowercase().ends_with(".exe") {
        None
    } else {
        Some(selected.join(CLI))
    }
}

fn local_dir(dir: &Path) -> bool {
    let mut parts = dir.components();
    let Some(Component::Prefix(prefix)) = parts.next() else {
        return false;
    };
    if !matches!(prefix.kind(), Prefix::Disk(_)) || parts.next() != Some(Component::RootDir) {
        return false;
    }
    let mut here = PathBuf::from(prefix.as_os_str());
    here.push(r"\");
    if unsafe { GetDriveTypeW(wide(here.as_os_str()).as_ptr()) } != DRIVE_FIXED {
        return false;
    }
    for part in parts {
        let Component::Normal(name) = part else {
            return false;
        };
        if name
            .to_str()
            .is_none_or(|n| n.contains([':', '"', '\0']) || n.ends_with([' ', '.']))
        {
            return false;
        }
        here.push(name);
        if !plain(&here, true) {
            return false;
        }
    }
    true
}

pub struct Checked {
    pub path: PathBuf,
    version: Option<rules::Version>,
    digest: [u8; 32],
    // No writers or deletions between checking the image and CreateProcessW.
    _guard: File,
}

// The names of these specific Remote Server switches are only a compatibility
// check, not a signature. Never execute an arbitrary binary to query its help.
fn inspect(path: &Path) -> Result<Checked, &'static str> {
    let dir = path.parent().ok_or(BAD_PATH)?;
    if path
        .file_name()
        .is_none_or(|n| !n.eq_ignore_ascii_case(CLI))
        || !local_dir(dir)
    {
        return Err(BAD_PATH);
    }
    if !plain(path, false) {
        return Err(if plain(&dir.join(GUI), false) {
            GUI_ONLY
        } else {
            MISSING
        });
    }
    let mut file = File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(path)
        .map_err(|_| BAD_PATH)?;
    if file.metadata().map_err(|_| BAD_PATH)?.len() > 32 * 1024 * 1024 {
        return Err(INVALID);
    }
    let mut kind = 0;
    if unsafe { GetBinaryTypeW(wide(path.as_os_str()).as_ptr(), &mut kind) } == 0
        || !matches!(kind, SCS_32BIT_BINARY | SCS_64BIT_BINARY)
    {
        return Err(INVALID);
    }
    let info = file_version(path);
    let version = info
        .as_ref()
        .and_then(|v| rules::resource_version(v.dwFileVersionMS, v.dwFileVersionLS));
    let product = info
        .as_ref()
        .and_then(|v| rules::resource_version(v.dwProductVersionMS, v.dwProductVersionLS));
    let folder = dir
        .file_name()
        .and_then(|n| n.to_str())
        .and_then(rules::directory_version);
    let mut digest = Sha256::new();
    let mut buf = vec![0; 65536];
    let mut carry = 0;
    let mut options = [false; 3];
    loop {
        let count = file.read(&mut buf[carry..]).map_err(|_| BAD_PATH)?;
        if count == 0 {
            break;
        }
        let end = carry + count;
        digest.update(&buf[carry..end]);
        if version.is_none() && product.is_none() {
            for (found, name) in options.iter_mut().zip(["-USB", "-Port", "-UseTunnel"]) {
                if !*found {
                    *found = rules::has_option(&buf[..end], name);
                }
            }
        }
        carry = end.min(32);
        buf.copy_within(end - carry..end, 0);
    }
    let version = rules::compatible(version, product, folder, options.iter().all(|v| *v))?;
    Ok(Checked {
        path: path.into(),
        version,
        digest: digest.finalize().into(),
        _guard: file,
    })
}

pub fn choose(path: Option<PathBuf>) -> Result<(), &'static str> {
    let pin = if let Some(path) = path {
        let checked = inspect(&path).map_err(help)?;
        Some(ServerPin {
            path,
            digest: checked.digest,
        })
    } else {
        None
    };
    store::save_server(pin.as_ref()).map_err(|_| "无法保存服务位置，请检查当前用户的注册表权限。")
}

fn known_dir(id: u32) -> Option<PathBuf> {
    let mut root = [0u16; 260];
    if unsafe { SHGetFolderPathW(null_mut(), id as _, null_mut(), 0, root.as_mut_ptr()) } != 0 {
        return None;
    }
    let end = root.iter().position(|&c| c == 0)?;
    Some(PathBuf::from(OsString::from_wide(&root[..end])).join("SEGGER"))
}

fn report(
    dir: Option<PathBuf>,
    manual: bool,
    result: Result<Checked, &'static str>,
) -> (Report, Option<Checked>) {
    let (label, issue) = match &result {
        Ok(check) => (
            match check.version {
                Some((n, _)) => format!("服务 V{}.{:02}", n / 100, n % 100),
                None => "服务支持按 SN 选择".into(),
            },
            None,
        ),
        Err(problem) => (problem.to_string(), Some(*problem)),
    };
    (
        Report {
            label,
            dir,
            manual,
            issue,
        },
        result.ok(),
    )
}

pub fn locate() -> (Report, Option<Checked>) {
    match store::load_server() {
        Err(_) => return report(None, true, Err(PREF_ERROR)),
        Ok(Some(pin)) => {
            let result = inspect(&pin.path).and_then(|check| {
                if check.digest == pin.digest {
                    Ok(check)
                } else {
                    Err(REPLACED)
                }
            });
            return report(
                pin.path
                    .parent()
                    .filter(|d| local_dir(d))
                    .map(Path::to_owned),
                true,
                result,
            );
        }
        Ok(None) => (),
    }
    discover(
        [CSIDL_PROGRAM_FILES, CSIDL_PROGRAM_FILESX86, CSIDL_PROFILE]
            .into_iter()
            .filter_map(|id| known_dir(id).map(|path| (path, id == CSIDL_PROFILE))),
    )
}

fn discover(roots: impl IntoIterator<Item = (PathBuf, bool)>) -> (Report, Option<Checked>) {
    let mut best: Option<Checked> = None;
    let mut hint = None;
    let mut problem = MISSING;
    for (root, per_user) in roots {
        if !local_dir(&root) {
            continue;
        }
        let Ok(dirs) = fs::read_dir(&root) else {
            continue;
        };
        for dir in dirs.flatten() {
            let name = dir.file_name().to_string_lossy().to_ascii_lowercase();
            if !name.starts_with("jlink") || !plain(&dir.path(), true) {
                continue;
            }
            let path = dir.path().join(CLI);
            // Per-user locations are valid SEGGER defaults, but are writable.
            // Offer the folder to the user, never auto-launch a new binary there.
            if per_user {
                if plain(&path, false) {
                    hint = Some(dir.path());
                    problem = USER_INSTALL;
                }
                continue;
            }
            match inspect(&path) {
                Ok(candidate)
                    if best
                        .as_ref()
                        .is_none_or(|old| candidate.version > old.version) =>
                {
                    best = Some(candidate)
                }
                Err(reason) if reason != MISSING && (problem == MISSING || reason != GUI_ONLY) => {
                    hint = Some(dir.path());
                    problem = reason;
                }
                _ => (),
            }
        }
    }
    if let Some(candidate) = best {
        return report(
            candidate.path.parent().map(Path::to_owned),
            false,
            Ok(candidate),
        );
    }
    report(hint, false, Err(problem))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explorer_directory_and_quoted_exe_resolve_to_same_cli() {
        let exe = PathBuf::from(r"E:\JLink_V950\JLinkRemoteServerCL.exe");
        for input in [
            r"E:\JLink_V950",
            r"E:\JLink_V950\",
            r#""E:\JLink_V950\JLinkRemoteServerCL.exe""#,
            r"e:\JLink_V950\JLinkRemoteServer.exe",
            r#" "E:\JLink_V950" "#,
        ] {
            assert_eq!(cli_path(input).as_deref(), Some(exe.as_path()));
        }
        assert_eq!(
            cli_path(r#""D:\调试 软件\JLink""#).unwrap(),
            Path::new(r"D:\调试 软件\JLink\JLinkRemoteServerCL.exe")
        );
        for input in [
            "",
            "relative",
            r"C:foo",
            r"\\server\share\JLink",
            r"\\?\E:\JLink",
            r"D:\other.exe",
            r#""E:\JLink_V950\JLinkRemoteServerCL.exe" -Port 4000"#,
        ] {
            assert_eq!(cli_path(input), None);
        }
    }

    #[test]
    fn discovery_reports_gui_invalid_and_per_user_without_executing_anything() {
        let mut nonce = [0; 8];
        getrandom::fill(&mut nonce).unwrap();
        let root = std::env::temp_dir().join(format!("bridge-test-{}", u64::from_le_bytes(nonce)));
        fs::create_dir(&root).unwrap();
        let dir = root.join("jlink_V950");
        fs::create_dir(&dir).unwrap();
        let check = |per_user| discover([(root.clone(), per_user)]).0.issue;
        assert_eq!(check(false), Some(MISSING));
        fs::write(dir.join(GUI), b"not an executable").unwrap();
        assert_eq!(check(false), Some(GUI_ONLY));
        fs::write(dir.join(CLI), b"not an executable").unwrap();
        assert_eq!(check(false), Some(INVALID));
        assert_eq!(check(true), Some(USER_INSTALL));
        fs::remove_file(dir.join(GUI)).unwrap();
        fs::remove_file(dir.join(CLI)).unwrap();
        fs::remove_dir(dir).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
