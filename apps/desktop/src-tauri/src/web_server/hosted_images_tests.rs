use super::*;
use std::{io::Write, net::TcpListener, thread};

fn png() -> Vec<u8> {
    let mut bytes = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(2, 2)
        .write_to(&mut bytes, ImageFormat::Png)
        .unwrap();
    bytes.into_inner()
}

fn server(status: &str, mime: &str, body: Vec<u8>) -> (String, thread::JoinHandle<String>) {
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/image", socket.local_addr().unwrap());
    let head = format!("HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
    let join = thread::spawn(move || {
        let (mut stream, _) = socket.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let mut request = Vec::new();
        let mut byte = [0];
        while stream.read_exact(&mut byte).is_ok() {
            request.push(byte[0]);
            if request.ends_with(b"\r\n\r\n") {
                break;
            }
        }
        stream.write_all(head.as_bytes()).unwrap();
        // Oversized replies can intentionally be rejected before the body is read.
        let _ = stream.write_all(&body);
        String::from_utf8(request).unwrap()
    });
    (url, join)
}

#[test]
fn rejects_credentials_non_http_and_overlong_urls() {
    for value in [
        "file:///tmp/image.png",
        "data:image/png;base64,abcd",
        "javascript:alert(1)",
        "http://user:password@example.com/image",
        "https://user@example.com/image",
        "//example.com/image",
    ] {
        assert!(parse_url(value).is_err(), "{value}");
    }
    assert!(parse_url(&format!(
        "https://example.com/{}",
        "x".repeat(MAX_URL_BYTES)
    ))
    .is_err());
    assert_eq!(
        parse_url("http://127.0.0.1:1234/image#fragment")
            .unwrap()
            .fragment(),
        None
    );
}

#[test]
fn raster_encoding_removes_trailing_active_content_and_rejects_invalid_bytes() {
    let mut bytes = png();
    bytes.extend_from_slice(b"<script>fetch('https://external.invalid')</script>");
    let encoded = rasterize(&bytes).unwrap();
    let output = STANDARD
        .decode(encoded.strip_prefix("data:image/png;base64,").unwrap())
        .unwrap();
    assert_eq!(image::guess_format(&output).unwrap(), ImageFormat::Png);
    assert!(!output.windows(7).any(|part| part == b"<script"));
    for bytes in [
        b"<svg xmlns='http://www.w3.org/2000/svg'/>".as_slice(),
        b"<!doctype html><img src='https://external.invalid'>",
        b"not an image",
        b"\x89PNG\r\n\x1a\n",
    ] {
        assert!(rasterize(bytes).is_err());
    }
}

#[test]
fn host_fetch_returns_only_png_and_does_not_forward_lan_authorization() {
    let (url, join) = server("200 OK", "image/png", png());
    let response = client()
        .unwrap()
        .get(parse_url(&url).unwrap())
        .send()
        .unwrap();
    let result = rasterize(&read_image(response).unwrap()).unwrap();
    assert!(result.starts_with("data:image/png;base64,iVBORw0KGgo"));
    let request = join.join().unwrap().to_lowercase();
    for header in ["authorization:", "x-api-key:", "cookie:", "referer:"] {
        assert!(!request.contains(header));
    }
}

#[test]
fn rejects_active_content_types_and_oversized_responses() {
    for (mime, bytes) in [
        ("text/html", png()),
        ("image/svg+xml", png()),
        ("image/png", vec![0; MAX_IMAGE_BYTES + 1]),
    ] {
        let (url, join) = server("200 OK", mime, bytes);
        let response = client().unwrap().get(url).send().unwrap();
        assert!(read_image(response).is_err());
        join.join().unwrap();
    }
}

#[test]
fn loader_limits_concurrency_and_releases_permits() {
    let permits = (0..MAX_ACTIVE)
        .map(|_| Permit::acquire().unwrap())
        .collect::<Vec<_>>();
    assert!(matches!(Permit::acquire(), Err(ImageError::Busy)));
    drop(permits);
    assert!(Permit::acquire().is_ok());
}
