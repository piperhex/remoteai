use super::*;
use std::io::Write;

#[test]
fn workbooks_stream_from_the_scoped_url_without_decoding_binary_as_text() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("月报.XLSX");
    let bytes = b"PK\x03\x04\0\xff";
    std::fs::write(&path, bytes).unwrap();
    let data = load(&path).unwrap().unwrap();
    assert_eq!(data.kind, PreviewKind::Workbook);
    assert_eq!(data.size, Some(bytes.len() as u64));
    assert!(data.text.is_none());
    assert_eq!(serde_json::to_value(data).unwrap()["kind"], "workbook");
}

#[test]
fn presentations_are_streamed_without_reading_binary_data_as_text() {
    let directory = tempfile::tempdir().unwrap();
    for name in ["年报.PPT", "季度进度.pPtX"] {
        let path = directory.path().join(name);
        let bytes = b"\0\xff\0\xff";
        std::fs::write(&path, bytes).unwrap();
        let data = load(&path).unwrap().unwrap();
        assert_eq!(data.kind, PreviewKind::Presentation);
        assert_eq!(data.size, Some(bytes.len() as u64));
        assert!(data.text.is_none());
        assert_eq!(serde_json::to_value(data).unwrap()["kind"], "presentation");
    }
    let path = directory.path().join("slides.pptx.exe");
    std::fs::write(&path, b"\0\xff").unwrap();
    assert!(load(&path).unwrap().is_none());
}

#[test]
fn large_html_opens_without_materializing_source_in_the_preview_reply() {
    let directory = tempfile::tempdir().unwrap();
    for (name, size) in [
        ("index.HTML", MAX_TEXT_BYTES + 1),
        ("page.htm", 65 * 1024 * 1024),
        ("book.xhtml", MAX_JSON_BYTES + 1),
    ] {
        let path = directory.path().join(name);
        File::create(&path).unwrap().set_len(size).unwrap();
        let data = load(&path).unwrap().unwrap();
        assert_eq!(data.kind, PreviewKind::Html);
        assert_eq!(data.size, Some(size));
        assert!(data.text.is_none());
    }
}

#[test]
fn pdf_metadata_reports_exact_size_without_the_text_or_memory_preview_cap() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("paper.PDF");
    let file = File::create(&path).unwrap();
    let size = 80 * 1024 * 1024;
    file.set_len(size).unwrap();
    let data = load(&path).unwrap().unwrap();
    assert_eq!(data.size, Some(size));
    assert_eq!(data.kind, PreviewKind::Pdf);
    assert!(data.text.is_none());
}

#[test]
fn json_preview_reads_ten_megabytes_and_reports_the_original_byte_size() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("models.JSON");
    let bytes = format!("{{\"padding\":\"{}\"}}", "a".repeat(10 * 1024 * 1024));
    std::fs::write(&path, &bytes).unwrap();
    let data = load(&path).unwrap().unwrap();
    assert_eq!(data.text.as_deref(), Some(bytes.as_str()));
    assert_eq!(data.size, Some(bytes.len() as u64));
    assert_eq!(data.kind, PreviewKind::Text);
}

#[test]
fn json_reader_honors_its_bound_and_keeps_other_text_limits() {
    let directory = tempfile::tempdir().unwrap();
    for (name, limit) in [("models.json", MAX_JSON_BYTES), ("code.ts", MAX_TEXT_BYTES)] {
        let path = directory.path().join(name);
        let mut file = File::create(&path).unwrap();
        file.write_all(b"{}").unwrap();
        file.set_len(limit + 1).unwrap();
        assert!(load(&path).unwrap().is_none());
    }
}

#[test]
fn utf16_json_size_includes_bom_and_original_encoding() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("encoded.json");
    let text = "{\"name\":\"中文\"}";
    let mut bytes = vec![0xff, 0xfe];
    bytes.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
    std::fs::write(&path, &bytes).unwrap();
    let data = load(&path).unwrap().unwrap();
    assert_eq!(data.size, Some(bytes.len() as u64));
    assert_eq!(data.text.as_deref(), Some(text));
}
