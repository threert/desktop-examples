//! macOS window glue: the pet window's Spaces behaviour, per-pixel click-through, and keeping the
//! pet in the background; the saver's screen-covering window and its activation.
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

/// The pointer on screen in logical points, top-left origin on the main display (winit's window
/// positions): AppKit's `mouseLocation` flipped by the main display's height.
pub fn cursor_position() -> Option<(f64, f64)> {
    let mtm = objc2_foundation::MainThreadMarker::new()?;
    let screens = objc2_app_kit::NSScreen::screens(mtm);
    let main = unsafe { screens.firstObject() }?;
    let h = main.frame().size.height;
    let p = unsafe { objc2_app_kit::NSEvent::mouseLocation() };
    Some((p.x, h - p.y))
}

// ---------------------------------------------------------------------------------- saver

/// `NSScreenSaverWindowLevel` (CGWindowLevelForKey(kCGScreenSaverWindowLevelKey))
const SCREEN_SAVER_LEVEL: isize = 1000;

/// A saver: lift the window to the screen-saver level (above the menu bar, the Dock and
/// full-screen apps), on whatever Space is current, and give it the main screen's whole frame
/// (borderless windows are not kept below the menu bar).
pub fn cover_screen(window: &Window) {
    let Some(w) = ns_window(window) else { return };
    let Some(mtm) = objc2_foundation::MainThreadMarker::new() else { return };
    unsafe {
        w.setLevel(SCREEN_SAVER_LEVEL);
        w.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle
                | NSWindowCollectionBehavior::FullScreenAuxiliary,
        );
        w.setHasShadow(false);
        if let Some(screen) = objc2_app_kit::NSScreen::mainScreen(mtm) {
            w.setFrame_display(screen.frame(), true);
        }
    }
}

/// A saver's pixels are all opaque (true): the window server can skip what is below it.
pub fn set_window_opaque(window: &Window, on: bool) {
    let Some(w) = ns_window(window) else { return };
    w.setOpaque(on);
}

fn app() -> Option<Retained<objc2_app_kit::NSApplication>> {
    let mtm = objc2_foundation::MainThreadMarker::new()?;
    Some(objc2_app_kit::NSApplication::sharedApplication(mtm))
}

/// Bring this (accessory) app to the front, so the saver gets the keyboard.
pub fn activate() {
    let Some(app) = app() else { return };
    #[allow(deprecated)]
    app.activateIgnoringOtherApps(true);
}

/// Hide the app: macOS activates the app that was in front before, which gets the keyboard back.
pub fn hide_app() {
    let Some(app) = app() else { return };
    app.hide(None);
}

/// Undo `hide_app` before showing a window again (it activates nothing by itself).
pub fn unhide_app() {
    let Some(app) = app() else { return };
    if unsafe { app.isHidden() } {
        unsafe { app.unhideWithoutActivation() };
    }
}

/// The main screen (the one with the menu bar): its frame and visible frame (no menu bar, no
/// Dock) in logical points with a top-left origin, as winit places windows, and its scale.
pub fn screen_info() -> Option<([f64; 4], [f64; 4], f64)> {
    let mtm = objc2_foundation::MainThreadMarker::new()?;
    let screens = objc2_app_kit::NSScreen::screens(mtm);
    let main = unsafe { screens.firstObject() }?;
    let (f, v) = (main.frame(), main.visibleFrame());
    let h = f.size.height;
    let flip = |r: objc2_foundation::NSRect| [r.origin.x, h - r.origin.y - r.size.height, r.size.width, r.size.height];
    Some((flip(f), flip(v), main.backingScaleFactor()))
}
