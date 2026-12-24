use super::*;
use serde_json::json;

#[test]
fn filters_then_deduplicates_in_file_order_and_groups_by_tuples() {
    let root = std::env::temp_dir().join(format!("composition-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    let mut rule=Summary::parse("读取 z.csv 和 a.csv，筛选 state in (active,returned) 且 amount>=0，按 id 去重，按 region、sku 分组统计记录数、总金额、最小值、最大值和 client 去重计数，按 total 降序生成 out.csv").unwrap();
    let src="region,sku,id,amount,state,client\nX,Y,1,1,void,b\nX,Y,1,9,active,b\nX,Y,2,3,returned,b\nX,Y,3,4,active,c\nY,X,4,2,active,d\n";
    for (file, data) in [
        ("z.csv", src),
        (
            "a.csv",
            "id,region,amount,state,client,sku\n1,X,555,active,d,Y\n5,Y,-8,returned,d,X\n",
        ),
    ] {
        std::fs::write(root.join(file), data).unwrap();
        rule.observe(&json!({"path":file}), &root);
    }
    let output = "region,sku,count,total,min,max,distinct_client\nX,Y,3,16,3,9,2\nY,X,1,2,2,2,1\n";
    std::fs::write(root.join("out.csv"), output).unwrap();
    rule.check(&root).unwrap();
    for wrong in [
        output.replace("3,9,2", "3,9,3"),
        output.replace("16,3", "16,2"),
        output.replace("3,9", "3,10"),
        output.replace("Y,X", "Y,Y"),
    ] {
        std::fs::write(root.join("out.csv"), wrong).unwrap();
        assert!(rule.check(&root).is_err());
    }
    for f in ["z.csv", "a.csv", "out.csv"] {
        std::fs::remove_file(root.join(f)).unwrap()
    }
    std::fs::remove_dir(root).unwrap();
}
#[test]
fn does_not_certify_unsupported_aggregations() {
    for term in ["加权", "前10名", "去重", "中位数", "关联"] {
        assert!(Summary::parse(&format!(
            "读取 a.csv，按 region 分组统计{term}总金额，生成 b.csv"
        ))
        .is_none());
    }
}
