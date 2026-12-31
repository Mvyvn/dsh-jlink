use crate::{
    segger::{install, Manager},
    store,
    wire::{Link, Pairing, Rename, Result, REVOKED},
};
use jlink_bridge::{Action, Device, SharedView, View};
use std::{
    sync::mpsc::{Receiver, RecvTimeoutError, TryRecvError},
    time::{Duration, Instant},
};

const HEARTBEAT: Duration = Duration::from_secs(15);

pub struct Worker {
    pairing: Option<Pairing>,
    link: Option<Link>,
    devices: Vec<Device>,
    manager: Manager,
    message: String,
}

impl Worker {
    pub fn new() -> Self {
        let (pairing, message) = match store::load() {
            Ok(p) => (p, String::new()),
            Err(e) => (None, e.into()),
        };
        Self {
            pairing,
            link: None,
            manager: Manager::new(),
            devices: vec![],
            message,
        }
    }

    pub fn snapshot(&self) -> View {
        let mut v = View {
            message: self.message.clone(),
            devices: self.devices.clone(),
            ..View::default()
        };
        if let Some(p) = &self.pairing {
            v.paired = true;
            v.host = p.endpoint.to_string();
            v.computer.clone_from(&p.computer);
            v.relay.clone_from(&p.relay);
            v.connected = self.link.is_some();
            v.sharing = p.sharing;
            let report = &self.manager.report;
            v.server_label.clone_from(&report.label);
            v.server_dir.clone_from(&report.dir);
            v.manual_server = report.manual;
        }
        v
    }

    fn forget(&mut self) -> Result<()> {
        self.manager.stop();
        if let Some(mut link) = self.link.take() {
            link.forget()
        }
        self.devices.clear();
        self.pairing = None;
        store::forget()?;
        self.message = "已清除本机配对。如电脑仍在网页列表中，请在那里移除。".into();
        Ok(())
    }

    fn action(&mut self, action: Action) -> Result<()> {
        let mut rename = None;
        match action {
            Action::Pair { code, computer } if self.pairing.is_none() => {
                let mut p = Pairing::from_code(&code, computer)?;
                let mut link = Link::connect(&mut p, true)?;
                if let Err(e) = store::save(&p) {
                    link.forget();
                    return Err(e);
                }
                self.link = Some(link);
                self.pairing = Some(p);
            }
            Action::Forget => return self.forget(),
            Action::SetServer(path) => {
                // A rejected setting must not disconnect a paired computer, and
                // changing the executable must never start a listener by itself.
                if self.pairing.as_ref().is_none_or(|p| p.sharing) {
                    return Ok(());
                }
                let manual = path.is_some();
                self.message = match self.manager.choose(path) {
                    Err(reason) => format!("路径未保存。{reason}"),
                    Ok(()) => match self.manager.report.issue {
                        Some(problem) => install::help(problem),
                        None if manual => {
                            "已保存服务路径。请核对该程序的防火墙规则，再点“开启共享”。"
                        }
                        None => "已恢复自动查找，请核对后开启共享。",
                    }
                    .into(),
                };
                return Ok(());
            }
            Action::SetSharing(enabled) => {
                if !enabled {
                    self.manager.stop()
                }
                let Some(p) = self.pairing.as_mut() else {
                    return Ok(());
                };
                if enabled && self.link.is_none() {
                    return Err("请先连接已配对的局域网服务器，再开启共享。");
                }
                if enabled && !p.sharing {
                    // Do not persist an opt-in to launch a future, unknown
                    // install, or lock the path field after a failed check.
                    self.manager.report = install::locate().0;
                    if let Some(problem) = self.manager.report.issue {
                        self.message = format!("共享未开启。{}", install::help(problem));
                        return Ok(());
                    }
                }
                p.sharing = enabled;
                if let Err(e) = store::save(p) {
                    p.sharing = false;
                    if !enabled {
                        let _ = store::forget();
                    }
                    return Err(e);
                }
            }
            Action::Rename { sn, previous, name } => {
                if self.link.is_none() {
                    return Err("未连接到 DSH，名称未修改。");
                }
                rename = Some(Rename { sn, previous, name });
            }
            Action::Refresh => {
                if self.pairing.as_ref().is_some_and(|p| !p.sharing)
                    && self.manager.report.issue.is_some()
                {
                    self.manager.report.label.clear();
                }
            }
            _ => return Ok(()),
        }
        let Some(p) = self.pairing.as_mut() else {
            return Ok(());
        };
        let old_relay = p.relay.clone();
        let old_next = p.next_endpoint;
        if self.link.is_none() {
            if p.apply_pending() {
                store::save(p)?;
            }
            self.link = Some(Link::connect(p, false)?)
        }
        // Sharing requires both local opt-in and the authenticated LAN link.
        // A USB read error withdraws every advertised port, not just the last row.
        let mut warning = None;
        let mut devices = self.manager.refresh(p.sharing).unwrap_or_else(|e| {
            warning = Some(e);
            vec![]
        });
        let renamed = rename.is_some();
        let error = self
            .link
            .as_mut()
            .unwrap()
            .sync(p, &mut devices, rename, warning.is_none())?;
        if old_relay != p.relay || old_next != p.next_endpoint {
            store::save(p)?
        }
        self.devices = devices;
        self.message = warning.unwrap_or_else(|| {
            match error.as_deref() {
                Some("duplicate") => "名称已被另一支探针使用。",
                Some("badName") => "请输入不超过 32 个字符的单行名称。",
                Some("changed") => "名称已从其他地方更改，已同步最新名称，请核对。",
                Some(_) => "探针不在本机或序列号冲突，未更改名称。",
                None if renamed => "探针名称已保存到 DSH。",
                None if p.next_endpoint.is_some() => {
                    "已收到新局域网入口，下次重连生效。届时请检查防火墙并重新开启共享。"
                }
                None if self.manager.report.issue.is_some() => install::help(self.manager.report.issue.unwrap()),
                None if self.devices.iter().any(|d| d.status == "端口占用") => {
                    "端口已被占用。如果之前手动打开了 Remote Server，请确认没有其他人使用后退出它，再点“刷新”。"
                }
                None if !p.sharing => {
                    "已同步设备名称。开启共享后，DSH 才能通过局域网使用本机探针。"
                }
                None => {
                    "局域网直连 · 仅共享已识别的 J-Link。请确保防火墙仅允许已配对的 DSH 主机访问。"
                }
            }
            .to_owned()
        });
        Ok(())
    }

    fn disconnected(&mut self, reason: &str) {
        self.manager.stop();
        self.link = None;
        self.message = reason.into();
        for d in &mut self.devices {
            d.port = None;
            d.status = "未共享".into()
        }
        if reason == REVOKED {
            self.pairing = None;
            self.devices.clear();
            if let Err(e) = store::forget() {
                self.message = e.into()
            }
        }
    }

    pub fn run(&mut self, shared: SharedView, rx: Receiver<Action>) {
        let mut due = Instant::now();
        loop {
            let next = if let Some(link) = &mut self.link {
                match rx.try_recv() {
                    Ok(a) => Ok(a),
                    Err(TryRecvError::Disconnected) => break,
                    Err(TryRecvError::Empty) if Instant::now() >= due => Ok(Action::Refresh),
                    Err(TryRecvError::Empty) => match link.changed() {
                        Ok(false) => continue,
                        Ok(true) => Ok(Action::Refresh),
                        Err(e) => Err(e),
                    },
                }
            } else if self.pairing.is_some() {
                match rx.recv_timeout(due.saturating_duration_since(Instant::now())) {
                    Ok(a) => Ok(a),
                    Err(RecvTimeoutError::Timeout) => Ok(Action::Refresh),
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            } else {
                match rx.recv() {
                    Ok(a) => Ok(a),
                    Err(_) => break,
                }
            };
            if matches!(next, Ok(Action::Quit)) {
                break;
            }
            if let Err(e) = next.and_then(|a| self.action(a)) {
                self.disconnected(e)
            }
            due = Instant::now() + HEARTBEAT;
            *shared.lock().unwrap_or_else(|e| e.into_inner()) = self.snapshot();
        }
        self.manager.stop();
        self.link = None;
    }
}
