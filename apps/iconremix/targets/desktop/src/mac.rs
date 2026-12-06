//! macOS window glue for the screensaver: one borderless window over the whole main screen, at the
//! screen-saver window level (above the menu bar, the Dock and full-screen apps), on whatever Space
//! is current.
use objc2::rc::Retained;
use objc2_app_kit::{NSApplication, NSScreen, NSView, NSWindow, NSWindowCollectionBehavior};
use objc2_foundation::MainThreadMarker;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use winit::window::Window;

/// `NSScreenSaverWindowLevel` (CGWindowLevelForKey(kCGScreenSaverWindowLevelKey))
const SCREEN_SAVER_LEVEL: isize = 1000;

fn ns_window(window: &Window) -> Option<Retained<NSWindow>> {
    let handle = window.window_handle().ok()?;
    let RawWindowHandle::AppKit(h) = handle.as_raw() else { return None };
    let view: &NSView = unsafe { h.ns_view.cast::<NSView>().as_ref() };
    view.window()
}

/// Lift the window to the screen-saver level and give it the main screen's full frame (borderless
/// windows are not constrained below the menu bar).
pub fn cover_screen(window: &Window) {
    let Some(w) = ns_window(window) else { return };
    let Some(mtm) = MainThreadMarker::new() else { return };
    unsafe {
        w.setLevel(SCREEN_SAVER_LEVEL);
        w.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle
                | NSWindowCollectionBehavior::FullScreenAuxiliary,
        );
        w.setHasShadow(false);
        w.setOpaque(true);
        if let Some(screen) = NSScreen::mainScreen(mtm) {
            w.setFrame_display(screen.frame(), true);
        }
    }
}

/// Bring this (accessory) app to the front so the window gets the keyboard.
pub fn activate() {
    let Some(mtm) = MainThreadMarker::new() else { return };
    let app = NSApplication::sharedApplication(mtm);
    #[allow(deprecated)]
    app.activateIgnoringOtherApps(true);
}
