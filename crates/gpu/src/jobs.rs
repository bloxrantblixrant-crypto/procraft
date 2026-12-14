//! The work the renderer has done on a thread of its own.
//!
//! Compiling a plugin's pipelines goes on a thread of its own, with a stack of its own that the
//! driver's compiler can't run out of, and the interface's thread stays free meanwhile.
//!
//! A browser has no thread to give it: the page runs what the app does, on its one thread, and what
//! the renderer holds of the GPU there can't cross to another thread (wgpu's handles there are the
//! page's own objects, which only the page's thread may use). So there the work is done on the
//! page's thread, as it comes.

use std::time::Duration;

/// `work` done on a thread of its own, with `stack` bytes of stack for it, waited for at most
/// `limit`: its answer, or why not, in words for the log, if the thread couldn't be made or the work
/// didn't come back in `limit` (it panicked, or a driver took it long over).
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn waited<T: Send + 'static>(
    name: &str,
    stack: usize,
    limit: Duration,
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let (done, came) = std::sync::mpsc::channel();
    std::thread::Builder::new().name(name.into()).stack_size(stack).spawn(move || {
        let _ = done.send(work());
    })
    .map_err(|e| e.to_string())?;
    came.recv_timeout(limit).map_err(|e| e.to_string())
}

/// [`waited`] in a browser, which has no thread to send `work` to: it is done here, on the page's
/// thread, and answers at once (no `stack` of its own to give it, and no `limit` to keep: the page's
/// thread is the app's, and a limit there would only hold it).
#[cfg(target_arch = "wasm32")]
pub(crate) fn waited<T>(_name: &str, _stack: usize, _limit: Duration, work: impl FnOnce() -> T) -> Result<T, String> {
    Ok(work())
}
