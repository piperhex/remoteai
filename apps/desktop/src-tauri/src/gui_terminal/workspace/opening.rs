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
    // Dropping a disconnected caller's future must not interrupt publication after PTY creation.
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let project = shell.project_cwd.as_deref().unwrap_or(&shell.cwd);
        let key = shell
            .npm_script
            .as_ref()
            .map(|name| scripts::Key::new(owner.clone(), project, &shell.cwd, name));
        app.state::<Registry>().open_script_once(key.as_ref(), || {
            start_shell(&app, owner, shell, key.as_ref())
        })
    })
    .await
    .map_err(|_| TerminalError::Start)?
}

fn start_shell<R: tauri::Runtime>(
    app: &AppHandle<R>,
    owner: Option<String>,
    shell: Shell,
    script: Option<&scripts::Key>,
) -> Result<Value> {
    let project = shell.project_cwd.unwrap_or_else(|| shell.cwd.clone());
    let registry = app.state::<Registry>();
    let slot = registry.reserve(&owner)?;
    let output = Arc::new(Output::default());
    let sink = output.clone();
    let request = OpenTerminal {
        cwd: Some(shell.cwd.clone()),
        size: shell.size,
        npm_script: shell.npm_script,
    };
    let service = app.state::<Arc<TerminalState>>().inner().clone();
    let info = service.open(request, Arc::new(move |event| sink.push(event)))?;
    let id = info.id.clone();
    let publish = || {
        let mut info = serialize(info)?;
        if script.is_some() {
            info["npmScriptCwd"] = shell.cwd.into();
        }
        info["projectCwd"] = project.clone().into();
        registry.register(
            owner,
            Session {
                id: id.clone(),
                info,
                project: protocol::project_key(&project),
                script: script.cloned(),
                ssh: false,
                viewports: Default::default(),
                output,
                flow: Default::default(),
                _slot: slot,
            },
        )
    };
    publish().inspect_err(|_| {
        if let Err(error) = service.close(&id) {
            eprintln!("Could not close unpublished AgentHub terminal: {error}");
        }
    })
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
            script: None,
            ssh: true,
            viewports: Default::default(),
            output,
            flow: Default::default(),
            _slot: slot,
        },
    )
}
