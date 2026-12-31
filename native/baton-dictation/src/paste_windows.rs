//! Reliable clipboard paste on Windows. Adapted from Handy (MIT, Copyright (c) 2025 CJ Pais),
//! `src-tauri/src/paste_tx/{mod,windows}.rs` at 7bfb2e2c, and the old clipboard comes back only
//! once the paste is done and only if nobody copied something newer. Auto-submit and Tauri are
//! removed. Unlike Handy the transcript goes on as plain data, not a delayed-render promise: a
//! watcher's read of a promise waits on our window, so Windows clipboard history still held the
//! clipboard as the target pasted (4 of 10 missed on his laptop, 0.1.137). Whether it landed is
//! read from the field instead (WM_GETTEXT for classic edits, else UI Automation; `paste_tx::compare`). Full notice:
//! docs/baton/THIRD_PARTY_NOTICES.md.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc::Sender, Arc, Mutex, Once};
use std::thread;
use std::time::{Duration, Instant};

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{
    GlobalFree, HANDLE, HGLOBAL, HINSTANCE, HWND, LPARAM, LRESULT, WPARAM,
};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, EnumClipboardFormats, GetClipboardData, GetClipboardOwner, GetOpenClipboardWindow,
    GetClipboardSequenceNumber, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Memory::{
    GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE,
};
use windows::Win32::System::Ole::{
    CF_BITMAP, CF_DSPBITMAP, CF_DSPENHMETAFILE, CF_DSPMETAFILEPICT, CF_DSPTEXT, CF_ENHMETAFILE,
    CF_METAFILEPICT, CF_OWNERDISPLAY, CF_PALETTE, CF_UNICODETEXT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CopyImage, CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetClassNameW, GetForegroundWindow,
    GetGUIThreadInfo, GetMessageW, GetWindowLongPtrW, GetWindowLongW, GetWindowThreadProcessId, KillTimer,
    PostQuitMessage, RegisterClassW, SendMessageTimeoutW, SetTimer, SetWindowLongPtrW, GDI_IMAGE_TYPE, GUITHREADINFO,
    GWLP_USERDATA, GWL_STYLE, HWND_MESSAGE, IMAGE_FLAGS, MSG, SMTO_ABORTIFHUNG, WINDOW_EX_STYLE, WINDOW_STYLE,
    WM_DESTROYCLIPBOARD, WM_GETTEXT, WM_GETTEXTLENGTH, WM_TIMER, WNDCLASSW,
};

use crate::keys::{send_chord, PasteMethod};
use crate::paste_tx::{
    classic_edit, compare, evaluate, held_at_chord, retry_chord, settle_before_chord, take_over, unreadable, Held, Seen,
    TakeOver, TxState, WaitDecision, RESTORE_TIMEOUT, VERIFY_WINDOW,
};

fn log(message: &str) {
    eprintln!("{message}");
}

const CLASS_NAME: PCWSTR = w!("BatonPasteTxWindow");
const TIMER_ID: usize = 1;
const TIMER_INTERVAL_MS: u32 = 25;
/// Skip clipboard formats larger than this when snapshotting.
const MAX_FORMAT_BYTES: usize = 64 * 1024 * 1024;

const IMAGE_BITMAP_TYPE: GDI_IMAGE_TYPE = GDI_IMAGE_TYPE(0);
const LR_CREATEDIBSECTION_FLAG: IMAGE_FLAGS = IMAGE_FLAGS(0x2000);

struct SavedFormat {
    format: u32,
    data: Vec<u8>,
}

pub(super) struct WinTxShared {
    state: Mutex<TxState>,
    text: String,
    snapshot: Mutex<Vec<SavedFormat>>,
    /// Copied HBITMAP (as raw usize), restored via SetClipboardData.
    saved_bitmap: Mutex<Option<usize>>,
    sequence: Mutex<u32>,
    /// The message window that owns the clipboard while the transcript is on it (as raw isize).
    owner: Mutex<isize>,
}

/// The transaction currently holding the clipboard, if any. A new
/// transaction settles it before snapshotting (see `flush_pending`).
static PENDING: Mutex<Option<Arc<WinTxShared>>> = Mutex::new(None);

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

unsafe fn shared_ptr(hwnd: HWND) -> *const WinTxShared {
    GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const WinTxShared
}

/// Clipboard managers and history hold it for moments at a time, so one refusal is not a failure.
unsafe fn open_clipboard(hwnd: HWND) -> Result<(), String> {
    let mut last = None;
    for _ in 0..20 {
        match OpenClipboard(Some(hwnd)) {
            Ok(()) => return Ok(()),
            Err(error) => last = Some(error),
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    Err(format!("OpenClipboard failed: {}", last.map(|e| e.to_string()).unwrap_or_default()))
}

/// Puts the transcript on the clipboard, which the caller has open.
unsafe fn render_text(shared: &WinTxShared) -> Result<(), String> {
    let wide_text = wide(&shared.text);
    let hg = GlobalAlloc(GMEM_MOVEABLE, wide_text.len() * 2).map_err(|e| format!("GlobalAlloc failed: {e}"))?;
    let ptr = GlobalLock(hg) as *mut u16;
    if ptr.is_null() {
        let _ = GlobalFree(Some(hg));
        return Err("GlobalLock failed".to_string());
    }
    std::ptr::copy_nonoverlapping(wide_text.as_ptr(), ptr, wide_text.len());
    let _ = GlobalUnlock(hg);
    // SetClipboardData takes ownership of the handle on success.
    if let Err(e) = SetClipboardData(CF_UNICODETEXT.0 as u32, Some(HANDLE(hg.0))) {
        let _ = GlobalFree(Some(hg));
        return Err(format!("SetClipboardData failed: {e}"));
    }
    Ok(())
}

unsafe extern "system" fn paste_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let shared = shared_ptr(hwnd);
    match msg {
        WM_DESTROYCLIPBOARD => {
            if !shared.is_null() {
                if let Ok(mut st) = (&*shared).state.lock() {
                    st.ownership_lost = true;
                }
            }
            LRESULT(0)
        }
        WM_TIMER => {
            if !shared.is_null() {
                on_timer(hwnd, &*shared);
            }
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

fn ensure_window_class(hinstance: HINSTANCE) {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let wc = WNDCLASSW {
            lpfnWndProc: Some(paste_wnd_proc),
            hInstance: hinstance,
            lpszClassName: CLASS_NAME,
            ..Default::default()
        };
        unsafe {
            RegisterClassW(&wc);
        }
    });
}

fn is_pending(shared: &WinTxShared) -> bool {
    PENDING
        .lock()
        .map(|slot| {
            slot.as_ref()
                .map(|pending| Arc::as_ptr(pending) == shared as *const WinTxShared)
                .unwrap_or(false)
        })
        .unwrap_or(false)
}

fn clear_pending(shared: &WinTxShared) {
    if let Ok(mut slot) = PENDING.lock() {
        let is_us = slot
            .as_ref()
            .map(|pending| Arc::as_ptr(pending) == shared as *const WinTxShared)
            .unwrap_or(false);
        if is_us {
            *slot = None;
        }
    }
}

/// Before a new paste snapshots the clipboard: wait for the previous one's target to read it, then let it settle as
/// its own timer would (`take_over`), so the snapshot is his clipboard and never an earlier transcript.
fn flush_pending() {
    let Some(previous) = PENDING.lock().ok().and_then(|slot| slot.clone()) else {
        return;
    };
    let started = Instant::now();
    let decision = loop {
        let decision = previous
            .state
            .lock()
            .map(|st| take_over(&st, Instant::now()))
            .unwrap_or(TakeOver::Settle);
        if decision != TakeOver::Wait || started.elapsed() >= RESTORE_TIMEOUT {
            break decision;
        }
        thread::sleep(Duration::from_millis(10));
    };
    if decision == TakeOver::Settle {
        // Its timer (every 25 ms) settles it now; this only waits for that.
        let settling = Instant::now();
        while settling.elapsed() < Duration::from_millis(200) {
            if !is_pending(&previous) {
                return;
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
    // Taken over: settled here as its timer would, so an unread one keeps its words; never a forced restore.
    {
        let Ok(mut st) = previous.state.lock() else {
            return;
        };
        if st.cancelled {
            return;
        }
        st.cancelled = true;
        st.taken_over = true;
    }
    settle(&previous);
    clear_pending(&previous);
}

/// Opts what is on the open clipboard out of clipboard history, cloud sync and clipboard
/// managers (the formats Chrome uses for Incognito copies).
unsafe fn mark_private() {
    for (name, value) in [
        ("ExcludeClipboardContentFromMonitorProcessing", 1u32),
        ("CanIncludeInClipboardHistory", 0u32),
        ("CanUploadToCloudClipboard", 0u32),
    ] {
        let name_wide = wide(name);
        let format = RegisterClipboardFormatW(PCWSTR(name_wide.as_ptr()));
        if format == 0 {
            continue;
        }
        if let Ok(hg) = GlobalAlloc(GMEM_MOVEABLE, std::mem::size_of::<u32>()) {
            let ptr = GlobalLock(hg) as *mut u32;
            if !ptr.is_null() {
                *ptr = value;
                let _ = GlobalUnlock(hg);
                if SetClipboardData(format, Some(HANDLE(hg.0))).is_err() {
                    let _ = GlobalFree(Some(hg));
                }
            } else {
                let _ = GlobalFree(Some(hg));
            }
        }
    }
}

/// The clipboard as it was when a secret was last copied by `copy_secret`; 0 when none is there.
static SECRET_AT: AtomicU32 = AtomicU32::new(0);

/// A secret its owner copies, to paste by hand: out of clipboard history and cloud sync from the first moment.
pub fn copy_secret(text: &str) -> Result<(), String> {
    let shared = WinTxShared {
        state: Mutex::new(TxState::new(Instant::now())),
        text: text.to_string(),
        snapshot: Mutex::new(Vec::new()),
        saved_bitmap: Mutex::new(None),
        sequence: Mutex::new(0),
        owner: Mutex::new(0),
    };
    unsafe {
        open_clipboard(HWND::default())?;
        let put = publish_formats(&shared);
        let _ = CloseClipboard();
        put?;
        SECRET_AT.store(GetClipboardSequenceNumber(), Ordering::SeqCst);
    }
    Ok(())
}

/// Empties the clipboard if that secret is still what is on it: after its ten seconds, and whenever the helper ends.
pub fn clear_secret() {
    let at = SECRET_AT.swap(0, Ordering::SeqCst);
    unsafe {
        if at != 0 && GetClipboardSequenceNumber() == at && open_clipboard(HWND::default()).is_ok() {
            let _ = EmptyClipboard();
            let _ = CloseClipboard();
        }
    }
}

/// Puts the snapshotted clipboard back. Safe to call from any thread; false when the clipboard could not be opened.
unsafe fn restore_snapshot(shared: &WinTxShared) -> bool {
    if OpenClipboard(None).is_err() {
        log(&format!("paste: could not open clipboard to restore"));
        return false;
    }
    let _ = EmptyClipboard();
    if let Ok(formats) = shared.snapshot.lock() {
        for saved in formats.iter() {
            if saved.data.is_empty() {
                continue;
            }
            let Ok(hg) = GlobalAlloc(GMEM_MOVEABLE, saved.data.len()) else {
                continue;
            };
            let ptr = GlobalLock(hg) as *mut u8;
            if ptr.is_null() {
                let _ = GlobalFree(Some(hg));
                continue;
            }
            std::ptr::copy_nonoverlapping(saved.data.as_ptr(), ptr, saved.data.len());
            let _ = GlobalUnlock(hg);
            // SetClipboardData takes ownership of the handle on success.
            if SetClipboardData(saved.format, Some(HANDLE(hg.0))).is_err() {
                let _ = GlobalFree(Some(hg));
            }
        }
    }
    if let Ok(mut bitmap) = shared.saved_bitmap.lock() {
        if let Some(raw) = bitmap.take() {
            let _ = SetClipboardData(CF_BITMAP.0 as u32, Some(HANDLE(raw as *mut _)));
        }
    }
    // His copy is already in clipboard history; putting it back must not record it again.
    // Last, so a saved marker of his own cannot turn history back on.
    mark_private();
    let _ = CloseClipboard();
    log(&format!("paste: restored previous clipboard"));
    true
}

/// Ends one transaction: his clipboard back when the target took it, the words left when it did not, and nothing
/// touched when something else wrote the clipboard since. Called once, by its timer or by a newer paste.
fn settle(shared: &WinTxShared) {
    let (receipt, ownership_lost, injection_failed) = match shared.state.lock() {
        Ok(st) => (st.read(), st.ownership_lost, st.injection_failed),
        Err(_) => return,
    };
    if ownership_lost {
        log(&format!("paste: settling: clipboard ownership lost"));
    } else if receipt {
        log(&format!("paste: settling: pasted"));
    } else if injection_failed {
        log(&format!("paste: settling: chord injection failed"));
    } else {
        log(&format!("paste: settling: nothing read it; leaving the words"));
    }
    let sequence = *shared.sequence.lock().unwrap();
    let still_ours = !ownership_lost && unsafe { GetClipboardSequenceNumber() } == sequence;
    // Unread words are already on the clipboard as plain data, so leaving them is doing nothing.
    let restored = still_ours && receipt && unsafe { restore_snapshot(shared) };
    if !still_ours {
        log(&format!("paste: clipboard changed externally; leaving it untouched"));
    }
    crate::emit(serde_json::json!({
        "ev": "paste_check",
        "phase": "settled",
        "read": receipt,
        "restored": restored,
        "changedOutside": !still_ours,
    }));
    // Unread words are never dropped: on the clipboard when they are still there, otherwise kept by the desktop.
    if !receipt {
        crate::emit(serde_json::json!({"ev": "unread", "text": shared.text, "onClipboard": still_ours}));
    }
}

unsafe fn snapshot_clipboard(hwnd: HWND, shared: &WinTxShared) -> Result<(), String> {
    open_clipboard(hwnd)?;
    let mut formats = Vec::new();
    let mut format = 0u32;
    loop {
        format = EnumClipboardFormats(format);
        if format == 0 {
            break;
        }
        if format == CF_BITMAP.0 as u32 {
            // GDI object, not global memory: duplicate the handle instead.
            if let Ok(handle) = GetClipboardData(CF_BITMAP.0 as u32) {
                if let Ok(copy) =
                    CopyImage(handle, IMAGE_BITMAP_TYPE, 0, 0, LR_CREATEDIBSECTION_FLAG)
                {
                    if let Ok(mut slot) = shared.saved_bitmap.lock() {
                        *slot = Some(copy.0 as usize);
                    }
                }
            }
            continue;
        }
        // Formats whose handles are not plain global memory cannot be
        // byte-copied; skipping them matches what the legacy path restored.
        // CF_METAFILEPICT is global memory, but it holds an HMETAFILE that a byte copy leaves dead.
        if format == CF_ENHMETAFILE.0 as u32
            || format == CF_METAFILEPICT.0 as u32
            || format == CF_DSPENHMETAFILE.0 as u32
            || format == CF_DSPBITMAP.0 as u32
            || format == CF_DSPMETAFILEPICT.0 as u32
            || format == CF_DSPTEXT.0 as u32
            || format == CF_OWNERDISPLAY.0 as u32
            || format == CF_PALETTE.0 as u32
        {
            continue;
        }
        if let Ok(handle) = GetClipboardData(format) {
            let hg = HGLOBAL(handle.0);
            let size = GlobalSize(hg);
            if size == 0 || size > MAX_FORMAT_BYTES {
                continue;
            }
            let ptr = GlobalLock(hg) as *const u8;
            if ptr.is_null() {
                continue;
            }
            let data = std::slice::from_raw_parts(ptr, size).to_vec();
            let _ = GlobalUnlock(hg);
            formats.push(SavedFormat { format, data });
        }
    }
    let _ = CloseClipboard();
    if let Ok(mut slot) = shared.snapshot.lock() {
        *slot = formats;
    }
    Ok(())
}

/// Publishes the transcript plus clipboard history / cloud / monitoring opt-out
/// markers (the same formats Chrome uses for Incognito copies). Returns the new
/// clipboard sequence number.
unsafe fn publish(hwnd: HWND, shared: &WinTxShared) -> Result<u32, String> {
    open_clipboard(hwnd)?;
    let published = publish_formats(shared);
    let closed = CloseClipboard();
    published?;
    closed.map_err(|e| format!("CloseClipboard failed: {e}"))?;
    Ok(GetClipboardSequenceNumber())
}

/// Everything `publish` does while the clipboard is open, split out so
/// `publish` closes the clipboard on every path — bailing out while holding it
/// open (and possibly already emptied) would strand the clipboard and leave
/// the legacy fallback snapshotting nothing.
unsafe fn publish_formats(shared: &WinTxShared) -> Result<(), String> {
    EmptyClipboard().map_err(|e| format!("EmptyClipboard failed: {e}"))?;
    mark_private();
    render_text(shared)
}

fn on_timer(_hwnd: HWND, shared: &WinTxShared) {
    enum Next {
        Wait,
        Settle,
        Quit,
    }
    let next = {
        let mut st = match shared.state.lock() {
            Ok(st) => st,
            Err(_) => return,
        };
        if st.taken_over || st.cancelled {
            Next::Quit
        } else if evaluate(&st, Instant::now()) == WaitDecision::Finish {
            st.cancelled = true;
            Next::Settle
        } else {
            Next::Wait
        }
    };
    match next {
        Next::Wait => return,
        Next::Settle => {
            settle(shared);
            clear_pending(shared);
        }
        Next::Quit => {}
    }
    unsafe {
        PostQuitMessage(0);
    }
}

unsafe fn destroy_window_and_shared(hwnd: HWND) {
    let ptr = shared_ptr(hwnd);
    let _ = DestroyWindow(hwnd);
    if !ptr.is_null() {
        drop(Arc::from_raw(ptr));
    }
}

fn pump_thread(shared: Arc<WinTxShared>, ready: Sender<Result<(), String>>) {
    unsafe {
        // Settle any previous transaction first so the snapshot captures the
        // user's original clipboard, not the previous transcript.
        flush_pending();

        let hinstance = match GetModuleHandleW(PCWSTR::null()) {
            Ok(hmodule) => HINSTANCE(hmodule.0),
            Err(e) => {
                let _ = ready.send(Err(format!("GetModuleHandle failed: {e}")));
                return;
            }
        };
        ensure_window_class(hinstance);

        let hwnd = match CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            CLASS_NAME,
            w!("BatonPasteTx"),
            WINDOW_STYLE::default(),
            0,
            0,
            0,
            0,
            Some(HWND_MESSAGE),
            None,
            Some(hinstance),
            None,
        ) {
            Ok(hwnd) => hwnd,
            Err(e) => {
                let _ = ready.send(Err(format!("CreateWindowEx failed: {e}")));
                return;
            }
        };
        SetWindowLongPtrW(
            hwnd,
            GWLP_USERDATA,
            Arc::into_raw(shared.clone()) as *const _ as isize,
        );

        let published = match snapshot_clipboard(hwnd, &shared) {
            Ok(()) => match publish(hwnd, &shared) {
                Ok(sequence) => Ok(sequence),
                Err(e) => {
                    // publish may have emptied the clipboard before failing;
                    // put the snapshot back so the legacy fallback's own
                    // snapshot captures the user's clipboard, not an empty one.
                    restore_snapshot(&shared);
                    Err(e)
                }
            },
            Err(e) => Err(e),
        };
        let sequence = match published {
            Ok(sequence) => sequence,
            Err(e) => {
                destroy_window_and_shared(hwnd);
                let _ = ready.send(Err(e));
                return;
            }
        };
        *shared.sequence.lock().unwrap() = sequence;
        *shared.owner.lock().unwrap() = hwnd.0 as isize;
        shared.state.lock().unwrap().published_at = Instant::now();
        if let Ok(mut slot) = PENDING.lock() {
            *slot = Some(shared.clone());
        }
        let _ = SetTimer(Some(hwnd), TIMER_ID, TIMER_INTERVAL_MS, None);
        let _ = ready.send(Ok(()));

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = DispatchMessageW(&msg);
        }

        let _ = KillTimer(Some(hwnd), TIMER_ID);
        destroy_window_and_shared(hwnd);
    }
}

pub fn run(
    text: &str,
    paste_method: PasteMethod,
    enigo: &mut enigo::Enigo,
) -> Result<(), String> {
    let shared = Arc::new(WinTxShared {
        state: Mutex::new(TxState::new(Instant::now())),
        text: text.to_string(),
        snapshot: Mutex::new(Vec::new()),
        saved_bitmap: Mutex::new(None),
        sequence: Mutex::new(0),
        owner: Mutex::new(0),
    });

    // Read while the clipboard is published and settles; the chord never waits for it.
    let target = unsafe { GetForegroundWindow() };
    let before_rx = probe(target.0 as isize);

    let (ready_tx, ready_rx) = std::sync::mpsc::channel();
    let shared_for_pump = shared.clone();
    thread::spawn(move || pump_thread(shared_for_pump, ready_tx));

    // Wait until the transcript is actually published (or the worker reports
    // why it could not) before injecting the chord.
    match ready_rx.recv() {
        Ok(Ok(())) => {}
        Ok(Err(e)) => return Err(e),
        Err(_) => return Err("reliable paste worker died before publishing".to_string()),
    }
    log(&format!("paste: published transcript"));
    let settled = settle_before_chord(|| unsafe { GetOpenClipboardWindow().map(|h| h.0 as isize != 0).unwrap_or(false) }, thread::sleep);
    let before = before_rx.try_recv().ok().flatten();

    // Only our own, unchanged transcript is pasted: if anything wrote the clipboard since we published, the chord
    // would paste that under his dictation's name.
    let held = unsafe {
        let owner = *shared.owner.lock().unwrap();
        held_at_chord(
            *shared.sequence.lock().unwrap(),
            GetClipboardSequenceNumber(),
            GetClipboardOwner().map(|h| h.0 as isize == owner).unwrap_or(false),
        )
    };
    crate::emit(serde_json::json!({
        "ev": "paste_check",
        "phase": "chord",
        "held": if held == Held::Ours { "ours" } else { "other" },
        "chars": text.chars().count(),
        "settleMs": settled.as_millis() as u64,
    }));
    if held == Held::Other {
        if let Ok(mut st) = shared.state.lock() {
            st.injection_failed = true;
        }
        return Err("Something else was put on the clipboard before the paste, so nothing was pasted.".to_string());
    }

    // Mark injection *before* sending: enigo holds the chord for ~100ms and a
    // fast target may legitimately read while the chord is still held.
    shared.state.lock().unwrap().injected_at = Some(Instant::now());
    let shared_for_verify = shared.clone();
    let target_raw = target.0 as isize;
    let (sent_tx, sent_rx) = std::sync::mpsc::channel();
    thread::spawn(move || verify(shared_for_verify, before, HWND(target_raw as *mut _), paste_method, sent_rx));
    let chord = send_chord(enigo, paste_method);
    let _ = sent_tx.send(Instant::now());
    match chord {
        Ok(()) => {
            log(&format!("paste: paste chord sent ({paste_method:?})"));
        }
        Err(e) => {
            // Keep the transaction alive: the worker restores the clipboard
            // after the short failed-injection timeout.
            shared.state.lock().unwrap().injection_failed = true;
            log(&format!("paste: failed to send paste chord: {e}"));
        }
    }

    Ok(())
}

/// How many characters before the caret are compared, and how long one read after the chord may take.
const FIELD_CHARS: i32 = 120;
const PROBE_TIMEOUT: Duration = Duration::from_millis(50);
/// How long after the chord another process holding the clipboard counts as the reason it missed.
const HOLD_WATCH: Duration = Duration::from_millis(60);

/// Windows whose field UI Automation could not read in time: never read again, so they cost nothing per paste.
/// shortcut: kept for the sidecar's life by handle; a window that later becomes readable stays skipped.
static UNREADABLE: Mutex<Vec<isize>> = Mutex::new(Vec::new());

/// The focused control of the target's thread when it is a classic edit or RichEdit that is not a password box.
fn classic_focus(target: HWND) -> Option<HWND> {
    unsafe {
        let thread = GetWindowThreadProcessId(target, None);
        let mut info = GUITHREADINFO { cbSize: std::mem::size_of::<GUITHREADINFO>() as u32, ..Default::default() };
        GetGUIThreadInfo(thread, &mut info).ok()?;
        let focus = info.hwndFocus;
        let mut class = [0u16; 64];
        let len = GetClassNameW(focus, &mut class);
        const ES_PASSWORD: i32 = 0x20;
        (len > 0 && classic_edit(&String::from_utf16_lossy(&class[..len as usize]))
            && GetWindowLongW(focus, GWL_STYLE) & ES_PASSWORD == 0)
            .then_some(focus)
    }
}

/// The control's whole text plus its selection (a paste over an identical selection still moves it). UI Automation
/// returns nothing for these controls, so they are read with WM_GETTEXT on their own thread, 50 ms at most per call.
fn classic_text(edit: HWND) -> Option<String> {
    const EM_GETSEL: u32 = 0x00B0;
    const MAX_CHARS: usize = 1 << 20;
    let send = |msg: u32, wparam: usize, lparam: isize| -> Option<usize> {
        let mut result = 0usize;
        let ok = unsafe {
            SendMessageTimeoutW(edit, msg, WPARAM(wparam), LPARAM(lparam), SMTO_ABORTIFHUNG, 50, Some(&mut result))
        };
        (ok.0 != 0).then_some(result)
    };
    let len = send(WM_GETTEXTLENGTH, 0, 0)?;
    if len > MAX_CHARS {
        return None;
    }
    let mut buffer = vec![0u16; len + 1];
    let copied = send(WM_GETTEXT, buffer.len(), buffer.as_mut_ptr() as isize)?.min(len);
    let selection = send(EM_GETSEL, 0, 0)?;
    Some(format!("{selection}|{}", String::from_utf16_lossy(&buffer[..copied])))
}

/// What the focused field holds, compared before and after the chord; None when it cannot be read (or is a password
/// box). Classic edits are read exactly; anything else gets the text before the caret from UI Automation.
fn field_text(target: HWND) -> Option<String> {
    if let Some(edit) = classic_focus(target) {
        return classic_text(edit);
    }
    crate::uia::caret_context(FIELD_CHARS).ok()?.get("before")?.as_str().map(str::to_string)
}

/// Starts one read of the field on its own thread; a window known to be unreadable answers None at once.
fn probe(target: isize) -> std::sync::mpsc::Receiver<Option<String>> {
    let (tx, rx) = std::sync::mpsc::channel();
    if UNREADABLE.lock().map(|w| w.contains(&target)).unwrap_or(false) {
        let _ = tx.send(None);
        return rx;
    }
    thread::spawn(move || {
        let started = Instant::now();
        let text = field_text(HWND(target as *mut _));
        if unreadable(text.is_none(), started.elapsed()) {
            if let Ok(mut windows) = UNREADABLE.lock() {
                if !windows.contains(&target) {
                    windows.push(target);
                }
            }
        }
        let _ = tx.send(text);
    });
    rx
}

/// Whether a process other than ours and the target's opened the clipboard just after the chord.
fn foreign_hold(target: HWND) -> bool {
    unsafe {
        let ours = std::process::id();
        let mut target_pid = 0u32;
        GetWindowThreadProcessId(target, Some(&mut target_pid as *mut u32));
        let started = Instant::now();
        // Spun, not slept: a watcher's hold lasts a few ms and a sleep on Windows can be 15 ms.
        while started.elapsed() < HOLD_WATCH {
            if let Ok(open) = GetOpenClipboardWindow() {
                if open.0 as isize != 0 {
                    let mut pid = 0u32;
                    GetWindowThreadProcessId(open, Some(&mut pid as *mut u32));
                    if pid != 0 && pid != ours && pid != target_pid {
                        return true;
                    }
                }
            }
            thread::yield_now();
        }
        false
    }
}

/// Polls the field until it shows the paste or `VERIFY_WINDOW` passes; a read slower than `PROBE_TIMEOUT` is Unknown.
fn watch_field(before: Option<&str>, target: isize, from: Instant) -> Seen {
    if before.is_none() {
        return Seen::Unknown;
    }
    loop {
        thread::sleep(Duration::from_millis(50));
        let after = probe(target).recv_timeout(PROBE_TIMEOUT).ok().flatten();
        let seen = compare(before, after.as_deref());
        if seen != Seen::Missed || from.elapsed() >= VERIFY_WINDOW {
            return seen;
        }
    }
}

/// After the chord: did the field take the words? One resend when a watcher held the clipboard and it did not.
fn verify(
    shared: Arc<WinTxShared>,
    before: Option<String>,
    target: HWND,
    method: PasteMethod,
    sent: std::sync::mpsc::Receiver<Instant>,
) {
    let foreign = foreign_hold(target);
    let exact = before.is_some() && classic_focus(target).is_some();
    let mut retried = false;
    // Counted from the chord's end: it can wait up to 1.5 s for his modifiers, and a window that ran out before the
    // keys went would read as missed and paste twice.
    let mut from = sent.recv_timeout(Duration::from_secs(3)).unwrap_or_else(|_| Instant::now());
    let seen = loop {
        let seen = watch_field(before.as_deref(), target.0 as isize, from);
        let still_ours = unsafe {
            GetClipboardSequenceNumber() == *shared.sequence.lock().unwrap() && GetForegroundWindow() == target
        };
        // A chord that failed part-way may have pasted already.
        let off = shared.state.lock().map(|st| st.cancelled || st.injection_failed).unwrap_or(true);
        if off || !retry_chord(seen, foreign, exact, retried, still_ours) {
            break seen;
        }
        retried = true;
        crate::emit(serde_json::json!({"ev": "paste_check", "phase": "retry"}));
        let sent = enigo::Enigo::new(&enigo::Settings::default())
            .map_err(|e| e.to_string())
            .and_then(|mut enigo| send_chord(&mut enigo, method));
        if let Err(e) = sent {
            log(&format!("paste: could not resend the chord: {e}"));
            break seen;
        }
        from = Instant::now();
    };
    if let Ok(mut st) = shared.state.lock() {
        if !st.cancelled {
            st.seen = Some((seen, Instant::now()));
        }
    }
    crate::emit(serde_json::json!({
        "ev": "paste_check",
        "phase": "verified",
        "seen": match seen { Seen::Landed => "landed", Seen::Missed => "missed", Seen::Unknown => "unknown" },
        "retried": retried,
        "foreignHold": foreign,
        "exact": exact,
    }));
}
