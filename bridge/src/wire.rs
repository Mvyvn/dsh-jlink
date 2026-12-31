//! Outbound, typed inventory protocol. There is deliberately no shell, forwarder,
//! discovery broadcast or public relay client in this build.
use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit, Nonce};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use hkdf::Hkdf;
use jlink_bridge::Device;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use std::{
    collections::BTreeMap,
    io::ErrorKind,
    net::{SocketAddrV4, TcpStream},
    time::Duration,
};
use tungstenite::{
    client_tls_with_config, protocol::WebSocketConfig, stream::MaybeTlsStream, Error, Message,
    WebSocket,
};

const TIMEOUT: Duration = Duration::from_secs(4);
const MAX_FRAME: usize = 16_384;
const INVALID: &str = "配对或身份验证失败，请检查地址和配对码。";
const OFFLINE: &str = "局域网未连接，已停止服务。请检查网络和 DSH；如已移除，请解除配对后重配。";
pub const REVOKED: &str = "DSH 已移除此电脑。";
pub type Result<T> = std::result::Result<T, &'static str>;

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Pairing {
    pub endpoint: SocketAddrV4,
    #[serde(default)]
    pub next_endpoint: Option<SocketAddrV4>,
    secure: bool,
    id: String,
    secret: String,
    pub computer: String,
    pub sharing: bool,
    // Display-only. The only dial target in v1 is the verified private endpoint.
    pub relay: String,
}

fn key(value: &str) -> Result<[u8; 32]> {
    B64.decode(value)
        .map_err(|_| INVALID)?
        .try_into()
        .map_err(|_| INVALID)
}

fn valid_id(id: &str) -> bool {
    id.len() == 24
        && id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

impl Pairing {
    pub fn from_code(code: &str, computer: String) -> Result<Self> {
        let fields: Vec<_> = code.trim().split('|').collect();
        let ["JLB1", scheme @ ("ws" | "wss"), endpoint, id, secret] = fields.as_slice() else {
            return Err("配对码格式不正确。请从网页的“电脑与线路”重新复制。");
        };
        let pairing = Self {
            endpoint: endpoint.parse().map_err(|_| INVALID)?,
            next_endpoint: None,
            secure: *scheme == "wss",
            id: id.to_string(),
            secret: secret.to_string(),
            computer,
            sharing: false,
            relay: String::new(),
        };
        pairing.validate()?;
        Ok(pairing)
    }

    pub fn validate(&self) -> Result<()> {
        if !self.endpoint.ip().is_private()
            || self.endpoint.port() == 0
            || self
                .next_endpoint
                .is_some_and(|addr| !addr.ip().is_private() || addr.port() == 0)
            || !valid_id(&self.id)
            || self.computer.trim().is_empty()
            || self.computer.encode_utf16().count() > 32
            || self.computer.chars().any(char::is_control)
        {
            return Err(INVALID);
        }
        key(&self.secret)?;
        Ok(())
    }

    fn plan_lan(&mut self, address: &str) -> Result<()> {
        let next: SocketAddrV4 = address.parse().map_err(|_| INVALID)?;
        if !next.ip().is_private() || next.port() == 0 {
            return Err(INVALID);
        }
        self.next_endpoint = (next != self.endpoint).then_some(next);
        Ok(())
    }

    // Never interrupt a running probe operation to move a management socket.
    // Sharing permission is for the previous firewall peer, not a new address.
    pub fn apply_pending(&mut self) -> bool {
        if let Some(next) = self.next_endpoint.take() {
            self.endpoint = next;
            self.sharing = false;
            return true;
        }
        false
    }
}

// The two directions have independent keys and implicit ordered counters.
// Reconnect creates a fresh random salt on both ends, never reuses a frame.
struct Direction {
    cipher: Aes256Gcm,
    next: u32,
}
impl Direction {
    fn new(key: &[u8]) -> Result<Self> {
        Ok(Self {
            cipher: Aes256Gcm::new_from_slice(key).map_err(|_| INVALID)?,
            next: 0,
        })
    }
    fn iv(&mut self) -> Result<[u8; 12]> {
        let mut iv = [0; 12];
        iv[8..].copy_from_slice(&self.next.to_be_bytes());
        self.next = self.next.checked_add(1).ok_or(INVALID)?;
        Ok(iv)
    }
    fn seal(&mut self, message: &Value) -> Result<String> {
        let iv = self.iv()?;
        let data = serde_json::to_vec(message).map_err(|_| INVALID)?;
        Ok(B64.encode(
            self.cipher
                .encrypt(Nonce::from_slice(&iv), data.as_ref())
                .map_err(|_| INVALID)?,
        ))
    }
    fn open(&mut self, text: &str) -> Result<Reply> {
        let iv = self.iv()?;
        let bytes = B64.decode(text).map_err(|_| INVALID)?;
        let plain = self
            .cipher
            .decrypt(Nonce::from_slice(&iv), bytes.as_ref())
            .map_err(|_| INVALID)?;
        serde_json::from_slice(&plain).map_err(|_| INVALID)
    }
}

type Socket = WebSocket<MaybeTlsStream<TcpStream>>;
pub struct Link {
    socket: Socket,
    timeouts: TcpStream,
    tx: Direction,
    rx: Direction,
}

#[derive(Deserialize)]
struct Hello {
    v: u8,
    hello: String,
    endpoint: String,
    peer: String,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Reply {
    Ready {
        id: String,
        secret: Option<String>,
        relay: String,
    },
    State {
        names: BTreeMap<String, String>,
        lan: String,
        relay: String,
        error: Option<String>,
    },
    Changed,
    Revoked,
}

#[derive(Serialize)]
pub struct Rename {
    pub sn: String,
    pub previous: String,
    pub name: String,
}

impl Link {
    pub fn connect(p: &mut Pairing, first: bool) -> Result<Self> {
        p.validate()?;
        // No DNS lookup, proxy, redirect, or fall-through to another transport.
        let tcp = TcpStream::connect_timeout(&p.endpoint.into(), Duration::from_secs(3))
            .map_err(|_| OFFLINE)?;
        let local = tcp.local_addr().map_err(|_| OFFLINE)?.ip();
        if !matches!(local, std::net::IpAddr::V4(v) if v.is_private() && v != *p.endpoint.ip()) {
            return Err(INVALID);
        }
        Self::handshake(tcp, local.to_string(), p, first)
    }

    fn handshake(tcp: TcpStream, peer: String, p: &mut Pairing, first: bool) -> Result<Self> {
        tcp.set_read_timeout(Some(TIMEOUT)).map_err(|_| OFFLINE)?;
        tcp.set_write_timeout(Some(TIMEOUT)).map_err(|_| OFFLINE)?;
        let timeouts = tcp.try_clone().map_err(|_| OFFLINE)?;
        let scheme = if p.secure { "wss" } else { "ws" };
        let url = format!("{scheme}://{}/jlink-bridge/v1", p.endpoint);
        let limits = WebSocketConfig::default()
            .max_message_size(Some(MAX_FRAME))
            .max_frame_size(Some(MAX_FRAME));
        let (mut socket, _) =
            client_tls_with_config(url.as_str(), tcp, Some(limits), None).map_err(|_| INVALID)?;
        let greeting = socket.read().map_err(|_| INVALID)?;
        let hello: Hello =
            serde_json::from_str(greeting.to_text().map_err(|_| INVALID)?).map_err(|_| INVALID)?;
        if hello.v != 1 || hello.endpoint != p.endpoint.to_string() || hello.peer != peer {
            return Err(INVALID);
        }
        let mut salt = [0u8; 64];
        salt[..32].copy_from_slice(&key(&hello.hello)?);
        getrandom::fill(&mut salt[32..]).map_err(|_| INVALID)?;
        let info = format!("JLB1|{}|{}|{}", p.id, p.endpoint, peer);
        let mut keys = [0; 64];
        Hkdf::<Sha256>::new(Some(&salt), &key(&p.secret)?)
            .expand(info.as_bytes(), &mut keys)
            .map_err(|_| INVALID)?;
        let mut tx = Direction::new(&keys[..32])?;
        let rx = Direction::new(&keys[32..])?;
        let identity = if first {
            json!({"type":"pair", "computer":p.computer})
        } else {
            json!({"type":"join"})
        };
        let auth = json!({"id":p.id, "nonce":B64.encode(&salt[32..]), "proof":tx.seal(&identity)?});
        socket
            .send(Message::text(auth.to_string()))
            .map_err(|_| OFFLINE)?;
        let mut link = Self {
            socket,
            timeouts,
            tx,
            rx,
        };
        let Some(Reply::Ready { id, secret, relay }) =
            link.receive(TIMEOUT).map_err(|_| INVALID)?
        else {
            return Err(INVALID);
        };
        if first {
            let secret = secret.ok_or(INVALID)?;
            key(&secret)?;
            if !valid_id(&id) {
                return Err(INVALID);
            }
            p.id = id;
            p.secret = secret;
        } else if id != p.id || secret.is_some() {
            return Err(INVALID);
        }
        p.relay = relay;
        Ok(link)
    }

    fn send(&mut self, message: Value) -> Result<()> {
        self.socket
            .send(Message::text(self.tx.seal(&message)?))
            .map_err(|_| OFFLINE)
    }

    fn receive(&mut self, timeout: Duration) -> Result<Option<Reply>> {
        self.timeouts
            .set_read_timeout(Some(timeout))
            .map_err(|_| OFFLINE)?;
        match self.socket.read() {
            Ok(Message::Text(text)) => match self.rx.open(&text)? {
                Reply::Revoked => Err(REVOKED),
                reply => Ok(Some(reply)),
            },
            Err(Error::Io(e))
                if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
            {
                Ok(None)
            }
            _ => Err(OFFLINE),
        }
    }

    // Wait briefly for a push or disconnect. No traffic is generated on timeout.
    pub fn changed(&mut self) -> Result<bool> {
        match self.receive(Duration::from_millis(350))? {
            None => Ok(false),
            Some(Reply::Changed) => Ok(true),
            _ => Err(INVALID),
        }
    }

    pub fn sync(
        &mut self,
        p: &mut Pairing,
        devices: &mut [Device],
        rename: Option<Rename>,
        scan_ok: bool,
    ) -> Result<Option<String>> {
        let inventory: Vec<_> = devices
            .iter()
            .map(|d| json!({"sn":d.sn, "port":d.port}))
            .collect();
        self.send(
            json!({"type":"sync", "devices":inventory, "sharing":p.sharing, "rename":rename, "scanOk":scan_ok}),
        )?;
        // An owner change notification may already be in flight. The state
        // returned for our request always contains the latest committed names.
        for _ in 0..8 {
            match self.receive(TIMEOUT)? {
                Some(Reply::Changed) => continue,
                Some(Reply::State {
                    names,
                    lan,
                    relay,
                    error,
                }) => {
                    for d in devices {
                        d.name = names.get(&d.sn).ok_or(INVALID)?.clone();
                    }
                    p.plan_lan(&lan)?;
                    p.relay = relay;
                    return Ok(error);
                }
                _ => return Err(OFFLINE),
            }
        }
        Err(OFFLINE)
    }

    pub fn forget(&mut self) {
        let _ = self.send(json!({"type":"forget"}));
        let _ = self.receive(Duration::from_secs(1));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn admission_is_private_ip_only() {
        let code = |host: &str| {
            format!(
                "JLB1|ws|{host}|{}|{}",
                "a".repeat(24),
                B64.encode([1u8; 32])
            )
        };
        for host in [
            "localhost:80",
            "relay.example.org:443",
            "127.0.0.1:88",
            "169.254.1.1:9",
            "192.168.0.1:0",
            "8.8.8.8:443",
            "[::1]:80",
        ] {
            assert!(Pairing::from_code(&code(host), "test".into()).is_err());
        }
        let p = Pairing::from_code(&code("192.168.0.2:3080"), "test".into()).unwrap();
        assert!(!p.sharing && p.relay.is_empty());
        assert!(Pairing::from_code("invalid", "PC".into()).is_err());
        let mut invalid = p;
        invalid.endpoint = "127.0.0.1:80".parse().unwrap();
        assert!(Link::connect(&mut invalid, false).is_err());
    }

    #[test]
    fn changing_the_lan_endpoint_requires_new_sharing_consent() {
        let code = format!(
            "JLB1|ws|192.168.5.3:3080|{}|{}",
            "1".repeat(24),
            B64.encode([2u8; 32])
        );
        let mut p = Pairing::from_code(&code, "test".into()).unwrap();
        p.sharing = true;
        assert!(p.plan_lan("8.8.8.8:443").is_err());
        assert!(p.plan_lan("relay.example.org:443").is_err());
        p.plan_lan("10.10.1.8:3080").unwrap();
        assert_eq!(p.endpoint.to_string(), "192.168.5.3:3080");
        assert!(p.sharing);
        let mut saved: Pairing = serde_json::from_slice(&serde_json::to_vec(&p).unwrap()).unwrap();
        assert!(saved.apply_pending());
        assert!(!saved.sharing);
        assert_eq!(saved.endpoint.to_string(), "10.10.1.8:3080");
        assert!(!saved.apply_pending());
    }

    #[test]
    fn node_websocket_interop() {
        use std::io::{BufRead, BufReader, Write};
        use std::process::{Command, Stdio};
        if std::env::var_os("DSH_INSTALL_DIR").is_none() {
            eprintln!("Run inside the DSH shell to include the WebSocket interoperability check.");
            return;
        }
        let mut child = Command::new("node")
            .arg("tests/lan-fixture.mjs")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut input = child.stdin.take().unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let start = lines.next().unwrap().unwrap();
        let (port, code) = start.split_once(' ').unwrap();
        let tcp = || {
            TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port.parse::<u16>().unwrap()))
                .unwrap()
        };
        let mut p = Pairing::from_code(code, "测试电脑".into()).unwrap();
        let mut link = Link::handshake(tcp(), "192.168.5.6".into(), &mut p, true).unwrap();
        let mut devices = [Device {
            sn: "123456789".into(),
            ..Default::default()
        }];
        assert!(!link.changed().unwrap());
        assert!(link
            .sync(&mut p, &mut devices, None, true)
            .unwrap()
            .is_none());
        devices[0].port = Some(19020);
        p.sharing = true;
        let rename = Rename {
            sn: devices[0].sn.clone(),
            name: "来自 Windows".into(),
            previous: String::new(),
        };
        assert!(link
            .sync(&mut p, &mut devices, Some(rename), true)
            .unwrap()
            .is_none());
        writeln!(input, "change").unwrap();
        assert_eq!(lines.next().unwrap().unwrap(), "ok");
        assert!(link.changed().unwrap());
        assert!(link
            .sync(&mut p, &mut devices, None, true)
            .unwrap()
            .is_none());
        assert_eq!(devices[0].name, "来自网页");
        assert_eq!(p.relay, "wss://relay.example.org:5443");
        drop(link);
        let mut link = Link::handshake(tcp(), "192.168.5.6".into(), &mut p, false).unwrap();
        assert!(link
            .sync(&mut p, &mut devices, None, true)
            .unwrap()
            .is_none());
        assert_eq!(devices[0].name, "来自网页");
        link.forget();
        writeln!(input, "check").unwrap();
        drop(input);
        assert!(child.wait().unwrap().success());
    }
}
