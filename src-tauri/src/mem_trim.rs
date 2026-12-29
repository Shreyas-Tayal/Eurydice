//! Lightweight Windows background memory trimmer (zero extra crate dependencies).
//!
//! When Featherplay is minimized / hidden in the background, calling
//! `SetProcessWorkingSetSize(handle, -1, -1)` on `featherplay.exe` and its
//! `msedgewebview2.exe` child processes hands unused UI/bitmap/DLL pages back
//! to Windows while keeping active audio streaming buffers untouched.

#[cfg(windows)]
mod win32 {
    use std::collections::HashSet;
    use std::ffi::c_void;
    use std::mem::size_of;

    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const PROCESS_SET_QUOTA: u32 = 0x0100;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const INVALID_HANDLE_VALUE: *mut c_void = -1isize as *mut c_void;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }

    extern "system" {
        fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> *mut c_void;
        fn Process32FirstW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(
            dw_desired_access: u32,
            b_inherit_handle: i32,
            dw_process_id: u32,
        ) -> *mut c_void;
        fn SetProcessWorkingSetSize(
            h_process: *mut c_void,
            dw_minimum_working_set_size: usize,
            dw_maximum_working_set_size: usize,
        ) -> i32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    /// Collects the PID of the current process and all descendant processes (e.g. WebView2 tree).
    fn collect_descendant_pids(root_pid: u32) -> Vec<u32> {
        let mut pairs: Vec<(u32, u32)> = Vec::new();
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap.is_null() || snap == INVALID_HANDLE_VALUE {
                return vec![root_pid];
            }

            let mut entry: ProcessEntry32W = std::mem::zeroed();
            entry.dw_size = size_of::<ProcessEntry32W>() as u32;

            if Process32FirstW(snap, &mut entry) != 0 {
                loop {
                    pairs.push((entry.th32_process_id, entry.th32_parent_process_id));
                    if Process32NextW(snap, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snap);
        }

        let mut tree = HashSet::new();
        tree.insert(root_pid);
        let mut changed = true;
        while changed {
            changed = false;
            for &(pid, ppid) in &pairs {
                if tree.contains(&ppid) && tree.insert(pid) {
                    changed = true;
                }
            }
        }
        tree.into_iter().collect()
    }

    /// Trims the Windows working set of `featherplay.exe` and all its WebView2 child processes.
    /// Returns the number of processes successfully trimmed.
    pub fn trim_process_tree() -> usize {
        let pids = collect_descendant_pids(std::process::id());
        let mut trimmed = 0usize;

        for pid in pids {
            unsafe {
                let handle = OpenProcess(
                    PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION,
                    0,
                    pid,
                );
                if handle.is_null() {
                    continue;
                }
                if SetProcessWorkingSetSize(handle, usize::MAX, usize::MAX) != 0 {
                    trimmed += 1;
                }
                CloseHandle(handle);
            }
        }

        trimmed
    }
}

/// Trims unused working-set memory across Featherplay and its WebView2 child processes.
pub fn trim_background_memory() -> usize {
    #[cfg(windows)]
    {
        let count = win32::trim_process_tree();
        log::info!("Background hibernate: trimmed Windows working sets across {count} processes");
        count
    }
    #[cfg(not(windows))]
    {
        0
    }
}
