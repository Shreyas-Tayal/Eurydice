//! Zero-dependency Windows Core Audio (`IMMDeviceEnumerator` + `IPolicyConfig`)
//! playback device enumeration and 1-click default audio output switching
//! (e.g., Headphones <-> Speakers) directly from Eurydice.

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct AudioOutputDevice {
    pub id: String,
    pub name: String,
    /// `"headphones"` | `"speakers"` | `"monitor"`
    pub kind: String,
    pub is_default: bool,
}

#[cfg(windows)]
fn classify_output_kind(name: &str, form_factor: Option<u32>) -> &'static str {
    let lower = name.to_ascii_lowercase();
    if lower.contains("headphone")
        || lower.contains("headset")
        || lower.contains("earphone")
        || lower.contains("earbud")
        || lower.contains("airpod")
        || lower.contains("buds")
        || lower.contains("hands-free")
        || lower.contains("wh-1000")
        || lower.contains("wf-1000")
    {
        return "headphones";
    }
    match form_factor {
        // EndpointFormFactor: Headphones = 3, Headset = 5
        Some(3) | Some(5) => "headphones",
        // DigitalAudioDisplayDevice (HDMI / DisplayPort monitor) = 9
        Some(9) => "monitor",
        _ => {
            if lower.contains("hdmi") || lower.contains("displayport") || lower.contains("monitor") {
                "monitor"
            } else {
                "speakers"
            }
        }
    }
}

#[cfg(windows)]
mod win32 {
    use super::{classify_output_kind, AudioOutputDevice};
    use std::ffi::c_void;
    use std::ptr::null_mut;

    const COINIT_MULTITHREADED: u32 = 0x0;
    const RPC_E_CHANGED_MODE: i32 = 0x8001_0106u32 as i32;
    const CLSCTX_ALL: u32 = 0x17;
    const E_RENDER: u32 = 0;
    const DEVICE_STATE_ACTIVE: u32 = 0x0000_0001;
    const E_CONSOLE: u32 = 0;
    const E_MULTIMEDIA: u32 = 1;
    const E_COMMUNICATIONS: u32 = 2;
    const STGM_READ: u32 = 0;
    const VT_UI4: u16 = 19;
    const VT_LPWSTR: u16 = 31;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct PropertyKey {
        fmtid: Guid,
        pid: u32,
    }

    #[repr(C)]
    pub(super) struct PropVariant {
        vt: u16,
        reserved1: u16,
        reserved2: u16,
        reserved3: u16,
        ptr: *mut c_void,
        extra: u64,
    }

    impl PropVariant {
        fn zeroed() -> Self {
            Self {
                vt: 0,
                reserved1: 0,
                reserved2: 0,
                reserved3: 0,
                ptr: null_mut(),
                extra: 0,
            }
        }
    }

    // CLSID_MMDeviceEnumerator: {BCDE0395-E52F-467C-8E3D-C4579291692E}
    const CLSID_MM_DEVICE_ENUMERATOR: Guid = Guid {
        data1: 0xBCDE_0395,
        data2: 0xE52F,
        data3: 0x467C,
        data4: [0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E],
    };

    // IID_IMMDeviceEnumerator: {A95664D2-9614-4F35-A746-DE8DB63617E6}
    const IID_IMM_DEVICE_ENUMERATOR: Guid = Guid {
        data1: 0xA956_64D2,
        data2: 0x9614,
        data3: 0x4F35,
        data4: [0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6],
    };

    // CLSID_CPolicyConfigClient: {870AF99C-171D-4F9E-AF0D-E63DF40C2BC9}
    const CLSID_POLICY_CONFIG_CLIENT: Guid = Guid {
        data1: 0x870A_F99C,
        data2: 0x171D,
        data3: 0x4F9E,
        data4: [0xAF, 0x0D, 0xE6, 0x3D, 0xF4, 0x0C, 0x2B, 0xC9],
    };

    // IID_IPolicyConfig: {F8679F50-850A-41CF-9C72-430F290290C8}
    const IID_IPOLICY_CONFIG: Guid = Guid {
        data1: 0xF867_9F50,
        data2: 0x850A,
        data3: 0x41CF,
        data4: [0x9C, 0x72, 0x43, 0x0F, 0x29, 0x02, 0x90, 0xC8],
    };

    // PKEY_Device_FriendlyName: {A45C254E-DF1C-4EFD-8020-67D146A850E0}, 14
    const PKEY_DEVICE_FRIENDLY_NAME: PropertyKey = PropertyKey {
        fmtid: Guid {
            data1: 0xA45C_254E,
            data2: 0xDF1C,
            data3: 0x4EFD,
            data4: [0x80, 0x20, 0x67, 0xD1, 0x46, 0xA8, 0x50, 0xE0],
        },
        pid: 14,
    };

    // PKEY_AudioEndpoint_FormFactor: {1DA5D803-D492-4EDD-8C23-E0C0FFEE7F0E}, 0
    const PKEY_AUDIO_ENDPOINT_FORM_FACTOR: PropertyKey = PropertyKey {
        fmtid: Guid {
            data1: 0x1DA5_D803,
            data2: 0xD492,
            data3: 0x4EDD,
            data4: [0x8C, 0x23, 0xE0, 0xC0, 0xFF, 0xEE, 0x7F, 0x0E],
        },
        pid: 0,
    };

    #[repr(C)]
    struct IUnknownVtbl {
        query_interface: *const c_void,
        add_ref: *const c_void,
        release: unsafe extern "system" fn(*mut c_void) -> u32,
    }

    #[repr(C)]
    struct IMMDeviceEnumeratorVtbl {
        base: IUnknownVtbl,
        enum_audio_endpoints: unsafe extern "system" fn(
            *mut c_void,
            u32,
            u32,
            *mut *mut IMMDeviceCollection,
        ) -> i32,
        get_default_audio_endpoint:
            unsafe extern "system" fn(*mut c_void, u32, u32, *mut *mut IMMDevice) -> i32,
    }

    #[repr(C)]
    struct IMMDeviceEnumerator {
        vtbl: *const IMMDeviceEnumeratorVtbl,
    }

    #[repr(C)]
    struct IMMDeviceCollectionVtbl {
        base: IUnknownVtbl,
        get_count: unsafe extern "system" fn(*mut c_void, *mut u32) -> i32,
        item: unsafe extern "system" fn(*mut c_void, u32, *mut *mut IMMDevice) -> i32,
    }

    #[repr(C)]
    struct IMMDeviceCollection {
        vtbl: *const IMMDeviceCollectionVtbl,
    }

    #[repr(C)]
    struct IMMDeviceVtbl {
        base: IUnknownVtbl,
        activate: *const c_void,
        open_property_store:
            unsafe extern "system" fn(*mut c_void, u32, *mut *mut IPropertyStore) -> i32,
        get_id: unsafe extern "system" fn(*mut c_void, *mut *mut u16) -> i32,
    }

    #[repr(C)]
    struct IMMDevice {
        vtbl: *const IMMDeviceVtbl,
    }

    #[repr(C)]
    struct IPropertyStoreVtbl {
        base: IUnknownVtbl,
        get_count: *const c_void,
        get_at: *const c_void,
        get_value:
            unsafe extern "system" fn(*mut c_void, *const PropertyKey, *mut PropVariant) -> i32,
    }

    #[repr(C)]
    struct IPropertyStore {
        vtbl: *const IPropertyStoreVtbl,
    }

    #[repr(C)]
    struct IPolicyConfigVtbl {
        base: IUnknownVtbl,
        // Slots 3..=12 (10 undocumented methods preceding SetDefaultEndpoint)
        _reserved: [*const c_void; 10],
        // Slot 13
        set_default_endpoint: unsafe extern "system" fn(*mut c_void, *const u16, u32) -> i32,
    }

    #[repr(C)]
    struct IPolicyConfig {
        vtbl: *const IPolicyConfigVtbl,
    }

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(pv_reserved: *mut c_void, dw_co_init: u32) -> i32;
        fn CoUninitialize();
        fn CoCreateInstance(
            rclsid: *const Guid,
            p_unk_outer: *mut c_void,
            dw_cls_context: u32,
            riid: *const Guid,
            ppv: *mut *mut c_void,
        ) -> i32;
        fn CoTaskMemFree(pv: *mut c_void);
        fn PropVariantClear(pvar: *mut PropVariant) -> i32;
    }

    struct ComScope {
        should_uninit: bool,
    }

    impl ComScope {
        fn init() -> Result<Self, String> {
            let hr = unsafe { CoInitializeEx(null_mut(), COINIT_MULTITHREADED) };
            if hr == 0 || hr == 1 {
                Ok(Self {
                    should_uninit: true,
                })
            } else if hr == RPC_E_CHANGED_MODE {
                Ok(Self {
                    should_uninit: false,
                })
            } else {
                Err(format!("CoInitializeEx failed: 0x{:08x}", hr as u32))
            }
        }
    }

    impl Drop for ComScope {
        fn drop(&mut self) {
            if self.should_uninit {
                unsafe { CoUninitialize() };
            }
        }
    }

    struct ComPtr<T>(*mut T);

    impl<T> ComPtr<T> {
        fn as_ptr(&self) -> *mut T {
            self.0
        }
    }

    impl<T> Drop for ComPtr<T> {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let vtbl = *(self.0 as *const *const IUnknownVtbl);
                    ((*vtbl).release)(self.0 as *mut c_void);
                }
            }
        }
    }

    unsafe fn wstr_to_string(ptr: *const u16) -> String {
        if ptr.is_null() {
            return String::new();
        }
        let mut len = 0usize;
        while *ptr.add(len) != 0 {
            len += 1;
            if len > 1024 {
                break;
            }
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len))
    }

    unsafe fn get_device_id(device: *mut IMMDevice) -> Option<String> {
        let mut id_ptr: *mut u16 = null_mut();
        let hr = ((*(*device).vtbl).get_id)(device as *mut c_void, &mut id_ptr);
        if hr < 0 || id_ptr.is_null() {
            return None;
        }
        let id = wstr_to_string(id_ptr);
        CoTaskMemFree(id_ptr as *mut c_void);
        if id.is_empty() {
            None
        } else {
            Some(id)
        }
    }

    unsafe fn get_device_name_and_form(device: *mut IMMDevice) -> (String, Option<u32>) {
        let mut store_ptr: *mut IPropertyStore = null_mut();
        let hr = ((*(*device).vtbl).open_property_store)(
            device as *mut c_void,
            STGM_READ,
            &mut store_ptr,
        );
        if hr < 0 || store_ptr.is_null() {
            return ("Audio Output".to_string(), None);
        }
        let store = ComPtr(store_ptr);

        let mut name = String::new();
        let mut pv_name = PropVariant::zeroed();
        if ((*(*store.as_ptr()).vtbl).get_value)(
            store.as_ptr() as *mut c_void,
            &PKEY_DEVICE_FRIENDLY_NAME,
            &mut pv_name,
        ) >= 0
        {
            if pv_name.vt == VT_LPWSTR && !pv_name.ptr.is_null() {
                name = wstr_to_string(pv_name.ptr as *const u16);
            }
            let _ = PropVariantClear(&mut pv_name);
        }

        let mut form_factor = None;
        let mut pv_form = PropVariant::zeroed();
        if ((*(*store.as_ptr()).vtbl).get_value)(
            store.as_ptr() as *mut c_void,
            &PKEY_AUDIO_ENDPOINT_FORM_FACTOR,
            &mut pv_form,
        ) >= 0
        {
            if pv_form.vt == VT_UI4 {
                form_factor = Some((pv_form.ptr as usize & 0xFFFF_FFFF) as u32);
            }
            let _ = PropVariantClear(&mut pv_form);
        }

        if name.trim().is_empty() {
            name = "Audio Output".to_string();
        }
        (name, form_factor)
    }

    pub fn list_outputs() -> Result<Vec<AudioOutputDevice>, String> {
        let _com = ComScope::init()?;
        unsafe {
            let mut raw_enum: *mut c_void = null_mut();
            let hr = CoCreateInstance(
                &CLSID_MM_DEVICE_ENUMERATOR,
                null_mut(),
                CLSCTX_ALL,
                &IID_IMM_DEVICE_ENUMERATOR,
                &mut raw_enum,
            );
            if hr < 0 || raw_enum.is_null() {
                return Err(format!("MMDeviceEnumerator failed: 0x{:08x}", hr as u32));
            }
            let enumerator = ComPtr(raw_enum as *mut IMMDeviceEnumerator);

            // Identify current default multimedia/console playback device
            let mut default_id: Option<String> = None;
            let mut raw_def: *mut IMMDevice = null_mut();
            if ((*(*enumerator.as_ptr()).vtbl).get_default_audio_endpoint)(
                enumerator.as_ptr() as *mut c_void,
                E_RENDER,
                E_MULTIMEDIA,
                &mut raw_def,
            ) >= 0
                && !raw_def.is_null()
            {
                let def_dev = ComPtr(raw_def);
                default_id = get_device_id(def_dev.as_ptr());
            }

            let mut raw_coll: *mut IMMDeviceCollection = null_mut();
            let hr = ((*(*enumerator.as_ptr()).vtbl).enum_audio_endpoints)(
                enumerator.as_ptr() as *mut c_void,
                E_RENDER,
                DEVICE_STATE_ACTIVE,
                &mut raw_coll,
            );
            if hr < 0 || raw_coll.is_null() {
                return Err(format!("EnumAudioEndpoints failed: 0x{:08x}", hr as u32));
            }
            let collection = ComPtr(raw_coll);

            let mut count: u32 = 0;
            let hr = ((*(*collection.as_ptr()).vtbl).get_count)(
                collection.as_ptr() as *mut c_void,
                &mut count,
            );
            if hr < 0 {
                return Err(format!("IMMDeviceCollection::GetCount failed: 0x{:08x}", hr as u32));
            }

            let mut out = Vec::with_capacity(count as usize);
            for i in 0..count {
                let mut raw_dev: *mut IMMDevice = null_mut();
                if ((*(*collection.as_ptr()).vtbl).item)(
                    collection.as_ptr() as *mut c_void,
                    i,
                    &mut raw_dev,
                ) < 0
                    || raw_dev.is_null()
                {
                    continue;
                }
                let dev = ComPtr(raw_dev);
                let Some(id) = get_device_id(dev.as_ptr()) else {
                    continue;
                };
                let (name, form_factor) = get_device_name_and_form(dev.as_ptr());
                let kind = classify_output_kind(&name, form_factor).to_string();
                let is_default = default_id.as_deref() == Some(id.as_str());
                out.push(AudioOutputDevice {
                    id,
                    name,
                    kind,
                    is_default,
                });
            }

            // Sort default device first, then alphabetically
            out.sort_by(|a, b| {
                b.is_default
                    .cmp(&a.is_default)
                    .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
            });
            Ok(out)
        }
    }

    pub fn set_default_output(device_id: &str) -> Result<(), String> {
        if device_id.trim().is_empty() {
            return Err("Audio device ID cannot be empty.".to_string());
        }
        let _com = ComScope::init()?;
        let wide_id: Vec<u16> = device_id.encode_utf16().chain(std::iter::once(0)).collect();

        unsafe {
            let mut raw_policy: *mut c_void = null_mut();
            let hr = CoCreateInstance(
                &CLSID_POLICY_CONFIG_CLIENT,
                null_mut(),
                CLSCTX_ALL,
                &IID_IPOLICY_CONFIG,
                &mut raw_policy,
            );
            if hr < 0 || raw_policy.is_null() {
                return Err(format!("IPolicyConfig failed: 0x{:08x}", hr as u32));
            }
            let policy = ComPtr(raw_policy as *mut IPolicyConfig);

            for role in [E_CONSOLE, E_MULTIMEDIA, E_COMMUNICATIONS] {
                let hr = ((*(*policy.as_ptr()).vtbl).set_default_endpoint)(
                    policy.as_ptr() as *mut c_void,
                    wide_id.as_ptr(),
                    role,
                );
                if hr < 0 {
                    return Err(format!(
                        "SetDefaultEndpoint(role={role}) failed: 0x{:08x}",
                        hr as u32
                    ));
                }
            }
            Ok(())
        }
    }
}

pub fn list_audio_outputs() -> Result<Vec<AudioOutputDevice>, String> {
    #[cfg(windows)]
    {
        win32::list_outputs()
    }
    #[cfg(not(windows))]
    {
        Ok(Vec::new())
    }
}

pub fn set_default_audio_output(device_id: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        win32::set_default_output(device_id)
    }
    #[cfg(not(windows))]
    {
        let _ = device_id;
        Err("Switching PC audio outputs is only supported on Windows.".to_string())
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn classifies_headphones_and_speakers() {
        assert_eq!(classify_output_kind("Headphones (Sony WH-1000XM5)", None), "headphones");
        assert_eq!(classify_output_kind("Realtek(R) Audio", Some(3)), "headphones");
        assert_eq!(classify_output_kind("Speakers (Realtek High Definition Audio)", Some(1)), "speakers");
        assert_eq!(classify_output_kind("DELL U2723QE (NVIDIA High Definition Audio)", Some(9)), "monitor");
    }

    #[test]
    fn propvariant_size_matches_win64() {
        #[cfg(target_pointer_width = "64")]
        assert_eq!(std::mem::size_of::<win32::PropVariant>(), 24);
    }
}
