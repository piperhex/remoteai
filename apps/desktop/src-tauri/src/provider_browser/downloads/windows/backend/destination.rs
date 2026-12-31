//! The final UUID directory is published as a unit, never while the file is partial.
use super::{Failure, Result};
use std::{
    fs,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    time::Duration,
};
use tempfile::TempDir;
use tokio::{fs::File, io::AsyncWriteExt};
use windows::{
    core::HSTRING,
    Win32::{
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_APARTMENTTHREADED,
        },
        UI::Shell::{AttachmentServices, IAttachmentExecute},
    },
};
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

const PARTIAL: &str = "receiving.part";
const CHECK_TIMEOUT: Duration = Duration::from_secs(120);

pub(super) struct Destination {
    pub file: File,
    staging: TempDir,
    path: PathBuf,
}

impl Destination {
    pub async fn create(path: PathBuf) -> Result<Self> {
        tokio::task::spawn_blocking(move || {
            if !path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(crate::download_files::valid_name)
            {
                return Err(Failure::Storage);
            }
            let directory = path.parent().ok_or(Failure::Storage)?;
            let root = directory.parent().ok_or(Failure::Storage)?;
            fs::create_dir_all(root)?;
            if !regular(root)?.is_dir() || directory.try_exists()? {
                return Err(Failure::Storage);
            }
            let staging = tempfile::Builder::new()
                .prefix(".downloading-")
                .tempdir_in(root)?;
            let file = fs::File::create_new(staging.path().join(PARTIAL))?;
            Ok(Self {
                file: File::from_std(file),
                staging,
                path,
            })
        })
        .await
        .map_err(|_| Failure::Storage)?
    }

    pub async fn discard(self) -> Result<()> {
        drop(self.file.into_std().await);
        tokio::task::spawn_blocking(move || self.staging.close())
            .await
            .map_err(|_| Failure::Storage)??;
        Ok(())
    }

    pub async fn commit(
        mut self,
        origin: String,
        received: u64,
        commands: &tokio::sync::mpsc::Receiver<super::Action>,
    ) -> Result<bool> {
        self.file.flush().await?;
        self.file.sync_all().await?;
        drop(self.file.into_std().await);
        let target = self.path.parent().ok_or(Failure::Storage)?.to_owned();
        let check = tokio::task::spawn_blocking(move || {
            validate(self.staging.path(), &self.path, &origin, received)?;
            Ok::<_, Failure>(self.staging)
        });
        // A hung trust service must not leave the task downloading indefinitely.
        // Only this caller can publish. A late worker result drops the staging directory.
        let staging = tokio::time::timeout(CHECK_TIMEOUT, check)
            .await
            .map_err(|_| Failure::Security)?
            .map_err(|_| Failure::Storage)??;
        // A removal while Windows was inspecting the attachment still cancels publication.
        if commands.is_closed() {
            tokio::task::spawn_blocking(move || staging.close())
                .await
                .map_err(|_| Failure::Storage)??;
            return Ok(false);
        }
        // On Windows a directory rename fails if the destination already exists.
        tokio::fs::rename(staging.path(), target).await?;
        drop(staging.keep());
        Ok(true)
    }
}

fn regular(path: &Path) -> Result<fs::Metadata> {
    let metadata = path.symlink_metadata()?;
    if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(Failure::Storage);
    }
    Ok(metadata)
}

fn validate(staging: &Path, path: &Path, origin: &str, received: u64) -> Result<()> {
    let name = path.file_name().ok_or(Failure::Storage)?;
    let file = staging.join(name);
    let partial = staging.join(PARTIAL);
    if !regular(staging.parent().ok_or(Failure::Storage)?)?.is_dir()
        || !regular(staging)?.is_dir()
        || !regular(&partial)?.is_file()
    {
        return Err(Failure::Storage);
    }
    if file != partial {
        if file.try_exists()? {
            return Err(Failure::Storage);
        }
        fs::rename(partial, &file)?;
    }
    // Give Windows the real extension, but never persist a signed URL in the zone metadata.
    check_attachment(&file, origin).map_err(|_| Failure::Security)?;
    let metadata = regular(&file)?;
    if !metadata.is_file() || metadata.len() != received {
        return Err(Failure::Mismatch);
    }
    Ok(())
}

fn check_attachment(path: &Path, origin: &str) -> windows::core::Result<()> {
    // SAFETY: This blocking worker owns its COM initialization. Release the attachment
    // object on the same thread before balancing the successful CoInitializeEx call.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let result = (|| {
            let attachment: IAttachmentExecute =
                CoCreateInstance(&AttachmentServices, None, CLSCTX_INPROC_SERVER)?;
            attachment.SetSource(&HSTRING::from(origin))?;
            attachment.SetLocalPath(&HSTRING::from(path.as_os_str()))?;
            attachment.Save()
        })();
        CoUninitialize();
        result
    }
}
