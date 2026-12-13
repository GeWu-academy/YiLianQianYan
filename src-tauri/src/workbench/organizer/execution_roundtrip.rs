use super::*;
use crate::workbench::organizer::model::DesktopView;
use std::{cell::RefCell, path::Path, rc::Rc, sync::Arc};
use yilian_backend::app::state::AppServer;

#[derive(Clone)]
struct FixtureView(Rc<RefCell<DesktopView>>);

impl LayoutView for FixtureView {
    fn snapshot(&self, scope: &str) -> Result<Snapshot, String> {
        Snapshot::capture(self.0.borrow().clone(), scope)
    }

    fn apply_layout(&self, plan: &Proposal) -> Result<(), String> {
        let mut view = self.0.borrow_mut();
        if let Some(sort) = &plan.shell_sort {
            view.sort_columns = Some(sort.after.clone());
        } else {
            for icon in &mut view.icons {
                let entry = plan.entries.iter().find(|e| e.id == icon.id).unwrap();
                icon.screen = entry.after;
                icon.view = entry.after;
            }
        }
        Ok(())
    }
}

fn apply(owner: &Profile, view: &FixtureView, plan: &Proposal) -> Value {
    owner
        .store
        .save_proposal(
            &owner.active,
            &owner.key,
            &serde_json::to_value(plan).unwrap(),
        )
        .unwrap();
    let grant = owner
        .store
        .authorize(&owner.active, &owner.key, &plan.id, millis() as i64)
        .unwrap();
    let receipt = execute_authorized(owner, &grant, || Ok(view.clone()), || true).unwrap();
    assert_eq!(receipt["status"], "succeeded", "{receipt}");
    assert!(execute_authorized(owner, &grant, || Ok(view.clone()), || true).is_err());
    receipt
}

#[test]
fn persisted_preview_apply_readback_and_restore_for_manual_and_auto_arrange() {
    let backend = Arc::new(AppServer::new(Path::new(":memory:"), ".").unwrap());
    let active = backend
        .db
        .conn()
        .query_row(
            "SELECT scope FROM local_onboarding WHERE singleton=1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let owner = Profile {
        active,
        key: "fixture".into(),
        path: Default::default(),
        store: backend.desktop_organizer(),
    };
    for (auto, implicit) in [(false, false), (true, false), (true, true)] {
        let view=FixtureView(Rc::new(RefCell::new(serde_json::from_value(json!({
            "explorer_pid":1,"shell_window":1,"session":1,"view_origin":{"x":0,"y":0},"projection_valid":true,
            "auto_arrange":auto,"snap_to_grid":true,"spacing":{"x":100,"y":100},
            "monitors":[{"id":"synthetic","dpi":96,"work_area":{"x":0,"y":0,"width":200,"height":200}}],
            "sort_columns":[{"format_id":"b725f130-47ef-101a-a5f1-02608c9eebac","property_id":4,"direction":-1}],
            "reserved":[],"icons":[
                {"id":"z","title":"Z","category":"app","view":{"x":0,"y":0},"screen":{"x":0,"y":0}},
                {"id":"a","title":"A","category":"document","view":{"x":0,"y":100},"screen":{"x":0,"y":100}}
            ]
        })).unwrap())));
        if implicit {
            view.0.borrow_mut().sort_columns = Some(vec![]);
        }
        let initial = view.snapshot(&owner.key).unwrap();
        let rules = || serde_json::from_value(json!({"strategy":"by_name"})).unwrap();
        let proposal = planner::plan(&initial, rules()).unwrap();
        assert_eq!(proposal.shell_sort.is_some(), auto);
        let result = apply(&owner, &view, &proposal);
        let saved = owner
            .snapshot(result["receipt"]["source_snapshot_id"].as_str().unwrap())
            .unwrap();
        let observed = owner
            .snapshot(result["receipt"]["readback_snapshot_id"].as_str().unwrap())
            .unwrap();
        assert_ne!(saved.signature, observed.signature);
        if auto {
            assert_eq!(result["receipt"]["sort_readback"][0]["property_id"], 10);
        } else {
            assert_eq!(result["receipt"]["verified"], 2);
        }
        let restore = planner::restore(&observed, &saved, rules()).unwrap();
        apply(&owner, &view, &restore);
        assert_eq!(
            view.snapshot(&owner.key).unwrap().signature,
            initial.signature
        );
    }
    assert_eq!(
        owner
            .store
            .operations(&owner.active, &owner.key)
            .unwrap()
            .len(),
        6
    );
}
