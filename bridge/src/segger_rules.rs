//! Pure local policy, also testable without a Windows host or hardware.
use std::collections::{BTreeMap, BTreeSet};

// Only physical USB nodes carry the serial. MI_xx interfaces have their own
// Windows-generated instance IDs; their descriptions can identify the parent.
pub fn probes(nodes: Vec<(String, bool, Option<String>)>) -> BTreeMap<u32, usize> {
    let mut physical = Vec::new();
    let mut identified = BTreeSet::new();
    for (id, is_link, parent) in nodes {
        let Some((product, suffix)) = id
            .strip_prefix(r"USB\VID_1366&PID_")
            .and_then(|s| s.split_once('\\'))
        else {
            continue;
        };
        let (pid, interface) = product.split_at_checked(4).unwrap_or_default();
        if pid.len() != 4 || !pid.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }
        if interface.starts_with("&MI_") && is_link {
            if let Some(parent) = parent {
                identified.insert(parent);
            }
            continue;
        }
        if !interface.is_empty() || suffix.len() > 16 || !suffix.bytes().all(|b| b.is_ascii_digit())
        {
            continue;
        }
        if let Ok(sn @ 1..) = suffix.parse::<u32>() {
            if is_link {
                identified.insert(id.clone());
            }
            physical.push((id, sn));
        }
    }
    // Count even an unidentified physical sibling if its SN could collide.
    let mut counts = BTreeMap::new();
    let mut known = BTreeSet::new();
    for (id, sn) in physical {
        *counts.entry(sn).or_default() += 1;
        if identified.contains(&id) {
            known.insert(sn);
        }
    }
    counts.retain(|sn, _| known.contains(sn));
    counts
}

pub fn link_description(desc: &str) -> bool {
    desc.to_ascii_uppercase()
        .split(|ch: char| !(ch.is_ascii_alphanumeric() || ch == '-'))
        .any(|word| matches!(word, "J-LINK" | "JLINK" | "J-LINK-OB" | "JLINK-OB"))
}

pub type Version = (u32, u8);

pub fn directory_version(dir: &str) -> Option<Version> {
    let lower = dir.to_ascii_lowercase();
    let version = lower.strip_prefix("jlink_v")?;
    let digits = version.trim_end_matches(|c: char| c.is_ascii_lowercase());
    if !(3..=4).contains(&digits.len())
        || !digits.bytes().all(|c| c.is_ascii_digit())
        || version.len() > digits.len() + 1
    {
        return None;
    }
    Some((
        digits.parse().ok()?,
        version
            .as_bytes()
            .get(digits.len())
            .map(|c| c - b'a' + 1)
            .unwrap_or_default(),
    ))
}

// A missing/placeholder file resource is not an old SEGGER package. Some
// builds only populate ProductVersion. Never let a newer folder overrule an
// explicitly old Remote Server binary.
pub fn resource_version(ms: u32, ls: u32) -> Option<Version> {
    let (major, minor) = (ms >> 16, ms & 0xffff);
    if !(1..=99).contains(&major) || minor > 99 || (ms == 1 << 16 && ls == 0) {
        return None;
    }
    Some((major * 100 + minor, (ls >> 16).min(26) as u8))
}

pub const TOO_OLD: &str = "服务版本过低";
pub const UNKNOWN: &str = "无法确认版本";

pub fn compatible(
    file: Option<Version>,
    product: Option<Version>,
    folder: Option<Version>,
    usb_options: bool,
) -> Result<Option<Version>, &'static str> {
    if [file, product].iter().flatten().any(|v| v.0 < 820) {
        return Err(TOO_OLD);
    }
    if let Some(version) = file.or(product) {
        return Ok(Some(version));
    }
    if folder.is_some_and(|v| v.0 < 820) {
        return Err(TOO_OLD);
    }
    // An unversioned CLI must actually carry Remote Server's -USB option
    // (introduced in 8.20). A directory named JLink_V950 alone isn't proof.
    if usb_options {
        Ok(folder)
    } else {
        Err(UNKNOWN)
    }
}

pub fn has_option(bytes: &[u8], option: &str) -> bool {
    let ascii = option.as_bytes();
    let matches = |s: &[u8]| {
        bytes
            .windows(s.len() + 1)
            .any(|w| w[s.len()] == 0 && &w[..s.len()] == s)
    };
    if matches(ascii) {
        return true;
    }
    let mut wide = Vec::with_capacity(ascii.len() * 2 + 1);
    for &ch in ascii {
        wide.extend([ch, 0]);
    }
    wide.push(0);
    matches(&wide)
}

// Do not repurpose a disconnected probe's endpoint within this bridge session.
pub fn slot(slots: &mut BTreeMap<u32, u16>, sn: u32) -> Option<u16> {
    if let Some(port) = slots.get(&sn) {
        return Some(*port);
    }
    let p = (19020..=19051).find(|&p| p != 19021 && !slots.values().any(|&used| used == p))?;
    slots.insert(sn, p);
    Some(p)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn composite_and_collision() {
        let parent = r"USB\VID_1366&PID_0105\000000123".to_owned();
        let mut rows = vec![
            (parent.clone(), false, None),
            (
                r"USB\VID_1366&PID_0105&MI_00\7&1".into(),
                true,
                Some(parent.clone()),
            ),
            (
                r"USB\VID_1366&PID_0105&MI_01\123".into(),
                true,
                Some(parent),
            ),
            (r"USB\VID_1366&PID_0101\4294967295".into(), true, None),
        ];
        assert_eq!(
            probes(rows.clone()),
            BTreeMap::from([(123, 1), (u32::MAX, 1)])
        );
        rows.push((r"USB\VID_1366&PID_0101\123".into(), false, None));
        assert_eq!(probes(rows)[&123], 2);
    }
    #[test]
    fn fail_closed() {
        assert!(link_description("SEGGER J-Link OB"));
        assert!(!link_description("SEGGER Flasher"));
        let mut rows = vec![
            (r"USB\VID_1366&PID_0101\88".into(), false, None),
            (r"USB\VID_1367&PID_0101\88".into(), true, None),
        ];
        for suffix in ["", "0000", "4294967296", "7&1", "+123", "00000000000000001"] {
            rows.push((format!(r"USB\VID_1366&PID_0101\{suffix}"), true, None));
        }
        assert!(probes(rows).is_empty());
    }
    #[test]
    fn fixed_slots() {
        let mut slots = BTreeMap::new();
        for sn in 1..=31 {
            assert_ne!(slot(&mut slots, sn).unwrap(), 19021);
        }
        assert_eq!(slot(&mut slots, 32), None);
        assert_eq!(slot(&mut slots, 1), Some(19020));
    }
    #[test]
    fn official_folder_names() {
        assert_eq!(directory_version("JLink_V820a"), Some((820, 1)));
        assert_eq!(directory_version("JLink_V1010"), Some((1010, 0)));
        assert_eq!(directory_version("JLINK_V950"), Some((950, 0)));
        assert_eq!(directory_version("JLink_V900-old"), None);
    }
    #[test]
    fn unversioned_install_uses_product_or_verified_switches() {
        let v950 = resource_version((9 << 16) | 50, 0);
        assert_eq!(v950, Some((950, 0)));
        assert_eq!(resource_version(0, 0), None);
        assert_eq!(resource_version(1 << 16, 0), None);
        assert_eq!(compatible(None, v950, None, false), Ok(v950));
        assert_eq!(compatible(None, None, None, true), Ok(None));
        assert_eq!(compatible(None, None, v950, true), Ok(v950));
        assert_eq!(compatible(None, None, v950, false), Err(UNKNOWN));
        assert_eq!(compatible(Some((794, 0)), v950, v950, true), Err(TOO_OLD));
        assert_eq!(compatible(None, None, Some((819, 0)), true), Err(TOO_OLD));
        assert_eq!(
            compatible(Some((820, 0)), None, None, false),
            Ok(Some((820, 0)))
        );
    }
    #[test]
    fn exact_switches_include_utf16_but_not_prefixes() {
        assert!(has_option(b"foo\0-USB\0", "-USB"));
        assert!(has_option(b"-\0U\0S\0B\0\0\0", "-USB"));
        assert!(!has_option(b"-USBSerial\0", "-USB"));
        assert!(!has_option(b"-USB", "-USB"));
    }
}
