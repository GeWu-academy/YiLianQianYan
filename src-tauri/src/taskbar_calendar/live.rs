//! Manual Windows QA. Only creates the companion window, with synthetic local
//! tasks. No real profile, Outlook account, tray, browser, or wallpaper window.
use super::*;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::Arc;
type Rendered = Arc<Mutex<std::collections::HashSet<String>>>;
#[tauri::command]
fn calendar_test_rendered(date: String, seen: tauri::State<'_, Rendered>) {
    if seen.lock().unwrap().insert(date.clone()) {
        println!("Rendered {date}");
    }
}

#[test]
#[ignore = "interactive Windows test: requires explicit permission to open Win+N and select dates"]
fn live_calendar_companion() {
    assert_eq!(std::env::var("YILIAN_CALENDAR_QA").as_deref(), Ok("1"));
    let dates = std::env::var("YILIAN_CALENDAR_QA_DATES").unwrap();
    let days = dates.split(',').collect::<Vec<_>>();
    assert!(days.len() >= 2);
    let tasks:Vec<_>=days.iter().enumerate().map(|(i,date)|json!({
        "id":i.to_string(), "title":format!("联动测试 · {}",date),
        "deadline":date,"date":date,"deadline_only":true,"before":false,"start":null,"minutes":0
    })).collect();
    let body=json!({"scope":"test","agenda":{"date":days[0],"revision":1,"done":0,"today":[],"upcoming":tasks}}).to_string();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for connection in listener.incoming().flatten() {
            let mut connection = connection;
            let mut buf = [0; 2048];
            if connection.read(&mut buf).is_ok()
                && buf.starts_with(b"GET /api/desktop/workbench/calendar ")
            {
                let _=write!(connection,"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",body.len(),body);
            }
        }
    });
    let seen = Arc::new(Mutex::new(std::collections::HashSet::<String>::new()));
    let result = seen.clone();
    let hidden = Arc::new(AtomicBool::new(false));
    let check_hidden = hidden.clone();
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    context.config_mut().identifier = "com.yilianqianyan.calendarqa".into();
    let app=tauri::Builder::default().any_thread()
        .manage(crate::ControlSessionState(uuid::Uuid::new_v4().to_string()))
        .manage(crate::DesktopBackendPort(Some(port)))
        .manage(crate::workbench::bridge::Transport::new().unwrap())
        .manage(Controller::default()).manage(seen)
        .invoke_handler(tauri::generate_handler![taskbar_calendar_read,taskbar_calendar_action,calendar_test_rendered])
        .setup(move|app|{
            let handle=app.handle().clone();
            start(handle.clone());
            std::thread::spawn(move ||{
                println!("READY");
                let start=std::time::Instant::now();
                let mut opened=false;
                while start.elapsed()<Duration::from_secs(16){
                    std::thread::sleep(Duration::from_millis(100));
                    let Some(win)=handle.get_webview_window(LABEL) else { continue };
                    let visible=win.hwnd().is_ok_and(|h|unsafe{windows::Win32::UI::WindowsAndMessaging::IsWindowVisible(h).as_bool()});
                    if !visible {
                        if opened && probe::shell().is_none(){
                            println!("Verified native window hidden");
                            hidden.store(true,Ordering::Release);
                            handle.exit(0);
                            return
                        }
                        continue
                    }
                    opened=true;
                    let state=handle.state::<Controller>();
                    let date=state.active.lock().unwrap().as_ref().and_then(|s|s.date.clone());
                    if let Some(date)=date.filter(|_|probe::shell().is_some()){
                        let _=win.eval(format!(r#"if(document.querySelector(".tc-item b")?.textContent==="联动测试 · {date}"&&document.querySelectorAll(".tc-item").length===1)window.__TAURI_INTERNALS__.invoke("calendar_test_rendered",{{date:"{date}"}})"#));
                    }
                }
                handle.exit(1);
            });
            Ok(())
        }).build(context).unwrap();
    let status = app.run_return(|_, _| {});
    assert_eq!(status, 0);
    assert!(
        check_hidden.load(Ordering::Acquire),
        "The window should hide before test exit"
    );
    let displayed = result.lock().unwrap();
    for date in days {
        assert!(displayed.contains(date), "Missing {date}");
    }
}
