use super::{save, Registry};
use serde::{Deserialize, Serialize};
use std::{fs, io};
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceIdentity {
    device_id: Uuid,
}

impl Registry {
    /// Retain one UUID for this OS user independently of the selectable desktop Home.
    /// Only a missing record permits generation. A broken record needs a known ID to repair it.
    pub fn device_id(&self, previous: Option<Uuid>) -> io::Result<Uuid> {
        let lock = self.file("device-id.lock")?;
        lock.lock()?;
        let path = self.control.join("device-id.json");
        let previous = previous.filter(|id| !id.is_nil());
        let device_id = match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<DeviceIdentity>(&bytes) {
                Ok(identity) if !identity.device_id.is_nil() => return Ok(identity.device_id),
                _ => previous.ok_or(io::ErrorKind::InvalidData)?,
            },
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                previous.unwrap_or_else(Uuid::new_v4)
            }
            Err(error) => return Err(error),
        };
        save(&path, &DeviceIdentity { device_id })?;
        Ok(device_id)
    }
}
