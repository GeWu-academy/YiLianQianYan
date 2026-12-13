use super::*;
use serde_json::json;

#[test]
fn snapshot_history_is_scoped_and_append_only() {
    let mut conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA).unwrap();
    let first = json!({"id":"first","captured_at":10,"signature":"a","view":{"icons":[1]}});
    let second = json!({"id":"second","captured_at":20,"signature":"b","view":{"icons":[]}});
    save_snapshot(&mut conn, "scope-a", &first).unwrap();
    save_snapshot(&mut conn, "scope-a", &second).unwrap();
    assert_eq!(list_snapshots(&conn, "scope-a").unwrap().len(), 2);
    assert!(list_snapshots(&conn, "scope-b").unwrap().is_empty());
    assert_eq!(load_snapshot(&conn, "scope-a", "first").unwrap(), first);
    assert!(load_snapshot(&conn, "scope-b", "first").is_err());
    let mut changed = first;
    changed["signature"] = json!("broken");
    assert!(save_snapshot(&mut conn, "scope-a", &changed).is_err());
    clear_snapshots(&mut conn, "scope-b").unwrap();
    assert_eq!(list_snapshots(&conn, "scope-a").unwrap().len(), 2);
    clear_snapshots(&mut conn, "scope-a").unwrap();
    assert!(list_snapshots(&conn, "scope-a").unwrap().is_empty());
}

#[test]
fn grants_are_single_use_and_revoke_is_scoped() {
    let mut conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA).unwrap();
    let proposal = json!({"id":"proposal","signature":"view","expires_at":5000,"entries":[]});
    save_proposal(&mut conn, "a", &proposal).unwrap();
    let grant = authorize(&mut conn, "a", "proposal", 100).unwrap();
    assert!(consume(&mut conn, "b", &grant, 101).is_err());
    revoke(&mut conn, "b").unwrap();
    assert_eq!(consume(&mut conn, "a", &grant, 102).unwrap(), proposal);
    assert!(consume(&mut conn, "a", &grant, 103).is_err());
    let next = authorize(&mut conn, "a", "proposal", 104).unwrap();
    revoke(&mut conn, "a").unwrap();
    assert!(consume(&mut conn, "a", &next, 105).is_err());
    assert!(authorize(&mut conn, "a", "proposal", 6000).is_err());
}

#[test]
fn deleting_one_folder_preserves_the_source_and_other_reference() {
    let parent = std::env::temp_dir().join(format!("yilian-organizer-ref-{}", Uuid::new_v4()));
    std::fs::create_dir(&parent).unwrap();
    let file = parent.join("source.txt");
    std::fs::write(&file, b"reference source").unwrap();
    let server = Arc::new(AppServer::new(std::path::Path::new(":memory:"), ".").unwrap());
    let profile = desktop_workbench::scope(&server.db.conn()).unwrap();
    let store = server.desktop_organizer();
    let a = store.create_folder(&profile, "学习").unwrap();
    let b = store.create_folder(&profile, "开发").unwrap();
    let reference = Reference {
        id: "file".into(),
        title: "source".into(),
        path: file.to_string_lossy().into_owned(),
        identity: "sample".into(),
        kind: "local".into(),
    };
    store.attach(&profile, &a, &reference).unwrap();
    store.attach(&profile, &b, &reference).unwrap();
    assert!(store.references("another profile", &a).is_err());
    store.delete_folder(&profile, &a).unwrap();
    assert!(store.references(&profile, &a).is_err());
    assert_eq!(
        store.references(&profile, &b).unwrap()[0].path,
        reference.path
    );
    assert_eq!(std::fs::read(&file).unwrap(), b"reference source");
    std::fs::remove_file(&file).unwrap();
    std::fs::remove_dir(&parent).unwrap();
}

#[test]
fn internal_workflow_references_revalidate_the_current_profile_and_scope() {
    let server = Arc::new(AppServer::new(std::path::Path::new(":memory:"), ".").unwrap());
    let profile = desktop_workbench::scope(&server.db.conn()).unwrap();
    server.db.conn().execute("INSERT INTO workflow_graphs(id,name,schema_version,definition_json) VALUES('graph-test','测试图',1,'{}')",[]).unwrap();
    let store = server.desktop_organizer();
    let folder = store.create_folder(&profile, "工作流入口").unwrap();
    assert!(store
        .attach_product("other", &folder, "workflow", "graph-test")
        .is_err());
    store
        .attach_product(&profile, &folder, "workflow", "graph-test")
        .unwrap();
    let reference = store.references(&profile, &folder).unwrap().remove(0);
    assert_eq!(
        store.product_route(&profile, &reference).unwrap(),
        "/capabilities?category=workflow&workflow=graph-test"
    );
    server
        .db
        .conn()
        .execute("DELETE FROM workflow_graphs WHERE id='graph-test'", [])
        .unwrap();
    assert!(store.product_route(&profile, &reference).is_err());
}
