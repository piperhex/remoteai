use super::super::{
    types::{OpenTerminal, TerminalEvent, TerminalSize},
    TerminalState,
};
use super::*;

pub(super) struct Shell {
    pub cwd: String,
    pub size: TerminalSize,
    pub project_cwd: Option<String>,
    pub npm_script: Option<String>,
}

pub(super) async fn shell<R: tauri::Runtime>(
    app: &AppHandle<R>,
    owner: Option<String>,
    shell: Shell,
) -> Result<Value> {
    let registry = app.state::<Registry>();
    let slot = registry.reserve(&owner)?;
    let output = Arc::new(Output::default());
    let sink = output.clone();
    let project = shell.project_cwd.unwrap_or_else(|| shell.cwd.clone());
    let request = OpenTerminal {
        cwd: Some(shell.cwd.clone()),
        size: shell.size,
        npm_script: shell.npm_script,
    };
    let service = app.state::<Arc<TerminalState>>().inner().clone();
    let info = tauri::async_runtime::spawn_blocking(move || {
        service.open(request, Arc::new(move |event| sink.push(event)))
    })
    .await
    .map_err(|_| TerminalError::Start)??;
    let id = info.id.clone();
    let is_script = info.npm_script.is_some();
    let mut info = serialize(info)?;
    if is_script {
        info["npmScriptCwd"] = shell.cwd.into();
    }
    info["projectCwd"] = project.clone().into();
    registry.register(
        owner,
        Session {
            id,
            info,
            project: protocol::project_key(&project),
            ssh: false,
            viewports: Default::default(),
            output,
            flow: Default::default(),
            _slot: slot,
        },
    )
}

pub(super) async fn ssh<R: tauri::Runtime>(
    app: &AppHandle<R>,
    owner: Option<String>,
    cwd: String,
    request: csw_ssh_client::Connect,
) -> Result<Value> {
    let registry = app.state::<Registry>();
    let slot = registry.reserve(&owner)?;
    let output = Arc::new(Output::default());
    let sink = output.clone();
    let service = app.state::<Arc<csw_ssh_client::Client>>().inner().clone();
    let info = service
        .open(
            request,
            Arc::new(move |event| {
                sink.push(match event {
                    csw_ssh_client::Event::Output { data } => TerminalEvent::Output { data },
                    csw_ssh_client::Event::Exit { code } => TerminalEvent::Exit { code },
                    csw_ssh_client::Event::Error { message } => TerminalEvent::Error { message },
                })
            }),
        )
        .await?;
    let id = info.id.clone();
    let mut info = serialize(info)?;
    info["projectCwd"] = cwd.clone().into();
    registry.register(
        owner,
        Session {
            id,
            info,
            project: protocol::project_key(&cwd),
            ssh: true,
            viewports: Default::default(),
            output,
            flow: Default::default(),
            _slot: slot,
        },
    )
}
