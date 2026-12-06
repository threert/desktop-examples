//! macOS window glue: the pet window's Spaces behaviour and per-pixel click-through.
//!
//! Click-through: a window either takes the mouse or ignores it (`ignoresMouseEvents`), there is
//! no per-pixel answer from AppKit. So the host flips it: while the cursor is over a drawn pixel
//! (the page's `__desktop_hit(x, y)` raycasts the scene and the open panels) the window takes the
//! mouse; when the cursor moves onto a transparent pixel it starts ignoring it. While ignoring,
//! the window gets no mouse events, so a *global* mouse monitor watches the cursor — it fires
//! only while the mouse actually moves (no polling, no wakeups at rest) and only forwards moves
//! that fall inside the window's rectangle. The monitor is installed only while passthrough is on.
use std::cell::RefCell;
use std::ptr::NonNull;
use std::sync::Mutex;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_app_kit::{NSEvent, NSEventMask, NSView, NSWindow, NSWindowCollectionBehavior};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use winit::event_loop::EventLoopProxy;
use winit::window::Window;

use crate::UserEvent;

fn ns_window(window: &Window) -> Option<Retained<NSWindow>> {
    let handle = window.window_handle().ok()?;
    let RawWindowHandle::AppKit(h) = handle.as_raw() else { return None };
    let view: &NSView = unsafe { h.ns_view.cast::<NSView>().as_ref() };
    view.window()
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

pub struct Monitor {
    window: Retained<NSWindow>,
    proxy: Mutex<EventLoopProxy<UserEvent>>,
    /// (global, local): mouse moves meant for other apps, and for our own app while it is
    /// active (an active app's mouse-moved events are local and never reach a global monitor)
    token: RefCell<Option<(Retained<AnyObject>, Option<Retained<AnyObject>>)>>,
}

impl Monitor {
    pub fn install(window: &Window, proxy: EventLoopProxy<UserEvent>) -> Option<Monitor> {
        Some(Monitor { window: ns_window(window)?, proxy: Mutex::new(proxy), token: RefCell::new(None) })
    }

    /// Watch the global cursor (passthrough on) or stop watching (the window takes the mouse).
    pub fn set_active(&self, on: bool) {
        let mut tok = self.token.borrow_mut();
        if on && tok.is_none() {
            let forward = {
                let window = self.window.clone();
                let proxy = self.proxy.lock().unwrap().clone();
                move || {
                    let p = unsafe { NSEvent::mouseLocation() };
                    let f = window.frame();
                    let (x, y) = (p.x - f.origin.x, f.origin.y + f.size.height - p.y);
                    if x >= 0.0 && y >= 0.0 && x < f.size.width && y < f.size.height {
                        let _ = proxy.send_event(UserEvent::GlobalMouse(x, y));
                    }
                }
            };
            let f2 = forward.clone();
            let global = RcBlock::new(move |_ev: NonNull<NSEvent>| forward());
            let local = RcBlock::new(move |ev: NonNull<NSEvent>| -> *mut NSEvent {
                f2();
                ev.as_ptr()
            });
            let mask = NSEventMask::MouseMoved | NSEventMask::LeftMouseDragged | NSEventMask::RightMouseDragged;
            let g = unsafe { NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask, &global) };
            let l = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &local) };
            *tok = g.map(|g| (g, l));
        } else if !on {
            if let Some((g, l)) = tok.take() {
                unsafe { NSEvent::removeMonitor(&g) };
                if let Some(l) = l {
                    unsafe { NSEvent::removeMonitor(&l) };
                }
            }
        }
    }
}

impl Drop for Monitor {
    fn drop(&mut self) {
        self.set_active(false);
    }
}
