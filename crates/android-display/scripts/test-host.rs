//! Line-oriented bridge for the opt-in Playwright hardware suite. No socket or remote shell.
use remoteai_android_display::{Manager, Reply, Request};
use serde::Deserialize;
use serde_json::json;
use std::io::{self, BufRead};

#[derive(Deserialize)]
struct Call {
    id: u64,
    request: Request,
    #[serde(rename = "remoteOwner")]
    remote_owner: Option<String>,
}

struct Targets {
    device: String,
    packages: [String; 2],
}

impl Targets {
    fn apk_fixture(&self) -> bool {
        self.device
            .strip_prefix("emulator-")
            .is_some_and(|port| port.parse::<u16>().is_ok())
            && std::env::var("REMOTEAI_ANDROID_EMULATOR").as_ref() == Ok(&self.device)
            && std::env::var_os("REMOTEAI_ANDROID_APK_FIXTURE").is_some()
    }

    fn accepts(&self, request: &Request) -> bool {
        match request {
            Request::Open {
                serial, package, ..
            } => serial == &self.device && self.packages.contains(package),
            Request::Apps { serial, .. } => serial == &self.device,
            Request::BeginInstall { serial, user, .. } => {
                self.apk_fixture() && serial == &self.device && *user == 0
            }
            Request::WriteInstall { .. }
            | Request::CancelInstall { .. }
            | Request::FinishInstall { .. } => self.apk_fixture(),
            Request::Uninstall {
                serial,
                user,
                package,
            } => {
                self.apk_fixture()
                    && serial == &self.device
                    && *user == 0
                    && package == "ai.remote.display.test.notes"
            }
            Request::InstallAdb {}
            | Request::Connect { .. }
            | Request::Pair { .. }
            | Request::Disconnect { .. } => false,
            _ => true,
        }
    }
}

fn respond(manager: Manager, call: Call, serial: &str) {
    let response = match manager.request_from(call.request, call.remote_owner.as_deref()) {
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
