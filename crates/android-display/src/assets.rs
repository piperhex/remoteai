use crate::adb::{self, Process};
use crate::model::{App, Error, Page, Result};
use crate::packages;
use std::io::Write;
use std::process::Command;
use std::sync::Arc;
use uuid::Uuid;

const SERVER: &[u8] = include_bytes!("../assets/scrcpy-server-v5.2");
const HELPER: &[u8] = include_bytes!("../assets/remoteai.dex");
pub(crate) const BRIDGE: &str = "ai.remote.display.Bridge";
const PAGE_BYTES: usize = 256 * 1024;

pub(crate) struct Assets {
    pub(crate) serial: String,
    server: String,
    helper: String,
}

impl Assets {
    pub(crate) fn deploy(serial: &str) -> Result<Self> {
        let stem = format!("/data/local/tmp/remoteai-{}", Uuid::new_v4().simple());
        let assets = Self {
            serial: serial.to_owned(),
            server: format!("{stem}.jar"),
            helper: format!("{stem}.dex"),
        };
        assets.push(SERVER, &assets.server)?;
        assets.push(HELPER, &assets.helper)?;
        Ok(assets)
    }

    fn push(&self, bytes: &[u8], name: &str) -> Result<()> {
        let mut file = tempfile::NamedTempFile::new().map_err(|_| Error::Adb)?;
        file.write_all(bytes).map_err(|_| Error::Adb)?;
        adb::execute(
            adb::target(&self.serial)
                .arg("push")
                .arg(file.path())
                .arg(name),
        )?;
        Ok(())
    }

    fn classpath(&self) -> String {
        format!("CLASSPATH={}:{}", self.server, self.helper)
    }

    pub(crate) fn process(&self, class: &str) -> Command {
        let mut cmd = adb::target(&self.serial);
        cmd.args(["shell", "-T", &self.classpath(), "app_process", "/", class]);
        cmd
    }

    pub(crate) fn playback(&self, package: &str) -> Result<Process> {
        if !valid_package(package) {
            return Err(Error::Invalid);
        }
        // Windows adb shell translates 0x0a into CRLF even with -T, corrupting signed PCM samples.
        // exec-out is binary-safe, but combines stderr with stdout. Keep diagnostics off this pipe.
        Process::spawn(adb::target(&self.serial).args([
            "exec-out",
            &self.classpath(),
            "app_process",
            "/",
            BRIDGE,
            package,
            "2>/dev/null",
        ]))
    }
}

impl Drop for Assets {
    fn drop(&mut self) {
        // Never remove another caller's server, including another session on this same phone.
        let remove = || {
            adb::cleanup(adb::target(&self.serial).args([
                "shell",
                "rm",
                "-f",
                &self.server,
                &self.helper,
            ]))
        };
        // A busy ADB server can miss the short cleanup deadline even while online.
        // Only removal of these UUID-scoped files is idempotent. Never replay a launch.
        if remove().or_else(|_| remove()).is_err() {
            eprintln!("Android display temporary files could not be removed");
        }
    }
}

pub(crate) fn valid_package(package: &str) -> bool {
    !package.is_empty()
        && package.len() <= 255
        && package
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'.')
}

pub(crate) struct Catalog {
    pub(crate) apps: Vec<Arc<App>>,
    pub(crate) user: Option<u32>,
    pub(crate) sdk: u32,
}

impl Catalog {
    pub(crate) fn read(serial: &str) -> Result<Self> {
        adb::online(serial)?;
        let sdk =
            adb::execute(adb::target(serial).args(["shell", "getprop", "ro.build.version.sdk"]))?;
        let sdk = sdk.trim().parse::<u32>().map_err(|_| Error::Unsupported)?;
        if sdk < 29 {
            return Err(Error::Unsupported);
        }
        let assets = Assets::deploy(serial)?;
        let text = adb::execute(&mut assets.process(BRIDGE)).map_err(|_| Error::Catalog)?;
        if !text.lines().any(|line| line.starts_with("sdk=")) {
            return Err(Error::Catalog);
        }
        // A restricted package manager must not prevent the existing display-only workflow.
        let profile = packages::profile(serial).ok();
        let mut apps = Vec::new();
        for line in text.lines().filter(|line| line.starts_with('{')) {
            let mut app: App = serde_json::from_str(line).map_err(|_| Error::Catalog)?;
            app.removable = profile
                .as_ref()
                .is_some_and(|(_, names)| names.contains(&app.package));
            if valid_package(&app.package)
                && app.icon.len() <= 32768
                && app.name.len() <= 1024
                && app.version.len() <= 1024
            {
                apps.push(Arc::new(app));
            }
        }
        Ok(Self {
            apps,
            user: profile.map(|(id, _)| id),
            sdk,
        })
    }

    pub(crate) fn page(&self, offset: usize) -> Page {
        let mut size = 0;
        let apps = self
            .apps
            .iter()
            .skip(offset)
            .take_while(|app| {
                size +=
                    app.icon.len() + app.name.len() + app.version.len() + app.package.len() + 100;
                size <= PAGE_BYTES
            })
            .cloned()
            .collect();
        Page {
            apps,
            total: self.apps.len(),
            package_user: self.user,
        }
    }
}
