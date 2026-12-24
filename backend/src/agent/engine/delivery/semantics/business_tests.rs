use super::*;
use serde_json::json;
#[test]
fn located_input_requires_unique_match_then_verified_read() {
    let mut s = Summary::parse("读 sample.csv 按 owner 分组统计订单数，生成 items.csv").unwrap();
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir_all(dir.join("nested")).unwrap();
    let p = dir.join("nested/sample.csv");
    std::fs::write(&p, "owner\nX").unwrap();
    let args = json!({"pattern":"**/*"});
    s.located(&args, "nested/sample.csv\nother/sample.csv", &dir);
    assert_eq!(s.inputs[0].0, PathBuf::from("sample.csv"));
    s.located(&args, "nested/sample.csv", &dir);
    assert!(s.inputs[0].1.is_none());
    assert!(s.reconciliation(&dir).is_none());
    s.observe(&json!({"path":p}), &dir);
    assert!(s.inputs[0].1.is_some());
    assert!(s.reconciliation(&dir).unwrap().contains("X"));
    std::fs::write(&p, "owner\nY").unwrap();
    assert!(s.reconciliation(&dir).is_none());
    std::fs::remove_file(p).unwrap();
    std::fs::remove_dir(dir.join("nested")).unwrap();
    std::fs::remove_dir(dir).unwrap();
}
#[test]
fn report_order_is_inherited_only_when_not_overridden() {
    let prev = "读取 data.csv，按 region 分组统计订单数，按 count 降序生成 out.csv";
    assert!(inherited_report_order(prev, "改为按 region 升序").is_none());
    let (key, desc) = inherited_report_order(prev, "其余规则不改，另存为 copy.csv").unwrap();
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir(&dir).unwrap();
    let path = Path::new("copy.csv");
    for (data, valid) in [("a,3\nb,12", false), ("b,12\na,3", true)] {
        std::fs::write(dir.join(path), format!("region,count\n{data}")).unwrap();
        assert_eq!(check_order(&dir, path, &key, desc).is_ok(), valid);
    }
    std::fs::remove_file(dir.join(path)).unwrap();
    std::fs::remove_dir(dir).unwrap();
}
#[test]
fn report_checks_each_group_and_row_products_with_unfamiliar_columns() {
    let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir(&root).unwrap();
    let mut s=Summary::parse("源表 source.csv，只统计 flag 为 ok 的行，按站点 zone 汇总时长 hours 和能耗 energy，energy=hours*power，按 energy 降序生成 out.csv").unwrap();
    std::fs::write(
        root.join("source.csv"),
        "zone,hours,power,flag\nB,1,4,ok\nB,3,2,ok\nA,2,1,ok\nA,4,10,skip",
    )
    .unwrap();
    s.observe(&json!({"path":"source.csv"}), &root);
    for (rows, pass) in [
        ("B,4,10", false),
        ("B,4,12\nA,2,2", false),
        ("B,4,10\nA,2,2", true),
    ] {
        std::fs::write(root.join("out.csv"), format!("zone,hours,energy\n{rows}")).unwrap();
        let result = s.check(&root);
        assert_eq!(result.is_ok(), pass, "{result:?}");
    }
    for f in ["source.csv", "out.csv"] {
        std::fs::remove_file(root.join(f)).unwrap();
    }
    std::fs::remove_dir(root).unwrap();
}
#[test]
fn multiple_conditions_and_measures_reject_partial_or_wrong_results() {
    let root = std::env::temp_dir().join(format!("metrics-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    let req="我需要 orders.csv 中 status=paid 且 amount>=10 的各地区订单统计，按 region 分组统计订单数、总金额和平均金额，按 total 降序生成 report.csv，表头为 region,count,total,average，平均值保留两位小数。";
    let mut s = Summary::parse(req).unwrap();
    std::fs::write(
        root.join("orders.csv"),
        "region,status,amount\nA,paid,10\nB,paid,15\nA,paid,10.01\nB,unpaid,1000\nB,paid,9.99\n",
    )
    .unwrap();
    s.observe(&json!({"path":"orders.csv"}), &root);
    for (body, err) in [
        ("A,2,20.01,10.01\nB,1,15,15", ""),
        ("A,2,20.01,10.00\nB,1,15,15", "平均值"),
        ("A,3,20.01,10.01\nB,1,15,15", "记录数"),
        ("A,2,20.01,10.01\nB,1,25,15", "合计"),
    ] {
        std::fs::write(
            root.join("report.csv"),
            format!("region,count,total,average\n{body}"),
        )
        .unwrap();
        if err.is_empty() {
            s.check(&root).unwrap()
        } else {
            assert!(s.check(&root).unwrap_err().contains(err))
        }
    }
    for name in ["orders.csv", "report.csv"] {
        std::fs::remove_file(root.join(name)).unwrap()
    }
    std::fs::remove_dir(root).unwrap()
}
#[test]
fn counts_sorted_by_group_name_are_settled_once() {
    let folder = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir(&folder).unwrap();
    let request =
        "把 orders.csv 里各地区的订单数整理成 counts.csv，按地区名升序，表头为 region,count。";
    let mut d = super::super::Delivery::new(request, Some("file_write"));
    std::fs::write(
        folder.join("orders.csv"),
        "region,amount\nNorth,5\nEast,7\nNorth,2",
    )
    .unwrap();
    let result = crate::tools::ToolResult::success("ok");
    d.observe(
        "read_file",
        &json!({"path":"orders.csv"}),
        &result,
        true,
        &folder,
    );
    std::fs::write(folder.join("counts.csv"), "region,count\nEast,1\nNorth,1").unwrap();
    d.observe(
        "write_file",
        &json!({"path":"counts.csv"}),
        &result,
        true,
        &folder,
    );
    assert!(d.report(&folder, request).is_none());
    std::fs::write(folder.join("counts.csv"), "region,count\nEast,1\nNorth,2").unwrap();
    d.observe(
        "edit_file",
        &json!({"path":"counts.csv"}),
        &result,
        true,
        &folder,
    );
    assert!(d.report(&folder, request).unwrap().contains("2 个分组"));
    assert!(d.report(&folder, &format!("{request}请继续分析")).is_none());
    for f in ["orders.csv", "counts.csv"] {
        std::fs::remove_file(folder.join(f)).unwrap();
    }
    std::fs::remove_dir(folder).unwrap();
}
#[test]
fn by_department_count_and_mean() {
    for (request, metric) in [
        (
            "我需要 sales.csv 各部门的订单数，整理成 report.csv",
            Metric::Count,
        ),
        (
            "我需要 sales.csv 各地区平均金额，输出为 report.csv",
            Metric::Mean,
        ),
    ] {
        assert!(Summary::parse(request).unwrap().plan.metrics == [metric]);
    }
}
