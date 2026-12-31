//! Shared messages between the local Windows UI and the background worker.
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

#[derive(Clone, Default, Debug, PartialEq, Eq)]
pub struct Device {
    pub sn: String,
    pub name: String,
    pub port: Option<u16>,
    pub status: String,
}

#[derive(Clone, Default, Debug, PartialEq, Eq)]
pub struct View {
    pub paired: bool,
    pub connected: bool,
    pub sharing: bool,
    pub host: String,
    pub relay: String,
    pub computer: String,
    pub message: String,
    pub devices: Vec<Device>,
    // Local UI only. No installation paths are sent over the pairing link.
    pub server_label: String,
    pub server_dir: Option<PathBuf>,
    pub manual_server: bool,
}

pub type SharedView = Arc<Mutex<View>>;

pub enum Action {
    Pair {
        code: String,
        computer: String,
    },
    Forget,
    SetSharing(bool),
    SetServer(Option<PathBuf>),
    Rename {
        sn: String,
        name: String,
        previous: String,
    },
    Refresh,
    Quit,
}
