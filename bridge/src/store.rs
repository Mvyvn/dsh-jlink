//! Keep the whole pairing (including sharing consent) in a per-user DPAPI blob.
//! This is independent of the optional, user-controlled login startup setting.
use crate::wire::{Pairing, Result};
use std::ptr::{null, null_mut};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{LocalFree, ERROR_FILE_NOT_FOUND, ERROR_SUCCESS},
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
        System::Registry::*,
    },
};

const SUBKEY: *const u16 = w!("Software\\DSH\\JLinkBridge");
const PAIRING: *const u16 = w!("PairingV1");
const SERVER: *const u16 = w!("RemoteServerV1");
const STORAGE: &str = "无法读写本机配对信息，请检查当前 Windows 用户权限。";

// Separate from PairingV1: upgrading/downgrading never changes its format.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct ServerPin {
    pub path: std::path::PathBuf,
    pub digest: [u8; 32],
}

pub fn load_server() -> Result<Option<ServerPin>> {
    read(SERVER)
}

pub fn save_server(pin: Option<&ServerPin>) -> Result<()> {
    match pin {
        Some(value) => write(SERVER, value),
        None => remove(SERVER),
    }
}

fn protect(data: &mut [u8], seal: bool) -> Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_mut_ptr(),
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // Windows allocates the output on success. Copy and release that buffer
    // before returning, and never allow a prompt in the background worker.
    unsafe {
        let ok = if seal {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 || output.pbData.is_null() {
            return Err(STORAGE);
        }
        let buffer = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let bytes = buffer.to_vec();
        buffer.fill(0);
        LocalFree(output.pbData.cast());
        Ok(bytes)
    }
}

pub fn load() -> Result<Option<Pairing>> {
    let saved: Option<Pairing> = read(PAIRING)?;
    if let Some(p) = &saved {
        p.validate()?;
    }
    Ok(saved)
}

fn read<T: serde::de::DeserializeOwned>(name: *const u16) -> Result<Option<T>> {
    let mut blob = vec![0; 8192];
    let mut size = blob.len() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            SUBKEY,
            name,
            RRF_RT_REG_BINARY,
            null_mut(),
            blob.as_mut_ptr().cast(),
            &mut size,
        )
    };
    match status {
        ERROR_FILE_NOT_FOUND => Ok(None),
        ERROR_SUCCESS => {
            let p = serde_json::from_slice(&protect(&mut blob[..size as usize], false)?)
                .map_err(|_| STORAGE)?;
            Ok(Some(p))
        }
        _ => Err(STORAGE),
    }
}

pub fn save(p: &Pairing) -> Result<()> {
    write(PAIRING, p)
}

fn write<T: serde::Serialize>(name: *const u16, p: &T) -> Result<()> {
    let blob = protect(&mut serde_json::to_vec(p).map_err(|_| STORAGE)?, true)?;
    if blob.len() > 8192 {
        return Err(STORAGE);
    }
    let status = unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            SUBKEY,
            name,
            REG_BINARY,
            blob.as_ptr().cast(),
            blob.len() as u32,
        )
    };
    if status == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(STORAGE)
    }
}

pub fn forget() -> Result<()> {
    remove(PAIRING)
}

fn remove(name: *const u16) -> Result<()> {
    match unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, SUBKEY, name) } {
        ERROR_SUCCESS | ERROR_FILE_NOT_FOUND => Ok(()),
        _ => Err(STORAGE),
    }
}
