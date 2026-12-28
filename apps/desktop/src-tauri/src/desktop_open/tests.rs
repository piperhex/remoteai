use super::*;
use std::path::PathBuf;
use url::Url;

fn args(input: &[&str]) -> Vec<String> {
    std::iter::once("csw")
        .chain(input.iter().copied())
        .map(String::from)
        .collect()
}

fn here() -> PathBuf {
    std::env::current_dir().unwrap()
}

#[test]
fn preserves_order_unicode_spaces_and_website_query_and_fragment() {
    let base = here();
    let path = base.join("团队 #1.XMind");
    let file = Url::from_file_path(&path).unwrap();
    let link = "https://example.org/read.md?q=a%20b&c=%23#chapter";
    let targets = target::arguments(
        &args(&["relative.Md", link, file.as_str(), "表格.XLSX"]),
        &base,
    );
    let [Target::Document(note), Target::Website(website), Target::Document(map), Target::Document(sheet)] =
        targets.as_slice()
    else {
        panic!("missing launch targets")
    };
    assert_eq!(note.path, base.join("relative.Md"));
    assert_eq!(website.as_str(), link);
    assert_eq!(map.path, path);
    assert_eq!(sheet.path, base.join("表格.XLSX"));
}

#[test]
fn accepts_only_supported_local_documents_and_web_protocols() {
    let ignored = args(&[
        "cswitch://v1/import",
        "javascript:alert(1)",
        "ftp://example.org/map.rmind",
        "https://admin:password@example.org/",
        "https:private.md",
        "https:///private.md",
        "https://host\nname/private.md",
        "http://[invalid/notes.md",
        r"http:\\example.org\notes.md",
        "file:relative.md",
        "http://ipc.localhost/test",
        "https://tauri.localhost/",
        "file://host/share/data.md",
        "file:///tmp/test.md?part=1",
        "--report=secret.md",
        "file.pdf.exe",
        "file://host/share/data.pdf",
        "file:///tmp/report.pdf?download=1",
        "book.xlsx.exe",
        "image.png",
        "markdown.markdown",
    ]);
    assert!(target::arguments(&ignored, &here()).is_empty());
    for (extension, mib) in [("md", 16), ("rmind", 128), ("xmind", 16), ("xlsx", 50)] {
        let path = here().join(format!("test.{extension}"));
        let args = args(&["--open-file", path.to_str().unwrap()]);
        let expected = Target::Document(Document {
            path,
            limit: mib * 1024 * 1024,
        });
        assert_eq!(target::arguments(&args, &here()), vec![expected]);
    }
    for name in ["index.htm", "local site.HTML"] {
        let url = Url::from_file_path(here().join(name)).unwrap();
        assert_eq!(target::from_url(url.clone()), Some(Target::Html(url)));
    }
}

#[tokio::test]
async fn opens_local_pdfs_in_the_browser_without_an_import_grant() {
    let base = here();
    let name = "报告 #1 100%20.PdF";
    let path = base.join(name);
    let url = Url::from_file_path(&path).unwrap();
    let queue = OpenQueue::new();
    for launch in [
        args(&["--open-file", path.to_str().unwrap()]),
        args(&[name]),
        args(&[url.as_str()]),
    ] {
        assert!(queue.push(target::arguments(&launch, &base)));
        let request = queue.take().await.unwrap();
        assert_eq!(
            serde_json::to_value(request).unwrap(),
            serde_json::json!({ "kind": "pdf", "url": url })
        );
        assert!(queue.inbox.lock().await.grant.is_none());
    }
    assert_eq!(target::from_url(url.clone()), Some(Target::Pdf(url)));
    let link = "https://example.org/report.pdf?source=web#page=2";
    assert_eq!(
        target::arguments(&args(&["--open-url", link]), &base),
        [Target::Website(Url::parse(link).unwrap())]
    );
    assert!(target::arguments(&args(&["--open-url", path.to_str().unwrap()]), &base).is_empty());
}

#[test]
fn shell_verbs_cannot_change_launch_modes_or_start_helpers() {
    for verb in ["--open-file", "--open-url"] {
        assert!(invalid_shell_launch(args(&[verb])));
        assert!(invalid_shell_launch(args(&[verb, ""])));
        assert!(invalid_shell_launch(args(&[verb, "--headless"])));
        assert!(invalid_shell_launch(args(&[
            verb,
            "https://example.org/",
            "--headless",
            "--port=8532"
        ])));
        assert!(!invalid_shell_launch(args(&[verb, "one target"])));
    }
    assert!(!invalid_shell_launch(args(&["--headless", "--port=8532"])));
}

#[test]
fn shell_website_verb_never_opens_files_or_additional_arguments() {
    let root = here();
    let path = root.join("private.md");
    for input in [
        args(&["--open-url", path.to_str().unwrap()]),
        args(&["--open-url", Url::from_file_path(&path).unwrap().as_str()]),
        args(&["--open-url", "https://example.org", path.to_str().unwrap()]),
        args(&["--open-file", "https://example.org/example.xlsx"]),
        args(&["--open-file", "relative.md"]),
    ] {
        assert!(target::arguments(&input, &root).is_empty());
    }
    let url = Url::parse("http://example.org:12345/").unwrap();
    assert_eq!(
        target::arguments(&args(&["--open-url", url.as_str()]), &root),
        [Target::Website(url)]
    );
}

#[cfg(windows)]
#[test]
fn rejects_unc_device_and_alternate_stream_paths() {
    let input = args(&[
        r"\\server\share\private.md",
        r"\\.\Device\test.md",
        r"C:\test:data.md",
    ]);
    assert!(target::arguments(&input, &here()).is_empty());
}

#[tokio::test]
async fn launch_grants_are_single_use_and_only_the_main_renderer_gets_a_basename() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.md");
    fs::write(&path, b"# Markdown\n").unwrap();
    let queue = OpenQueue::new();
    queue.push(target::arguments(
        &args(&["notes.md", "https://example.org/"]),
        dir.path(),
    ));
    let request = queue.take().await.unwrap();
    let json = serde_json::to_value(&request).unwrap();
    assert_eq!(json["kind"], "document");
    assert_eq!(json["name"], "notes.md");
    assert!(json.get("path").is_none());
    let OpenRequest::Document { id, .. } = request else {
        panic!()
    };
    assert_eq!(
        queue.claim(Uuid::new_v4()).await,
        Err(OpenError::Unavailable)
    );
    let file = queue.claim(id).await.unwrap();
    assert_eq!(read(file).unwrap(), b"# Markdown\n");
    assert_eq!(queue.claim(id).await, Err(OpenError::Unavailable));
    assert!(matches!(
        queue.take().await,
        Some(OpenRequest::Website { .. })
    ));
    assert!(queue.take().await.is_none());
}

#[tokio::test]
async fn reading_the_next_request_revokes_unclaimed_access() {
    let queue = OpenQueue::new();
    queue.push(target::arguments(&args(&["a.md", "b.md"]), &here()));
    let Some(OpenRequest::Document { id, .. }) = queue.take().await else {
        panic!()
    };
    assert!(queue.take().await.is_some());
    assert_eq!(queue.claim(id).await, Err(OpenError::Unavailable));
}

#[test]
fn bounded_reads_reject_directories_missing_and_oversize_files() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("small.xlsx");
    let checked = |path| read(Document { path, limit: 4 });
    assert_eq!(checked(dir.path().to_owned()), Err(OpenError::Unavailable));
    assert_eq!(checked(path.clone()), Err(OpenError::Unavailable));
    fs::write(&path, [1, 2, 3, 4, 5]).unwrap();
    assert_eq!(checked(path.clone()), Err(OpenError::TooLarge));
    fs::write(&path, [1, 2, 3, 4]).unwrap();
    assert_eq!(checked(path).unwrap(), [1, 2, 3, 4]);
}
