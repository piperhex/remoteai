use super::super::types::{TerminalRequest, TerminalSize};
use super::*;
use std::collections::HashMap;
use std::time::{Duration, Instant};

const VIEWER_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_VIEWERS: usize = 128;

#[derive(serde::Deserialize)]
pub(crate) struct Viewport {
    id: uuid::Uuid,
    size: TerminalSize,
}

impl Viewport {
    pub(super) fn legacy(size: TerminalSize) -> Self {
        Self {
            id: uuid::Uuid::nil(),
            size,
        }
    }
}

#[derive(Default)]
pub(super) struct Viewports {
    viewers: HashMap<uuid::Uuid, (TerminalSize, Instant)>,
    applied: Option<TerminalSize>,
}

impl Viewports {
    fn size(&mut self, viewport: Viewport, now: Instant) -> TerminalSize {
        self.viewers
            .retain(|_, (_, seen)| now.duration_since(*seen) < VIEWER_TIMEOUT);
        if self.viewers.len() < MAX_VIEWERS || self.viewers.contains_key(&viewport.id) {
            self.viewers.insert(viewport.id, (viewport.size, now));
        }
        self.viewers
            .values()
            .fold(viewport.size, |size, (other, _)| TerminalSize {
                cols: size.cols.min(other.cols),
                rows: size.rows.min(other.rows),
            })
    }
}

// A ConPTY redraw spans the host's entire grid. Keep that grid inside every live viewer.
pub(super) async fn observe<R: tauri::Runtime>(
    app: &AppHandle<R>,
    session: &Session,
    viewport: Viewport,
) -> Result<()> {
    // A physically large display can fit more cells than the PTY service supports.
    let viewport = Viewport {
        size: viewport.size.bounded(),
        ..viewport
    };
    let mut views = session.viewports.lock().await;
    let size = views.size(viewport, Instant::now());
    if views.applied == Some(size) {
        return Ok(());
    }
    let id = session.id.clone();
    if session.ssh {
        app.state::<Arc<csw_ssh_client::Client>>()
            .command(csw_ssh_client::Command::Resize {
                id,
                size: csw_ssh_client::Size {
                    cols: size.cols,
                    rows: size.rows,
                },
            })
            .await?;
    } else {
        actions::shell(app, TerminalRequest::Resize { id, size }).await?;
    }
    views.applied = Some(size);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn uses_the_common_grid_until_the_smaller_viewer_detaches() {
        let mut views = Viewports::default();
        let now = Instant::now();
        let pc = uuid::Uuid::new_v4();
        let phone = uuid::Uuid::new_v4();
        let wide = TerminalSize {
            cols: 100,
            rows: 16,
        };
        let tall = TerminalSize { cols: 42, rows: 44 };
        assert_eq!(views.size(Viewport { id: pc, size: wide }, now), wide);
        assert_eq!(
            views.size(
                Viewport {
                    id: phone,
                    size: tall
                },
                now
            ),
            TerminalSize { cols: 42, rows: 16 }
        );
        assert_eq!(
            views.size(
                Viewport {
                    id: phone,
                    size: tall
                },
                now + VIEWER_TIMEOUT
            ),
            tall
        );
    }
}
