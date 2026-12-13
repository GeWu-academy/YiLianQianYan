use std::mem::ManuallyDrop;
use windows::{
    core::Interface,
    Win32::{
        System::{
            Com::{CoCreateInstance, IServiceProvider, CLSCTX_LOCAL_SERVER},
            Variant::{VARIANT, VARIANT_0, VARIANT_0_0, VARIANT_0_0_0, VT_I4},
        },
        UI::Shell::{
            IShellBrowser, IShellView, IShellWindows, SID_STopLevelBrowser, ShellWindows,
            CSIDL_DESKTOP, SWC_DESKTOP, SWFO_NEEDDISPATCH,
        },
    },
};

pub(super) unsafe fn active() -> windows::core::Result<IShellView> {
    let windows: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_LOCAL_SERVER)?;
    let desktop = VARIANT {
        Anonymous: VARIANT_0 {
            Anonymous: ManuallyDrop::new(VARIANT_0_0 {
                vt: VT_I4,
                Anonymous: VARIANT_0_0_0 {
                    lVal: CSIDL_DESKTOP as i32,
                },
                ..Default::default()
            }),
        },
    };
    let dispatch = windows.FindWindowSW(
        &desktop,
        &VARIANT::default(),
        SWC_DESKTOP,
        &mut 0,
        SWFO_NEEDDISPATCH,
    )?;
    let provider: IServiceProvider = dispatch.cast()?;
    let browser: IShellBrowser = provider.QueryService(&SID_STopLevelBrowser)?;
    browser.QueryActiveShellView()
}
