use std::marker::PhantomData;
use windows::Win32::{
    Foundation::RPC_E_CHANGED_MODE,
    System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
};

pub(crate) struct RuntimeGuard(bool, PhantomData<*mut ()>);

impl RuntimeGuard {
    pub(crate) fn initialize() -> windows::core::Result<Self> {
        // SAFETY: Balance only this thread's successful initialization. An existing apartment is usable.
        match unsafe { RoInitialize(RO_INIT_MULTITHREADED) } {
            Ok(()) => Ok(Self(true, PhantomData)),
            Err(error) if error.code() == RPC_E_CHANGED_MODE => Ok(Self(false, PhantomData)),
            Err(error) => Err(error),
        }
    }
}

impl Drop for RuntimeGuard {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: The guard cannot move between threads.
            unsafe { RoUninitialize() };
        }
    }
}
