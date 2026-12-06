//! Voice: the handset. Speech-to-text (SFSpeechRecognizer, on-device when the locale has a
//! local model) and text-to-speech (AVSpeechSynthesizer) live in `hotline-voice`, a ~100 KB
//! Swift helper next to the main executable. It starts when the handset is lifted and quits
//! after a minute of silence, so a pet that is not on a call carries no audio engine at all.
//!
//! Protocol: JSON lines. Host → helper: `{"cmd":"listen","locale"}`, `{"cmd":"stop"}`,
//! `{"cmd":"cancel"}`, `{"cmd":"say","text","locale"}`, `{"cmd":"hush"}`,
//! `{"cmd":"transcribe","file","locale"}`. Helper → host: `{"ev":"ready"|"level"|"partial"|
//! "final"|"say-start"|"say-word"|"say-end"|"error", …}` — forwarded to the page as
//! `__desktop_event("voice", ev)`.
use std::cell::RefCell;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::time::Instant;

use jsc::{Ctx, Value};

struct Helper {
    child: Child,
    stdin: ChildStdin,
    last_used: Instant,
    busy: bool,
}

thread_local! {
    static HELPER: RefCell<Option<Helper>> = const { RefCell::new(None) };
}

const IDLE_QUIT_SECS: u64 = 60;

fn helper_path() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    let candidates = [dir.join("hotline-voice"), crate::bridge::resources().join("hotline-voice"), PathBuf::from("out/hotline/hotline-voice")];
    candidates.into_iter().find(|p| p.exists())
}

fn ensure() -> Result<(), String> {
    let alive = HELPER.with(|h| {
        let mut h = h.borrow_mut();
        if let Some(x) = h.as_mut() {
            if matches!(x.child.try_wait(), Ok(None)) {
                return true;
            }
            *h = None;
        }
        false
    });
    if alive {
        return Ok(());
    }
    let path = helper_path().ok_or("hotline-voice helper not found")?;
    let mut child = Command::new(&path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|e| format!("hotline-voice: {e}"))?;
    let stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    std::thread::spawn(move || {
        let r = BufReader::new(stdout);
        for line in r.lines() {
            let Ok(line) = line else { break };
            if line.trim_start().starts_with('{') {
                crate::bridge::post_event("voice", line);
            }
        }
        crate::bridge::post_event("voice", r#"{"ev":"exit"}"#.into());
    });
    HELPER.with(|h| *h.borrow_mut() = Some(Helper { child, stdin, last_used: Instant::now(), busy: false }));
    Ok(())
}

fn send(cmd: serde_json::Value, busy: Option<bool>) -> Result<(), String> {
    ensure()?;
    HELPER.with(|h| {
        let mut h = h.borrow_mut();
        let x = h.as_mut().ok_or("helper gone")?;
        x.last_used = Instant::now();
        if let Some(b) = busy {
            x.busy = b;
        }
        writeln!(x.stdin, "{cmd}").and_then(|_| x.stdin.flush()).map_err(|e| e.to_string())
    })
}

/// Main loop: quit the helper when it has been idle for a while.
pub fn pump() {
    HELPER.with(|h| {
        let mut h = h.borrow_mut();
        let quit = h.as_ref().is_some_and(|x| !x.busy && x.last_used.elapsed().as_secs() > IDLE_QUIT_SECS);
        if quit {
            if let Some(mut x) = h.take() {
                let _ = writeln!(x.stdin, r#"{{"cmd":"quit"}}"#);
                let _ = x.child.wait();
            }
        }
    });
}

pub fn shutdown() {
    HELPER.with(|h| {
        if let Some(mut x) = h.borrow_mut().take() {
            let _ = x.child.kill();
            let _ = x.child.wait();
        }
    });
}

pub fn install(c: Ctx, h: Value) {
    let def = |name: &str, f: Value| h.set(c, name, f);
    let arg = |c: Ctx, a: &[Value], i: usize| a.get(i).map(|v| v.to_string(c)).unwrap_or_default();
    def("voiceAvailable", c.function(|c, _, _| Ok(c.bool(helper_path().is_some()))));
    def("voiceListen", c.function(move |c, _, a| {
        send(serde_json::json!({ "cmd": "listen", "locale": arg(c, a, 0) }), Some(true)).map(|_| c.undefined())
    }));
    def("voiceStop", c.function(|c, _, _| send(serde_json::json!({ "cmd": "stop" }), Some(false)).map(|_| c.undefined())));
    def("voiceCancel", c.function(|c, _, _| send(serde_json::json!({ "cmd": "cancel" }), Some(false)).map(|_| c.undefined())));
    def("voiceSay", c.function(move |c, _, a| {
        send(serde_json::json!({ "cmd": "say", "text": arg(c, a, 0), "locale": arg(c, a, 1) }), None).map(|_| c.undefined())
    }));
    def("voiceHush", c.function(|c, _, _| send(serde_json::json!({ "cmd": "hush" }), None).map(|_| c.undefined())));
    def("voiceTranscribe", c.function(move |c, _, a| {
        send(serde_json::json!({ "cmd": "transcribe", "file": arg(c, a, 0), "locale": arg(c, a, 1) }), None).map(|_| c.undefined())
    }));
}
