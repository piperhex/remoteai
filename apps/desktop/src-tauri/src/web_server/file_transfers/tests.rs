use super::*;
use std::io::{self, Cursor, Read};

#[test]
fn only_explicit_import_types_are_allowed() {
    for kind in [
        "auth",
        "account-json",
        "compatible-json",
        "sub2api-json",
        "account-archive",
    ] {
        assert!(ImportKind::parse(kind).is_some());
    }
    for kind in [
        "../auth",
        "auth?path=C:/secret",
        "auth/",
        "ssh",
        "diagnostics",
        "AUTH",
    ] {
        assert!(ImportKind::parse(kind).is_none());
    }
}

#[test]
fn upload_reader_is_bounded_and_never_commits_partial_input() {
    let mut output = Vec::new();
    assert!(matches!(
        operations::copy_upload(&mut Cursor::new(b"12345"), &mut output, 4),
        Err(TransferError::TooLarge)
    ));
    assert_eq!(output.len(), 5);
    output.clear();
    assert_eq!(
        operations::copy_upload(&mut Cursor::new(b"1234"), &mut output, 4).unwrap(),
        4
    );
    assert_eq!(output, b"1234");
    assert!(matches!(
        operations::copy_upload(&mut Cursor::new(b""), &mut output, 4),
        Err(TransferError::Invalid)
    ));
    struct Disconnected;
    impl Read for Disconnected {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            Err(io::Error::new(
                io::ErrorKind::ConnectionReset,
                "test disconnect",
            ))
        }
    }
    assert!(matches!(
        operations::copy_upload(&mut Disconnected, &mut output, 4),
        Err(TransferError::Failed)
    ));
}

#[test]
fn concurrent_operation_limit_is_released_by_drop() {
    let first = OperationPermit::acquire().unwrap();
    let second = OperationPermit::acquire().unwrap();
    assert!(matches!(
        OperationPermit::acquire(),
        Err(TransferError::Busy)
    ));
    drop(first);
    assert!(OperationPermit::acquire().is_ok());
    drop(second);
}
