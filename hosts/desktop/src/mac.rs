//! macOS window glue: the pet window's Spaces behaviour, per-pixel click-through, and keeping the
//! pet in the background.
//!
//! Click-through: a window either takes the mouse or ignores it (`ignoresMouseEvents`), there is
//! no per-pixel answer from AppKit. So the host flips it as the cursor moves: over a drawn pixel
//! (the page's `__desktop_hit(x, y)` raycasts the scene and the open panels) the window takes the
//! mouse, over a transparent one it ignores it. To see the cursor come back onto a drawn pixel the
//! host still needs the moves while it ignores the mouse, and a tracking area delivers those: the
//! window server reports moves inside the area to its owner whether or not the window takes
//! clicks. `track_mouse` gives the view one over its visible rect, so the process hears the
//! cursor only while it is over the pet's window.
//!
//! The background: macOS sends the active app every mouse move on screen, wherever the cursor is
//! (an app at rest wakes ~20 times a second while you move the mouse). A click would make the pet
//! the active app and keep it so until you click another one; `stay_in_background` stops that, so
//! the pet hears moves elsewhere on screen only while it really has the keyboard: when its page
//! asked for it (`desktop.focus()`), and until you go back to another app.
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, NSObjectProtocol};
use objc2::{msg_send, sel, ClassType};
use objc2_app_kit::{NSTrackingArea, NSTrackingAreaOptions, NSView, NSWindow, NSWindowCollectionBehavior};
use objc2_foundation::NSRect;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use winit::window::Window;

fn ns_view(window: &Window) -> Option<Retained<NSView>> {
    let handle = window.window_handle().ok()?;
    let RawWindowHandle::AppKit(h) = handle.as_raw() else { return None };
    let view: &NSView = unsafe { h.ns_view.cast::<NSView>().as_ref() };
    Some(view.retain())
}

fn ns_window(window: &Window) -> Option<Retained<NSWindow>> {
    ns_view(window)?.window()
}

/// Spaces: the pet follows you to every Space and sits beside full-screen apps; it stays out of
/// Cmd-` window cycling and Mission Control's window shuffle.
pub fn configure_window(window: &Window) {
    let Some(w) = ns_window(window) else { return };
    unsafe {
        w.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle
                | NSWindowCollectionBehavior::FullScreenAuxiliary,
        );
    }
}

/// Mouse moves over the window, and only over it, in every state: taking the mouse or not, the
/// app active or not. winit's view turns them into `CursorMoved`.
pub fn track_mouse(window: &Window) {
    let Some(view) = ns_view(window) else { return };
    let opts = NSTrackingAreaOptions::NSTrackingMouseMoved
        | NSTrackingAreaOptions::NSTrackingActiveAlways
        | NSTrackingAreaOptions::NSTrackingInVisibleRect;
    let owner: &AnyObject = &view;
    let area = unsafe {
        NSTrackingArea::initWithRect_options_owner_userInfo(NSTrackingArea::alloc(), NSRect::ZERO, opts, Some(owner), None)
    };
    unsafe { view.addTrackingArea(&area) };
    // the area delivers every move, so the window's own mouse-moved delivery (winit turns it on)
    // is not needed
    if let Some(w) = view.window() {
        w.setAcceptsMouseMovedEvents(false);
    }
}

/// Clicks on the pet don't activate the app: the window gets them (and drags, scrolls) while your
/// app stays active and keeps the keyboard. This is what a non-activating `NSPanel` does, which
/// winit cannot create; `_setPreventsActivation:` is the window flag behind it. Without it (an
/// AppKit that no longer has the method) clicks activate the app as before. The page takes the
/// keyboard explicitly with `desktop.focus()`, which activates the app.
pub fn stay_in_background(window: &Window) {
    let Some(w) = ns_window(window) else { return };
    let sel = sel!(_setPreventsActivation:);
    if w.respondsToSelector(sel) {
        let _: () = unsafe { msg_send![&w, _setPreventsActivation: Bool::YES] };
    }
}

// ------------------------------------------------------------------------------ display link

/// The start of CoreVideo's `CVTimeStamp` (only `host_time` is read).
#[repr(C)]
struct CVTimeStamp {
    version: u32,
    video_time_scale: i32,
    video_time: i64,
    host_time: u64,
}

type CVDisplayLinkRef = *mut std::ffi::c_void;
type OutputCallback = extern "C" fn(CVDisplayLinkRef, *const CVTimeStamp, *const CVTimeStamp, u64, *mut u64, *mut std::ffi::c_void) -> i32;

#[link(name = "CoreVideo", kind = "framework")]
unsafe extern "C" {
    fn CVDisplayLinkCreateWithActiveCGDisplays(out: *mut CVDisplayLinkRef) -> i32;
    fn CVDisplayLinkSetOutputCallback(link: CVDisplayLinkRef, cb: OutputCallback, ctx: *mut std::ffi::c_void) -> i32;
    fn CVDisplayLinkSetCurrentCGDisplay(link: CVDisplayLinkRef, display: u32) -> i32;
    fn CVDisplayLinkStart(link: CVDisplayLinkRef) -> i32;
    fn CVDisplayLinkStop(link: CVDisplayLinkRef) -> i32;
    fn CVDisplayLinkIsRunning(link: CVDisplayLinkRef) -> u8;
    fn CVDisplayLinkGetActualOutputVideoRefreshPeriod(link: CVDisplayLinkRef) -> f64;
    fn CVDisplayLinkRelease(link: CVDisplayLinkRef);
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGMainDisplayID() -> u32;
}

struct LinkState {
    proxy: std::sync::Mutex<winit::event_loop::EventLoopProxy<crate::UserEvent>>,
    /// a Vsync event is on its way and not handled yet: don't queue another
    pending: std::sync::atomic::AtomicBool,
}

extern "C" fn on_vsync(_: CVDisplayLinkRef, _now: *const CVTimeStamp, out: *const CVTimeStamp, _: u64, _: *mut u64, ctx: *mut std::ffi::c_void) -> i32 {
    let st = unsafe { &*(ctx as *const LinkState) };
    if st.pending.swap(true, std::sync::atomic::Ordering::AcqRel) {
        return 0;
    }
    let host = unsafe { (*out).host_time };
    if let Ok(p) = st.proxy.lock() {
        let _ = p.send_event(crate::UserEvent::Vsync(host));
    }
    0
}

/// The display's refresh as events on the main loop: `UserEvent::Vsync(host time the frame
/// reaches the screen)`, at most one in flight. Runs only while started.
pub struct DisplayLink {
    link: CVDisplayLinkRef,
    state: Box<LinkState>,
}

impl DisplayLink {
    pub fn new(proxy: winit::event_loop::EventLoopProxy<crate::UserEvent>) -> Option<DisplayLink> {
        let mut link: CVDisplayLinkRef = std::ptr::null_mut();
        if unsafe { CVDisplayLinkCreateWithActiveCGDisplays(&mut link) } != 0 || link.is_null() {
            return None;
        }
        let state = Box::new(LinkState { proxy: std::sync::Mutex::new(proxy), pending: std::sync::atomic::AtomicBool::new(false) });
        unsafe {
            CVDisplayLinkSetOutputCallback(link, on_vsync, (&*state as *const LinkState).cast_mut().cast());
            CVDisplayLinkSetCurrentCGDisplay(link, CGMainDisplayID());
        }
        Some(DisplayLink { link, state })
    }
    pub fn set_display(&self, display: u32) {
        unsafe { CVDisplayLinkSetCurrentCGDisplay(self.link, display) };
    }
    pub fn start(&self) {
        if unsafe { CVDisplayLinkIsRunning(self.link) } == 0 {
            self.state.pending.store(false, std::sync::atomic::Ordering::Release);
            unsafe { CVDisplayLinkStart(self.link) };
        }
    }
    pub fn stop(&self) {
        if unsafe { CVDisplayLinkIsRunning(self.link) } != 0 {
            unsafe { CVDisplayLinkStop(self.link) };
        }
    }
    pub fn running(&self) -> bool {
        unsafe { CVDisplayLinkIsRunning(self.link) != 0 }
    }
    /// the Vsync event was handled: the next one may come
    pub fn consumed(&self) {
        self.state.pending.store(false, std::sync::atomic::Ordering::Release);
    }
    /// seconds between frames on the current display (0 unknown)
    #[allow(dead_code)]
    pub fn period(&self) -> f64 {
        unsafe { CVDisplayLinkGetActualOutputVideoRefreshPeriod(self.link) }
    }
}

impl Drop for DisplayLink {
    fn drop(&mut self) {
        unsafe {
            CVDisplayLinkStop(self.link);
            CVDisplayLinkRelease(self.link);
        }
    }
}

/// ms from now until mach host time `host` (negative if past)
#[allow(deprecated)] // libc marks the mach time calls deprecated in favour of the mach2 crate
pub fn host_time_from_now_ms(host: u64) -> f64 {
    static TB: std::sync::OnceLock<(u32, u32)> = std::sync::OnceLock::new();
    let (numer, denom) = *TB.get_or_init(|| {
        let mut info = libc::mach_timebase_info { numer: 0, denom: 0 };
        unsafe { libc::mach_timebase_info(&mut info) };
        (info.numer.max(1), info.denom.max(1))
    });
    let now = unsafe { libc::mach_absolute_time() };
    let ticks = host as f64 - now as f64;
    ticks * numer as f64 / denom as f64 / 1e6
}

/// The CoreGraphics display the window is on (for the display link)
pub fn window_display(window: &Window) -> Option<u32> {
    let w = ns_window(window)?;
    let screen = w.screen()?;
    let desc = screen.deviceDescription();
    let key = objc2_foundation::NSString::from_str("NSScreenNumber");
    let n = unsafe { desc.objectForKey(&key) }?;
    let n: u32 = unsafe { msg_send![&n, unsignedIntValue] };
    Some(n)
}

/// The app window's look: the scene runs under a transparent title bar; full screen is allowed.
pub fn configure_app_window(window: &Window) {
    let Some(w) = ns_window(window) else { return };
    unsafe {
        w.setCollectionBehavior(NSWindowCollectionBehavior::FullScreenPrimary | NSWindowCollectionBehavior::Managed);
        w.setBackgroundColor(Some(&objc2_app_kit::NSColor::blackColor()));
    }
}
