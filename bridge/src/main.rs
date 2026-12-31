#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
mod segger;
#[cfg(windows)]
mod store;
#[cfg(windows)]
mod ui;
#[cfg(any(windows, test))]
mod wire;
#[cfg(windows)]
mod worker;

#[cfg(all(test, not(windows)))]
#[path = "segger_rules.rs"]
mod segger_rules;

#[cfg(windows)]
fn main() {
    use std::sync::{mpsc, Arc, Mutex};
    let Some(_instance) = ui::claim_instance() else {
        return;
    };
    let (tx, rx) = mpsc::channel();
    let mut worker = worker::Worker::new();
    let view = Arc::new(Mutex::new(worker.snapshot()));
    let shared = view.clone();
    let network = std::thread::spawn(move || worker.run(shared, rx));
    ui::run(view, tx);
    let _ = network.join();
}

#[cfg(not(windows))]
fn main() {
    eprintln!("J-Link Bridge is a Windows desktop application.");
}
