use super::*;
use serde_json::json;
const REQUEST:&str="读取 east.csv 和 west.csv，仅保留 status=paid 的记录，按 region 分组汇总 amount，按 total 降序生成 result.csv 和 stats.json。表头为 region,total。JSON 为地区到汇总金额的映射。";
#[test]
fn business_values_filters_sort_and_both_outputs() {
    let root = std::env::temp_dir().join(format!("receipt-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    let write = |p: &str, s: &str| std::fs::write(root.join(p), s).unwrap();
    write(
        "east.csv",
        "region,status,amount\nA,paid,1.10\nB,paid,2\nA,unpaid,50\n",
    );
    write(
        "west.csv",
        "amount,status,region\n0.20,paid,A\n-0.1,paid,B\n",
    );
    write("result.csv", "region,total\nB,1.90\nA,1.30\n");
    write("stats.json", r#"{"A":1.30,"B":1.90}"#);
    let mut s = Summary::parse(REQUEST).unwrap();
    assert!(s.check(&root).unwrap_err().contains("read_file"));
    for p in ["east.csv", "west.csv"] {
        s.observe(&json!({"path":p}), &root);
    }
    s.check(&root).unwrap();
    write("result.csv", "region,total\nB,1.90\nA,51.30\n");
    assert!(s.check(&root).unwrap_err().contains("1.3"));
    write("result.csv", "region,total\nA,1.30\nB,1.90\n");
    assert!(s.check(&root).unwrap_err().contains("排序"));
    write("result.csv", "region,total\nB,1.90\n");
    assert!(s.check(&root).unwrap_err().contains("缺少分组"));
    write("result.csv", "region,total\nB,1.90\nB,1.90\n");
    assert!(s.check(&root).unwrap_err().contains("重复"));
    write("result.csv", "region,total\nB,1.90\nA,1.30\n");
    write("stats.json", r#"{"A":1.30,"B":2}"#);
    assert!(s.check(&root).unwrap_err().contains("JSON"));
    write("east.csv", "region,status,amount\nA,paid,2\n");
    assert!(s.check(&root).unwrap_err().contains("变动"));
    for file in ["east.csv", "west.csv", "result.csv", "stats.json"] {
        std::fs::remove_file(root.join(file)).unwrap();
    }
    std::fs::remove_dir(root).unwrap();
}
#[test]
fn decimal_and_quoted_fields() {
    assert_eq!(
        number("0.1").unwrap() + number("0.20").unwrap(),
        number("0.3").unwrap()
    );
    assert!(number("NaN").is_err());
    assert!(number("--7").is_err());
    assert_eq!(
        row(r#""A,B","C""D",1"#, ',').unwrap(),
        vec!["A,B", "C\"D", "1"]
    );
    assert!(Summary::parse("创建 sales.csv").is_none());
    assert!(
        Summary::parse("读取 sales.csv，按 name 汇总 price，计算平均值生成 report.csv").is_none()
    );
}
