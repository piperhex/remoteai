unsafe extern "C" {
    fn remoteai_is_default_browser() -> bool;
    fn remoteai_request_default_browser() -> bool;
}

pub(super) fn is_default() -> bool {
    // SAFETY: The linked AppKit function owns all objects it uses and takes no pointers.
    unsafe { remoteai_is_default_browser() }
}

pub(super) fn request() -> bool {
    // SAFETY: No pointers cross this boundary. The worker can wait for AppKit's asynchronous consent.
    unsafe { remoteai_request_default_browser() }
}
