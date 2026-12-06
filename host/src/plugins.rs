//! Agent plugins: TypeScript compiled to one plain ES2020 script per agent, each run in its own
//! JavaScriptCore realm (a separate global context = its own context group: it cannot see the
//! scene, the app, `__native`, or another plugin). No Node, no Bun — the engine is the system's.
//!
//! A plugin sees exactly one global, `host` (the plugin ABI, `app/plugins/sdk.ts`): spawn and
//! talk to processes, read files, find executables on the login-shell `PATH`, timers, and
//! `emit(event)` to send unified agent events to the app. It defines `globalThis.plugin`, whose
//! methods the app calls synchronously with JSON arguments (`pluginCall`). Process output comes
//! back to the plugin as `plugin.onProc(pid, "stdout" | "stderr" | "exit", data)`.
//!
//! The ABI is engine-neutral (no JSC-specific API): on platforms without a system JavaScript
//! engine the same plugin files run on QuickJS behind the same `host` object.
use std::cell::RefCell;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use jsc::{Ctx, Persistent, Value};

use crate::bridge;

struct Plugin {
    id: String,
    cx: jsc::Context,
}

struct Timer {
    due: f64,
    plugin: String,
    id: u32,
    f: Persistent,
}

thread_local! {
    static PLUGINS: RefCell<Vec<Plugin>> = const { RefCell::new(Vec::new()) };
    static TIMERS: RefCell<Vec<Timer>> = const { RefCell::new(Vec::new()) };
}
static NEXT_TIMER: AtomicU32 = AtomicU32::new(1);
static NEXT_PID: AtomicU32 = AtomicU32::new(1);

struct Proc {
    plugin: String,
    stdin: Option<ChildStdin>,
    pgid: i32,
}
static PROCS: Mutex<Option<HashMap<u32, Proc>>> = Mutex::new(None);

fn procs<R>(f: impl FnOnce(&mut HashMap<u32, Proc>) -> R) -> R {
    let mut g = PROCS.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(HashMap::new))
}

// ------------------------------------------------------------------------- login-shell PATH

static LOGIN_PATH: OnceLock<String> = OnceLock::new();
static CACHED_PATH: Mutex<Option<String>> = Mutex::new(None);

fn default_dirs() -> Vec<String> {
    let h = bridge::home();
    let mut v: Vec<String> = [".local/bin", ".bun/bin", ".cargo/bin", ".npm-global/bin", ".volta/bin"]
        .iter()
        .map(|d| h.join(d).to_string_lossy().into_owned())
        .collect();
    v.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].map(String::from));
    v
}

fn merge_path(primary: &str) -> String {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for d in primary.split(':').map(String::from).chain(default_dirs()) {
        if !d.is_empty() && seen.insert(d.clone()) {
            out.push(d);
        }
    }
    out.join(":")
}

/// A GUI app inherits launchd's minimal PATH; agents live in ~/.local/bin, nvm, Homebrew…
/// Ask the user's login shell once (in the background), cache it for the next launch.
pub fn init() {
    let cache = bridge::data_dir().join("path.cache");
    if let Ok(s) = std::fs::read_to_string(&cache) {
        *CACHED_PATH.lock().unwrap() = Some(merge_path(s.trim()));
    }
    std::thread::spawn(move || {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
        let mut found = None;
        if let Ok(mut child) = Command::new(&shell)
            .args(["-ilc", "printf '__HOTLINE_PATH__%s__HOTLINE_PATH__' \"$PATH\""])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()
        {
            let t0 = Instant::now();
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => break,
                    Ok(None) if t0.elapsed() < Duration::from_secs(6) => std::thread::sleep(Duration::from_millis(20)),
                    _ => {
                        let _ = child.kill();
                        break;
                    }
                }
            }
            let mut s = String::new();
            if let Some(mut out) = child.stdout.take() {
                let _ = out.read_to_string(&mut s);
            }
            let _ = child.wait();
            if let Some(p) = s.split("__HOTLINE_PATH__").nth(1) {
                found = Some(p.to_string());
            }
        }
        let p = found.unwrap_or_else(|| std::env::var("PATH").unwrap_or_default());
        let _ = std::fs::write(&cache, &p);
        let _ = LOGIN_PATH.set(merge_path(&p));
    });
}

pub fn login_path() -> String {
    if let Some(p) = LOGIN_PATH.get() {
        return p.clone();
    }
    if let Some(p) = CACHED_PATH.lock().unwrap().clone() {
        return p;
    }
    let t0 = Instant::now();
    while t0.elapsed() < Duration::from_secs(5) {
        if let Some(p) = LOGIN_PATH.get() {
            return p.clone();
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    merge_path(&std::env::var("PATH").unwrap_or_default())
}

pub fn which(cmd: &str) -> Option<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let exec = |p: &Path| std::fs::metadata(p).map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false);
    if cmd.contains('/') {
        let p = bridge::expand(cmd);
        return exec(&p).then_some(p);
    }
    login_path().split(':').map(|d| Path::new(d).join(cmd)).find(|p| exec(p))
}

// ------------------------------------------------------------------------- calling into plugins

fn with_plugin<R>(id: &str, f: impl FnOnce(Ctx) -> R) -> Option<R> {
    // the context pointer stays valid while the plugin is registered; don't hold the borrow while
    // running JS (a plugin call may load/unload nothing, but timers may register)
    let c = PLUGINS.with(|p| p.borrow().iter().find(|x| x.id == id).map(|x| x.cx.ctx()))?;
    Some(f(c))
}

/// Dispatch to `plugin[method](...args)` inside the plugin's realm. Returns the JSON result.
fn call_json(c: Ctx, method: &str, args_json: &str) -> Result<String, String> {
    let call = c.global().get(c, "__hotline_call");
    if !call.is_function(c) {
        return Err("plugin realm has no dispatcher".into());
    }
    let r = c.call(call, None, &[c.str(method), c.str(args_json)])?;
    Ok(r.to_string(c))
}

fn deliver_proc(plugin: &str, pid: u32, kind: &str, data: String) {
    let _ = with_plugin(plugin, |c| {
        let args = serde_json::json!([pid, kind, data]).to_string();
        if let Err(e) = call_json(c, "onProc", &args) {
            eprintln!("[plugin {plugin}] onProc: {e}");
        }
    });
}

/// Main loop: run due plugin timers.
pub fn tick() {
    let now = rt::page_now();
    let due: Vec<Timer> = TIMERS.with(|t| {
        let mut t = t.borrow_mut();
        let (due, keep): (Vec<Timer>, Vec<Timer>) = t.drain(..).partition(|x| x.due <= now + 0.5);
        *t = keep;
        due
    });
    for t in due {
        let _ = with_plugin(&t.plugin, |c| {
            if let Err(e) = c.call(t.f.get(), None, &[]) {
                eprintln!("[plugin {}] timer: {e}", t.plugin);
            }
        });
    }
}

pub fn next_timer() -> f64 {
    TIMERS.with(|t| t.borrow().iter().map(|x| x.due).fold(f64::INFINITY, f64::min))
}

pub fn shutdown() {
    procs(|m| {
        for (_, p) in m.drain() {
            unsafe { libc::killpg(p.pgid, libc::SIGTERM) };
        }
    });
    TIMERS.with(|t| t.borrow_mut().clear());
    PLUGINS.with(|p| p.borrow_mut().clear());
}

// ------------------------------------------------------------------------- the plugin's `host`

fn s(c: Ctx, a: &[Value], i: usize) -> String {
    a.get(i).map(|v| v.to_string(c)).unwrap_or_default()
}

fn spawn_proc(plugin: &str, cmd: &str, args: Vec<String>, opts: serde_json::Value) -> Result<u32, String> {
    let exe = which(cmd).ok_or_else(|| format!("{cmd}: not found on PATH"))?;
    let mut command = Command::new(&exe);
    command.args(&args).env("PATH", login_path()).process_group(0);
    if let Some(cwd) = opts["cwd"].as_str().filter(|s| !s.is_empty()) {
        command.current_dir(bridge::expand(cwd));
    }
    if let Some(env) = opts["env"].as_object() {
        for (k, v) in env {
            match v.as_str() {
                Some(v) => command.env(k, v),
                None => command.env_remove(k),
            };
        }
    }
    let want_stdin = opts["stdin"].as_bool().unwrap_or(false);
    command.stdin(if want_stdin { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|e| format!("{cmd}: {e}"))?;
    let pid = NEXT_PID.fetch_add(1, Ordering::Relaxed);
    let pgid = child.id() as i32;
    let stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    procs(|m| m.insert(pid, Proc { plugin: plugin.to_string(), stdin, pgid }));
    let plugin = plugin.to_string();
    std::thread::Builder::new()
        .name(format!("proc-{pid}"))
        .spawn(move || {
            let reader = |r: Box<dyn Read + Send>, kind: &'static str, plugin: String| {
                std::thread::spawn(move || {
                    let mut br = BufReader::with_capacity(64 * 1024, r);
                    let mut buf = Vec::new();
                    loop {
                        buf.clear();
                        match br.read_until(b'\n', &mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {
                                while buf.last().is_some_and(|b| *b == b'\n' || *b == b'\r') {
                                    buf.pop();
                                }
                                let line = String::from_utf8_lossy(&buf).into_owned();
                                let plugin = plugin.clone();
                                rt::post(move || deliver_proc(&plugin, pid, kind, line));
                            }
                        }
                    }
                })
            };
            let t1 = stdout.map(|o| reader(Box::new(o), "stdout", plugin.clone()));
            let t2 = stderr.map(|e| reader(Box::new(e), "stderr", plugin.clone()));
            if let Some(t) = t1 {
                let _ = t.join();
            }
            if let Some(t) = t2 {
                let _ = t.join();
            }
            let code = child.wait().ok().and_then(|s| s.code().or_else(|| std::os::unix::process::ExitStatusExt::signal(&s).map(|g| 128 + g))).unwrap_or(-1);
            rt::post(move || {
                procs(|m| m.remove(&pid));
                deliver_proc(&plugin, pid, "exit", code.to_string());
            });
        })
        .map_err(|e| e.to_string())?;
    Ok(pid)
}

fn install_host(c: Ctx, id: &str) {
    let host = c.object();
    c.global().set(c, "host", host);
    let def = |name: &str, f: Value| host.set(c, name, f);
    host.set(c, "pluginId", c.str(id));
    host.set(c, "platform", c.str(std::env::consts::OS));
    host.set(c, "home", c.str(&bridge::home().to_string_lossy()));
    host.set(c, "locale", c.str(&bridge::locale()));

    def("env", c.function(|c, _, a| Ok(std::env::var(s(c, a, 0)).map(|v| c.str(&v)).unwrap_or(c.null()))));
    def("which", c.function(|c, _, a| Ok(which(&s(c, a, 0)).map(|p| c.str(&p.to_string_lossy())).unwrap_or(c.null()))));
    def("now", c.function(|c, _, _| Ok(c.num(rt::page_now()))));
    def("time", c.function(|c, _, _| {
        let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0);
        Ok(c.num(t))
    }));
    let pid_owner = id.to_string();
    def("spawn", c.function(move |c, _, a| {
        let cmd = s(c, a, 0);
        let args: Vec<String> = a.get(1).and_then(|v| v.to_json(c)).and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default();
        let opts: serde_json::Value = a.get(2).and_then(|v| v.to_json(c)).and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default();
        spawn_proc(&pid_owner, &cmd, args, opts).map(|pid| c.num(pid as f64))
    }));
    def("write", c.function(|c, _, a| {
        let pid = a.first().map(|v| v.to_u32(c)).unwrap_or(0);
        let text = s(c, a, 1);
        let ok = procs(|m| m.get_mut(&pid).and_then(|p| p.stdin.as_mut()).map(|w| w.write_all(text.as_bytes()).and_then(|_| w.flush()).is_ok()).unwrap_or(false));
        Ok(c.bool(ok))
    }));
    def("closeStdin", c.function(|c, _, a| {
        let pid = a.first().map(|v| v.to_u32(c)).unwrap_or(0);
        procs(|m| m.get_mut(&pid).map(|p| p.stdin = None));
        Ok(c.undefined())
    }));
    def("kill", c.function(|c, _, a| {
        let pid = a.first().map(|v| v.to_u32(c)).unwrap_or(0);
        let sig = match s(c, a, 1).as_str() {
            "SIGKILL" => libc::SIGKILL,
            "SIGINT" => libc::SIGINT,
            _ => libc::SIGTERM,
        };
        let ok = procs(|m| m.get(&pid).map(|p| unsafe { libc::killpg(p.pgid, sig) } == 0).unwrap_or(false));
        Ok(c.bool(ok))
    }));
    def("readText", c.function(|c, _, a| {
        let p = bridge::expand(&s(c, a, 0));
        let max = a.get(1).map(|v| v.to_num(c)).filter(|n| n.is_finite() && *n > 0.0).unwrap_or(262144.0) as usize;
        let tail = a.get(2).is_some_and(|v| v.to_bool(c));
        Ok(bridge::read_text(&p, max, tail).map(|t| c.str(&t)).unwrap_or(c.null()))
    }));
    def("listDir", c.function(|c, _, a| {
        let p = bridge::expand(&s(c, a, 0));
        let limit = a.get(1).map(|v| v.to_num(c)).filter(|n| n.is_finite() && *n > 0.0).unwrap_or(400.0) as usize;
        Ok(bridge::list_dir_json(&p, limit).map(|j| c.json(&j)).unwrap_or(c.null()))
    }));
    def("stat", c.function(|c, _, a| {
        let p = bridge::expand(&s(c, a, 0));
        Ok(bridge::stat_json(&p).map(|j| c.json(&j)).unwrap_or(c.null()))
    }));
    let emit_owner = id.to_string();
    def("emit", c.function(move |c, _, a| {
        let json = a.first().and_then(|v| v.to_json(c)).unwrap_or_else(|| "null".into());
        let id = emit_owner.clone();
        // queued: the app handles it after the current plugin call returns (no re-entrancy)
        rt::post(move || {
            if let Some(app) = crate::page() {
                let data = app.json(&json);
                crate::call_page(app, "__desktop_plugin", &[app.str(&id), data]);
            }
        });
        Ok(c.undefined())
    }));
    let log_owner = id.to_string();
    def("log", c.function(move |c, _, a| {
        let parts: Vec<String> = a.iter().map(|v| v.to_string(c)).collect();
        eprintln!("[plugin {log_owner}] {}", parts.join(" "));
        Ok(c.undefined())
    }));
    let timer_owner = id.to_string();
    def("after", c.function(move |c, _, a| {
        let ms = a.first().map(|v| v.to_num(c)).unwrap_or(0.0).max(0.0);
        let f = a.get(1).copied().filter(|f| f.is_function(c)).ok_or_else(|| "host.after(ms, fn): fn is not a function".to_string())?;
        let id = NEXT_TIMER.fetch_add(1, Ordering::Relaxed);
        TIMERS.with(|t| t.borrow_mut().push(Timer { due: rt::page_now() + ms, plugin: timer_owner.clone(), id, f: Persistent::new(c, f) }));
        Ok(c.num(id as f64))
    }));
    def("cancel", c.function(|c, _, a| {
        let id = a.first().map(|v| v.to_u32(c)).unwrap_or(0);
        TIMERS.with(|t| t.borrow_mut().retain(|x| x.id != id));
        Ok(c.undefined())
    }));
}

const DISPATCH: &str = r#"
globalThis.__hotline_call = function (method, argsJson) {
  var p = globalThis.plugin;
  if (!p) throw new Error("plugin did not define globalThis.plugin");
  var f = p[method];
  if (typeof f !== "function") return "null";
  var r = f.apply(p, JSON.parse(argsJson));
  return JSON.stringify(r === undefined ? null : r);
};
"#;

fn load(id: &str, source: &str) -> Result<String, String> {
    unload(id);
    let cx = jsc::Context::new(&format!("plugin:{id}"));
    let c = cx.ctx();
    install_host(c, id);
    c.eval(DISPATCH, "dispatch.js")?;
    c.eval(source, &format!("{id}.js"))?;
    let meta = c.eval("JSON.stringify({ id: plugin.id, name: plugin.name, description: plugin.description || '', version: plugin.version || '', mark: plugin.mark || '', color: plugin.color || '' })", "meta.js")?.to_string(c);
    PLUGINS.with(|p| p.borrow_mut().push(Plugin { id: id.to_string(), cx }));
    Ok(meta)
}

fn unload(id: &str) {
    procs(|m| {
        m.retain(|_, p| {
            if p.plugin == id {
                unsafe { libc::killpg(p.pgid, libc::SIGTERM) };
                false
            } else {
                true
            }
        })
    });
    TIMERS.with(|t| t.borrow_mut().retain(|x| x.plugin != id));
    PLUGINS.with(|p| p.borrow_mut().retain(|x| x.id != id));
}

/// Plugin sources: bundled (`<resources>/plugins/*.js`) then user (`<data>/plugins/*.js`, which
/// override a bundled plugin of the same file name).
fn sources() -> String {
    let mut out: Vec<serde_json::Value> = Vec::new();
    for (origin, dir) in [("bundled", bridge::resources().join("plugins")), ("user", bridge::data_dir().join("plugins"))] {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        let mut files: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "js")).collect();
        files.sort();
        for f in files {
            let Ok(src) = std::fs::read_to_string(&f) else { continue };
            let name = f.file_stem().unwrap_or_default().to_string_lossy().into_owned();
            out.retain(|x| x["file"] != name.as_str());
            out.push(serde_json::json!({ "file": name, "origin": origin, "path": f, "source": src }));
        }
    }
    serde_json::Value::Array(out).to_string()
}

pub fn install_app_api(c: Ctx, h: Value) {
    let def = |name: &str, f: Value| h.set(c, name, f);
    def("pluginSources", c.function(|c, _, _| Ok(c.json(&sources()))));
    def("pluginLoad", c.function(|c, _, a| {
        let id = s(c, a, 0);
        let src = s(c, a, 1);
        load(&id, &src).map(|m| c.json(&m))
    }));
    def("pluginUnload", c.function(|c, _, a| {
        unload(&s(c, a, 0));
        Ok(c.undefined())
    }));
    def("pluginCall", c.function(|c, _, a| {
        let id = s(c, a, 0);
        let method = s(c, a, 1);
        let args = a.get(2).map(|v| v.to_string(c)).unwrap_or_else(|| "[]".into());
        match with_plugin(&id, |pc| call_json(pc, &method, &args)) {
            None => Err(format!("no plugin {id}")),
            Some(Err(e)) => Err(format!("{id}.{method}: {e}")),
            Some(Ok(json)) => Ok(c.json(&json)),
        }
    }));
    def("which", c.function(|c, _, a| Ok(which(&s(c, a, 0)).map(|p| c.str(&p.to_string_lossy())).unwrap_or(c.null()))));
}
