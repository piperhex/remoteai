//! Line-oriented bridge for the opt-in Playwright hardware suite. No socket or remote shell.
use remoteai_android_display::{Manager, Reply, Request};
use serde::Deserialize;
use serde_json::json;
use std::io::{self, BufRead};

#[derive(Deserialize)]
struct Call {
    id: u64,
    request: Request,
}

struct Targets {
    device: String,
    packages: [String; 2],
}

impl Targets {
    fn accepts(&self, request: &Request) -> bool {
        match request {
            Request::Open {
                serial, package, ..
            } => serial == &self.device && self.packages.contains(package),
            Request::Apps { serial, .. } => serial == &self.device,
            Request::Connect { .. } | Request::Pair { .. } | Request::Disconnect { .. } => false,
            _ => true,
        }
    }
}

fn respond(manager: Manager, call: Call, serial: &str) {
    let response = match manager.request(call.request) {
        Ok(mut reply) => {
            if let Reply::State(state) = &mut reply {
                state.devices.retain(|item| item.serial == serial);
            }
            json!({ "id": call.id, "data": reply })
        }
        Err(error) => json!({ "id": call.id, "error": error.to_string() }),
    };
    println!("{response}");
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let targets = Targets {
        device: std::env::var("REMOTEAI_ANDROID_SERIAL")?,
        packages: [
            std::env::var("REMOTEAI_ANDROID_FIRST")?,
            std::env::var("REMOTEAI_ANDROID_SECOND")?,
        ],
    };
    let manager = Manager::default();
    let result = std::thread::scope(|scope| -> Result<(), Box<dyn std::error::Error>> {
        for line in io::stdin().lock().lines() {
            let call: Call = serde_json::from_str(&line?)?;
            if !targets.accepts(&call.request) {
                println!(
                    "{}",
                    json!({ "id": call.id, "error": "test target rejected" })
                );
                continue;
            }
            let host = manager.clone();
            let serial = &targets.device;
            scope.spawn(move || respond(host, call, serial));
        }
        Ok(())
    });
    manager.shutdown();
    result
}
