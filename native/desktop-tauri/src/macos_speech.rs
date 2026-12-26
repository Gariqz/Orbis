#[cfg(target_os = "macos")]
use std::ffi::{CStr, CString, c_char, c_void};
#[cfg(target_os = "macos")]
use std::sync::Mutex;

use tokio::sync::mpsc;

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Debug, Clone, PartialEq)]
pub enum NativeSpeechEvent {
    Partial(String),
    Final(String),
    Rms(f32),
    TaskEnded,
    Error(String),
}

#[cfg(target_os = "macos")]
fn map_auth_code(code: i32) -> &'static str {
    match code {
        0 => "not_determined",
        1 | 2 => "denied",
        3 => "granted",
        _ => "unknown",
    }
}

#[cfg(target_os = "macos")]
mod ffi {
    use std::ffi::{c_char, c_void};

    pub type OrbisSpeechCallback =
        unsafe extern "C" fn(ctx: *mut c_void, kind: i32, text_utf8: *const c_char, rms: f32);

    unsafe extern "C" {
        pub fn orbis_macos_mic_status() -> i32;
        pub fn orbis_macos_request_mic() -> i32;
        pub fn orbis_macos_speech_status() -> i32;
        pub fn orbis_macos_request_speech() -> i32;
        pub fn orbis_macos_supports_on_device_en() -> bool;
        pub fn orbis_macos_is_screen_locked() -> bool;
        pub fn orbis_macos_speech_start(
            locale_utf8: *const c_char,
            require_on_device: bool,
            enable_aec: bool,
            cb: OrbisSpeechCallback,
            ctx: *mut c_void,
        ) -> *mut c_void;
        pub fn orbis_macos_speech_switch_mode(
            handle: *mut c_void,
            locale_utf8: *const c_char,
            require_on_device: bool,
        );
        pub fn orbis_macos_speech_stop(handle: *mut c_void);
    }
}

pub fn mic_permission_status() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        map_auth_code(unsafe { ffi::orbis_macos_mic_status() })
    }
    #[cfg(not(target_os = "macos"))]
    {
        "granted"
    }
}

pub fn request_mic_permission() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        map_auth_code(unsafe { ffi::orbis_macos_request_mic() })
    }
    #[cfg(not(target_os = "macos"))]
    {
        "granted"
    }
}

pub fn speech_permission_status() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        map_auth_code(unsafe { ffi::orbis_macos_speech_status() })
    }
    #[cfg(not(target_os = "macos"))]
    {
        "granted"
    }
}

pub fn request_speech_permission() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        map_auth_code(unsafe { ffi::orbis_macos_request_speech() })
    }
    #[cfg(not(target_os = "macos"))]
    {
        "granted"
    }
}

pub fn supports_on_device_en() -> bool {
    #[cfg(target_os = "macos")]
    {
        unsafe { ffi::orbis_macos_supports_on_device_en() }
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

#[cfg(any(target_os = "macos", test))]
pub fn is_screen_locked() -> bool {
    #[cfg(target_os = "macos")]
    {
        unsafe { ffi::orbis_macos_is_screen_locked() }
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

#[cfg(target_os = "macos")]
struct CallbackCtx {
    tx: mpsc::UnboundedSender<NativeSpeechEvent>,
}

#[cfg(target_os = "macos")]
unsafe extern "C" fn speech_callback(
    ctx: *mut c_void,
    kind: i32,
    text_utf8: *const c_char,
    rms: f32,
) {
    if ctx.is_null() {
        return;
    }
    let state = unsafe { &*(ctx as *const CallbackCtx) };
    let text = if text_utf8.is_null() {
        String::new()
    } else {
        unsafe { CStr::from_ptr(text_utf8) }
            .to_string_lossy()
            .into_owned()
    };
    let event = match kind {
        0 => NativeSpeechEvent::Partial(text),
        1 => NativeSpeechEvent::Final(text),
        2 => NativeSpeechEvent::Rms(rms),
        3 => NativeSpeechEvent::TaskEnded,
        4 => NativeSpeechEvent::Error(text),
        _ => return,
    };
    let _ = state.tx.send(event);
}

#[cfg(target_os = "macos")]
struct SessionInner {
    handle: *mut c_void,
    ctx_ptr: *mut CallbackCtx,
}

#[cfg(target_os = "macos")]
unsafe impl Send for SessionInner {}

pub struct NativeSpeechSession {
    #[cfg(target_os = "macos")]
    inner: Mutex<Option<SessionInner>>,
}

impl NativeSpeechSession {
    pub fn start(
        locale: &str,
        require_on_device: bool,
        enable_aec: bool,
    ) -> Result<(Self, mpsc::UnboundedReceiver<NativeSpeechEvent>), String> {
        #[cfg(target_os = "macos")]
        {
            let c_locale = CString::new(locale).unwrap_or_else(|_| {
                CString::new("en-US").expect("static fallback locale has no nul")
            });
            let (tx, rx) = mpsc::unbounded_channel();
            let ctx_ptr = Box::into_raw(Box::new(CallbackCtx { tx }));
            let handle = unsafe {
                ffi::orbis_macos_speech_start(
                    c_locale.as_ptr(),
                    require_on_device,
                    enable_aec,
                    speech_callback,
                    ctx_ptr as *mut c_void,
                )
            };
            if handle.is_null() {
                unsafe {
                    drop(Box::from_raw(ctx_ptr));
                }
                return Err("Failed to start macOS SFSpeechRecognizer audio session.".to_string());
            }
            Ok((
                Self {
                    inner: Mutex::new(Some(SessionInner { handle, ctx_ptr })),
                },
                rx,
            ))
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (locale, require_on_device, enable_aec);
            Err("Native macOS speech recognition is only supported on macOS.".to_string())
        }
    }

    pub fn switch_mode(&self, locale: &str, require_on_device: bool) {
        #[cfg(target_os = "macos")]
        {
            let guard = match self.inner.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            if let Some(ref inner) = *guard {
                let c_locale = CString::new(locale).unwrap_or_else(|_| {
                    CString::new("en-US").expect("static fallback locale has no nul")
                });
                unsafe {
                    ffi::orbis_macos_speech_switch_mode(
                        inner.handle,
                        c_locale.as_ptr(),
                        require_on_device,
                    );
                }
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (locale, require_on_device);
        }
    }

    pub fn stop(&self) {
        #[cfg(target_os = "macos")]
        {
            let taken = {
                let mut guard = match self.inner.lock() {
                    Ok(g) => g,
                    Err(poisoned) => poisoned.into_inner(),
                };
                guard.take()
            };
            if let Some(inner) = taken {
                unsafe {
                    ffi::orbis_macos_speech_stop(inner.handle);
                    drop(Box::from_raw(inner.ctx_ptr));
                }
            }
        }
    }
}

impl Drop for NativeSpeechSession {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_status_probes_return_known_variants() {
        assert!(matches!(
            mic_permission_status(),
            "granted" | "not_determined" | "denied" | "unknown"
        ));
        assert!(matches!(
            speech_permission_status(),
            "granted" | "not_determined" | "denied" | "unknown"
        ));
        let _ = is_screen_locked();
        let _ = supports_on_device_en();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn map_auth_code_covers_av_and_sf_values() {
        assert_eq!(map_auth_code(0), "not_determined");
        assert_eq!(map_auth_code(1), "denied");
        assert_eq!(map_auth_code(2), "denied");
        assert_eq!(map_auth_code(3), "granted");
        assert_eq!(map_auth_code(-1), "unknown");
        assert_eq!(map_auth_code(99), "unknown");
    }
}
