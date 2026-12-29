//! A release snapshot can arrive before the independent upstream mirrors finish.
//! Cache only validated fields and merge them within the current login generation.
use super::payload::SnapshotError;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

const CDN: &str = "https://persistent.oaistatic.com/codex-app-prod/releases";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Installer {
    schema_version: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    package_identity: Option<String>,
    package_version: String,
    packages: Vec<Package>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Package {
    architecture: String,
    download_url: String,
}

impl Installer {
    fn valid(&self) -> bool {
        let version = &self.package_version;
        if self.schema_version != 1
            || self
                .package_identity
                .as_deref()
                .is_some_and(|id| id != "OpenAI.Codex")
            || version.split('.').count() != 4
            || !version.split('.').all(|part| {
                part.len() <= 5
                    && part.bytes().all(|b| b.is_ascii_digit())
                    && part.parse::<u16>().is_ok()
            })
            || !(1..=2).contains(&self.packages.len())
        {
            return false;
        }
        let mut architectures = std::collections::HashSet::new();
        self.packages.iter().all(|package| {
            let arch = package.architecture.as_str();
            matches!(arch, "x64" | "arm64")
                && architectures.insert(arch)
                && package.download_url == format!("{CDN}/{version}/ChatGPT-{arch}.msix")
        })
    }
}

fn installer(data: Value) -> Option<Value> {
    if data.get("packageIdentity").is_some_and(Value::is_null) {
        return None;
    }
    let installer: Installer = serde_json::from_value(data).ok()?;
    if !installer.valid() {
        return None;
    }
    serde_json::to_value(installer).ok()
}

fn tag(key: &str, data: Value) -> Option<Value> {
    let name = data.as_str()?;
    let version = if key == "codexCli" {
        name.strip_prefix("rust-v")?
    } else {
        name.strip_prefix('v').unwrap_or(name)
    };
    (name.len() <= 128 && semver::Version::parse(version).is_ok()).then_some(data)
}

pub(super) fn decode(mut input: Value) -> Result<Value, SnapshotError> {
    let source = input.as_object_mut().ok_or(SnapshotError::Invalid)?;
    let mut fields = Map::new();
    let mut rejected = false;
    for key in ["desktop", "native", "codexCli", "chatGptWindows"] {
        let Some(raw) = source.remove(key).filter(|value| !value.is_null()) else {
            continue;
        };
        let field = if key == "chatGptWindows" {
            installer(raw)
        } else {
            tag(key, raw)
        };
        if let Some(value) = field {
            fields.insert(key.to_owned(), value);
        } else {
            rejected = true;
        }
    }
    if rejected && fields.is_empty() {
        return Err(SnapshotError::Invalid);
    }
    Ok(Value::Object(fields))
}

pub(super) fn merge(data: &mut Value, previous: &Value) {
    if let (Some(data), Some(previous)) = (data.as_object_mut(), previous.as_object()) {
        for (field, old) in previous {
            data.entry(field).or_insert_with(|| old.clone());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn windows() -> Value {
        json!({"schemaVersion":1, "packageIdentity":"OpenAI.Codex",
            "packageVersion":"1.2.3.4", "packages":[{"architecture":"x64",
            "downloadUrl": format!("{CDN}/1.2.3.4/ChatGPT-x64.msix"),"token":"redacted"}]})
    }

    #[test]
    fn partial_release_snapshots_cannot_erase_other_sources() {
        let previous =
            decode(json!({"desktop":"v1.2.3","native":"1.2.4","secret":"redacted"})).unwrap();
        let mut next = decode(json!({"desktop":null,"codexCli":"rust-v0.161.0",
            "chatGptWindows":windows()}))
        .unwrap();
        merge(&mut next, &previous);
        assert_eq!(next["desktop"], "v1.2.3");
        assert_eq!(next["native"], "1.2.4");
        assert_eq!(next["codexCli"], "rust-v0.161.0");
        assert_eq!(next["chatGptWindows"]["packages"][0]["architecture"], "x64");
        assert!(!next.to_string().contains("redacted"));
    }

    #[test]
    fn rejects_untrusted_release_urls_duplicates_and_invalid_versions() {
        let mut manifest = windows();
        manifest["packages"][0]["downloadUrl"] = "https://example.org/ChatGPT-x64.msix".into();
        assert!(installer(manifest).is_none());
        let mut manifest = windows();
        let package = manifest["packages"][0].clone();
        manifest["packages"] = json!([package, package]);
        assert!(installer(manifest).is_none());
        assert!(decode(json!({"codexCli":"0.1.0"})).is_err());
        assert_eq!(
            decode(json!({"codexCli":"bad","native":"1.0.0"})).unwrap(),
            json!({"native":"1.0.0"})
        );
    }
}
