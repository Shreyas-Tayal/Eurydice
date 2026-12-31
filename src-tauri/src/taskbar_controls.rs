//! Native Windows Taskbar Thumbnail Toolbar controls (`ITaskbarList3`):
//! Adds Previous / Play-Pause / Next buttons when hovering over the Eurydice
//! taskbar icon, syncing the Play/Pause icon live with playback state.

#[cfg(windows)]
mod win32 {
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::ptr::{null, null_mut};
    use std::sync::atomic::{AtomicU32, Ordering};
    use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

    const BTN_PREV: u32 = 1001;
    const BTN_PLAY_PAUSE: u32 = 1002;
    const BTN_NEXT: u32 = 1003;

    const THB_ICON: u32 = 0x0000_0002;
    const THB_TOOLTIP: u32 = 0x0000_0004;
    const THB_FLAGS: u32 = 0x0000_0008;
    const THBF_ENABLED: u32 = 0x0000_0000;
    const THBN_CLICKED: u16 = 0x1800;

    const WM_COMMAND: u32 = 0x0111;
    const WM_SYSCOMMAND: u32 = 0x0112;
    const SC_MINIMIZE: usize = 0xF020;
    const WM_NCDESTROY: u32 = 0x0082;
    const CLSCTX_INPROC_SERVER: u32 = 0x1;
    const BI_RGB: u32 = 0;
    const DIB_RGB_COLORS: u32 = 0;
    const SUBCLASS_ID: usize = 0x4650_5442; // "FPTB"

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    // {56FDF344-FD6D-11d0-958A-006097C9A090}
    const CLSID_TASKBAR_LIST: Guid = Guid {
        data1: 0x56FD_F344,
        data2: 0xFD6D,
        data3: 0x11D0,
        data4: [0x95, 0x8A, 0x00, 0x60, 0x97, 0xC9, 0xA0, 0x90],
    };

    // {EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF}
    const IID_ITASKBAR_LIST3: Guid = Guid {
        data1: 0xEA1A_FB91,
        data2: 0x9E28,
        data3: 0x4B86,
        data4: [0x90, 0xE9, 0x9E, 0x9F, 0x8A, 0x5E, 0xEF, 0xAF],
    };

    #[repr(C)]
    struct ThumbButton {
        dw_mask: u32,
        i_id: u32,
        i_bitmap: u32,
        h_icon: *mut c_void,
        sz_tip: [u16; 260],
        dw_flags: u32,
    }

    #[repr(C)]
    struct ITaskbarList3Vtbl {
        // IUnknown
        query_interface: *const c_void,
        add_ref: *const c_void,
        release: unsafe extern "system" fn(*mut c_void) -> u32,
        // ITaskbarList
        hr_init: unsafe extern "system" fn(*mut c_void) -> i32,
        add_tab: *const c_void,
        delete_tab: *const c_void,
        activate_tab: *const c_void,
        set_active_alt: *const c_void,
        // ITaskbarList2
        mark_fullscreen_window: *const c_void,
        // ITaskbarList3
        set_progress_value: *const c_void,
        set_progress_state: *const c_void,
        register_tab: *const c_void,
        unregister_tab: *const c_void,
        set_tab_order: *const c_void,
        set_tab_active: *const c_void,
        thumb_bar_add_buttons:
            unsafe extern "system" fn(*mut c_void, *mut c_void, u32, *const ThumbButton) -> i32,
        thumb_bar_update_buttons:
            unsafe extern "system" fn(*mut c_void, *mut c_void, u32, *const ThumbButton) -> i32,
    }

    #[repr(C)]
    struct ITaskbarList3 {
        vtbl: *const ITaskbarList3Vtbl,
    }

    #[repr(C)]
    struct BitmapInfoHeader {
        bi_size: u32,
        bi_width: i32,
        bi_height: i32,
        bi_planes: u16,
        bi_bit_count: u16,
        bi_compression: u32,
        bi_size_image: u32,
        bi_xpels_per_meter: i32,
        bi_ypels_per_meter: i32,
        bi_clr_used: u32,
        bi_clr_important: u32,
    }

    #[repr(C)]
    struct IconInfo {
        f_icon: i32,
        x_hotspot: u32,
        y_hotspot: u32,
        hbm_mask: *mut c_void,
        hbm_color: *mut c_void,
    }

    type SubclassProc = unsafe extern "system" fn(
        hwnd: *mut c_void,
        u_msg: u32,
        w_param: usize,
        l_param: isize,
        u_id_subclass: usize,
        dw_ref_data: usize,
    ) -> isize;

    #[link(name = "ole32")]
    extern "system" {
        fn CoCreateInstance(
            rclsid: *const Guid,
            p_unk_outer: *mut c_void,
            dw_cls_context: u32,
            riid: *const Guid,
            ppv: *mut *mut c_void,
        ) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn RegisterWindowMessageW(lp_string: *const u16) -> u32;
        fn CreateIconIndirect(piconinfo: *const IconInfo) -> *mut c_void;
        fn DestroyIcon(hicon: *mut c_void) -> i32;
        fn GetDC(hwnd: *mut c_void) -> *mut c_void;
        fn ReleaseDC(hwnd: *mut c_void, hdc: *mut c_void) -> i32;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn CreateDIBSection(
            hdc: *mut c_void,
            pbmi: *const BitmapInfoHeader,
            usage: u32,
            ppv_bits: *mut *mut c_void,
            h_section: *mut c_void,
            offset: u32,
        ) -> *mut c_void;
        fn CreateBitmap(
            n_width: i32,
            n_height: i32,
            n_planes: u32,
            n_bit_count: u32,
            lp_bits: *const c_void,
        ) -> *mut c_void;
        fn DeleteObject(ho: *mut c_void) -> i32;
    }

    #[link(name = "comctl32")]
    extern "system" {
        fn SetWindowSubclass(
            hwnd: *mut c_void,
            pfn_subclass: SubclassProc,
            u_id_subclass: usize,
            dw_ref_data: usize,
        ) -> i32;
        fn RemoveWindowSubclass(
            hwnd: *mut c_void,
            pfn_subclass: SubclassProc,
            u_id_subclass: usize,
        ) -> i32;
        fn DefSubclassProc(
            hwnd: *mut c_void,
            u_msg: u32,
            w_param: usize,
            l_param: isize,
        ) -> isize;
    }

    #[derive(Clone, Copy)]
    struct TaskbarButtonsSnapshot {
        taskbar: *mut ITaskbarList3,
        hwnd: *mut c_void,
        icon_prev: *mut c_void,
        icon_play: *mut c_void,
        icon_pause: *mut c_void,
        icon_next: *mut c_void,
        is_playing: bool,
    }

    struct TaskbarState {
        taskbar: *mut ITaskbarList3,
        hwnd: *mut c_void,
        icon_prev: *mut c_void,
        icon_play: *mut c_void,
        icon_pause: *mut c_void,
        icon_next: *mut c_void,
        is_playing: bool,
    }

    impl TaskbarState {
        fn snapshot(&self) -> TaskbarButtonsSnapshot {
            TaskbarButtonsSnapshot {
                taskbar: self.taskbar,
                hwnd: self.hwnd,
                icon_prev: self.icon_prev,
                icon_play: self.icon_play,
                icon_pause: self.icon_pause,
                icon_next: self.icon_next,
                is_playing: self.is_playing,
            }
        }
    }

    static WM_TASKBAR_CREATED: AtomicU32 = AtomicU32::new(0);

    impl Drop for TaskbarState {
        fn drop(&mut self) {
            unsafe {
                if !self.icon_prev.is_null() {
                    DestroyIcon(self.icon_prev);
                }
                if !self.icon_play.is_null() {
                    DestroyIcon(self.icon_play);
                }
                if !self.icon_pause.is_null() {
                    DestroyIcon(self.icon_pause);
                }
                if !self.icon_next.is_null() {
                    DestroyIcon(self.icon_next);
                }
                if !self.taskbar.is_null() {
                    ((*(*self.taskbar).vtbl).release)(self.taskbar as *mut c_void);
                }
            }
        }
    }

    thread_local! {
        static TASKBAR_STATE: RefCell<Option<TaskbarState>> = const { RefCell::new(None) };
    }

    fn encode_tip(text: &str) -> [u16; 260] {
        let mut buf = [0u16; 260];
        for (dst, ch) in buf.iter_mut().take(259).zip(text.encode_utf16()) {
            *dst = ch;
        }
        buf
    }

    /// Creates a crisp 24×24 32-bit BGRA icon from a pixel predicate `inside(x, y)`.
    /// Draws a subtle dark outer shadow behind bright white glyphs so they stay readable
    /// on both dark and light Windows 11 taskbar flyouts.
    fn create_glyph_icon<F>(inside: F) -> *mut c_void
    where
        F: Fn(f32, f32) -> bool,
    {
        const SIZE: usize = 24;
        let mut mask = [[false; SIZE]; SIZE];
        for (y, row) in mask.iter_mut().enumerate() {
            for (x, cell) in row.iter_mut().enumerate() {
                *cell = inside(x as f32 + 0.5, y as f32 + 0.5);
            }
        }

        unsafe {
            let hdc = GetDC(null_mut());
            let bmi = BitmapInfoHeader {
                bi_size: size_of::<BitmapInfoHeader>() as u32,
                bi_width: SIZE as i32,
                bi_height: -(SIZE as i32), // top-down DIB
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: BI_RGB,
                bi_size_image: 0,
                bi_xpels_per_meter: 0,
                bi_ypels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            };

            let mut bits_ptr: *mut c_void = null_mut();
            let hbm_color =
                CreateDIBSection(hdc, &bmi, DIB_RGB_COLORS, &mut bits_ptr, null_mut(), 0);
            ReleaseDC(null_mut(), hdc);

            if hbm_color.is_null() || bits_ptr.is_null() {
                return null_mut();
            }

            let pixels = std::slice::from_raw_parts_mut(bits_ptr as *mut u8, SIZE * SIZE * 4);
            for y in 0..SIZE {
                for x in 0..SIZE {
                    let off = (y * SIZE + x) * 4;
                    if mask[y][x] {
                        // Crisp white foreground (BGRA premultiplied)
                        pixels[off] = 248;
                        pixels[off + 1] = 248;
                        pixels[off + 2] = 248;
                        pixels[off + 3] = 255;
                    } else {
                        // Subtle 1px dark outline for contrast on light taskbars
                        let mut near = false;
                        for dy in -1isize..=1 {
                            for dx in -1isize..=1 {
                                let nx = x as isize + dx;
                                let ny = y as isize + dy;
                                if nx >= 0
                                    && nx < SIZE as isize
                                    && ny >= 0
                                    && ny < SIZE as isize
                                    && mask[ny as usize][nx as usize]
                                {
                                    near = true;
                                }
                            }
                        }
                        if near {
                            pixels[off] = 15;
                            pixels[off + 1] = 15;
                            pixels[off + 2] = 18;
                            pixels[off + 3] = 110;
                        } else {
                            pixels[off] = 0;
                            pixels[off + 1] = 0;
                            pixels[off + 2] = 0;
                            pixels[off + 3] = 0;
                        }
                    }
                }
            }

            let hbm_mask = CreateBitmap(SIZE as i32, SIZE as i32, 1, 1, null());
            let info = IconInfo {
                f_icon: 1,
                x_hotspot: 0,
                y_hotspot: 0,
                hbm_mask,
                hbm_color,
            };
            let hicon = CreateIconIndirect(&info);
            DeleteObject(hbm_color);
            if !hbm_mask.is_null() {
                DeleteObject(hbm_mask);
            }
            hicon
        }
    }

    fn make_buttons(st: TaskbarButtonsSnapshot) -> [ThumbButton; 3] {
        let (play_icon, play_tip) = if st.is_playing {
            (st.icon_pause, "Pause")
        } else {
            (st.icon_play, "Play")
        };
        let mask = THB_ICON | THB_TOOLTIP | THB_FLAGS;
        [
            ThumbButton {
                dw_mask: mask,
                i_id: BTN_PREV,
                i_bitmap: 0,
                h_icon: st.icon_prev,
                sz_tip: encode_tip("Previous"),
                dw_flags: THBF_ENABLED,
            },
            ThumbButton {
                dw_mask: mask,
                i_id: BTN_PLAY_PAUSE,
                i_bitmap: 0,
                h_icon: play_icon,
                sz_tip: encode_tip(play_tip),
                dw_flags: THBF_ENABLED,
            },
            ThumbButton {
                dw_mask: mask,
                i_id: BTN_NEXT,
                i_bitmap: 0,
                h_icon: st.icon_next,
                sz_tip: encode_tip("Next"),
                dw_flags: THBF_ENABLED,
            },
        ]
    }

    unsafe fn add_buttons(st: TaskbarButtonsSnapshot) {
        if st.taskbar.is_null() || st.hwnd.is_null() {
            return;
        }
        let buttons = make_buttons(st);
        let hr = ((*(*st.taskbar).vtbl).thumb_bar_add_buttons)(
            st.taskbar as *mut c_void,
            st.hwnd,
            buttons.len() as u32,
            buttons.as_ptr(),
        );
        if hr < 0 {
            log::warn!("ITaskbarList3::ThumbBarAddButtons returned HRESULT 0x{:08x}", hr as u32);
        }
    }

    unsafe fn update_buttons(st: TaskbarButtonsSnapshot) {
        if st.taskbar.is_null() || st.hwnd.is_null() {
            return;
        }
        let buttons = make_buttons(st);
        let _ = ((*(*st.taskbar).vtbl).thumb_bar_update_buttons)(
            st.taskbar as *mut c_void,
            st.hwnd,
            buttons.len() as u32,
            buttons.as_ptr(),
        );
    }

    unsafe extern "system" fn subclass_proc(
        hwnd: *mut c_void,
        u_msg: u32,
        w_param: usize,
        l_param: isize,
        u_id_subclass: usize,
        dw_ref_data: usize,
    ) -> isize {
        if u_msg == WM_COMMAND {
            let notify_code = ((w_param >> 16) & 0xFFFF) as u16;
            if notify_code == THBN_CLICKED {
                let btn_id = (w_param & 0xFFFF) as u32;
                let cmd = match btn_id {
                    BTN_PREV => Some("prev"),
                    BTN_PLAY_PAUSE => Some("playpause"),
                    BTN_NEXT => Some("next"),
                    _ => None,
                };
                if let (Some(action), true) = (cmd, dw_ref_data != 0) {
                    let app = &*(dw_ref_data as *const AppHandle);
                    let _ = app.emit("eurydice-taskbar-cmd", action);
                    return 0;
                }
            }
        } else if u_msg == WM_SYSCOMMAND
            && (w_param & 0xFFF0) == SC_MINIMIZE
            && dw_ref_data != 0
        {
            use tauri::Manager;
            let app = &*(dw_ref_data as *const AppHandle);
            if let Some(state) = app.try_state::<crate::AppState>() {
                if state
                    .is_mini_mode
                    .load(std::sync::atomic::Ordering::Relaxed)
                    && !state
                        .allow_mini_minimize
                        .load(std::sync::atomic::Ordering::Relaxed)
                {
                    let _ = app.emit("eurydice-exit-mini", true);
                    return 0;
                }
            }
        } else if u_msg == WM_NCDESTROY {
            RemoveWindowSubclass(hwnd, subclass_proc, u_id_subclass);
            if dw_ref_data != 0 {
                drop(Box::from_raw(dw_ref_data as *mut AppHandle));
            }
            TASKBAR_STATE.with(|cell| {
                if let Ok(mut guard) = cell.try_borrow_mut() {
                    *guard = None;
                }
            });
            return DefSubclassProc(hwnd, u_msg, w_param, l_param);
        } else {
            // Re-register buttons if Explorer restarts (`TaskbarButtonCreated`).
            // Check AtomicU32 first so normal Win32 messages never touch RefCell, and always
            // drop the borrow before invoking COM (which pumps messages re-entrantly on STA).
            let created_msg = WM_TASKBAR_CREATED.load(Ordering::Relaxed);
            if created_msg != 0 && u_msg == created_msg {
                let snap = TASKBAR_STATE.with(|cell| {
                    cell.try_borrow()
                        .ok()
                        .and_then(|g| g.as_ref().map(TaskbarState::snapshot))
                });
                if let Some(snap) = snap {
                    add_buttons(snap);
                }
            }
        }

        DefSubclassProc(hwnd, u_msg, w_param, l_param)
    }

    pub fn init(window: WebviewWindow) {
        let app_handle = window.app_handle().clone();
        let win_clone = window.clone();

        let _ = window.run_on_main_thread(move || {
            let Ok(raw_hwnd) = win_clone.hwnd() else {
                return;
            };
            let hwnd = raw_hwnd.0;

            unsafe {
                let mut raw_ptr: *mut c_void = null_mut();
                let hr = CoCreateInstance(
                    &CLSID_TASKBAR_LIST,
                    null_mut(),
                    CLSCTX_INPROC_SERVER,
                    &IID_ITASKBAR_LIST3,
                    &mut raw_ptr,
                );
                if hr < 0 || raw_ptr.is_null() {
                    log::warn!("CoCreateInstance(ITaskbarList3) failed: 0x{:08x}", hr as u32);
                    return;
                }

                let taskbar = raw_ptr as *mut ITaskbarList3;
                let init_hr = ((*(*taskbar).vtbl).hr_init)(taskbar as *mut c_void);
                if init_hr < 0 {
                    ((*(*taskbar).vtbl).release)(taskbar as *mut c_void);
                    return;
                }

                // Draw crisp 24×24 playback icons
                let icon_prev = create_glyph_icon(|x, y| {
                    let in_bar = (5.0..=7.5).contains(&x) && (5.5..=18.5).contains(&y);
                    let in_tri = (8.5..=18.5).contains(&x) && {
                        let t = (x - 8.5) / 10.0;
                        let half_h = t * 6.5;
                        (y - 12.0).abs() <= half_h
                    };
                    in_bar || in_tri
                });
                let icon_play = create_glyph_icon(|x, y| {
                    (6.5..=18.5).contains(&x) && {
                        let t = 1.0 - (x - 6.5) / 12.0;
                        let half_h = t * 7.0;
                        (y - 12.0).abs() <= half_h
                    }
                });
                let icon_pause = create_glyph_icon(|x, y| {
                    let left_bar = (6.0..=10.0).contains(&x) && (5.0..=19.0).contains(&y);
                    let right_bar = (14.0..=18.0).contains(&x) && (5.0..=19.0).contains(&y);
                    left_bar || right_bar
                });
                let icon_next = create_glyph_icon(|x, y| {
                    let in_bar = (16.5..=19.0).contains(&x) && (5.5..=18.5).contains(&y);
                    let in_tri = (5.5..=15.5).contains(&x) && {
                        let t = 1.0 - (x - 5.5) / 10.0;
                        let half_h = t * 6.5;
                        (y - 12.0).abs() <= half_h
                    };
                    in_bar || in_tri
                });

                let msg_name: Vec<u16> = "TaskbarButtonCreated\0".encode_utf16().collect();
                let wm_taskbar_created = RegisterWindowMessageW(msg_name.as_ptr());
                WM_TASKBAR_CREATED.store(wm_taskbar_created, Ordering::Relaxed);

                let st = TaskbarState {
                    taskbar,
                    hwnd,
                    icon_prev,
                    icon_play,
                    icon_pause,
                    icon_next,
                    is_playing: false,
                };
                let snap = st.snapshot();

                let boxed_app = Box::into_raw(Box::new(app_handle)) as usize;
                if SetWindowSubclass(hwnd, subclass_proc, SUBCLASS_ID, boxed_app) == 0 {
                    drop(Box::from_raw(boxed_app as *mut AppHandle));
                    drop(st);
                    return;
                }

                // Store state first, drop borrow, then call COM (COM pumps messages on STA)
                TASKBAR_STATE.with(|cell| {
                    if let Ok(mut guard) = cell.try_borrow_mut() {
                        *guard = Some(st);
                    }
                });

                add_buttons(snap);
            }
        });
    }

    pub fn set_playing(window: WebviewWindow, is_playing: bool) {
        let _ = window.run_on_main_thread(move || {
            // Copy handles out and release RefCell borrow BEFORE calling COM
            // (ITaskbarList3::ThumbBarUpdateButtons pumps Win32 messages re-entrantly on STA).
            let snap = TASKBAR_STATE.with(|cell| {
                let Ok(mut guard) = cell.try_borrow_mut() else {
                    return None;
                };
                let st = guard.as_mut()?;
                if st.is_playing == is_playing {
                    return None;
                }
                st.is_playing = is_playing;
                Some(st.snapshot())
            });
            if let Some(snap) = snap {
                unsafe {
                    update_buttons(snap);
                }
            }
        });
    }
}

pub fn init_taskbar_controls(window: tauri::WebviewWindow) {
    #[cfg(windows)]
    win32::init(window);
    #[cfg(not(windows))]
    let _ = window;
}

pub fn set_taskbar_playing(window: tauri::WebviewWindow, is_playing: bool) {
    #[cfg(windows)]
    win32::set_playing(window, is_playing);
    #[cfg(not(windows))]
    let _ = (window, is_playing);
}
