//! The three things recorded natively: the picture, the computer's sound, and mouse and keyboard input.
use crate::store::Res;
use crate::win::{hwnd, monitor_rect, window_rect};
use serde::Serialize;
use std::cell::RefCell;
use std::ffi::c_void;
use std::fs::File;
use std::io::{BufWriter, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::mpsc::{channel, Sender};
use std::sync::Arc;
use std::thread::{sleep, spawn, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use windows::core::{factory, Interface, GUID, HSTRING};
use windows::Graphics::{Capture::*, DirectX::DirectXPixelFormat, DirectX::Direct3D11::IDirect3DDevice};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::{Direct3D::*, Direct3D11::*, Dxgi::IDXGIDevice, Gdi::HMONITOR};
use windows::Win32::Media::{Audio::*, MediaFoundation::*};
use windows::Win32::System::Com::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::Win32::System::WinRT::{Direct3D11::*, Graphics::Capture::IGraphicsCaptureItemInterop};
use windows::Win32::UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*};

type Failure = Box<dyn std::error::Error + Send + Sync>;

/// A recording thread and the switch that ends it. Dropping it ends it too, so a discarded take leaves nothing running.
pub struct Job<T> {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<Res<T>>>,
}

impl<T: Send + 'static> Job<T> {
    fn start(work: impl FnOnce(&AtomicBool) -> Result<T, Failure> + Send + 'static) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        Self { stop, thread: Some(spawn(move || work(&flag).map_err(|e| e.to_string()))) }
    }
}
impl<T> Job<T> {
    /// True if it ended by itself, which for a picture means the window was closed.
    pub fn ended(&self) -> bool {
        self.thread.as_ref().is_none_or(|t| t.is_finished())
    }
    pub fn finish(mut self) -> Res<T> {
        self.stop.store(true, SeqCst);
        self.thread.take().unwrap().join().map_err(|_| "Recording stopped unexpectedly.".to_string())?
    }
}
impl<T> Drop for Job<T> {
    fn drop(&mut self) {
        self.stop.store(true, SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// Windows' high-resolution clock in 100 ns ticks. Frames and sound are stamped with it.
fn ticks() -> i64 {
    let (mut now, mut per_second) = (0, 0);
    unsafe {
        let _ = QueryPerformanceCounter(&mut now);
        let _ = QueryPerformanceFrequency(&mut per_second);
    }
    (now as i128 * 10_000_000 / per_second.max(1) as i128) as i64
}
/// Milliseconds since 1970, the one clock the page shares with us.
pub fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs_f64() * 1000.0
}
fn epoch_of(t: i64) -> f64 {
    now_ms() - (ticks() - t) as f64 / 10_000.0
}

// ------------------------------------------------------------------ region

/// The captured area on screen, for turning mouse positions into positions in the video.
#[derive(Clone, Copy)]
pub struct Region {
    window: Option<isize>,
    first: RECT,
}

impl Region {
    pub fn locate(kind: &str, handle: isize) -> Option<Self> {
        let window = (kind == "window").then_some(handle);
        let first = if window.is_some() { window_rect(hwnd(handle)) } else { monitor_rect(handle) }?;
        Some(Self { window, first })
    }
    fn place(&self, p: POINT) -> (f64, f64) {
        let now = self.window.and_then(|h| window_rect(hwnd(h))).unwrap_or(self.first);
        place(self.first, now, p)
    }
}

/// The video keeps the window's first size and pins its top-left corner, so a
/// window that moves or is resized shifts the origin but not the scale.
fn place(first: RECT, now: RECT, p: POINT) -> (f64, f64) {
    (
        (p.x - now.left) as f64 / (first.right - first.left) as f64,
        (p.y - now.top) as f64 / (first.bottom - first.top) as f64,
    )
}

// ----------------------------------------------------------------- picture

pub struct Picture {
    pub start: f64,
    pub width: u32,
    pub height: u32,
    /// Older Windows 10 builds can't leave the cursor out.
    pub cursor_stuck: bool,
}

/// Starts filming a screen or window and returns once the first frame is in.
pub fn video(kind: &str, handle: isize, fps: u32, cursor: bool, path: PathBuf) -> Res<(Job<()>, Picture)> {
    let (tx, rx) = channel();
    let window = kind == "window";
    let job = Job::start(move |stop| unsafe { film(window, handle, fps, cursor, &path, stop, &tx) });
    match rx.recv_timeout(Duration::from_secs(10)) {
        Ok(picture) => Ok((job, picture)),
        Err(_) => {
            let why = job.finish().err().unwrap_or_default();
            Err(format!("That screen or window couldn’t be recorded. {why}"))
        }
    }
}

/// Windows only sends a frame when something changes. Writing whatever is newest at a steady rate
/// keeps still stretches, and the end of the video, at their real length.
unsafe fn film(window: bool, handle: isize, fps: u32, cursor: bool, path: &Path, stop: &AtomicBool, ready: &Sender<Picture>) -> Result<(), Failure> {
    CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
    MFStartup(MF_VERSION, MFSTARTUP_FULL)?;
    let (device, context) = gpu()?;
    let shared: IDirect3DDevice = CreateDirect3D11DeviceFromDXGIDevice(&device.cast::<IDXGIDevice>()?)?.cast()?;
    let items = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
    let item: GraphicsCaptureItem = if window { items.CreateForWindow(hwnd(handle))? } else { items.CreateForMonitor(HMONITOR(handle as *mut c_void))? };
    let size = item.Size()?;
    // Three buffers: one being drawn by Windows, one waiting, and the one held below.
    let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&shared, DirectXPixelFormat::B8G8R8A8UIntNormalized, 3, size)?;
    let session = pool.CreateCaptureSession(&item)?;
    let cursor_stuck = session.SetIsCursorCaptureEnabled(cursor).is_err() && !cursor;
    // Windows 10 can't turn its yellow border off. It isn't part of the video either way.
    let _ = session.SetIsBorderRequired(false);
    session.StartCapture()?;

    let asked = Instant::now();
    let mut latest = loop {
        match pool.TryGetNextFrame() {
            Ok(frame) => break frame,
            Err(_) if stop.load(SeqCst) => return Ok(()),
            Err(_) if asked.elapsed() > Duration::from_secs(8) => return Err("Windows didn’t send any picture.".into()),
            Err(_) => sleep(Duration::from_millis(4)),
        }
    };

    // H.264 needs even sizes, and windows can be any size.
    let (width, height) = (size.Width as u32 & !1, size.Height as u32 & !1);
    let (writer, samples) = writer(path, &device, width, height, fps, true).or_else(|_| writer(path, &device, width, height, fps, false))?;
    let started = Instant::now();
    let _ = ready.send(Picture { start: now_ms(), width, height, cursor_stuck });

    let mut n = 0u64;
    let mut filming = || -> Result<(), Failure> {
        while !stop.load(SeqCst) && !(window && !IsWindow(Some(hwnd(handle))).as_bool()) {
            while let Ok(newer) = pool.TryGetNextFrame() {
                latest.Close()?;
                latest = newer;
            }
            // None free means the encoder is behind. Skipping a frame lets it catch up.
            if let Ok(sample) = samples.AllocateSample() {
                copy(&device, &context, &latest, &sample, width, height)?;
                sample.SetSampleTime((n * 10_000_000 / fps as u64) as i64)?;
                sample.SetSampleDuration(10_000_000 / fps as i64)?;
                writer.WriteSample(0, &sample)?;
            }
            n = (n + 1).max((started.elapsed().as_secs_f64() * fps as f64) as u64);
            sleep((started + Duration::from_secs_f64(n as f64 / fps as f64)).saturating_duration_since(Instant::now()));
        }
        Ok(())
    };
    let filmed = filming();
    let _ = session.Close();
    let _ = pool.Close();
    // Finalizing matters even after a failure, since it's what makes the part already filmed playable.
    // ponytail: the index is written here, so a power cut loses the take. Write fragmented MP4 if that ever bites.
    writer.Finalize().map_err(|e| filmed.err().unwrap_or(e.into()))
}

/// The graphics card, or Windows' software renderer where there isn't one.
unsafe fn gpu() -> Result<(ID3D11Device, ID3D11DeviceContext), Failure> {
    let (mut device, mut context) = (None, None);
    let mut open = |kind, flags| D3D11CreateDevice(None, kind, HMODULE::default(), flags, None, D3D11_SDK_VERSION, Some(&mut device), None, Some(&mut context));
    open(D3D_DRIVER_TYPE_HARDWARE, D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT)
        .or_else(|_| open(D3D_DRIVER_TYPE_WARP, D3D11_CREATE_DEVICE_BGRA_SUPPORT))?;
    let device: ID3D11Device = device.ok_or("No graphics device")?;
    // The encoder uses it from threads of its own.
    let _ = device.cast::<ID3D11Multithread>()?.SetMultithreadProtected(true);
    Ok((device, context.ok_or("No graphics device")?))
}

unsafe fn media_type(format: &GUID, width: u32, height: u32, fps: u32) -> windows::core::Result<IMFMediaType> {
    let t = MFCreateMediaType()?;
    let pair = |a: u32, b: u32| (a as u64) << 32 | b as u64;
    t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
    t.SetGUID(&MF_MT_SUBTYPE, format)?;
    t.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
    t.SetUINT64(&MF_MT_FRAME_SIZE, pair(width, height))?;
    t.SetUINT64(&MF_MT_FRAME_RATE, pair(fps, 1))?;
    t.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pair(1, 1))?;
    Ok(t)
}
unsafe fn attributes() -> windows::core::Result<IMFAttributes> {
    let mut a = None;
    MFCreateAttributes(&mut a, 4)?;
    Ok(a.unwrap())
}

/// An H.264 file, and a pool of GPU frames to fill for it.
// ponytail: most H.264 encoders stop at 4096 pixels wide, so 5K screens fail here. Scale down first if someone has one.
unsafe fn writer(path: &Path, device: &ID3D11Device, width: u32, height: u32, fps: u32, hardware: bool) -> windows::core::Result<(IMFSinkWriter, IMFVideoSampleAllocatorEx)> {
    let (mut token, mut manager) = (0, None);
    MFCreateDXGIDeviceManager(&mut token, &mut manager)?;
    let manager = manager.unwrap();
    manager.ResetDevice(device, token)?;

    let options = attributes()?;
    if hardware {
        options.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1)?;
        options.SetUnknown(&MF_SINK_WRITER_D3D_MANAGER, &manager)?;
    }
    let writer = MFCreateSinkWriterFromURL(&HSTRING::from(path), None, &options)?;
    let out = media_type(&MFVideoFormat_H264, width, height, fps)?;
    let bitrate = (width as f64 * height as f64 * fps as f64 * 0.12).clamp(8e6, 80e6);
    out.SetUINT32(&MF_MT_AVG_BITRATE, bitrate as u32)?;
    out.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High.0 as u32)?;
    // Encoders leave this out of the file, and players then guess from the height. Match their guess or colours shift.
    let matrix = if height < 720 { MFVideoTransferMatrix_BT601 } else { MFVideoTransferMatrix_BT709 };
    out.SetUINT32(&MF_MT_YUV_MATRIX, matrix.0 as u32)?;
    out.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32)?;
    let stream = writer.AddStream(&out)?;

    let frames = media_type(&MFVideoFormat_ARGB32, width, height, fps)?;
    // Two keyframes a second, so scrubbing in the editor lands quickly.
    let tuning = attributes()?;
    tuning.SetUINT32(&CODECAPI_AVEncMPVGOPSize, fps / 2)?;
    tuning.SetUINT32(&CODECAPI_AVEncCommonRateControlMode, eAVEncCommonRateControlMode_UnconstrainedVBR.0 as u32)?;
    writer.SetInputMediaType(stream, &frames, &tuning).or_else(|_| writer.SetInputMediaType(stream, &frames, None))?;
    writer.BeginWriting()?;

    let mut raw = std::ptr::null_mut();
    MFCreateVideoSampleAllocatorEx(&IMFVideoSampleAllocatorEx::IID, &mut raw)?;
    let samples = IMFVideoSampleAllocatorEx::from_raw(raw);
    samples.SetDirectXManager(&manager)?;
    let usage = attributes()?;
    usage.SetUINT32(&MF_SA_D3D11_BINDFLAGS, (D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE).0 as u32)?;
    samples.InitializeSampleAllocatorEx(2, 10, &usage, &frames)?;
    Ok((writer, samples))
}

unsafe fn copy(device: &ID3D11Device, context: &ID3D11DeviceContext, from: &Direct3D11CaptureFrame, to: &IMFSample, width: u32, height: u32) -> Result<(), Failure> {
    let buffer = to.GetBufferByIndex(0)?;
    buffer.SetCurrentLength(buffer.cast::<IMF2DBuffer>()?.GetContiguousLength()?)?;
    let mut raw = std::ptr::null_mut();
    buffer.cast::<IMFDXGIBuffer>()?.GetResource(&ID3D11Texture2D::IID, &mut raw)?;
    let target = ID3D11Texture2D::from_raw(raw);
    let source: ID3D11Texture2D = from.Surface()?.cast::<IDirect3DDxgiInterfaceAccess>()?.GetInterface()?;

    let now = from.ContentSize()?;
    let (right, bottom) = (width.min(now.Width as u32), height.min(now.Height as u32));
    if (right, bottom) != (width, height) {
        // The window has shrunk. Frames are reused, so without this an old picture would show around it.
        let mut view = None;
        device.CreateRenderTargetView(&target, None, Some(&mut view))?;
        context.ClearRenderTargetView(view.as_ref().unwrap(), &[0.0, 0.0, 0.0, 1.0]);
    }
    let area = D3D11_BOX { left: 0, top: 0, front: 0, right, bottom, back: 1 };
    context.CopySubresourceRegion(&target, 0, 0, 0, 0, &source, 0, Some(&area));
    Ok(())
}

// ------------------------------------------------------------------- sound

const RATE: u32 = 48_000;

/// Records what the computer is playing, as a WAV file. Gives the wall-clock time of the first sample.
pub fn sound(path: PathBuf) -> Job<f64> {
    Job::start(move |stop| unsafe { loopback(&path, stop) })
}

unsafe fn loopback(path: &Path, stop: &AtomicBool) -> Result<f64, Failure> {
    CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
    let mut wav = Wav::create(path)?;
    let start = ticks();
    let mut heard = false;
    while !stop.load(SeqCst) {
        match listen(&mut wav, start, stop, &mut heard) {
            Err(e) if !heard => return Err(e),
            // Plugging in headphones moves the sound to another device. Pick it up again there.
            Err(_) => sleep(Duration::from_millis(300)),
            Ok(()) => {}
        }
    }
    wav.pad_to(ticks() - start)?;
    wav.finish()?;
    Ok(epoch_of(start))
}

/// Records the current output device until told to stop, or until Windows switches to another one.
unsafe fn listen(wav: &mut Wav, start: i64, stop: &AtomicBool, heard: &mut bool) -> Result<(), Failure> {
    let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
    let current = || -> Result<(IMMDevice, String), Failure> {
        let device = devices.GetDefaultAudioEndpoint(eRender, eConsole)?;
        let id = device.GetId()?;
        let name = id.to_string();
        CoTaskMemFree(Some(id.0 as *const c_void));
        Ok((device, name?))
    };
    let (device, id) = current()?;
    let client: IAudioClient = device.Activate(CLSCTX_ALL, None)?;
    let format = WAVEFORMATEX {
        wFormatTag: WAVE_FORMAT_PCM as u16,
        nChannels: 2,
        nSamplesPerSec: RATE,
        nAvgBytesPerSec: RATE * 4,
        nBlockAlign: 4,
        wBitsPerSample: 16,
        cbSize: 0,
    };
    let flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
    client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 2_000_000, 0, &format, None)?;
    let capture: IAudioCaptureClient = client.GetService()?;
    client.Start()?;
    *heard = true;

    let mut checked = Instant::now();
    while !stop.load(SeqCst) {
        sleep(Duration::from_millis(10));
        while capture.GetNextPacketSize()? > 0 {
            let (mut data, mut frames, mut state, mut stamp) = (std::ptr::null_mut(), 0, 0, 0);
            capture.GetBuffer(&mut data, &mut frames, &mut state, None, Some(&mut stamp))?;
            // Nothing arrives while nothing plays, so fill those gaps or the sound slides out of sync.
            wav.pad_to(stamp as i64 - start)?;
            if state & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 {
                wav.silence(frames as u64)?;
            } else {
                wav.write(std::slice::from_raw_parts(data, frames as usize * 4))?;
            }
            capture.ReleaseBuffer(frames)?;
        }
        if checked.elapsed() > Duration::from_secs(1) {
            checked = Instant::now();
            if current()?.1 != id {
                break;
            }
        }
    }
    Ok(client.Stop()?)
}

// ponytail: WAV stops at 4 GB, about six hours. Split the file or encode it if anyone records longer.
struct Wav {
    file: BufWriter<File>,
    frames: u64,
}

impl Wav {
    fn create(path: &Path) -> std::io::Result<Self> {
        let mut file = BufWriter::new(File::create(path)?);
        file.write_all(&[0; 44])?;
        Ok(Self { file, frames: 0 })
    }
    fn write(&mut self, pcm: &[u8]) -> std::io::Result<()> {
        self.frames += pcm.len() as u64 / 4;
        self.file.write_all(pcm)
    }
    fn silence(&mut self, frames: u64) -> std::io::Result<()> {
        self.write(&vec![0; frames as usize * 4])
    }
    /// Ignores gaps under 20 ms, which are timer jitter and not silence.
    fn pad_to(&mut self, elapsed: i64) -> std::io::Result<()> {
        let due = elapsed.max(0) as u64 * RATE as u64 / 10_000_000;
        if due > self.frames + RATE as u64 / 50 { self.silence(due - self.frames) } else { Ok(()) }
    }
    fn finish(mut self) -> std::io::Result<()> {
        let size = (self.frames * 4).min(u32::MAX as u64 - 36) as u32;
        let mut h = Vec::with_capacity(44);
        h.extend(b"RIFF");
        h.extend((size + 36).to_le_bytes());
        h.extend(b"WAVEfmt ");
        h.extend(16u32.to_le_bytes());
        h.extend([1, 0, 2, 0]);
        h.extend(RATE.to_le_bytes());
        h.extend((RATE * 4).to_le_bytes());
        h.extend([4, 0, 16, 0]);
        h.extend(b"data");
        h.extend(size.to_le_bytes());
        self.file.seek(SeekFrom::Start(0))?;
        self.file.write_all(&h)?;
        self.file.flush()
    }
}

// ------------------------------------------------------------------- input

#[derive(Serialize, Clone, Copy)]
struct Mods {
    ctrl: bool,
    alt: bool,
    shift: bool,
    meta: bool,
}
#[derive(Serialize)]
struct Move {
    t: f64,
    x: f64,
    y: f64,
}
#[derive(Serialize)]
struct Button {
    t: f64,
    x: f64,
    y: f64,
    button: &'static str,
    down: bool,
}
#[derive(Serialize)]
struct Wheel {
    t: f64,
    x: f64,
    y: f64,
    dy: i32,
}
#[derive(Serialize)]
struct Key {
    t: f64,
    key: String,
    mods: Mods,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<char>,
}
#[derive(Serialize, Default)]
pub struct Log {
    moves: Vec<Move>,
    buttons: Vec<Button>,
    wheel: Vec<Wheel>,
    keys: Vec<Key>,
    /// When typing happened, without what was typed.
    typing: Vec<f64>,
}

impl Log {
    /// Wall-clock times become seconds into the video, and anything outside it goes.
    pub fn align(mut self, start: f64, duration: f64, via_shortcut: bool) -> Self {
        let fix = |t: &mut f64, end: f64| {
            *t = (*t - start) / 1000.0;
            *t >= 0.0 && *t <= end
        };
        // The stop shortcut is pressed on camera; leave it out of the key overlay.
        let keys_end = if via_shortcut { duration - 1.0 } else { duration };
        self.moves.retain_mut(|e| fix(&mut e.t, duration));
        self.buttons.retain_mut(|e| fix(&mut e.t, duration));
        self.wheel.retain_mut(|e| fix(&mut e.t, duration));
        self.keys.retain_mut(|e| fix(&mut e.t, keys_end));
        self.typing.retain_mut(|t| fix(t, keys_end));
        self
    }
}

struct Listener {
    log: Log,
    region: Region,
    /// Our own recording bar. Clicking Stop shouldn't become the last zoom of the video.
    bar: isize,
    held_on_bar: bool,
    typed_text: bool,
}

// Windows calls a hook on the thread that installed it, so a thread-local is all the sharing needed.
thread_local!(static LISTENER: RefCell<Option<Listener>> = const { RefCell::new(None) });

/// Listens for the stop shortcut, and to all mouse and keyboard input unless `listen` is false.
pub fn input(region: Region, bar: isize, listen: bool, typed_text: bool, shortcut: String, on_stop: impl Fn() + Send + 'static) -> Job<Log> {
    Job::start(move |stop| unsafe {
        LISTENER.set(Some(Listener { log: Log::default(), region, bar, held_on_bar: false, typed_text }));
        // Another app may own the shortcut. The bar and the tray still work, so carry on.
        let _ = hotkey(&shortcut, 1);
        let mut hooks = Vec::new();
        if listen {
            let app = Some(GetModuleHandleW(None)?.into());
            hooks.push(SetWindowsHookExW(WH_MOUSE_LL, Some(on_mouse), app, 0)?);
            hooks.push(SetWindowsHookExW(WH_KEYBOARD_LL, Some(on_key), app, 0)?);
        }
        // Wakes the loop below often enough to notice it's time to stop.
        SetTimer(None, 0, 100, None);
        let mut m = MSG::default();
        while !stop.load(SeqCst) && GetMessageW(&mut m, None, 0, 0).0 > 0 {
            if m.message == WM_HOTKEY {
                on_stop();
            }
        }
        for hook in hooks {
            let _ = UnhookWindowsHookEx(hook);
        }
        let _ = UnregisterHotKey(None, 1);
        Ok(LISTENER.take().map(|l| l.log).unwrap_or_default())
    })
}

/// Registers a shortcut like `Control+Alt+S` on this thread. Also how Settings finds out if one is free.
pub fn hotkey(shortcut: &str, id: i32) -> Res {
    let (mut mods, mut code) = (MOD_NOREPEAT, None);
    for part in shortcut.split('+') {
        match part {
            "Control" => mods |= MOD_CONTROL,
            "Alt" => mods |= MOD_ALT,
            "Shift" => mods |= MOD_SHIFT,
            "Super" => mods |= MOD_WIN,
            key => code = (1..=0x87).find(|vk| name(*vk).is_some_and(|(n, _)| n == key)),
        }
    }
    let code = code.ok_or("That shortcut isn’t one Windows understands.")?;
    unsafe { RegisterHotKey(None, id, mods, code) }.map_err(|_| "That shortcut is already used by another app.".into())
}
pub fn hotkey_free(shortcut: &str) -> Res {
    hotkey(shortcut, 2)?;
    unsafe { UnregisterHotKey(None, 2) }.map_err(|e| e.to_string())
}

unsafe extern "system" fn on_mouse(code: i32, kind: WPARAM, data: LPARAM) -> LRESULT {
    if code >= 0 {
        let e = &*(data.0 as *const MSLLHOOKSTRUCT);
        LISTENER.with_borrow_mut(|l| l.as_mut().map(|l| l.mouse(kind.0 as u32, e)));
    }
    CallNextHookEx(None, code, kind, data)
}
unsafe extern "system" fn on_key(code: i32, kind: WPARAM, data: LPARAM) -> LRESULT {
    if code >= 0 && matches!(kind.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN) {
        let vk = (*(data.0 as *const KBDLLHOOKSTRUCT)).vkCode;
        let held = |k: VIRTUAL_KEY| GetAsyncKeyState(k.0 as i32) < 0;
        let mods = Mods { ctrl: held(VK_CONTROL), alt: held(VK_MENU), shift: held(VK_SHIFT), meta: held(VK_LWIN) || held(VK_RWIN) };
        LISTENER.with_borrow_mut(|l| l.as_mut().map(|l| l.key(vk, mods)));
    }
    CallNextHookEx(None, code, kind, data)
}

impl Listener {
    fn mouse(&mut self, kind: u32, e: &MSLLHOOKSTRUCT) {
        let t = now_ms();
        let (x, y) = self.region.place(e.pt);
        let (button, down) = match kind {
            WM_MOUSEMOVE => {
                // 125 a second is plenty once the path is smoothed, and keeps long logs small.
                if self.log.moves.last().is_none_or(|m| t - m.t >= 8.0) {
                    self.log.moves.push(Move { t, x, y });
                }
                return;
            }
            WM_MOUSEWHEEL => return self.log.wheel.push(Wheel { t, x, y, dy: -((e.mouseData >> 16) as i16 as i32) / 120 }),
            WM_LBUTTONDOWN => ("left", true),
            WM_LBUTTONUP => ("left", false),
            WM_RBUTTONDOWN => ("right", true),
            WM_RBUTTONUP => ("right", false),
            WM_MBUTTONDOWN => ("middle", true),
            WM_MBUTTONUP => ("middle", false),
            _ => return,
        };
        if down {
            let bar = window_rect(hwnd(self.bar));
            self.held_on_bar = bar.is_some_and(|r| e.pt.x >= r.left && e.pt.x < r.right && e.pt.y >= r.top && e.pt.y < r.bottom);
        }
        if !self.held_on_bar {
            self.log.buttons.push(Button { t, x, y, button, down });
            // A click can land between throttled moves; pin the path to where it really happened.
            self.log.moves.push(Move { t, x, y });
        }
    }

    fn key(&mut self, vk: u32, mods: Mods) {
        let Some((key, chars)) = name(vk) else { return };
        let t = now_ms();
        // AltGr reaches us as Ctrl+Alt, and that's typing rather than a shortcut.
        let Some((plain, shifted)) = chars.filter(|_| !mods.meta && mods.ctrl == mods.alt) else {
            return self.log.keys.push(Key { t, key, mods, text: None });
        };
        // Passwords get typed in other apps too, so the text is dropped here, before
        // it's ever kept, unless the person asked for it.
        self.log.typing.push(t);
        if self.typed_text {
            self.log.keys.push(Key { t, key, mods, text: Some(if mods.shift { shifted } else { plain }) });
        }
    }
}

/// A key's name, and what it types without and with Shift on a US layout.
/// Modifiers are left out on purpose: they only matter next to another key.
fn name(vk: u32) -> Option<(String, Option<(char, char)>)> {
    let c = char::from_u32(vk)?;
    let typed = |a: char, b: char| Some((a.to_string(), Some((a, b))));
    let plain = |n: &str| Some((n.to_string(), None));
    match vk {
        0x41..=0x5a => Some((c.to_string(), Some((c.to_ascii_lowercase(), c)))),
        0x30..=0x39 => typed(c, ")!@#$%^&*(".as_bytes()[vk as usize - 0x30] as char),
        0x60..=0x69 => typed((vk as u8 - 0x30) as char, (vk as u8 - 0x30) as char),
        0x70..=0x87 => Some((format!("F{}", vk - 0x6f), None)),
        0x20 => Some(("Space".into(), Some((' ', ' ')))),
        0x0d => plain("Enter"),
        0x09 => plain("Tab"),
        0x1b => plain("Escape"),
        0x08 => plain("Backspace"),
        0x2e => plain("Delete"),
        0x2d => plain("Insert"),
        0x24 => plain("Home"),
        0x23 => plain("End"),
        0x21 => plain("PageUp"),
        0x22 => plain("PageDown"),
        0x26 => plain("ArrowUp"),
        0x28 => plain("ArrowDown"),
        0x25 => plain("ArrowLeft"),
        0x27 => plain("ArrowRight"),
        0xba => typed(';', ':'),
        0xbb => typed('=', '+'),
        0xbc => typed(',', '<'),
        0xbd => typed('-', '_'),
        0xbe => typed('.', '>'),
        0xbf => typed('/', '?'),
        0xc0 => typed('`', '~'),
        0xdb => typed('[', '{'),
        0xdc => typed('\\', '|'),
        0xdd => typed(']', '}'),
        0xde => typed('\'', '"'),
        0x6b => typed('+', '+'),
        0x6d => typed('-', '-'),
        0x6a => typed('*', '*'),
        0x6f => typed('/', '/'),
        0x6e => typed('.', '.'),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listener(typed_text: bool) -> Listener {
        let first = RECT { left: 100, top: 50, right: 1100, bottom: 550 };
        Listener { log: Log::default(), region: Region { window: None, first }, bar: 0, held_on_bar: false, typed_text }
    }
    const NONE: Mods = Mods { ctrl: false, alt: false, shift: false, meta: false };

    #[test]
    fn typing_is_only_kept_when_asked_for() {
        for (asked, expected) in [(false, r#"["K"]"#), (true, r#"["p","W","K"]"#)] {
            let mut l = listener(asked);
            l.key(0x50, NONE);
            l.key(0x57, Mods { shift: true, ..NONE });
            l.key(0x4b, Mods { ctrl: true, ..NONE });
            let kept: Vec<String> = l.log.keys.iter().map(|k| k.text.map_or(k.key.clone(), |c| c.to_string())).collect();
            assert_eq!(serde_json::to_string(&kept).unwrap(), expected);
            assert_eq!(l.log.typing.len(), 2);
            assert_eq!(serde_json::to_string(&l.log).unwrap().contains("\"W\""), asked);
        }
    }

    #[test]
    fn clicks_land_in_the_right_place_and_time() {
        let first = RECT { left: 100, top: 50, right: 1100, bottom: 550 };
        let moved = RECT { left: 300, top: 150, right: 1500, bottom: 900 };
        assert_eq!(place(first, first, POINT { x: 600, y: 300 }), (0.5, 0.5));
        assert_eq!(place(first, moved, POINT { x: 800, y: 400 }), (0.5, 0.5));

        let mut log = Log::default();
        for t in [900.0, 2000.0, 3900.0, 9000.0] {
            log.typing.push(t);
            log.moves.push(Move { t, x: 0.0, y: 0.0 });
        }
        let log = log.align(1000.0, 3.0, true);
        assert_eq!((log.typing, log.moves.len()), (vec![1.0], 2));
    }

    #[test]
    fn silence_keeps_sound_in_sync() {
        let path = std::env::temp_dir().join("swoopcast-test.wav");
        let mut wav = Wav::create(&path).unwrap();
        wav.write(&[1; 4800]).unwrap();
        wav.pad_to(10_000_000).unwrap();
        wav.pad_to(10_100_000).unwrap();
        wav.finish().unwrap();
        let data = std::fs::read(path).unwrap();
        assert_eq!(data.len(), 44 + RATE as usize * 4);
        assert_eq!(u32::from_le_bytes(data[40..44].try_into().unwrap()) as usize, data.len() - 44);
    }
}
