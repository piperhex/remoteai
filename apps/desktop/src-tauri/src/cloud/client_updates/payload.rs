//! Decode into the same DTOs as the corresponding HTTP commands. Never forward raw wire data.
use super::*;
use crate::{
    codex_usage_cost_rates::RemoteCostPresetDocument, models::TitleSettings,
    update_peers::policy::Preferences,
};
use serde::de::DeserializeOwned;

pub(super) const PUBLIC: &[&str] = &[
    "announcement",
    "notifications",
    "faqs",
    "currency-rates",
    "token-cost-presets",
    "title-settings",
    "update-sharing",
    "releases",
    "codex-status",
];
pub(super) const PRIVATE: &[&str] = &[
    "mailbox",
    "devices",
    "directories",
    "usage-quotas",
    "port-mappings",
];

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Mailbox {
    counts: HashMap<String, Option<u32>>,
    versions: HashMap<String, String>,
    refresh_seconds: u32,
}

#[derive(Deserialize, Serialize)]
struct Directories {
    changed: Vec<String>,
}

#[derive(Deserialize, Serialize)]
struct PortMappings {
    devices: HashMap<String, port_mappings::MappingDocument>,
}

fn mappings(data: Value) -> Result<Value> {
    let documents: PortMappings = serde_json::from_value(data)?;
    if !documents
        .devices
        .iter()
        .all(|(id, doc)| port_mappings::valid_id(id) && port_mappings::valid_document(doc))
    {
        return Err(SnapshotError::Invalid);
    }
    Ok(serde_json::to_value(documents)?)
}

#[derive(Debug, thiserror::Error)]
pub(super) enum SnapshotError {
    #[error("Invalid client update")]
    Invalid,
    #[error("Invalid client update payload")]
    Decode(#[from] serde_json::Error),
}

type Result<T> = std::result::Result<T, SnapshotError>;

fn canonical<T: DeserializeOwned + Serialize>(data: Value) -> Result<Value> {
    Ok(serde_json::to_value(serde_json::from_value::<T>(data)?)?)
}

fn limited<T: DeserializeOwned>(data: Value, limit: u64) -> Result<T> {
    if serde_json::to_vec(&data)?.len() as u64 > limit {
        return Err(SnapshotError::Invalid);
    }
    Ok(serde_json::from_value(data)?)
}

fn title(data: Value) -> Result<Value> {
    let mut title: TitleSettings = limited(data, public_settings::MAX_SETTINGS_BYTES)?;
    title.model = title.model.trim().to_owned();
    if !title.is_valid() {
        return Err(SnapshotError::Invalid);
    }
    Ok(serde_json::to_value(title)?)
}

fn presets(data: Value) -> Result<Value> {
    let document: RemoteCostPresetDocument = limited(data, token_pricing::MAX_PRESET_BYTES)?;
    if !document.is_valid() {
        return Err(SnapshotError::Invalid);
    }
    Ok(serde_json::to_value(document)?)
}

fn directories(data: Value) -> Result<Value> {
    let mut directories = serde_json::from_value::<Directories>(data)?;
    directories.changed.retain(|name| {
        matches!(
            name.as_str(),
            "notes" | "boards" | "workbooks" | "mind-maps" | "ssh-profiles" | "official-usage"
        )
    });
    Ok(serde_json::to_value(directories)?)
}

fn policy(data: Value) -> Result<Value> {
    let preferences: Preferences = limited(data, crate::update_peers::MAX_POLICY_BYTES as u64)?;
    if !preferences.is_valid() {
        return Err(SnapshotError::Invalid);
    }
    Ok(serde_json::to_value(preferences)?)
}

impl Session {
    pub(super) fn empty_devices<R: Runtime>(&self, app: &AppHandle<R>) {
        if self.user.is_some() {
            if let Ok(directory) =
                gui_devices::device_directory(app, &self.settings, Some(Default::default()))
            {
                self.publish(app, "devices", json!(directory));
            }
        }
    }

    pub(super) fn apply<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        topic: &str,
        data: Value,
    ) -> Result<()> {
        let (name, data) = match topic {
            "announcement" => ("announcement", canonical::<CloudAnnouncement>(data)?),
            "notifications" => ("notifications", canonical::<Vec<CloudNotification>>(data)?),
            "faqs" => ("faqs", canonical::<Vec<CloudFaq>>(data)?),
            "currency-rates" => ("currency-rates", canonical::<CloudCurrencyRates>(data)?),
            "title-settings" => ("title-settings", title(data)?),
            "token-cost-presets" => ("token-cost-presets", presets(data)?),
            "update-sharing" => ("update-sharing", policy(data)?),
            "releases" => ("releases", releases::decode(data)?),
            "codex-status" => (
                "codex-status",
                canonical::<crate::codex_service_status::CodexServiceStatus>(data)?,
            ),
            _ if self.user.is_none() => return Err(SnapshotError::Invalid),
            "mailbox" => ("mailbox", canonical::<Mailbox>(data)?),
            "directories" => ("directories", directories(data)?),
            "port-mappings" => ("port-mappings", mappings(data)?),
            "devices" => {
                let response = serde_json::from_value(data)?;
                let directory = gui_devices::device_directory(app, &self.settings, Some(response))
                    .map_err(|_| SnapshotError::Invalid)?;
                ("devices", serde_json::to_value(directory)?)
            }
            "accounts" => return self.accounts(app, serde_json::from_value(data)?),
            "usage-quotas" => {
                let summary = serde_json::from_value(data)?;
                official_usage::save_quotas(&self.credentials, &summary);
                if self.generation.current(app) {
                    crate::codex_runtime::refresh_usage_summary();
                }
                return Ok(());
            }
            _ => return Err(SnapshotError::Invalid),
        };
        self.publish(app, name, data);
        Ok(())
    }

    fn accounts<R: Runtime>(&self, app: &AppHandle<R>, data: CloudAccountsResponse) -> Result<()> {
        let mut changed = false;
        let mut failed = false;
        for account in &data.accounts {
            if !self.generation.current(app) {
                return Err(SnapshotError::Invalid);
            }
            // Reuse the field clocks and compare-and-swap guard of credential rotation.
            // Destructive tombstones and activation stay in explicit sync/login flows.
            match with_cloud_session(app, &self.credentials, || {
                apply_remote_account_with_activation(app, account, false)
            }) {
                Ok(applied) => changed |= applied,
                Err(_) => failed = true,
            }
        }
        if changed && self.generation.current(app) {
            app.emit("accounts-changed", ())
                .map_err(|_| SnapshotError::Invalid)?;
            crate::codex_runtime::refresh_usage_summary();
            crate::system_tray::refresh_menu(app);
        }
        if failed {
            return Err(SnapshotError::Invalid);
        }
        Ok(())
    }
}
