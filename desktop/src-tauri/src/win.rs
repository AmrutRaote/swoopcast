//! What the source picker needs from Windows: screens, windows, pictures of them, and a few shell calls.
use crate::store::{err, Res};
use base64::{prelude::BASE64_STANDARD, Engine};
use serde::Serialize;
use std::ffi::c_void;
use std::time::{Duration, Instant};
use windows::core::{w, BOOL, HSTRING, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::{Dwm::*, Gdi::*};
use windows::Win32::Security::Cryptography::*;
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::*};

const THUMB: (i32, i32) = (320, 200);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    id: String,
    kind: &'static str,
    name: String,
    thumbnail: Option<String>,
    icon: Option<String>,
    minimised: bool,
}

pub fn handle(id: &str) -> isize {
    id.split(':').nth(1).and_then(|h| h.parse().ok()).unwrap_or(0)
}
pub fn hwnd(h: isize) -> HWND {
    HWND(h as *mut c_void)
}

/// Where a window really is, without the invisible border Windows adds for resizing. None when minimised or gone.
pub fn window_rect(h: HWND) -> Option<RECT> {
    unsafe {
        if !IsWindow(Some(h)).as_bool() || IsIconic(h).as_bool() {
            return None;
        }
        let mut r = RECT::default();
        let size = size_of::<RECT>() as u32;
        if DwmGetWindowAttribute(h, DWMWA_EXTENDED_FRAME_BOUNDS, &mut r as *mut _ as *mut c_void, size).is_err() {
            GetWindowRect(h, &mut r).ok()?;
        }
        (r.right > r.left && r.bottom > r.top).then_some(r)
    }
}

pub fn monitor_rect(h: isize) -> Option<RECT> {
    let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    unsafe { GetMonitorInfoW(HMONITOR(h as *mut c_void), &mut info) }.as_bool().then_some(info.rcMonitor)
}

/// The screen being recorded, or the one the recorded window is mostly on.
pub fn screen_rect(kind: &str, h: isize) -> Option<RECT> {
    monitor_rect(if kind == "window" { unsafe { MonitorFromWindow(hwnd(h), MONITOR_DEFAULTTONEAREST) }.0 as isize } else { h })
}

/// Opens a minimised window and waits for it to stop moving. The video keeps
/// the first size it sees, so measuring mid-animation would spoil the take.
pub fn bring_up(h: HWND) {
    unsafe {
        if !IsIconic(h).as_bool() {
            return;
        }
        let _ = ShowWindowAsync(h, SW_RESTORE);
        let _ = SetForegroundWindow(h);
    }
    let (started, mut last) = (Instant::now(), None);
    while started.elapsed() < Duration::from_secs(4) {
        std::thread::sleep(Duration::from_millis(120));
        let now = window_rect(h);
        if now.is_some() && now == last {
            return;
        }
        last = now;
    }
}

unsafe extern "system" fn collect_window(h: HWND, list: LPARAM) -> BOOL {
    (*(list.0 as *mut Vec<HWND>)).push(h);
    true.into()
}
unsafe extern "system" fn collect_monitor(m: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> BOOL {
    (*(list.0 as *mut Vec<HMONITOR>)).push(m);
    true.into()
}

/// The windows Alt+Tab would offer. The full list is mostly helpers nobody has ever seen.
fn is_app_window(h: HWND) -> bool {
    unsafe {
        let style = WINDOW_EX_STYLE(GetWindowLongW(h, GWL_EXSTYLE) as u32);
        let owned = GetWindow(h, GW_OWNER).is_ok_and(|o| !o.is_invalid());
        let (mut cloaked, mut pid) = (0u32, 0u32);
        // Suspended Store apps keep a window that claims to be visible but is never drawn.
        let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut c_void, 4);
        GetWindowThreadProcessId(h, Some(&mut pid));
        IsWindowVisible(h).as_bool()
            && !style.contains(WS_EX_TOOLWINDOW)
            && (!owned || style.contains(WS_EX_APPWINDOW))
            && cloaked == 0
            && pid != GetCurrentProcessId()
    }
}

pub fn sources() -> Vec<Source> {
    let (mut windows, mut monitors) = (Vec::<HWND>::new(), Vec::<HMONITOR>::new());
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(collect_monitor), LPARAM(&mut monitors as *mut _ as isize));
        let _ = EnumWindows(Some(collect_window), LPARAM(&mut windows as *mut _ as isize));
    }
    let mut all: Vec<Source> = monitors
        .iter()
        .enumerate()
        .map(|(i, m)| Source {
            id: format!("screen:{}", m.0 as isize),
            kind: "screen",
            name: if monitors.len() == 1 { "Entire screen".into() } else { format!("Screen {}", i + 1) },
            thumbnail: monitor_rect(m.0 as isize).and_then(screen_picture),
            icon: None,
            minimised: false,
        })
        .collect();
    let mut apps: Vec<Source> = windows
        .into_iter()
        .filter(|h| is_app_window(*h))
        .filter_map(|h| {
            let mut text = [0u16; 512];
            let length = unsafe { GetWindowTextW(h, &mut text) } as usize;
            let name = String::from_utf16_lossy(&text[..length]);
            let minimised = unsafe { IsIconic(h) }.as_bool();
            (!name.trim().is_empty()).then(|| Source {
                id: format!("window:{}", h.0 as isize),
                kind: "window",
                thumbnail: if minimised { None } else { window_picture(h) },
                icon: icon(h),
                name,
                minimised,
            })
        })
        .collect();
    apps.sort_by_key(|s| s.minimised);
    all.append(&mut apps);
    all
}

/// Draws into an off-screen bitmap and returns it as a data URL.
fn draw(width: i32, height: i32, paint: impl FnOnce(HDC) -> bool) -> Option<String> {
    unsafe {
        let header = BITMAPV4HEADER {
            bV4Size: size_of::<BITMAPV4HEADER>() as u32,
            bV4Width: width,
            bV4Height: height,
            bV4Planes: 1,
            bV4BitCount: 32,
            bV4V4Compression: BI_BITFIELDS,
            bV4SizeImage: (width * height * 4) as u32,
            bV4RedMask: 0x00ff_0000,
            bV4GreenMask: 0x0000_ff00,
            bV4BlueMask: 0x0000_00ff,
            bV4AlphaMask: 0xff00_0000,
            ..Default::default()
        };
        let mut bits = std::ptr::null_mut();
        let bitmap = CreateDIBSection(None, &header as *const _ as *const BITMAPINFO, DIB_RGB_COLORS, &mut bits, None, 0).ok()?;
        let dc = CreateCompatibleDC(None);
        let old = SelectObject(dc, bitmap.into());
        let painted = paint(dc);
        let _ = GdiFlush();
        let url = painted.then(|| {
            let pixels = std::slice::from_raw_parts_mut(bits as *mut u8, (width * height * 4) as usize);
            // GDI leaves alpha at zero. Only icons ever set it, so all-zero means "opaque".
            if pixels.iter().skip(3).step_by(4).all(|a| *a == 0) {
                pixels.iter_mut().skip(3).step_by(4).for_each(|a| *a = 255);
            }
            let offset = 14 + header.bV4Size;
            let mut file = Vec::with_capacity(offset as usize + pixels.len());
            file.extend(b"BM");
            file.extend((offset + pixels.len() as u32).to_le_bytes());
            file.extend([0; 4]);
            file.extend(offset.to_le_bytes());
            file.extend(std::slice::from_raw_parts(&header as *const _ as *const u8, header.bV4Size as usize));
            file.extend(&*pixels);
            format!("data:image/bmp;base64,{}", BASE64_STANDARD.encode(file))
        });
        SelectObject(dc, old);
        let _ = DeleteDC(dc);
        let _ = DeleteObject(bitmap.into());
        url
    }
}

fn fit(w: i32, h: i32) -> (i32, i32) {
    let k = (THUMB.0 as f64 / w as f64).min(THUMB.1 as f64 / h as f64).min(1.0);
    (((w as f64 * k) as i32).max(1), ((h as f64 * k) as i32).max(1))
}

unsafe fn shrink(to: HDC, size: (i32, i32), from: HDC, r: (i32, i32, i32, i32)) -> bool {
    SetStretchBltMode(to, HALFTONE);
    StretchBlt(to, 0, 0, size.0, size.1, Some(from), r.0, r.1, r.2, r.3, SRCCOPY).as_bool()
}

fn screen_picture(r: RECT) -> Option<String> {
    let (w, h) = (r.right - r.left, r.bottom - r.top);
    let size = fit(w, h);
    draw(size.0, size.1, |dc| unsafe {
        let screen = GetDC(None);
        let ok = shrink(dc, size, screen, (r.left, r.top, w, h));
        ReleaseDC(None, screen);
        ok
    })
}

fn window_picture(window: HWND) -> Option<String> {
    let mut r = RECT::default();
    unsafe {
        // PrintWindow waits for the other app to answer, and a frozen one never will.
        if IsHungAppWindow(window).as_bool() || GetWindowRect(window, &mut r).is_err() {
            return None;
        }
    }
    let (w, h) = (r.right - r.left, r.bottom - r.top);
    if w <= 0 || h <= 0 {
        return None;
    }
    let size = fit(w, h);
    draw(size.0, size.1, |dc| unsafe {
        let screen = GetDC(None);
        let full = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, w, h);
        let old = SelectObject(full, bitmap.into());
        // 2 = PW_RENDERFULLCONTENT, without which browsers and other GPU-drawn windows come out black.
        let ok = PrintWindow(window, full, PRINT_WINDOW_FLAGS(2)).as_bool() && shrink(dc, size, full, (0, 0, w, h));
        SelectObject(full, old);
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(full);
        ReleaseDC(None, screen);
        ok
    })
}

fn icon(h: HWND) -> Option<String> {
    unsafe {
        let mut found = 0usize;
        SendMessageTimeoutW(h, WM_GETICON, WPARAM(ICON_BIG as usize), LPARAM(0), SMTO_ABORTIFHUNG, 50, Some(&mut found));
        if found == 0 {
            found = GetClassLongPtrW(h, GCLP_HICON);
        }
        (found != 0).then(|| draw(32, 32, |dc| DrawIconEx(dc, 0, 0, HICON(found as *mut c_void), 32, 32, 0, None, DI_NORMAL).is_ok()))?
    }
}

pub fn open_url(url: &str) {
    if url.starts_with("https://") || url.starts_with("http://") {
        unsafe { ShellExecuteW(None, w!("open"), &HSTRING::from(url), None, None, SW_SHOWNORMAL) };
    }
}

pub fn alert(text: &str) {
    unsafe { MessageBoxW(None, &HSTRING::from(text), w!("Swoopcast"), MB_ICONERROR) };
}

/// Encrypts with the Windows account, so the share token is useless if the settings file is copied elsewhere.
pub fn protect(data: &[u8], encrypt: bool) -> Res<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let mut out = CRYPT_INTEGER_BLOB::default();
    unsafe {
        if encrypt {
            CryptProtectData(&input, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        } else {
            CryptUnprotectData(&input, None::<*mut PWSTR>, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        }
        .map_err(err)?;
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(out.pbData as *mut c_void)));
        Ok(bytes)
    }
}
