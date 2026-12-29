use super::connection::{Error, Result};
use crate::{codex_gui::web, web_server::hosted_streams};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime};
use tokio::sync::watch;

const MAX_VIEWED_THREADS: usize = 256;
const MAX_THREAD_ID_BYTES: usize = 256;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub(super) enum Request {
    Subscribe {
        #[serde(rename = "accessKey")]
        access_key: Option<String>,
        #[serde(flatten)]
        channel: Channel,
    },
}

#[derive(Clone, Deserialize)]
#[serde(tag = "channel", rename_all = "lowercase")]
pub(super) enum Channel {
    Gui {
        cursor: Option<web::Cursor>,
        #[serde(default, rename = "viewedThreads")]
        viewed: Vec<String>,
    },
    Streams {
        streams: Vec<hosted_streams::Reader>,
    },
}

#[derive(Serialize)]
#[serde(tag = "type", content = "data", rename_all = "lowercase")]
enum Reply<T> {
    Batch(T),
}

fn encode<T: Serialize>(batch: T) -> Result<String> {
    serde_json::to_string(&Reply::Batch(batch)).map_err(|_| Error::Unavailable)
}

impl Channel {
    pub(super) fn watch<R: Runtime>(&self, app: &AppHandle<R>) -> watch::Receiver<()> {
        match self {
            Self::Gui { .. } => web::pushed(app),
            Self::Streams { .. } => hosted_streams::pushed(),
        }
    }

    pub(super) fn validate(&self) -> Result<()> {
        if let Self::Gui { viewed, .. } = self {
            if viewed.len() > MAX_VIEWED_THREADS
                || viewed
                    .iter()
                    .any(|id| id.is_empty() || id.len() > MAX_THREAD_ID_BYTES)
            {
                return Err(Error::Invalid);
            }
        }
        Ok(())
    }

    /// A GUI view update never rewinds or skips the server cursor. Each stream cursor, by
    /// contrast, acknowledges only frames actually consumed by this browser.
    pub(super) fn update(&mut self, incoming: Self) -> Result<()> {
        incoming.validate()?;
        match (self, incoming) {
            (Self::Gui { viewed, .. }, Self::Gui { viewed: next, .. }) => *viewed = next,
            (Self::Streams { streams }, Self::Streams { streams: next }) => *streams = next,
            _ => return Err(Error::Invalid),
        }
        Ok(())
    }

    pub(super) async fn batch<R: Runtime>(
        &mut self,
        app: &AppHandle<R>,
        initial: bool,
    ) -> Result<Option<String>> {
        let mut next = self.clone();
        let app = app.clone();
        let (channel, batch) = tokio::task::spawn_blocking(move || {
            let batch = next.read(&app, initial)?;
            Ok::<_, Error>((next, batch))
        })
        .await
        .map_err(|_| Error::Unavailable)??;
        *self = channel;
        Ok(batch)
    }

    fn read<R: Runtime>(&mut self, app: &AppHandle<R>, initial: bool) -> Result<Option<String>> {
        match self {
            Self::Gui { cursor, viewed } => {
                let batch = web::poll_wait(app, cursor.clone(), Some(viewed.clone()), None)
                    .map_err(|_| Error::Unavailable)?;
                if !initial && cursor.as_ref() == Some(&batch.cursor) {
                    return Ok(None);
                }
                *cursor = Some(batch.cursor.clone());
                encode(batch).map(Some)
            }
            Self::Streams { streams } => {
                let replies: Option<Vec<hosted_streams::Reply>> =
                    hosted_streams::push_batch(streams).map_err(|_| Error::Invalid)?;
                replies.map(encode).transpose()
            }
        }
    }
}
