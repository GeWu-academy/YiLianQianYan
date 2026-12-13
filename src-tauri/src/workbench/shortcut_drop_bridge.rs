use super::{
    organizer::folders,
    shortcut_drop::{self, DropEvent, Receiver, Registration},
    shortcuts,
};
use std::{
    cell::{Cell, RefCell},
    path::PathBuf,
    rc::Rc,
};
use tauri::{Emitter, EventTarget, WebviewWindow};
use windows::Win32::Foundation::HWND;

pub(super) async fn prepare_webview(window: &WebviewWindow) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |native| {
            use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller4;
            use windows::core::Interface;
            // The widget handles OLE itself. WebView2's browser file navigation
            // must release its drop target before registering our replacement.
            let result = unsafe {
                native
                    .controller()
                    .cast::<ICoreWebView2Controller4>()
                    .and_then(|controller| controller.SetAllowExternalDrop(false))
            };
            let _ = tx.send(result.map_err(super::strerr));
        })
        .map_err(super::strerr)?;
    rx.await.map_err(super::strerr)?
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum DropPage {
    Disabled,
    Origin,
    Destination,
}

struct Bridge {
    window: WebviewWindow,
    page: Rc<Cell<DropPage>>,
    launch_grids: Rc<RefCell<Vec<[i32; 4]>>>,
}
impl Receiver for Bridge {
    fn allow(&self, paths: &[PathBuf]) -> bool {
        folders::drop_armed(&self.window.as_ref().window())
            || ((self.page.get() != DropPage::Disabled || !self.launch_grids.borrow().is_empty())
                && shortcuts::all_desktop_drops(paths))
    }
    fn send(&self, event: DropEvent) -> bool {
        use serde_json::json;
        let (name, payload) = match event {
            DropEvent::Enter { paths, position } => (
                "tauri://drag-enter",
                json!({"paths":paths,"position":{"x":position.x,"y":position.y}}),
            ),
            DropEvent::Over { position } => (
                "tauri://drag-over",
                json!({"position":{"x":position.x,"y":position.y}}),
            ),
            DropEvent::Drop { paths, position } => {
                // The origin accepts hovering so it can turn a page. Only the
                // destination or an explicitly armed folder can finish a drop.
                if self.page.get() != DropPage::Destination
                    && !folders::drop_armed(&self.window.as_ref().window())
                    && !self
                        .launch_grids
                        .borrow()
                        .iter()
                        .any(|&[left, top, right, bottom]| {
                            (left..right).contains(&position.x)
                                && (top..bottom).contains(&position.y)
                        })
                {
                    return false;
                }
                folders::stage_drop(&self.window.as_ref().window(), &paths);
                (
                    "tauri://drag-drop",
                    json!({"paths":paths,"position":{"x":position.x,"y":position.y}}),
                )
            }
            DropEvent::Leave => ("tauri://drag-leave", json!({})),
        };
        self.window
            .emit_to(EventTarget::window(self.window.label()), name, payload)
            .is_ok()
    }
}
pub(super) struct Targets {
    registration: Registration,
    page: Rc<Cell<DropPage>>,
    launch_grids: Rc<RefCell<Vec<[i32; 4]>>>,
}
impl Targets {
    #[cfg(all(debug_assertions, feature = "native-browser-fixture"))]
    pub(super) fn fixture_target(
        &self,
        hit: HWND,
    ) -> Option<windows::Win32::System::Ole::IDropTarget> {
        self.registration.fixture_target(hit)
    }
    pub(super) unsafe fn install(window: &WebviewWindow, board: HWND) -> Result<Self, String> {
        let page = Rc::new(Cell::new(DropPage::Disabled));
        let launch_grids = Rc::new(RefCell::new(Vec::new()));
        let receiver = Bridge {
            window: window.clone(),
            page: page.clone(),
            launch_grids: launch_grids.clone(),
        };
        let registration = shortcut_drop::register(board, Rc::new(receiver))?;
        Ok(Self {
            registration,
            page,
            launch_grids,
        })
    }
    pub(super) fn update(&mut self, active: bool, private_page: bool, launch_grids: Vec<[i32; 4]>) {
        self.launch_grids.replace(launch_grids);
        self.page.set(match (active, private_page) {
            (false, _) => DropPage::Disabled,
            (true, false) => DropPage::Origin,
            (true, true) => DropPage::Destination,
        });
        // WebView2 may create additional child HWNDs after its initial navigation.
        unsafe { self.registration.refresh() }
    }
}
