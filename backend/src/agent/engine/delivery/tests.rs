use super::*;
use serde_json::json;
#[test]
fn masked_interpreter_failure_and_waited_process() {
    let root = std::env::temp_dir();
    let name = format!("total_{}.py", uuid::Uuid::new_v4().simple());
    let path = root.join(&name);
    std::fs::write(&path, "print(55)").unwrap();
    let mut d = Delivery::new(&format!("修复 {name} 并运行，输出55"), None);
    assert!(d.execution_failed("EXIT=1\nTraceback (most recent call last)"));
    assert!(d.execution_failed("EXIT=\n[stderr]"));
    let args = json!({"command":format!("$p=Start-Process python.exe -ArgumentList '{name}' -Wait -PassThru; $p.ExitCode")});
    d.observe(
        "bash",
        &args,
        &ToolResult::success("EXIT_CODE=0\n55"),
        true,
        &root,
    );
    assert_eq!(d.check(&root), Ok(true));
    std::fs::remove_file(path).unwrap();
}
#[test]
fn script_run_is_bound_to_the_checked_version() {
    let name = format!("sum_{}.py", uuid::Uuid::new_v4().simple());
    let root = std::env::temp_dir();
    let path = root.join(&name);
    std::fs::write(&path, "print(55)").unwrap();
    let mut d = Delivery::new(&format!("修复 {name}，运行 python -m unittest 测试"), None);
    let ok = ToolResult::success("Ran 1 test\nOK");
    d.observe(
        "bash",
        &json!({"command":format!("Get-Content {name}")}),
        &ok,
        true,
        &root,
    );
    assert!(d.check(&root).is_err());
    let args = json!({"command":"python -m unittest"});
    d.observe(
        "bash",
        &args,
        &ToolResult::success("FAILED (errors=1)"),
        true,
        &root,
    );
    assert!(d.check(&root).is_err());
    d.observe("bash", &args, &ok, true, &root);
    assert_eq!(d.check(&root), Ok(true));
    std::fs::write(&path, "print(42)").unwrap();
    assert!(d.check(&root).is_err());
    let mut d=Delivery::new(&format!("在工作区先运行 python {name} 复现测试失败，分析原因，修复 {name} 里的求和函数。保留所有断言，最后再次运行 python {name} 验证并报告输出。"),None);
    std::fs::write(&path, "assert 1+1==2\nprint('ok')").unwrap();
    d.observe(
        "bash",
        &json!({"command":format!("python {name}")}),
        &ToolResult::success("ok"),
        true,
        &root,
    );
    assert_eq!(d.check(&root), Ok(true));
    std::fs::remove_file(path).unwrap();
}

#[test]
fn avoid_duplicate_output_beside_an_input() {
    let d = Delivery::new("读取 units.txt，创建 units.csv 表格", None);
    let root = std::env::temp_dir();
    assert!(d
        .before("write_file", &json!({"path":"records/units.csv"}), &root)
        .is_err());
    assert!(d
        .before("write_file", &json!({"path":"units.csv"}), &root)
        .is_ok());
}
#[test]
fn source_and_output_are_distinct() {
    let d=Delivery::new("读取工作区 orders.csv，按部门汇总金额，按部门英文名升序生成 sales.csv 文件。请保存到当前工作区，用 UTF-8，表头为 department,total，金额为整数。回读核对合计后告诉我结果。",None);
    assert_eq!(d.path, Some(PathBuf::from("sales.csv")));
    assert!(matches!(d.goal,Goal::Office{header:Some(h),..} if h=="department,total"));
}

#[test]
fn office_checks_receipt_and_rows() {
    let name = format!("sales_{}.csv", uuid::Uuid::new_v4().simple());
    let root = std::env::temp_dir();
    let path = root.join(&name);
    std::fs::write(&path, "name,sales\nA,2\nB,3").unwrap();
    let mut d = Delivery::new(&format!("创建 {name}，有 2 条数据"), Some("file_write"));
    assert!(d.check(&root).is_err());
    d.observe(
        "write_file",
        &json!({"path":name}),
        &ToolResult::success("written"),
        true,
        &root,
    );
    assert_eq!(d.check(&root), Ok(true));
    assert!(office(&path, b"name,sales\nA,2\nB", 2).is_err());
    assert!(office(&path, b"name,sales\nA,2", 2).is_err());
    assert!(office(&path, b"name,sales\n\"A,B\",2", 1).is_ok());
    assert!(office(Path::new("a.docx"), b"<html>not word</html>", 1).is_err());
    std::fs::remove_file(path).unwrap();
}

#[test]
fn launch_and_attachment_require_matching_receipts() {
    let root = Path::new(".");
    let mut d = Delivery::new("打开计算器", Some("desktop_launch"));
    d.observe(
        "open_application",
        &json!({"application":"记事本"}),
        &ToolResult::success("已打开 记事本，记事本 窗口已显示在桌面前台"),
        true,
        root,
    );
    assert!(d.check(root).is_err());
    d.observe(
        "open_application",
        &json!({"application":"calc.exe"}),
        &ToolResult::success("已打开 calc.exe，计算器 窗口已显示在桌面前台"),
        true,
        root,
    );
    assert_eq!(d.check(root), Ok(true));
    let mut doc = Delivery::new("生成 Word 文档", Some("create_document"));
    let args = json!({"format":"docx"});
    doc.observe(
        "create_document",
        &args,
        &ToolResult::success("已经生成"),
        true,
        root,
    );
    assert!(doc.check(root).is_err());
    doc.observe(
        "create_document",
        &args,
        &ToolResult::success_with_structured(
            "ok",
            Some(json!({"kind":"word_document","verified":true,"size":2048,"resource_id":"id"})),
        ),
        true,
        root,
    );
    assert_eq!(doc.check(root), Ok(true));
    assert_eq!(
        Delivery::new("如何修复 a.py 并执行", None).check(root),
        Ok(false)
    );
}
