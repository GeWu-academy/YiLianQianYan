//! A synthetic Win32 conversation rendered in another process on a private
//! desktop. No WeChat discovery, system mouse input, network or clipboard.
#[path = "../../../workbench/tests/private_desktop.rs"]
mod private_desktop;
use super::*;
use std::{
    io::{BufRead, BufReader, Read, Write},
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, AtomicUsize, Ordering},
};
use windows::{
    core::{w, HSTRING, PCWSTR},
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        System::{
            LibraryLoader::GetModuleHandleW,
            StationsAndDesktops::{SetThreadDesktop, HDESK},
        },
        UI::WindowsAndMessaging::*,
    },
};

const CONTACT: &str = "受控联系人";
const MSG_TEXT: &str = "仅在本地测试";
const COUNT: u32 = WM_APP + 11;
const NO_REPLY: u32 = WM_APP + 12;
static ATTEMPTS: AtomicUsize = AtomicUsize::new(0);
static IGNORE: AtomicBool = AtomicBool::new(false);

unsafe fn child(
    parent: HWND,
    class: PCWSTR,
    title: &str,
    id: usize,
    [x, y, w, h]: [i32; 4],
    style: WINDOW_STYLE,
) -> HWND {
    CreateWindowExW(
        Default::default(),
        class,
        &HSTRING::from(title),
        WS_CHILD | WS_VISIBLE | style,
        x,
        y,
        w,
        h,
        Some(parent),
        Some(HMENU(id as _)),
        Some(GetModuleHandleW(None).unwrap().into()),
        None,
    )
    .unwrap()
}

unsafe fn bubble(list: HWND, index: usize) {
    child(
        list,
        w!("Static"),
        MSG_TEXT,
        500 + index,
        [265, 14 + index as i32 * 38, 160, 28],
        Default::default(),
    );
}

unsafe extern "system" fn procedure(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match message {
        COUNT => LRESULT(ATTEMPTS.load(Ordering::SeqCst) as isize),
        NO_REPLY => {
            IGNORE.store(true, Ordering::SeqCst);
            LRESULT(1)
        }
        WM_COMMAND if wparam.0 & 0xffff == 301 && wparam.0 >> 16 == 0 => {
            let n = ATTEMPTS.fetch_add(1, Ordering::SeqCst) + 1;
            if !IGNORE.load(Ordering::SeqCst) {
                let pane = GetParent(window).unwrap();
                let edit = GetDlgItem(Some(pane), 203).unwrap();
                let messages = GetDlgItem(Some(pane), 201).unwrap();
                let list = GetDlgItem(Some(messages), 202).unwrap();
                let _ = SetWindowTextW(edit, w!(""));
                bubble(list, n);
                // Model a virtualized list: the oldest duplicate scrolls out
                // on the second send while the previous tail stays visible.
                if n == 2 {
                    DestroyWindow(GetDlgItem(Some(list), 500).unwrap()).unwrap();
                }
            }
            LRESULT(0)
        }
        _ => DefWindowProcW(window, message, wparam, lparam),
    }
}

unsafe fn run_target() {
    let classes = [
        w!("mmui::MainWindow"),
        w!("mmui::ChatDetailView"),
        w!("mmui::MessageView"),
        w!("mmui::RecyclerListView"),
        w!("mmui::ChatInputToolbarRightView"),
    ];
    let module = GetModuleHandleW(None).unwrap();
    for class in classes {
        assert_ne!(
            RegisterClassW(&WNDCLASSW {
                lpfnWndProc: Some(procedure),
                hInstance: module.into(),
                lpszClassName: class,
                ..Default::default()
            }),
            0
        );
    }
    let root = CreateWindowExW(
        WS_EX_NOACTIVATE,
        classes[0],
        w!("Private chat test"),
        WS_POPUP | WS_VISIBLE,
        20,
        20,
        714,
        470,
        None,
        None,
        Some(module.into()),
        None,
    )
    .unwrap();
    for index in 0..85 {
        child(
            root,
            w!("Button"),
            &format!("测试项{index}"),
            800 + index,
            [
                5 + (index as i32 % 5) * 39,
                124 + (index as i32 / 5) * 18,
                38,
                16,
            ],
            Default::default(),
        );
    }
    child(
        root,
        w!("Button"),
        "深层查找验证",
        930,
        [5, 435, 170, 24],
        WINDOW_STYLE(BS_AUTOCHECKBOX as u32),
    );
    let contacts = child(
        root,
        w!("ListBox"),
        "",
        101,
        [4, 5, 184, 109],
        WINDOW_STYLE(LBS_NOTIFY as u32),
    );
    for label in ["其他人", CONTACT, "受控联系人同名后缀"] {
        let label = HSTRING::from(label);
        SendMessageW(
            contacts,
            LB_ADDSTRING,
            None,
            Some(LPARAM(label.as_ptr() as isize)),
        );
    }
    SendMessageW(contacts, LB_SETCURSEL, Some(WPARAM(0)), None);
    let pane = child(
        root,
        classes[1],
        "测试聊天",
        200,
        [208, 4, 490, 456],
        Default::default(),
    );
    let messages = child(
        pane,
        classes[2],
        "消息",
        201,
        [12, 53, 455, 215],
        Default::default(),
    );
    let list = child(
        messages,
        classes[3],
        "列表",
        202,
        [0, 0, 450, 204],
        Default::default(),
    );
    bubble(list, 0);
    child(
        pane,
        w!("Static"),
        CONTACT,
        205,
        [12, 12, 296, 24],
        Default::default(),
    );
    let edit = child(
        pane,
        w!("Edit"),
        "",
        203,
        [14, 290, 418, 58],
        WS_TABSTOP | WS_BORDER,
    );
    let toolbar = child(
        pane,
        classes[4],
        "工具栏",
        204,
        [290, 365, 154, 56],
        Default::default(),
    );
    child(
        toolbar,
        w!("Button"),
        "发送",
        301,
        [10, 8, 100, 36],
        WS_TABSTOP,
    );
    let raw = root.0 as usize;
    println!("fixture-window:{raw}:{}", edit.0 as usize);
    std::io::stdout().flush().unwrap();
    std::thread::spawn(move || {
        let _ = std::io::stdin().read(&mut [0u8]);
        let _ = PostMessageW(Some(HWND(raw as _)), WM_CLOSE, WPARAM(0), LPARAM(0));
    });
    let mut message = MSG::default();
    while IsWindow(Some(root)).as_bool() && GetMessageW(&mut message, None, 0, 0).0 > 0 {
        let _ = TranslateMessage(&message);
        DispatchMessageW(&message);
    }
}

#[test]
fn private_conversation_reads_back_one_click_without_replay_and_finds_late_controls() {
    let Some(desktop) = private_desktop::fixture("YiLianChatAdapter") else {
        return;
    };
    let handle = desktop.0 as usize;
    let test = std::thread::current().name().unwrap().to_owned();
    std::thread::spawn(move || unsafe {
        SetThreadDesktop(HDESK(handle as _)).unwrap();
        const TARGET: &str = "YILIAN_OWNED_CHAT_FIXTURE";
        if std::env::var_os(TARGET).is_some() {
            return run_target();
        }
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &test, "--nocapture"])
            .env(TARGET, "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let (hwnd, edit) = BufReader::new(child.stdout.as_mut().unwrap())
            .lines()
            .find_map(|line| {
                let line = line.unwrap();
                let (root, edit) = line.split_once("fixture-window:")?.1.split_once(':')?;
                Some((
                    HWND(root.parse::<usize>().ok()? as _),
                    HWND(edit.trim().parse::<usize>().ok()? as _),
                ))
            })
            .unwrap();
        let target = identity::read_identity(hwnd).unwrap();
        assert_eq!(target.pid, child.id());
        let mut edit_pid = 0;
        GetWindowThreadProcessId(edit, Some(&mut edit_pid));
        assert_eq!(edit_pid, child.id());
        let cancel = AtomicBool::new(false);
        let closing = AtomicBool::new(false);
        let clicked = || SendMessageW(hwnd, COUNT, None, None).0;
        let set_draft = |value: &str| {
            let text = HSTRING::from(value);
            assert_ne!(
                SendMessageW(edit, WM_SETTEXT, None, Some(LPARAM(text.as_ptr() as isize))).0,
                0
            );
        };
        let matches = super::super::find_controls(&target, "fixture", false, "查找").unwrap();
        assert_eq!(matches.len(), 1);
        assert!(
            matches[0].path.iter().any(|index| *index >= 64),
            "{:?}",
            matches[0].path
        );
        super::super::control(
            &target,
            &matches[0],
            "check",
            None,
            &cancel,
            &closing,
            &|| Ok(()),
        )
        .unwrap();
        let changed =
            super::super::find_controls(&target, "fixture2", false, "深层查找验证").unwrap();
        assert_eq!(changed[0].toggle_state.as_deref(), Some("on"));
        assert!(
            super::super::find_controls(&target, "no-content", false, MSG_TEXT)
                .unwrap()
                .is_empty()
        );
        assert!(
            super::super::find_controls(&target, "content", true, MSG_TEXT)
                .unwrap()
                .iter()
                .any(|item| item.visible_text.as_deref() == Some(MSG_TEXT))
        );
        let wrong = send(
            &target,
            "受控",
            MSG_TEXT,
            false,
            &cancel,
            &closing,
            &|| Ok(()),
        );
        assert_eq!(wrong.unwrap_err().code, "wechat_recipient_not_found");
        assert_eq!(clicked(), 0);
        let run = || {
            send(
                &target,
                CONTACT,
                MSG_TEXT,
                false,
                &cancel,
                &closing,
                &|| Ok(()),
            )
        };
        let mut stale = target.clone();
        stale.process_started_at += 1;
        assert_eq!(
            send(&stale, CONTACT, MSG_TEXT, false, &cancel, &closing, &|| Ok(
                ()
            ))
            .unwrap_err()
            .code,
            "target_changed"
        );
        assert_eq!(clicked(), 0);
        let _ = ShowWindowAsync(hwnd, SW_MINIMIZE);
        for _ in 0..50 {
            if IsIconic(hwnd).as_bool() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(IsIconic(hwnd).as_bool());
        let current = || {
            send(&target, CONTACT, MSG_TEXT, true, &cancel, &closing, &|| {
                Ok(())
            })
        };
        // The requested row exists but isn't selected. Current-chat mode must
        // refuse it, while an explicitly named recipient can select it.
        assert_eq!(current().unwrap_err().code, "wechat_target_changed");
        assert_eq!(clicked(), 0);
        let first = run().unwrap();
        assert!(!IsIconic(hwnd).as_bool());
        assert!(!first.reused_draft && first.editor_cleared && first.outgoing_verified);
        assert_eq!(
            (first.matched_before, first.matched_after, clicked()),
            (1, 2, 1)
        );
        set_draft("保留这份草稿");
        assert_eq!(run().unwrap_err().code, "wechat_draft_conflict");
        assert_eq!(clicked(), 1);
        let mut contents = [0u16; 64];
        let len = SendMessageW(
            edit,
            WM_GETTEXT,
            Some(WPARAM(contents.len())),
            Some(LPARAM(contents.as_mut_ptr() as isize)),
        )
        .0;
        assert_eq!(
            String::from_utf16_lossy(&contents[..len as usize]),
            "保留这份草稿"
        );
        set_draft(MSG_TEXT);
        let second = current().unwrap();
        assert!(second.reused_draft);
        assert_eq!(
            (second.matched_before, second.matched_after, clicked()),
            (2, 2, 2)
        );
        assert_eq!(
            second.append_evidence,
            Some(yilian_backend::software::WechatAppend::TailOverlap)
        );
        set_draft(MSG_TEXT);
        let cancelled = send(
            &target,
            CONTACT,
            MSG_TEXT,
            false,
            &cancel,
            &closing,
            &|| {
                cancel.store(true, Ordering::Release);
                Ok(())
            },
        );
        assert_eq!(cancelled.unwrap_err().code, "cancelled");
        cancel.store(false, Ordering::Release);
        assert_eq!(clicked(), 2);
        let pane = GetDlgItem(Some(hwnd), 200).unwrap();
        let toolbar = GetDlgItem(Some(pane), 204).unwrap();
        let send_button = GetDlgItem(Some(toolbar), 301).unwrap();
        let mut button_rect = windows::Win32::Foundation::RECT::default();
        GetWindowRect(send_button, &mut button_rect).unwrap();
        let point = windows::Win32::Foundation::POINT {
            x: (button_rect.left + button_rect.right) / 2,
            y: (button_rect.top + button_rect.bottom) / 2,
        };
        assert_eq!(WindowFromPoint(point), send_button);
        let overlay = CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOPMOST,
            w!("BUTTON"),
            w!("Private overlay"),
            WS_POPUP | WS_VISIBLE,
            button_rect.left,
            button_rect.top,
            button_rect.right - button_rect.left,
            button_rect.bottom - button_rect.top,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(WindowFromPoint(point), overlay);
        let obscured = run().unwrap_err();
        DestroyWindow(overlay).unwrap();
        assert_eq!(obscured.code, "wechat_send_obscured");
        assert_eq!(clicked(), 2, "an overlay cannot redirect a send click");
        SendMessageW(hwnd, NO_REPLY, None, None);
        assert_eq!(run().unwrap_err().code, "result_unknown");
        assert_eq!(
            clicked(),
            3,
            "an unconfirmed click is never dispatched twice"
        );
        let list = GetDlgItem(Some(hwnd), 101).unwrap();
        let duplicate = HSTRING::from(CONTACT);
        let index = SendMessageW(
            list,
            LB_ADDSTRING,
            None,
            Some(LPARAM(duplicate.as_ptr() as isize)),
        )
        .0;
        assert!(index >= 0);
        assert_eq!(run().unwrap_err().code, "wechat_ambiguous_recipient");
        assert_eq!(
            clicked(),
            3,
            "an ambiguous recipient is never selected or sent to"
        );
        drop(child.stdin.take());
        assert!(child.wait().unwrap().success());
    })
    .join()
    .unwrap();
}
