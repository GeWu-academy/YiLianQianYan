use super::hit;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    time::Duration,
};
use windows::Win32::{
    Foundation::{HWND, POINT},
    Graphics::Gdi::ScreenToClient,
    UI::WindowsAndMessaging::{GetSystemMetrics, IsChild, WindowFromPoint, SM_CXDRAG, SM_CYDRAG},
};

pub(super) enum Work {
    Inspect {
        list: usize,
        point: POINT,
        reply: mpsc::SyncSender<bool>,
    },
    Open(POINT),
    MiddleClick {
        origin: POINT,
        point: POINT,
    },
    Dismiss,
    Wheel(i16),
    IconWheel(i16),
    DragStart {
        list: usize,
        origin: POINT,
    },
    DragEnd,
}

#[derive(Default)]
pub(super) struct DragSource {
    enabled: Arc<AtomicBool>,
    start: Option<(HWND, POINT)>,
    sent: bool,
}

impl DragSource {
    pub(super) fn new(enabled: Arc<AtomicBool>) -> Self {
        Self {
            enabled,
            ..Default::default()
        }
    }
    pub(super) unsafe fn press(&mut self, board: HWND, point: POINT) {
        if self.enabled.load(Ordering::Relaxed) {
            self.start = match hit::target(board, point) {
                Some(hit::Target::IconList(list)) => Some((list, point)),
                _ => None,
            };
        }
    }
    pub(super) unsafe fn moved(&mut self, point: POINT, work: &mpsc::Sender<Work>) {
        if let Some((list, origin)) = self.start {
            if origin.x.abs_diff(point.x) >= GetSystemMetrics(SM_CXDRAG) as u32
                || origin.y.abs_diff(point.y) >= GetSystemMetrics(SM_CYDRAG) as u32
            {
                self.start = None;
                self.sent = work
                    .send(Work::DragStart {
                        list: list.0 as usize,
                        origin,
                    })
                    .is_ok();
            }
        }
    }
    pub(super) fn release(&mut self, work: &mpsc::Sender<Work>) {
        self.start = None;
        if std::mem::take(&mut self.sent) {
            let _ = work.send(Work::DragEnd);
        }
    }
}

pub(super) struct Handler {
    pub(super) drag_source: DragSource,
    pub(super) board: HWND,
    pub(super) work: mpsc::Sender<Work>,
    pub(super) pressed: Option<POINT>,
    pub(super) middle: super::MiddleClick,
    pub(super) menu_open: Arc<AtomicBool>,
    pub(super) wheel_enabled: Arc<AtomicBool>,
    pub(super) icon_wheel_enabled: Arc<AtomicBool>,
}

impl Handler {
    pub(super) unsafe fn middle_button(&self, point: POINT, down: bool, plain: bool) {
        if !plain
            || self.menu_open.load(Ordering::Relaxed)
            || self.pressed.is_some()
            || self.drag_source.start.is_some()
            || self.drag_source.sent
            || hit::target(self.board, point).is_none()
        {
            self.middle.cancel();
        } else if down {
            self.middle.start(point);
        } else if let Some(origin) = self.middle.finish(point) {
            // Unlike a context menu, this shortcut never has to swallow a button.
            // Leave the Explorer accessibility calls to the worker without blocking input.
            let _ = self.work.send(Work::MiddleClick { origin, point });
        }
    }

    pub(super) unsafe fn wheel(&self, point: POINT, delta: i16, icons: bool) -> bool {
        let (enabled, action) = if icons {
            (&self.icon_wheel_enabled, Work::IconWheel(delta))
        } else {
            (&self.wheel_enabled, Work::Wheel(delta))
        };
        delta != 0
            && enabled.load(Ordering::Relaxed)
            && !self.menu_open.load(Ordering::Relaxed)
            && hit::wheel_target(self.board, point)
            && self.work.send(action).is_ok()
    }
    pub(super) unsafe fn dismiss_if_outside(&self, point: POINT) {
        if self.menu_open.load(Ordering::Relaxed) {
            let hit = WindowFromPoint(point);
            if hit != self.board && !IsChild(self.board, hit).as_bool() {
                let _ = self.work.send(Work::Dismiss);
            }
        }
    }

    pub(super) unsafe fn press(&mut self, point: POINT, shift: bool) -> bool {
        let work = &self.work;
        self.pressed = (!shift
            && match hit::target(self.board, point) {
                Some(hit::Target::Background) => true,
                Some(hit::Target::IconList(list)) => {
                    let (reply, result) = mpsc::sync_channel(1);
                    work.send(Work::Inspect {
                        list: list.0 as usize,
                        point,
                        reply,
                    })
                    .is_ok()
                        && result
                            .recv_timeout(Duration::from_millis(65))
                            .unwrap_or(false)
                }
                None => false,
            })
        .then_some(point);
        self.pressed.is_some()
    }

    pub(super) unsafe fn release(&mut self, point: POINT) -> bool {
        let Some(mut origin) = self.pressed.take() else {
            return false;
        };
        if origin.x.abs_diff(point.x) <= GetSystemMetrics(SM_CXDRAG) as u32
            && origin.y.abs_diff(point.y) <= GetSystemMetrics(SM_CYDRAG) as u32
            && hit::target(self.board, point).is_some()
            && ScreenToClient(self.board, &mut origin).as_bool()
        {
            let _ = self.work.send(Work::Open(origin));
        }
        true
    }
}
