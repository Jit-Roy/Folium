#![cfg(target_os = "windows")]

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicIsize, AtomicUsize, Ordering};
use tauri::WebviewWindow;

type Hwnd = isize;
type Hdc = isize;
type Hbitmap = isize;
type Hbrush = isize;
type Hinstance = isize;
type Hcursor = isize;
type WndProc = unsafe extern "system" fn(Hwnd, u32, usize, isize) -> isize;

const WS_POPUP: u32 = 0x8000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
const WS_EX_NOACTIVATE: u32 = 0x0800_0000;

const GWLP_WNDPROC: i32 = -4;

const SWP_NOZORDER: u32 = 0x0004;
const SWP_NOACTIVATE: u32 = 0x0010;
const SWP_SHOWWINDOW: u32 = 0x0040;
const SWP_NOCOPYBITS: u32 = 0x0100;
const SWP_NOMOVE: u32 = 0x0002;

const RDW_INVALIDATE: u32 = 0x0001;
const RDW_UPDATENOW: u32 = 0x0100;

const WM_DESTROY: u32 = 0x0002;
const WM_SIZE: u32 = 0x0005;
const WM_PAINT: u32 = 0x000F;
const WM_CLOSE: u32 = 0x0010;
const WM_ERASEBKGND: u32 = 0x0014;
const WM_SHOWWINDOW: u32 = 0x0018;
const WM_WINDOWPOSCHANGED: u32 = 0x0047;
const WM_CAPTURECHANGED: u32 = 0x0215;
const WM_ENTERSIZEMOVE: u32 = 0x0231;
const WM_EXITSIZEMOVE: u32 = 0x0232;
const WM_NCHITTEST: u32 = 0x0084;
const WM_MOUSEMOVE: u32 = 0x0200;
const WM_LBUTTONDOWN: u32 = 0x0201;
const WM_LBUTTONUP: u32 = 0x0202;
const WM_MOUSELEAVE: u32 = 0x02A3;
const WM_DPICHANGED: u32 = 0x02E0;

const HTCLIENT: isize = 1;
const SIZE_MINIMIZED: usize = 1;
const SW_HIDE: i32 = 0;
const SW_MAXIMIZE: i32 = 3;
const SW_MINIMIZE: i32 = 6;
const SW_RESTORE: i32 = 9;
const SRCCOPY: u32 = 0x00CC_0020;
const TME_LEAVE: u32 = 0x0000_0002;
const IDC_ARROW: usize = 32512;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Point {
    x: i32,
    y: i32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
struct PaintStruct {
    hdc: Hdc,
    f_erase: i32,
    rc_paint: Rect,
    f_restore: i32,
    f_inc_update: i32,
    rgb_reserved: [u8; 32],
}

#[repr(C)]
struct WndClassExW {
    cb_size: u32,
    style: u32,
    lpfn_wnd_proc: WndProc,
    cb_cls_extra: i32,
    cb_wnd_extra: i32,
    h_instance: Hinstance,
    h_icon: isize,
    h_cursor: Hcursor,
    hbr_background: Hbrush,
    lpsz_menu_name: *const u16,
    lpsz_class_name: *const u16,
    h_icon_sm: isize,
}

#[repr(C)]
struct TrackMouseEventStruct {
    cb_size: u32,
    dw_flags: u32,
    hwnd_track: Hwnd,
    dw_hover_time: u32,
}

#[repr(C)]
struct GdiplusStartupInput {
    gdiplus_version: u32,
    debug_event_callback: usize,
    suppress_background_thread: i32,
    suppress_external_codecs: i32,
}

#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(lp_module_name: *const u16) -> Hinstance;
}

#[link(name = "user32")]
extern "system" {
    fn RegisterClassExW(lpwcx: *const WndClassExW) -> u16;
    fn CreateWindowExW(
        dw_ex_style: u32,
        lp_class_name: *const u16,
        lp_window_name: *const u16,
        dw_style: u32,
        x: i32,
        y: i32,
        n_width: i32,
        n_height: i32,
        hwnd_parent: Hwnd,
        h_menu: isize,
        h_instance: Hinstance,
        lp_param: *const c_void,
    ) -> Hwnd;
    fn DefWindowProcW(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> isize;
    fn CallWindowProcW(
        lp_prev_wnd_func: WndProc,
        hwnd: Hwnd,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> isize;
    fn SetWindowLongPtrW(hwnd: Hwnd, n_index: i32, dw_new_long: isize) -> isize;
    fn GetClientRect(hwnd: Hwnd, lp_rect: *mut Rect) -> i32;
    fn GetWindowRect(hwnd: Hwnd, lp_rect: *mut Rect) -> i32;
    fn FindWindowExW(
        hwnd_parent: Hwnd,
        hwnd_child_after: Hwnd,
        lpsz_class: *const u16,
        lpsz_window: *const u16,
    ) -> Hwnd;
    fn ClientToScreen(hwnd: Hwnd, lp_point: *mut Point) -> i32;
    fn IsIconic(hwnd: Hwnd) -> i32;
    fn IsWindowVisible(hwnd: Hwnd) -> i32;
    fn DestroyWindow(hwnd: Hwnd) -> i32;
    fn SetWindowPos(
        hwnd: Hwnd,
        hwnd_insert_after: Hwnd,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        u_flags: u32,
    ) -> i32;
    fn RedrawWindow(
        hwnd: Hwnd,
        lprc_update: *const Rect,
        hrgn_update: isize,
        flags: u32,
    ) -> i32;
    fn InvalidateRect(hwnd: Hwnd, lp_rect: *const Rect, b_erase: i32) -> i32;
    fn BeginPaint(hwnd: Hwnd, lp_paint: *mut PaintStruct) -> Hdc;
    fn EndPaint(hwnd: Hwnd, lp_paint: *const PaintStruct) -> i32;
    fn FillRect(hdc: Hdc, lprc: *const Rect, hbr: Hbrush) -> i32;
    fn SetCapture(hwnd: Hwnd) -> Hwnd;
    fn ReleaseCapture() -> i32;
    fn TrackMouseEvent(lp_event_track: *mut TrackMouseEventStruct) -> i32;
    fn ShowWindow(hwnd: Hwnd, n_cmd_show: i32) -> i32;
    fn IsZoomed(hwnd: Hwnd) -> i32;
    fn PostMessageW(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> i32;
    fn LoadCursorW(h_instance: Hinstance, lp_cursor_name: *const u16) -> Hcursor;
    fn GetDpiForWindow(hwnd: Hwnd) -> u32;
}

#[link(name = "gdi32")]
extern "system" {
    fn CreateSolidBrush(color: u32) -> Hbrush;
    fn DeleteObject(ho: isize) -> i32;
    fn CreateCompatibleDC(hdc: Hdc) -> Hdc;
    fn DeleteDC(hdc: Hdc) -> i32;
    fn CreateCompatibleBitmap(hdc: Hdc, cx: i32, cy: i32) -> Hbitmap;
    fn SelectObject(hdc: Hdc, h: isize) -> isize;
    fn BitBlt(
        hdc: Hdc,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        hdc_src: Hdc,
        x1: i32,
        y1: i32,
        rop: u32,
    ) -> i32;
}

#[link(name = "gdiplus")]
extern "system" {
    fn GdiplusStartup(
        token: *mut usize,
        input: *const GdiplusStartupInput,
        output: *mut c_void,
    ) -> i32;
    fn GdipCreateFromHDC(hdc: Hdc, graphics: *mut *mut c_void) -> i32;
    fn GdipDeleteGraphics(graphics: *mut c_void) -> i32;
    fn GdipSetSmoothingMode(graphics: *mut c_void, smoothing_mode: i32) -> i32;
    fn GdipCreatePen1(color: u32, width: f32, unit: i32, pen: *mut *mut c_void) -> i32;
    fn GdipDeletePen(pen: *mut c_void) -> i32;
    fn GdipDrawLine(
        graphics: *mut c_void,
        pen: *mut c_void,
        x1: f32,
        y1: f32,
        x2: f32,
        y2: f32,
    ) -> i32;
    fn GdipDrawRectangle(
        graphics: *mut c_void,
        pen: *mut c_void,
        x: f32,
        y: f32,
        width: f32,
        height: f32,
    ) -> i32;
}

#[link(name = "dwmapi")]
extern "system" {
    fn DwmFlush() -> i32;
}

static MAIN_HWND: AtomicIsize = AtomicIsize::new(0);
static CAPTION_HWND: AtomicIsize = AtomicIsize::new(0);
static PREV_MAIN_PROC: AtomicIsize = AtomicIsize::new(0);
static GDIP_TOKEN: AtomicUsize = AtomicUsize::new(0);
static IN_SIZE_MOVE: AtomicBool = AtomicBool::new(false);

static HOVER_BTN: AtomicI32 = AtomicI32::new(-1);
static PRESSED_BTN: AtomicI32 = AtomicI32::new(-1);
static TRACKING_LEAVE: AtomicBool = AtomicBool::new(false);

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

fn caption_metrics(main_hwnd: Hwnd) -> (i32, i32, f32) {
    let scale = dpi_scale(main_hwnd);
    let btn_w = (46.0 * scale).round() as i32;
    let cap_w = btn_w * 3;
    let cap_h = (37.0 * scale).round() as i32;
    (cap_w, cap_h, scale)
}

fn sync_caption_bounds(main_hwnd: Hwnd) {
    let cap_hwnd = CAPTION_HWND.load(Ordering::Acquire);
    if main_hwnd == 0 || cap_hwnd == 0 {
        return;
    }
    unsafe {
        if IsIconic(main_hwnd) != 0 || IsWindowVisible(main_hwnd) == 0 {
            ShowWindow(cap_hwnd, SW_HIDE);
            return;
        }
    }
    let mut rc = Rect::default();
    if unsafe { GetClientRect(main_hwnd, &mut rc) } == 0 {
        return;
    }
    let client_w = rc.right - rc.left;
    let client_h = rc.bottom - rc.top;
    if client_w <= 0 || client_h <= 0 {
        unsafe { ShowWindow(cap_hwnd, SW_HIDE) };
        return;
    }
    let mut top_right = Point {
        x: rc.right,
        y: rc.top,
    };
    unsafe {
        if ClientToScreen(main_hwnd, &mut top_right) == 0 {
            return;
        }
    }
    let (cap_w, cap_h, _) = caption_metrics(main_hwnd);
    let screen_x = top_right.x - cap_w;
    let screen_y = top_right.y;
    unsafe {
        SetWindowPos(
            cap_hwnd,
            0,
            screen_x,
            screen_y,
            cap_w,
            cap_h,
            SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOCOPYBITS | SWP_SHOWWINDOW,
        );
        RedrawWindow(
            cap_hwnd,
            std::ptr::null(),
            0,
            RDW_INVALIDATE | RDW_UPDATENOW,
        );
    }
}

fn sync_main_webview_bounds(main_hwnd: Hwnd) {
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
        // Walk child WRY_WEBVIEWs and resize only the main root WebView anchored at (tl.x, tl.y)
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
        if IN_SIZE_MOVE.load(Ordering::Relaxed) {
            let _ = DwmFlush();
        }
    }
}

fn btn_index_from_x(hwnd: Hwnd, x: i32) -> i32 {
    let mut rc = Rect::default();
    unsafe { GetClientRect(hwnd, &mut rc) };
    let w = (rc.right - rc.left).max(3);
    let btn_w = w / 3;
    if x < 0 || x >= w || btn_w <= 0 {
        -1
    } else {
        (x / btn_w).clamp(0, 2)
    }
}

unsafe fn draw_caption_buttons(hwnd: Hwnd, hdc: Hdc) {
    let mut rc = Rect::default();
    GetClientRect(hwnd, &mut rc);
    let w = rc.right - rc.left;
    let h = rc.bottom - rc.top;
    if w <= 0 || h <= 0 {
        return;
    }

    let main_hwnd = MAIN_HWND.load(Ordering::Acquire);
    let scale = if main_hwnd != 0 {
        dpi_scale(main_hwnd)
    } else {
        dpi_scale(hwnd)
    };
    let is_max = main_hwnd != 0 && IsZoomed(main_hwnd) != 0;
    let hover = HOVER_BTN.load(Ordering::Relaxed);
    let btn_w = w / 3;

    let mem_dc = CreateCompatibleDC(hdc);
    let bmp = CreateCompatibleBitmap(hdc, w, h);
    let old_bmp = SelectObject(mem_dc, bmp);

    let bg_default = CreateSolidBrush(colorref(0x14, 0x14, 0x14));
    let bg_hover = CreateSolidBrush(colorref(0x26, 0x26, 0x26));
    let bg_close_hover = CreateSolidBrush(colorref(0xc4, 0x2b, 0x1c));

    let full_rc = Rect {
        left: 0,
        top: 0,
        right: w,
        bottom: h,
    };
    FillRect(mem_dc, &full_rc, bg_default);

    for idx in 0..3 {
        let bx0 = idx * btn_w;
        let bx1 = if idx == 2 { w } else { bx0 + btn_w };
        let b_rc = Rect {
            left: bx0,
            top: 0,
            right: bx1,
            bottom: h,
        };
        if hover == idx {
            FillRect(
                mem_dc,
                &b_rc,
                if idx == 2 { bg_close_hover } else { bg_hover },
            );
        }
    }

    let mut gfx: *mut c_void = std::ptr::null_mut();
    if GdipCreateFromHDC(mem_dc, &mut gfx) == 0 && !gfx.is_null() {
        let stroke = (1.35 * scale).max(1.2);
        for idx in 0..3 {
            let bx0 = idx * btn_w;
            let bx1 = if idx == 2 { w } else { bx0 + btn_w };
            let cx = (bx0 + bx1) as f32 * 0.5;
            let cy = h as f32 * 0.5;
            let argb: u32 = if hover == idx { 0xFFFFFFFF } else { 0xFFCFCFCF };

            let mut pen: *mut c_void = std::ptr::null_mut();
            if GdipCreatePen1(argb, stroke, 2, &mut pen) == 0 && !pen.is_null() {
                if idx == 0 {
                    // Minimize
                    GdipSetSmoothingMode(gfx, 0);
                    let half = 5.0 * scale;
                    let y = cy.round();
                    GdipDrawLine(gfx, pen, (cx - half).round(), y, (cx + half).round(), y);
                } else if idx == 1 {
                    // Maximize / Restore
                    GdipSetSmoothingMode(gfx, 0);
                    if is_max {
                        let s = (7.0 * scale).round();
                        let x_front = (cx - 4.5 * scale).round();
                        let y_front = (cy - 2.0 * scale).round();
                        let x_back = (cx - 2.5 * scale).round();
                        let y_back = (cy - 4.0 * scale).round();
                        GdipDrawRectangle(gfx, pen, x_front, y_front, s, s);
                        GdipDrawLine(gfx, pen, x_back, y_front, x_back, y_back);
                        GdipDrawLine(gfx, pen, x_back, y_back, x_back + s, y_back);
                        GdipDrawLine(gfx, pen, x_back + s, y_back, x_back + s, y_back + s);
                        GdipDrawLine(
                            gfx,
                            pen,
                            x_front + s,
                            y_back + s,
                            x_back + s,
                            y_back + s,
                        );
                    } else {
                        let s = (9.0 * scale).round();
                        let x0 = (cx - s * 0.5).round();
                        let y0 = (cy - s * 0.5).round();
                        GdipDrawRectangle(gfx, pen, x0, y0, s, s);
                    }
                } else {
                    // Close X
                    GdipSetSmoothingMode(gfx, 4);
                    let r = 4.6 * scale;
                    GdipDrawLine(gfx, pen, cx - r, cy - r, cx + r, cy + r);
                    GdipDrawLine(gfx, pen, cx + r, cy - r, cx - r, cy + r);
                }
                GdipDeletePen(pen);
            }
        }
        GdipDeleteGraphics(gfx);
    }

    BitBlt(hdc, 0, 0, w, h, mem_dc, 0, 0, SRCCOPY);

    DeleteObject(bg_default);
    DeleteObject(bg_hover);
    DeleteObject(bg_close_hover);
    SelectObject(mem_dc, old_bmp);
    DeleteObject(bmp);
    DeleteDC(mem_dc);
}

unsafe extern "system" fn caption_wnd_proc(
    hwnd: Hwnd,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    match msg {
        WM_NCHITTEST => HTCLIENT,
        WM_ERASEBKGND => 1,
        WM_PAINT => {
            let mut ps = std::mem::zeroed::<PaintStruct>();
            let hdc = BeginPaint(hwnd, &mut ps);
            draw_caption_buttons(hwnd, hdc);
            EndPaint(hwnd, &ps);
            0
        }
        WM_MOUSEMOVE => {
            if !TRACKING_LEAVE.swap(true, Ordering::Relaxed) {
                let mut tme = TrackMouseEventStruct {
                    cb_size: std::mem::size_of::<TrackMouseEventStruct>() as u32,
                    dw_flags: TME_LEAVE,
                    hwnd_track: hwnd,
                    dw_hover_time: 0,
                };
                TrackMouseEvent(&mut tme);
            }
            let x = (lparam & 0xFFFF) as i16 as i32;
            let idx = btn_index_from_x(hwnd, x);
            if HOVER_BTN.swap(idx, Ordering::Relaxed) != idx {
                InvalidateRect(hwnd, std::ptr::null(), 0);
            }
            0
        }
        WM_MOUSELEAVE => {
            TRACKING_LEAVE.store(false, Ordering::Relaxed);
            if HOVER_BTN.swap(-1, Ordering::Relaxed) != -1 {
                InvalidateRect(hwnd, std::ptr::null(), 0);
            }
            0
        }
        WM_LBUTTONDOWN => {
            let x = (lparam & 0xFFFF) as i16 as i32;
            let idx = btn_index_from_x(hwnd, x);
            PRESSED_BTN.store(idx, Ordering::Relaxed);
            SetCapture(hwnd);
            0
        }
        WM_LBUTTONUP => {
            ReleaseCapture();
            let pressed = PRESSED_BTN.swap(-1, Ordering::Relaxed);
            let x = (lparam & 0xFFFF) as i16 as i32;
            let released_on = btn_index_from_x(hwnd, x);
            let main_hwnd = MAIN_HWND.load(Ordering::Acquire);
            if pressed >= 0 && pressed == released_on && main_hwnd != 0 {
                match pressed {
                    0 => {
                        ShowWindow(main_hwnd, SW_MINIMIZE);
                    }
                    1 => {
                        let cmd = if IsZoomed(main_hwnd) != 0 {
                            SW_RESTORE
                        } else {
                            SW_MAXIMIZE
                        };
                        ShowWindow(main_hwnd, cmd);
                    }
                    2 => {
                        PostMessageW(main_hwnd, WM_CLOSE, 0, 0);
                    }
                    _ => {}
                }
            }
            0
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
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

    if msg == WM_DESTROY {
        let cap_hwnd = CAPTION_HWND.swap(0, Ordering::AcqRel);
        if cap_hwnd != 0 {
            DestroyWindow(cap_hwnd);
        }
    }

    let prev = PREV_MAIN_PROC.load(Ordering::Acquire);
    let ret = if prev != 0 {
        let prev_fn: WndProc = std::mem::transmute(prev);
        CallWindowProcW(prev_fn, hwnd, msg, wparam, lparam)
    } else {
        DefWindowProcW(hwnd, msg, wparam, lparam)
    };

    match msg {
        WM_ENTERSIZEMOVE => {
            IN_SIZE_MOVE.store(true, Ordering::Relaxed);
        }
        WM_EXITSIZEMOVE | WM_CAPTURECHANGED => {
            IN_SIZE_MOVE.store(false, Ordering::Relaxed);
        }
        WM_SIZE => {
            if wparam == SIZE_MINIMIZED {
                let cap_hwnd = CAPTION_HWND.load(Ordering::Acquire);
                if cap_hwnd != 0 {
                    ShowWindow(cap_hwnd, SW_HIDE);
                }
            } else {
                sync_caption_bounds(hwnd);
                sync_main_webview_bounds(hwnd);
            }
        }
        WM_WINDOWPOSCHANGED | WM_DPICHANGED => {
            sync_caption_bounds(hwnd);
        }
        WM_SHOWWINDOW => {
            if wparam == 0 {
                let cap_hwnd = CAPTION_HWND.load(Ordering::Acquire);
                if cap_hwnd != 0 {
                    ShowWindow(cap_hwnd, SW_HIDE);
                }
            } else {
                sync_caption_bounds(hwnd);
            }
        }
        _ => {}
    }
    ret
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
        if GDIP_TOKEN.load(Ordering::Acquire) == 0 {
            let mut token: usize = 0;
            let input = GdiplusStartupInput {
                gdiplus_version: 1,
                debug_event_callback: 0,
                suppress_background_thread: 0,
                suppress_external_codecs: 0,
            };
            if GdiplusStartup(&mut token, &input, std::ptr::null_mut()) == 0 {
                GDIP_TOKEN.store(token, Ordering::Release);
            }
        }

        let hinstance = GetModuleHandleW(std::ptr::null());
        let cls_name: Vec<u16> = "FoliumNativeCaption\0".encode_utf16().collect();
        let wc = WndClassExW {
            cb_size: std::mem::size_of::<WndClassExW>() as u32,
            style: 0x0003, // CS_HREDRAW | CS_VREDRAW
            lpfn_wnd_proc: caption_wnd_proc,
            cb_cls_extra: 0,
            cb_wnd_extra: 0,
            h_instance: hinstance,
            h_icon: 0,
            h_cursor: LoadCursorW(0, IDC_ARROW as *const u16),
            hbr_background: 0,
            lpsz_menu_name: std::ptr::null(),
            lpsz_class_name: cls_name.as_ptr(),
            h_icon_sm: 0,
        };
        RegisterClassExW(&wc);

        let (cap_w, cap_h, _) = caption_metrics(main_hwnd);
        let mut rc = Rect::default();
        GetClientRect(main_hwnd, &mut rc);
        let mut top_right = Point {
            x: rc.right,
            y: rc.top,
        };
        ClientToScreen(main_hwnd, &mut top_right);
        let screen_x = top_right.x - cap_w;

        let cap_hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            cls_name.as_ptr(),
            std::ptr::null(),
            WS_POPUP | WS_VISIBLE,
            screen_x,
            top_right.y,
            cap_w,
            cap_h,
            main_hwnd,
            0,
            hinstance,
            std::ptr::null(),
        );

        if cap_hwnd != 0 {
            MAIN_HWND.store(main_hwnd, Ordering::Release);
            CAPTION_HWND.store(cap_hwnd, Ordering::Release);

            let prev = SetWindowLongPtrW(
                main_hwnd,
                GWLP_WNDPROC,
                main_subclass_proc as *const () as isize,
            );
            PREV_MAIN_PROC.store(prev, Ordering::Release);
            sync_caption_bounds(main_hwnd);
        }
    }
}
