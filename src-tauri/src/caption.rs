#![cfg(target_os = "windows")]

use std::sync::atomic::{AtomicIsize, Ordering};
use tauri::WebviewWindow;

type Hwnd = isize;
type Hdc = isize;
type Hbrush = isize;
type WndProc = unsafe extern "system" fn(Hwnd, u32, usize, isize) -> isize;

const GWLP_WNDPROC: i32 = -4;
const GWL_STYLE: i32 = -16;
const GCL_STYLE: i32 = -26;
const CS_VREDRAW: usize = 0x0001;
const CS_HREDRAW: usize = 0x0002;
const WS_CLIPCHILDREN: isize = 0x0200_0000;

const SWP_NOSIZE: u32 = 0x0001;
const SWP_NOMOVE: u32 = 0x0002;
const SWP_NOZORDER: u32 = 0x0004;
const SWP_NOACTIVATE: u32 = 0x0010;
const SWP_FRAMECHANGED: u32 = 0x0020;

const WM_SIZE: u32 = 0x0005;
const WM_ERASEBKGND: u32 = 0x0014;

const SIZE_MINIMIZED: usize = 1;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Point {
    x: i32,
    y: i32,
}

#[link(name = "user32")]
extern "system" {
    fn DefWindowProcW(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> isize;
    fn CallWindowProcW(
        lp_prev_wnd_func: WndProc,
        hwnd: Hwnd,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> isize;
    fn GetWindowLongPtrW(hwnd: Hwnd, n_index: i32) -> isize;
    fn SetWindowLongPtrW(hwnd: Hwnd, n_index: i32, dw_new_long: isize) -> isize;
    fn GetClassLongPtrW(hwnd: Hwnd, n_index: i32) -> usize;
    fn SetClassLongPtrW(hwnd: Hwnd, n_index: i32, dw_new_long: usize) -> usize;
    fn GetClientRect(hwnd: Hwnd, lp_rect: *mut Rect) -> i32;
    fn GetWindowRect(hwnd: Hwnd, lp_rect: *mut Rect) -> i32;
    fn ClientToScreen(hwnd: Hwnd, lp_point: *mut Point) -> i32;
    fn FindWindowExW(
        hwnd_parent: Hwnd,
        hwnd_child_after: Hwnd,
        lpsz_class: *const u16,
        lpsz_window: *const u16,
    ) -> Hwnd;
    fn SetWindowPos(
        hwnd: Hwnd,
        hwnd_insert_after: Hwnd,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        u_flags: u32,
    ) -> i32;
    fn FillRect(hdc: Hdc, lprc: *const Rect, hbr: Hbrush) -> i32;
    fn GetDpiForWindow(hwnd: Hwnd) -> u32;
}

#[link(name = "gdi32")]
extern "system" {
    fn CreateSolidBrush(color: u32) -> Hbrush;
    fn DeleteObject(ho: isize) -> i32;
}

static PREV_MAIN_PROC: AtomicIsize = AtomicIsize::new(0);

fn colorref(r: u32, g: u32, b: u32) -> u32 {
    r | (g << 8) | (b << 16)
}

fn dpi_scale(hwnd: Hwnd) -> f32 {
    let dpi = unsafe { GetDpiForWindow(hwnd) };
    if dpi == 0 {
        1.0
    } else {
        dpi as f32 / 96.0
    }
}

fn resize_main_webview_sync(main_hwnd: Hwnd) {
    let mut rc = Rect::default();
    if unsafe { GetClientRect(main_hwnd, &mut rc) } == 0 {
        return;
    }
    let client_w = rc.right - rc.left;
    let client_h = rc.bottom - rc.top;
    if client_w <= 0 || client_h <= 0 {
        return;
    }
    let cls: Vec<u16> = "WRY_WEBVIEW\0".encode_utf16().collect();
    let mut tl = Point::default();
    unsafe {
        if ClientToScreen(main_hwnd, &mut tl) == 0 {
            return;
        }
        let mut child = FindWindowExW(main_hwnd, 0, cls.as_ptr(), std::ptr::null());
        while child != 0 {
            let mut wrc = Rect::default();
            if GetWindowRect(child, &mut wrc) != 0
                && (wrc.left - tl.x).abs() <= 2
                && (wrc.top - tl.y).abs() <= 2
            {
                SetWindowPos(
                    child,
                    0,
                    0,
                    0,
                    client_w,
                    client_h,
                    SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOMOVE,
                );
                break;
            }
            child = FindWindowExW(main_hwnd, child, cls.as_ptr(), std::ptr::null());
        }
    }
}

unsafe extern "system" fn main_subclass_proc(
    hwnd: Hwnd,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    if msg == WM_ERASEBKGND {
        let hdc = wparam as Hdc;
        if hdc != 0 {
            let mut rc = Rect::default();
            if GetClientRect(hwnd, &mut rc) != 0 {
                let scale = dpi_scale(hwnd);
                let title_h = (37.0 * scale).round() as i32;
                let border_h = (1.0 * scale).round().max(1.0) as i32;
                let top_rc = Rect {
                    left: 0,
                    top: 0,
                    right: rc.right,
                    bottom: title_h.min(rc.bottom),
                };
                let bdr_rc = Rect {
                    left: 0,
                    top: top_rc.bottom,
                    right: rc.right,
                    bottom: (top_rc.bottom + border_h).min(rc.bottom),
                };
                let body_rc = Rect {
                    left: 0,
                    top: bdr_rc.bottom,
                    right: rc.right,
                    bottom: rc.bottom,
                };
                let br_title = CreateSolidBrush(colorref(0x14, 0x14, 0x14));
                let br_bdr = CreateSolidBrush(colorref(0x24, 0x24, 0x24));
                let br_body = CreateSolidBrush(colorref(0x12, 0x12, 0x12));
                FillRect(hdc, &top_rc, br_title);
                FillRect(hdc, &bdr_rc, br_bdr);
                FillRect(hdc, &body_rc, br_body);
                DeleteObject(br_title);
                DeleteObject(br_bdr);
                DeleteObject(br_body);
                return 1;
            }
        }
    }

    if msg == WM_SIZE && wparam != SIZE_MINIMIZED {
        // Resize root WRY_WEBVIEW synchronously before wry calls SetBounds + SWP_ASYNCWINDOWPOS
        // so the child container never clips the updated WebView2 bounds.
        resize_main_webview_sync(hwnd);
    }

    let prev = PREV_MAIN_PROC.load(Ordering::Acquire);
    if prev != 0 {
        let prev_fn: WndProc = std::mem::transmute(prev);
        CallWindowProcW(prev_fn, hwnd, msg, wparam, lparam)
    } else {
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }
}

pub fn init_native_caption(win: &WebviewWindow) {
    let Ok(raw_hwnd) = win.hwnd() else {
        return;
    };
    let main_hwnd = raw_hwnd.0 as Hwnd;
    if main_hwnd == 0 {
        return;
    }

    unsafe {
        // Match Chrome (Chrome_WidgetWin_1): disable CS_HREDRAW/CS_VREDRAW so resizing
        // never invalidates the entire existing client surface, and keep WS_CLIPCHILDREN.
        let main_cls_style = GetClassLongPtrW(main_hwnd, GCL_STYLE);
        let cleared_main = main_cls_style & !(CS_HREDRAW | CS_VREDRAW);
        if cleared_main != main_cls_style {
            SetClassLongPtrW(main_hwnd, GCL_STYLE, cleared_main);
        }
        let wry_cls: Vec<u16> = "WRY_WEBVIEW\0".encode_utf16().collect();
        let wry_child = FindWindowExW(main_hwnd, 0, wry_cls.as_ptr(), std::ptr::null());
        if wry_child != 0 {
            let wry_cls_style = GetClassLongPtrW(wry_child, GCL_STYLE);
            let cleared_wry = wry_cls_style & !(CS_HREDRAW | CS_VREDRAW);
            if cleared_wry != wry_cls_style {
                SetClassLongPtrW(wry_child, GCL_STYLE, cleared_wry);
            }
        }
        let style = GetWindowLongPtrW(main_hwnd, GWL_STYLE);
        if (style & WS_CLIPCHILDREN) == 0 {
            SetWindowLongPtrW(main_hwnd, GWL_STYLE, style | WS_CLIPCHILDREN);
            SetWindowPos(
                main_hwnd,
                0,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
        if PREV_MAIN_PROC.load(Ordering::Acquire) == 0 {
            let prev = SetWindowLongPtrW(
                main_hwnd,
                GWLP_WNDPROC,
                main_subclass_proc as *const () as isize,
            );
            PREV_MAIN_PROC.store(prev, Ordering::Release);
        }
    }
}
