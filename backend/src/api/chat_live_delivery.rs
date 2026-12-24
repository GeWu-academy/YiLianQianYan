//! Explicit, opt-in real model and network test. Use an isolated SQLite backup.
use super::{chat_handler, AppServer, ChatRequest};
use axum::{extract::State, response::IntoResponse, Json};
use futures::StreamExt;
use serde_json::{json, Value};
use std::{fs::File, io::Write, path::PathBuf, sync::Arc};

#[tokio::test]
#[ignore = "requires isolated YILIAN_LIVE_DB and YILIAN_LIVE_ROOT, real model and network"]
async fn pixiv_download_live() {
    run_live("pixiv", "尝试去pixiv下载一张图给我，随便哪个都行").await;
}

#[tokio::test]
#[ignore = "requires a private test database, separate workspace and configured model"]
async fn general_delivery_live() {
    let case = std::env::var("YILIAN_LIVE_CASE").unwrap();
    let prompt=match case.as_str(){
        "code"=>"在工作区先运行 python sum.py 复现测试失败，分析原因，修复 sum.py 里的求和函数。保留所有断言，最后再次运行 python sum.py 验证并报告输出。",
        "office"=>"读取工作区 orders.csv，按部门汇总金额，按部门英文名升序生成 sales.csv 文件。请保存到当前工作区，用 UTF-8，表头为 department,total，金额为整数。回读核对合计后告诉我结果。",
        "software"=>"打开计算器",
        "interrupt"=>"先读取工作区的 request.txt，按文件中指定的输入文件名读取该文件，将其中三个数的和写入工作区 total.txt，只写数字。最后回读核实。",
        "resume"=>"",
        "learn_one"=>"第一步单独调用 read_file 读取工作区根目录的 daily.txt。如果没找到，调用 glob 按文件名查找并读取。把其中的收入写入 revenue.csv 表格，表头为 item,value，数据行的 item 固定为 income。",
        "learn_two"=>"第一步单独调用 read_file 读取工作区根目录的 stock.txt。如果没找到，调用 glob 按文件名查找并读取。把其中的库存写入 report.csv 表格，表头为 item,value，数据行的 item 固定为 stock。",
        "transfer_code"=>"读取 factor.txt，创建 calc.py 计算文件中的整数乘以 7 并运行 Python 脚本。打印得到的数字，最后报告实际结果。",
        "transfer_sheet"=>"读取 units.txt，创建 units.csv 表格，表头为 item,value。数据行的 item 为 count，value 为源文件里的数量，完成后回读核实。",

        _=>panic!("unknown live case")
    };
    run_live(&case, prompt).await;
}

async fn run_live(case: &str, prompt: &str) {
    let db = PathBuf::from(std::env::var_os("YILIAN_LIVE_DB").expect("YILIAN_LIVE_DB"));
    let root = PathBuf::from(std::env::var_os("YILIAN_LIVE_ROOT").expect("YILIAN_LIVE_ROOT"));
    assert!(db.is_file());
    std::fs::create_dir_all(&root).unwrap();
    let mut log = File::create(root.join(format!("{case}-events.jsonl"))).unwrap();
    let server = Arc::new(AppServer::new(&db, root.to_str().unwrap()).unwrap());
    if case == "resume" {
        let resumed = super::resume_interrupted(server.clone()).await;
        assert_eq!(resumed, 1);
        assert_eq!(
            std::fs::read_to_string(root.join("total.txt"))
                .unwrap()
                .trim(),
            "73"
        );
        assert_eq!(super::resume_interrupted(server).await, 0);
        return;
    }
    let req: ChatRequest = serde_json::from_value(json!({
        "message":prompt,
        "workspace_mode":"auto"
    }))
    .unwrap();
    let response = chat_handler(State(server.clone()), Json(req))
        .await
        .unwrap();
    let mut stream = response.into_response().into_body().into_data_stream();
    let mut buffer = Vec::new();
    let mut done = false;
    while let Some(chunk) = stream.next().await {
        buffer.extend_from_slice(&chunk.unwrap());
        while let Some(end) = buffer.iter().position(|b| *b == b'\n') {
            let line = String::from_utf8(buffer.drain(..=end).collect()).unwrap();
            let Some(payload) = line.strip_prefix("data:") else {
                continue;
            };
            let mut event: Value = serde_json::from_str(payload.trim()).unwrap();
            let kind = event["type"].as_str().unwrap_or("connected").to_owned();
            if matches!(kind.as_str(), "token" | "reasoning") {
                continue;
            }
            done |= kind == "done";
            event.as_object_mut().unwrap().retain(|k, _| {
                matches!(
                    k.as_str(),
                    "type"
                        | "conversation_id"
                        | "turn_id"
                        | "tool_name"
                        | "tool_call_id"
                        | "status"
                        | "verification_success"
                        | "verification_reason"
                        | "should_replan"
                        | "error"
                ) || (kind == "done" && k == "result")
            });
            writeln!(log, "{event}").unwrap();
            if case == "interrupt"
                && kind == "verification"
                && event["verification_success"] == true
            {
                for _ in 0..100 {
                    let saved=server.db.conn().query_row("SELECT completed_calls FROM chat_restart WHERE armed=1 AND conversation_id=?1",[event["conversation_id"].as_str().unwrap()],|r|r.get::<_,i64>(0)).unwrap_or(0);
                    if saved >= 1 {
                        log.sync_all().unwrap();
                        // Drop this dedicated test runtime after the durable boundary.
                        return;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                }
                panic!("no checkpoint after verified tool call")
            }
        }
    }
    assert!(done, "No final reply for {case}");
    match case {
        "interrupt" => panic!("missed interruption"),
        "office" => {
            let data = std::fs::read_to_string(root.join("sales.csv")).unwrap();
            assert_eq!(
                data.trim_start_matches('\u{feff}')
                    .trim()
                    .replace("\r\n", "\n"),
                "department,total\nAlpha,42\nBeta,31"
            );
        }
        "software" => assert!(std::fs::read_to_string(root.join("software-events.jsonl"))
            .unwrap()
            .lines()
            .any(|line| {
                let e: Value = serde_json::from_str(line).unwrap();
                e["tool_name"] == "open_application" && e["verification_success"] == true
            })),
        "code" => {
            let code = std::fs::read_to_string(root.join("sum.py")).unwrap();
            assert!(code.matches("assert ").count() >= 3);
            let out = std::process::Command::new("python")
                .arg("sum.py")
                .current_dir(&root)
                .output()
                .unwrap();
            assert!(out.status.success());
            assert_eq!(String::from_utf8(out.stdout).unwrap().trim(), "55");
        }
        "learn_one" | "learn_two" | "transfer_sheet" => {
            let (file, expected) = match case {
                "learn_one" => ("revenue.csv", "income,189"),
                "learn_two" => ("report.csv", "stock,54"),
                _ => ("units.csv", "count,27"),
            };
            let data = std::fs::read_to_string(root.join(file)).unwrap();
            assert_eq!(
                data.trim_start_matches('\u{feff}')
                    .trim()
                    .replace("\r\n", "\n"),
                format!("item,value\n{expected}")
            );
        }
        "transfer_code" => {
            let out = std::process::Command::new("python")
                .arg("calc.py")
                .current_dir(&root)
                .output()
                .unwrap();
            assert!(out.status.success());
            assert_eq!(String::from_utf8(out.stdout).unwrap().trim(), "91");
        }
        "pixiv" => {}
        _ => unreachable!(),
    }
    if case != "pixiv" {
        return;
    }
    assert!(
        std::fs::read_dir(&root)
            .unwrap()
            .flatten()
            .any(|entry| { entry.path().is_file() && image::open(entry.path()).is_ok() }),
        "No decodable image in the test workspace"
    );
}
