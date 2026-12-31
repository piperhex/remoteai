//! Parse only OS launch arguments. A web link can never grant access to a local document.
use std::path::{Path, PathBuf};
use url::Url;

const MAX_WEB_URL: usize = 4096; // Same limit as pageUrl in the browser.
const MIB: u64 = 1024 * 1024;

#[derive(Debug, PartialEq)]
pub(super) enum Target {
    Website(Url),
    Html(Url),
    Pdf(Url),
    Document(Document),
}

#[derive(Debug, PartialEq)]
pub(super) struct Document {
    pub path: PathBuf,
    pub limit: u64,
}

fn website(url: Url) -> Option<Target> {
    (url.as_str().len() <= MAX_WEB_URL && crate::provider_browser::allowed_url(&url, None))
        .then_some(Target::Website(url))
}

fn web_argument(value: &str) -> Option<Target> {
    // Avoid the URL parser's repair of malformed scheme separators and embedded controls.
    let (scheme, tail) = value.split_once("://")?;
    if (!scheme.eq_ignore_ascii_case("https") && !scheme.eq_ignore_ascii_case("http"))
        || tail.starts_with('/')
        || value.contains('\\')
        || value.chars().any(char::is_control)
    {
        return None;
    }
    website(Url::parse(value).ok()?)
}

fn local(path: PathBuf) -> Option<Target> {
    if !path.is_absolute() || path.to_str()?.starts_with("//") {
        return None;
    }
    #[cfg(windows)]
    if !matches!(path.components().next(), Some(std::path::Component::Prefix(p))
        if matches!(p.kind(), std::path::Prefix::Disk(_)))
        || path.to_str()?.get(2..)?.contains(':')
    {
        return None;
    }
    // Match the size caps in notes/model, mind-map/{rmind,editorFiles} and workbooks/model.
    let limit = match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "md" | "xmind" => 16 * MIB,
        "rmind" => 128 * MIB,
        "xlsx" => 50 * MIB,
        "html" | "htm" => return Url::from_file_path(path).ok().map(Target::Html),
        "pdf" => return Url::from_file_path(path).ok().map(Target::Pdf),
        _ => return None,
    };
    Some(Target::Document(Document { path, limit }))
}

pub(super) fn from_url(url: Url) -> Option<Target> {
    if url.scheme() != "file" {
        return website(url);
    }
    if url.has_host() || url.query().is_some() || url.fragment().is_some() {
        return None;
    }
    local(url.to_file_path().ok()?)
}

fn argument(value: &str, cwd: &Path) -> Option<Target> {
    if value.starts_with('-') || value.contains(['\r', '\n', '\0']) {
        return None;
    }
    let path = Path::new(value);
    if path.is_absolute() {
        return local(path.to_owned());
    }
    if value.contains("://") || Url::parse(value).is_ok() {
        return if value
            .get(..7)
            .is_some_and(|s| s.eq_ignore_ascii_case("file://"))
        {
            from_url(Url::parse(value).ok()?)
        } else {
            web_argument(value)
        };
    }
    local(cwd.join(path))
}

/// Explicit verbs are for Windows shell registration. %U launchers and manual invocations
/// can also supply several paths and URLs, relative to the launching process.
pub(super) fn arguments(argv: &[String], cwd: &Path) -> Vec<Target> {
    let Some((_, args)) = argv.split_first() else {
        return Vec::new();
    };
    match args {
        [verb, value] if verb == "--open-url" => web_argument(value).into_iter().collect(),
        [verb, value] if verb == "--open-file" => local(PathBuf::from(value)).into_iter().collect(),
        [verb, ..] if verb.starts_with("--open-") => Vec::new(),
        _ => args.iter().filter_map(|arg| argument(arg, cwd)).collect(),
    }
}

/// Do not pass extra arguments from a malformed shell command to any helper or launch mode.
pub(crate) fn invalid_shell_launch(
    args: impl IntoIterator<Item = impl AsRef<std::ffi::OsStr>>,
) -> bool {
    let mut args = args.into_iter().skip(1);
    if !args
        .next()
        .is_some_and(|arg| arg.as_ref() == "--open-url" || arg.as_ref() == "--open-file")
    {
        return false;
    }
    !args.next().is_some_and(|arg| {
        let value = arg.as_ref().to_string_lossy();
        !value.is_empty() && !value.starts_with('-')
    }) || args.next().is_some()
}
