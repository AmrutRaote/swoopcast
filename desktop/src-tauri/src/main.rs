#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod record;
mod share;
mod store;
mod win;

use base64::{prelude::BASE64_STANDARD, Engine};
use record::{now_ms, Region};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::Write;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering::SeqCst};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::thread::sleep;
use std::time::{Duration, Instant};
use store::{err, read_range, Files, Res, Store};
use tauri::ipc::{InvokeBody, Request};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, SetPermissionStateCompletedHandler};
use windows::core::{Interface, HSTRING};

const SHORTCUT: &str = "Control+Alt+S";

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Source {
    id: String,
    kind: String,
}
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Config {
    source: Source,
    title: String,
    camera_device_id: Option<String>,
    mic_device_id: Option<String>,
    fps: u32,
    countdown: u64,
    system_audio: bool,
    plain: bool,
    capture_typed_text: bool,
}

/// Everything that can happen to a recording, from the bar, the tray, the shortcut or the page.
enum Msg {
    Ready(Option<String>),
    Began(Option<String>),
    Tracks(Value),
    Stop(bool),
    Cancel,
}

struct App {
    store: Store,
    files: Files,
    take: Mutex<Option<Sender<Msg>>>,
    config: Mutex<Value>,
    ids: AtomicU32,
}

impl App {
    fn send(&self, m: Msg) {
        if let Some(tx) = &*self.take.lock().unwrap() {
            let _ = tx.send(m);
        }
    }
    /// Time plus a counter: unique on one machine, which is all a folder name needs.
    fn id(&self) -> String {
        format!("{:x}-{:04x}", now_ms() as u64, self.ids.fetch_add(1, SeqCst))
    }
}

type S<'a> = State<'a, App>;

// --------------------------------------------------------------- recording

fn set_state(app: &AppHandle, phase: &str, started: Option<f64>, error: Option<String>) {
    let state = json!({"phase": phase, "startedAt": started, "error": error});
    let _ = app.emit("recorder:state", state);
}

/// Hides the app and adds the tray icon for as long as it's alive, then puts everything back however the take ends.
struct Backstage<'a>(&'a AppHandle);

impl<'a> Backstage<'a> {
    fn enter(app: &'a AppHandle) -> Res<Self> {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.hide();
        }
        let guard = Self(app);
        let item = |id, text| MenuItem::with_id(app, id, text, true, None::<&str>);
        let menu = Menu::with_items(app, &[&item("stop", "Stop recording").map_err(err)?, &item("cancel", "Discard recording").map_err(err)?]).map_err(err)?;
        TrayIconBuilder::with_id("recording")
            .icon(app.default_window_icon().unwrap().clone())
            .tooltip("Swoopcast is recording")
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, e| app.state::<App>().send(if e.id() == "stop" { Msg::Stop(false) } else { Msg::Cancel }))
            .on_tray_icon_event(|tray, e| {
                if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                    tray.app_handle().state::<App>().send(Msg::Stop(false));
                }
            })
            .build(app)
            .map_err(err)?;
        Ok(guard)
    }
}

impl Drop for Backstage<'_> {
    fn drop(&mut self) {
        for label in ["hud", "countdown"] {
            if let Some(w) = self.0.get_webview_window(label) {
                let _ = w.destroy();
            }
        }
        self.0.remove_tray_by_id("recording");
        show_main(self.0);
    }
}

fn overlay(app: &AppHandle, label: &str, route: &str) -> Res<WebviewWindow> {
    WebviewWindowBuilder::new(app, label, WebviewUrl::App(format!("index.html#/{route}").into()))
        .title("Swoopcast")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .focused(false)
        .visible(false)
        // Keeps it out of the recording while the person can still see it.
        .content_protected(true)
        .inner_size(320.0, 84.0)
        // F5 would reload the page, and the webcam and microphone recording with it.
        .browser_accelerator_keys(false)
        .build()
        .map_err(err)
}

/// Waits for the page's answer. Discarding while waiting ends the take.
fn wait<T>(rx: &Receiver<Msg>, late: &str, pick: impl Fn(Msg) -> Option<Res<T>>) -> Res<T> {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(Msg::Cancel) => return Err(String::new()),
            Ok(m) => {
                if let Some(answer) = pick(m) {
                    return answer;
                }
            }
            Err(_) => return Err(late.into()),
        }
    }
}
fn answer(error: Option<String>) -> Option<Res> {
    Some(error.map_or(Ok(()), Err))
}

/// One recording from start to finish. An empty error means it was discarded on purpose.
fn take(app: &AppHandle, config: &Config, id: &str, rx: &Receiver<Msg>) -> Res {
    let state = app.state::<App>();
    let dir = state.store.dir(id)?;
    std::fs::create_dir_all(&dir).map_err(err)?;
    let _backstage = Backstage::enter(app)?;
    let handle = win::handle(&config.source.id);
    let locate = || {
        if config.source.kind == "window" {
            win::bring_up(win::hwnd(handle));
        }
        Region::locate(&config.source.kind, handle).ok_or("That window couldn’t be opened. It may have been closed. Look again and pick another one.")
    };
    locate()?;

    // The bar opens the microphone and webcam, before the countdown, so a
    // refused permission shows up now and not after the take.
    let hud = overlay(app, "hud", "hud")?;
    let screen = win::screen_rect(&config.source.kind, handle).ok_or("That screen is no longer connected.")?;
    let (at, size) = (PhysicalPosition::new(screen.left, screen.top), PhysicalSize::new(screen.right - screen.left, screen.bottom - screen.top));
    let k = app.monitor_from_point(at.x as f64, at.y as f64).ok().flatten().map_or(1.0, |m| m.scale_factor());
    let bar = PhysicalSize::new((320.0 * k) as i32, (84.0 * k) as i32);
    // ponytail: 64 is the usual taskbar plus a gap. Read the work area if someone docks it taller.
    // Moved before it's sized, because crossing to a screen with another scale resizes it.
    let _ = hud.set_position(PhysicalPosition::new(at.x + (size.width - bar.width) / 2, at.y + size.height - bar.height - (64.0 * k) as i32));
    let _ = hud.set_size(bar);
    wait(rx, "The microphone or camera didn’t respond.", |m| if let Msg::Ready(e) = m { answer(e) } else { None })?;
    let _ = hud.show();

    if config.countdown > 0 {
        set_state(app, "countdown", None, None);
        let w = overlay(app, "countdown", &format!("countdown/{}", config.countdown))?;
        let _ = w.set_ignore_cursor_events(true);
        let _ = w.set_position(at);
        let _ = w.set_size(size);
        let _ = w.show();
        let end = Instant::now() + Duration::from_secs(config.countdown);
        while let Some(left) = end.checked_duration_since(Instant::now()) {
            match rx.recv_timeout(left) {
                Ok(Msg::Cancel | Msg::Stop(_)) => return Err(String::new()),
                _ => continue,
            }
        }
        let _ = w.destroy();
        // One screen refresh, so the last number isn't the first frame of the video.
        sleep(Duration::from_millis(80));
    }

    let shortcut = state.store.settings()["stopShortcut"].as_str().unwrap_or(SHORTCUT).to_string();
    let (stopper, hud_handle) = (app.clone(), hud.hwnd().map_err(err)?.0 as isize);
    // Again, because the window may have been moved, resized or minimised during the countdown.
    let input = record::input(locate()?, hud_handle, !config.plain, config.capture_typed_text, shortcut, move || stopper.state::<App>().send(Msg::Stop(true)));
    let (video, picture) = record::video(&config.source.kind, handle, config.fps.clamp(10, 120), config.plain, dir.join("screen.mp4"))?;
    let sound = config.system_audio.then(|| record::sound(dir.join("system.wav")));
    for (key, file, wanted) in [("camera", "camera.mkv", &config.camera_device_id), ("mic", "mic.webm", &config.mic_device_id)] {
        if wanted.is_some() {
            state.files.open(key, dir.join(file))?;
        }
    }
    let _ = hud.emit("hud:command", "begin");
    wait(rx, "The recording didn’t start in time.", |m| if let Msg::Began(e) = m { answer(e) } else { None })?;
    set_state(app, "recording", Some(now_ms()), None);

    let via_shortcut = loop {
        match rx.recv_timeout(Duration::from_millis(250)) {
            Ok(Msg::Stop(shortcut)) => break shortcut,
            Ok(Msg::Cancel) => return Err(String::new()),
            // Closing the recorded window ends its capture. Keep what was filmed.
            Err(RecvTimeoutError::Timeout) if video.ended() => break false,
            _ => continue,
        }
    };

    let ended = now_ms();
    set_state(app, "finishing", None, None);
    let _ = hud.emit("hud:command", "finish");
    // Losing the clicks is no reason to lose the video.
    let log = input.finish().unwrap_or_default();
    video.finish()?;
    let sound = sound.and_then(|s| s.finish().inspect_err(|e| eprintln!("recorded without computer sound: {e}")).ok());
    let tracks = match wait(rx, "The webcam and microphone didn’t finish saving.", |m| if let Msg::Tracks(t) = m { Some(Ok(t)) } else { None }) {
        Err(discarded) if discarded.is_empty() => return Err(discarded),
        // Without them there's still a screen recording worth keeping.
        tracks => tracks.unwrap_or_default(),
    };
    let duration = (ended - picture.start) / 1000.0;
    let mut media = json!({"screen": {
        "file": "screen.mp4", "width": picture.width, "height": picture.height, "fps": config.fps,
        "duration": duration, "cursorBaked": config.plain || picture.cursor_stuck
    }});
    if let Some(start) = sound {
        media["system"] = json!({"file": "system.wav", "offset": (start - picture.start) / 1000.0});
    }
    for t in tracks.as_array().into_iter().flatten() {
        let (Some(name), Some(start)) = (t["track"].as_str(), t["startEpoch"].as_f64()) else { continue };
        let file = if name == "camera" { "camera.mkv" } else { "mic.webm" };
        state.files.close(name)?;
        media[name] = json!({"file": file, "offset": (start - picture.start) / 1000.0, "width": t["width"], "height": t["height"]});
    }
    state.store.save(id, "events.json", &serde_json::to_value(log.align(picture.start, duration, via_shortcut)).map_err(err)?)?;
    state.store.save(id, "project.json", &json!({
        "version": 1, "id": id, "title": config.title, "createdAt": now_ms() as u64, "platform": "win32",
        "plain": config.plain, "media": media, "edit": null
    }))
}

#[tauri::command]
fn start_recording(app: AppHandle, state: S, config: Value) -> Res {
    let parsed: Config = serde_json::from_value(config.clone()).map_err(err)?;
    let (tx, rx) = channel();
    let mut slot = state.take.lock().unwrap();
    if slot.is_some() {
        return Err("A recording is already running.".into());
    }
    *slot = Some(tx);
    drop(slot);
    *state.config.lock().unwrap() = config;
    set_state(&app, "preparing", None, None);
    // Blocks for as long as the recording lasts, so it gets a thread of its own.
    std::thread::spawn(move || {
        let state = app.state::<App>();
        let id = state.id();
        let result = take(&app, &parsed, &id, &rx);
        for key in ["camera", "mic"] {
            state.files.forget(key);
        }
        *state.take.lock().unwrap() = None;
        match &result {
            Ok(()) => drop(app.emit("recorder:saved", &id)),
            Err(_) => drop(state.store.dir(&id).map(std::fs::remove_dir_all)),
        }
        set_state(&app, "idle", None, result.err().filter(|e| !e.is_empty()));
    });
    Ok(())
}
#[tauri::command]
fn stop_recording(state: S) {
    state.send(Msg::Stop(false))
}
#[tauri::command]
fn cancel_recording(state: S) {
    state.send(Msg::Cancel)
}
#[tauri::command]
fn hud_session(state: S) -> Value {
    state.config.lock().unwrap().clone()
}
#[tauri::command]
fn hud_ready(state: S, error: Option<String>) {
    state.send(Msg::Ready(error))
}
#[tauri::command]
fn hud_began(state: S, error: Option<String>) {
    state.send(Msg::Began(error))
}
#[tauri::command]
fn hud_finished(state: S, tracks: Value) {
    state.send(Msg::Tracks(tracks))
}
#[tauri::command(async)]
fn list_sources() -> Vec<win::Source> {
    win::sources()
}

// ---------------------------------------------------- projects and exports

fn header<'a>(r: &'a Request, name: &str) -> Res<&'a str> {
    r.headers().get(name).and_then(|v| v.to_str().ok()).ok_or_else(|| format!("Missing {name}"))
}
fn bytes<'a>(r: &'a Request) -> Res<&'a [u8]> {
    if let InvokeBody::Raw(b) = r.body() { Ok(b) } else { Err("Expected bytes".into()) }
}

/// One piece of a file the page is producing. Sent as raw bytes, which is far quicker than JSON.
#[tauri::command(async)]
fn write_chunk(state: S, request: Request) -> Res {
    state.files.write(header(&request, "file")?, header(&request, "position")?.parse().map_err(err)?, bytes(&request)?)
}
#[tauri::command(async)]
fn save_thumbnail(state: S, request: Request) -> Res {
    std::fs::write(state.store.file(header(&request, "project")?, "thumbnail.jpg")?, bytes(&request)?).map_err(err)
}
#[tauri::command(async)]
fn list_projects(state: S) -> Vec<Value> {
    state.store.list()
}
#[tauri::command(async)]
fn load_project(state: S, id: String) -> Res<Value> {
    Ok(json!({"project": state.store.load(&id, "project.json")?, "events": state.store.load(&id, "events.json")?}))
}
#[tauri::command(async)]
fn save_project(state: S, project: Value) -> Res {
    state.store.save(project["id"].as_str().unwrap_or(""), "project.json", &project)
}
#[tauri::command(async)]
fn delete_project(state: S, id: String) -> Res {
    std::fs::remove_dir_all(state.store.dir(&id)?).map_err(err)
}
#[tauri::command(async)]
fn import_background(window: WebviewWindow, state: S, id: String) -> Res<Option<String>> {
    let picked = rfd::FileDialog::new().set_parent(&window).add_filter("Images", &["png", "jpg", "jpeg", "webp"]).pick_file();
    let Some(from) = picked else { return Ok(None) };
    let kind = from.extension().unwrap_or_default().to_string_lossy().to_lowercase();
    // A fresh name each time sidesteps the image cache when the picture is swapped.
    let name = format!("background-{}.{kind}", state.id());
    std::fs::copy(&from, state.store.file(&id, &name)?).map_err(err)?;
    Ok(Some(name))
}
#[tauri::command(async)]
fn begin_export(window: WebviewWindow, app: AppHandle, state: S, name: String, extension: String) -> Res<Value> {
    let safe: String = name.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { ' ' } else { c }).collect();
    let mut dialog = rfd::FileDialog::new().set_parent(&window).set_file_name(format!("{}.{extension}", safe.trim())).add_filter(extension.to_uppercase(), &[&extension]);
    if let Ok(videos) = app.path().video_dir() {
        dialog = dialog.set_directory(videos);
    }
    let Some(path) = dialog.save_file() else { return Ok(Value::Null) };
    let id = state.id();
    state.files.open(&id, path.clone())?;
    Ok(json!({"id": id, "path": path}))
}
#[tauri::command(async)]
fn begin_share_export(state: S) -> Res<Value> {
    let id = state.id();
    let path = std::env::temp_dir().join(format!("swoopcast-{id}.mp4"));
    state.files.open(&id, path.clone())?;
    Ok(json!({"id": id, "path": path}))
}
#[tauri::command(async)]
fn finish_export(state: S, id: String) -> Res {
    state.files.close(&id)
}
#[tauri::command(async)]
fn abort_export(state: S, id: String) {
    state.files.discard(&id)
}
/// By full path, or a file of the same name beside the portable app would be run instead.
fn windows_tool(name: &str) -> PathBuf {
    PathBuf::from(std::env::var_os("SystemRoot").unwrap_or("C:\\Windows".into())).join(name)
}
#[tauri::command(async)]
fn reveal_export(state: S, id: String) -> Res {
    let path = state.files.path(&id)?;
    Command::new(windows_tool("explorer.exe")).raw_arg(format!("/select,\"{}\"", path.display())).spawn().map(|_| ()).map_err(err)
}
#[tauri::command(async)]
fn share_export(app: AppHandle, state: S, id: String, project: String, meta: Value) -> Res<String> {
    let settings = state.store.settings();
    let (url, sealed) = (settings["shareServerUrl"].as_str().unwrap_or(""), settings["shareTokenSealed"].as_str().unwrap_or(""));
    let token = BASE64_STANDARD.decode(sealed).ok().and_then(|b| win::protect(&b, false).ok()).and_then(|b| String::from_utf8(b).ok());
    let result = match token.filter(|t| !t.is_empty() && !url.is_empty()) {
        Some(token) => share::upload(&state.files.path(&id)?, meta, url, &token, |p| drop(app.emit("share:progress", p))),
        None => Err("Add your share server in Settings first.".into()),
    };
    state.files.discard(&id);
    let link = result?;
    let mut saved = state.store.load(&project, "project.json")?;
    saved["shareUrl"] = json!(link);
    state.store.save(&project, "project.json", &saved)?;
    Ok(link)
}

// ---------------------------------------------------------------- settings

/// Saved settings only. The page fills in the defaults. The token itself never goes back to it.
#[tauri::command]
fn settings(state: S) -> Value {
    let mut s = state.store.settings();
    s["hasShareToken"] = json!(s["shareTokenSealed"].as_str().is_some_and(|t| !t.is_empty()));
    s.as_object_mut().unwrap().remove("shareTokenSealed");
    s
}
#[tauri::command(async)]
fn update_settings(app: AppHandle, state: S, mut patch: Value) -> Res {
    if let Some(shortcut) = patch["stopShortcut"].as_str() {
        record::hotkey_free(shortcut)?;
    }
    let fields = patch.as_object_mut().ok_or("Invalid settings")?;
    fields.remove("hasShareToken");
    if let Some(token) = fields.remove("shareToken") {
        let token = token.as_str().unwrap_or("").as_bytes().to_vec();
        let sealed = if token.is_empty() { String::new() } else { BASE64_STANDARD.encode(win::protect(&token, true)?) };
        fields.insert("shareTokenSealed".into(), json!(sealed));
    }
    state.store.update(patch)?;
    app.set_theme(theme(&state.store.settings()));
    Ok(())
}
/// Goes through Windows' own tool because a page can only copy while it's in front, and an upload can outlast that.
#[tauri::command(async)]
fn copy_text(text: String) -> Res {
    const NO_WINDOW: u32 = 0x0800_0000;
    let mut clip = Command::new(windows_tool("System32\\clip.exe")).stdin(Stdio::piped()).creation_flags(NO_WINDOW).spawn().map_err(err)?;
    clip.stdin.take().unwrap().write_all(text.as_bytes()).map_err(err)?;
    clip.wait().map(|_| ()).map_err(err)
}
#[tauri::command]
fn open_external(url: String) {
    win::open_url(&url)
}

fn theme(settings: &Value) -> Option<Theme> {
    match settings["theme"].as_str() {
        Some("dark") => Some(Theme::Dark),
        Some("light") => Some(Theme::Light),
        _ => None,
    }
}

// --------------------------------------------------------------------- app

/// Allows the microphone and webcam up front. Otherwise WebView2 hides their names from the
/// pickers, and asks in a popup of its own.
fn allow_devices(window: &WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|view| {
        let origin = HSTRING::from(if tauri::is_dev() { "http://localhost:5173" } else { "http://tauri.localhost" });
        let allow = || unsafe {
            let profile: ICoreWebView2Profile4 = view.controller().CoreWebView2()?.cast::<ICoreWebView2_13>()?.Profile()?.cast()?;
            for kind in [COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_KIND_CAMERA] {
                let done = SetPermissionStateCompletedHandler::create(Box::new(|_| Ok(())));
                profile.SetPermissionState(kind, &origin, COREWEBVIEW2_PERMISSION_STATE_ALLOW, &done)?;
            }
            windows::core::Result::Ok(())
        };
        if let Err(e) = allow() {
            eprintln!("devices not allowed up front: {e}");
        }
    })
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn main() {
    // There's no console to print to, so without this a crash would look like nothing happening at all.
    std::panic::set_hook(Box::new(|why| win::alert(&format!("Swoopcast ran into a problem and has to close.\n\n{why}"))));
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if app.state::<App>().take.lock().unwrap().is_none() {
                show_main(app);
            }
        }))
        .register_asynchronous_uri_scheme_protocol("media", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            // The page and its recordings count as two sites, so the page has to be let in.
            let reply = || {
                tauri::http::Response::builder()
                    .header("access-control-allow-origin", "*")
                    .header("access-control-allow-headers", "*")
                    .header("access-control-expose-headers", "content-range")
            };
            std::thread::spawn(move || {
                let mut path = request.uri().path().trim_start_matches('/').splitn(2, '/');
                let (id, name) = (path.next().unwrap_or(""), path.next().unwrap_or(""));
                if request.method() == "OPTIONS" {
                    return responder.respond(reply().body(vec![]).unwrap());
                }
                let range = request.headers().get("range").and_then(|r| r.to_str().ok());
                let part = app.state::<App>().store.file(id, name).ok().and_then(|f| read_range(&f, range).ok());
                let kind = match name.rsplit('.').next().unwrap_or("") {
                    "mp4" => "video/mp4",
                    "mkv" => "video/x-matroska",
                    "webm" => "video/webm",
                    "wav" => "audio/wav",
                    "png" => "image/png",
                    "webp" => "image/webp",
                    _ => "image/jpeg",
                };
                let reply = reply().header("content-type", kind).header("accept-ranges", "bytes").header("cache-control", "no-store");
                let reply = match part {
                    Some(p) => reply.status(p.status).header("content-range", p.range).body(p.body),
                    None => reply.status(404).body(vec![]),
                };
                responder.respond(reply.unwrap());
            });
        })
        .setup(|app| {
            // The folder the Electron version used, so existing recordings and settings carry over.
            let store = Store::new(app.path().data_dir()?.join("Swoopcast"));
            app.handle().set_theme(theme(&store.settings()));
            app.manage(App {
                store,
                files: Files::default(),
                take: Mutex::default(),
                config: Mutex::default(),
                ids: AtomicU32::new(0),
            });
            let main = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title(format!("Swoopcast {}", app.package_info().version))
                .inner_size(1360.0, 880.0)
                .min_inner_size(420.0, 560.0)
                .center()
                .prevent_overflow()
                .browser_accelerator_keys(false)
                .visible(false)
                // Shown once it has something to show, so there's no white flash.
                .on_page_load(|w, e| {
                    if e.event() == PageLoadEvent::Finished {
                        let _ = w.show();
                    }
                })
                .build()?;
            allow_devices(&main)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            start_recording, stop_recording, cancel_recording, hud_session, hud_ready, hud_began, hud_finished,
            list_sources, write_chunk, save_thumbnail, list_projects, load_project, save_project, delete_project,
            import_background, begin_export, begin_share_export, finish_export, abort_export, reveal_export, share_export,
            settings, update_settings, copy_text, open_external
        ])
        .run(tauri::generate_context!())
        .expect("Swoopcast couldn’t start");
}
