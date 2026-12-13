use super::model::{millis, Bounds, Category, Icon, Point, Snapshot, SortColumn};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Strategy {
    MinimumMove,
    ByType,
    ByName,
    ByEdge,
    ByUsage,
}

#[derive(Deserialize)]
pub(crate) struct Rules {
    pub strategy: Strategy,
    #[serde(default)]
    pub locked: HashSet<String>,
    #[serde(default)]
    pub(super) protected: Vec<Bounds>,
    #[serde(default)]
    pub(super) manual: std::collections::BTreeMap<String, Point>,
    #[serde(default)]
    pub(super) suggested_groups: BTreeMap<String, u8>,
    #[serde(skip)]
    pub(super) recent: BTreeMap<String, (u64, i64)>,
}

#[derive(Debug, Deserialize, Serialize)]
pub(super) struct Entry {
    pub id: String,
    pub title: String,
    pub before: Point,
    pub after: Point,
    pub reason: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub(super) struct ShellSort {
    pub label: String,
    pub before: Vec<SortColumn>,
    pub after: Vec<SortColumn>,
    pub affected: usize,
}

#[derive(Debug, Deserialize, Serialize)]
pub(crate) struct Proposal {
    pub(super) id: String,
    pub(super) snapshot_id: String,
    pub(super) signature: String,
    pub(super) created_at: u64,
    pub(super) expires_at: u64,
    pub(super) moved: usize,
    pub(super) unchanged: usize,
    pub(super) warnings: Vec<String>,
    pub(super) entries: Vec<Entry>,
    pub(super) blocked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) shell_sort: Option<ShellSort>,
}

fn compare_names(left: &str, right: &str) -> std::cmp::Ordering {
    use windows::{core::HSTRING, Win32::UI::Shell::StrCmpLogicalW};
    // Explorer's natural comparison also orders numeric portions of display names.
    unsafe { StrCmpLogicalW(&HSTRING::from(left), &HSTRING::from(right)).cmp(&0) }
}

fn search(
    area: Bounds,
    spacing: Point,
    origin: Point,
    icon: &Icon,
    occupied: &[Bounds],
    strategy: Strategy,
) -> Option<Point> {
    let mut best = None;
    if area.width < spacing.x || area.height < spacing.y {
        return None;
    }
    // Candidate cells use the Shell view lattice. Rectangles are in physical pixels.
    let x0 = area.x + (origin.x - area.x).rem_euclid(spacing.x);
    let y0 = area.y + (origin.y - area.y).rem_euclid(spacing.y);
    for x in (x0..=area.right() - spacing.x).step_by(spacing.x as usize) {
        for y in (y0..=area.bottom() - spacing.y).step_by(spacing.y as usize) {
            let point = Point { x, y };
            let bounds = Bounds::at(point, spacing);
            if occupied.iter().any(|block| bounds.overlaps(*block)) {
                continue;
            }
            if matches!(
                strategy,
                Strategy::ByName | Strategy::ByType | Strategy::ByUsage
            ) {
                return Some(point);
            }
            let dx = i64::from(x) - i64::from(icon.screen.x);
            let dy = i64::from(y) - i64::from(icon.screen.y);
            let distance = (dx * dx + dy * dy) as u64;
            let edge_distance = (area.right() - spacing.x - x) as u64;
            let cost = (
                if matches!(strategy, Strategy::ByEdge) {
                    edge_distance
                } else {
                    0
                },
                distance,
            );
            if best.as_ref().is_none_or(|(score, _)| cost < *score) {
                best = Some((cost, point));
            }
        }
    }
    best.map(|(_, point)| point)
}

fn system_sort(
    snapshot: &Snapshot,
    after: Vec<SortColumn>,
    label: &str,
    rules: &Rules,
) -> Result<Proposal, String> {
    let before = snapshot.view.sort_columns.clone().ok_or(
        "Explorer 未提供当前排序列，无法保存原排序。可以在桌面右键「查看」中关闭自动排列后整理。",
    )?;
    if !rules.locked.is_empty()
        || !rules.protected.is_empty()
        || !rules.manual.is_empty()
        || !rules.suggested_groups.is_empty()
    {
        return Err(
            "Windows 自动排列作用于整张桌面。请取消单项锁定、手动位置和保护区，或切换为手动排列。"
                .into(),
        );
    }
    let blocked = before == after;
    let created_at = millis();
    Ok(Proposal {
        id: uuid::Uuid::new_v4().to_string(),
        snapshot_id: snapshot.id.clone(),
        signature: snapshot.signature.clone(),
        created_at,
        expires_at: created_at + 120_000,
        moved: 0,
        unchanged: 0,
        entries: vec![],
        blocked,
        warnings: if blocked {
            vec!["当前桌面已使用此排序。".into()]
        } else {
            Vec::new()
        },
        shell_sort: Some(ShellSort {
            label: label.into(),
            before,
            after,
            affected: snapshot.view.icons.len(),
        }),
    })
}

pub(super) fn plan(snapshot: &Snapshot, rules: Rules) -> Result<Proposal, String> {
    let view = &snapshot.view;
    if view.auto_arrange == Some(true)
        && matches!(rules.strategy, Strategy::ByName | Strategy::ByType)
    {
        let (property_id, label) = if matches!(rules.strategy, Strategy::ByName) {
            (10, "按名称升序")
        } else {
            (4, "按类型升序")
        };
        // PKEY_ItemNameDisplay and PKEY_ItemTypeText are defined in FMTID_Storage.
        let column = SortColumn {
            format_id: "b725f130-47ef-101a-a5f1-02608c9eebac".into(),
            property_id,
            direction: 1,
        };
        return system_sort(snapshot, vec![column], label, &rules);
    }
    if !view.projection_valid
        || view.spacing.x <= 0
        || view.spacing.y <= 0
        || view.monitors.is_empty()
    {
        return Err("当前视图无法与屏幕坐标对齐，只能读取图标，暂时无法预览排布。".into());
    }
    if rules.protected.len() > 32
        || rules
            .protected
            .iter()
            .any(|r| r.width <= 0 || r.height <= 0)
    {
        return Err("保护区尺寸无效。".into());
    }
    let mut warnings = Vec::new();
    if view.auto_arrange == Some(true) {
        warnings.push("Explorer 自动排列已开启，系统可能重新排列图标。");
    }
    if view.auto_arrange.is_none() || view.snap_to_grid.is_none() {
        warnings.push("无法读取部分 Explorer 排列设置。");
    }
    let is_locked =
        |icon: &Icon| rules.locked.contains(&icon.id) || icon.category == Category::Shell;
    let mut occupied: Vec<Bounds> = view
        .reserved
        .iter()
        .copied()
        .chain(rules.protected.iter().copied())
        .collect();
    // Ordered layouts are positioned in one Shell batch, so movable slots may be exchanged.
    let mut remaining: Vec<_> = view.icons.iter().collect();
    if matches!(rules.strategy, Strategy::ByUsage) {
        remaining.sort_by_key(|icon| {
            (
                std::cmp::Reverse(
                    icon.file_key
                        .as_ref()
                        .and_then(|key| rules.recent.get(key))
                        .copied()
                        .unwrap_or_default(),
                ),
                icon.category,
                &icon.title,
                &icon.id,
            )
        });
    } else if matches!(rules.strategy, Strategy::ByName) {
        remaining.sort_by(|a, b| compare_names(&a.title, &b.title).then_with(|| a.id.cmp(&b.id)));
    } else if matches!(rules.strategy, Strategy::ByType) {
        remaining.sort_by(|a, b| {
            rules
                .suggested_groups
                .get(&a.id)
                .copied()
                .filter(|v| *v <= 3)
                .unwrap_or(4)
                .cmp(
                    &rules
                        .suggested_groups
                        .get(&b.id)
                        .copied()
                        .filter(|v| *v <= 3)
                        .unwrap_or(4),
                )
                .then_with(|| a.category.cmp(&b.category))
                .then_with(|| compare_names(&a.title, &b.title))
                .then_with(|| a.id.cmp(&b.id))
        });
    }
    let mut actual: std::collections::BTreeMap<_, _> = view
        .icons
        .iter()
        .map(|icon| (&icon.id, Bounds::at(icon.screen, view.spacing)))
        .collect();
    let mut entries = Vec::new();
    let mut missed = false;
    if rules.manual.len() > view.icons.len() {
        return Err("手动位置列表无效。".into());
    }
    let mut manual_entries = Vec::new();
    for (id, target) in &rules.manual {
        let icon = view
            .icons
            .iter()
            .find(|icon| &icon.id == id)
            .ok_or("快照中没有这张图标。")?;
        let destination = Bounds::at(*target, view.spacing);
        let in_own_screen = view
            .monitors
            .iter()
            .any(|m| m.work_area.contains_point(icon.screen) && m.work_area.contains(destination));
        let aligned = view.snap_to_grid != Some(true)
            || ((i64::from(target.x) - i64::from(view.view_origin.x))
                .rem_euclid(i64::from(view.spacing.x))
                == 0
                && (i64::from(target.y) - i64::from(view.view_origin.y))
                    .rem_euclid(i64::from(view.spacing.y))
                    == 0);
        if is_locked(icon) || !in_own_screen || !aligned {
            return Err(format!(
                "「{}」的目标超出本屏工作区、未对齐网格或已锁定。",
                icon.title
            ));
        }
        let other_originals = actual
            .iter()
            .filter(|(id, _)| !rules.manual.contains_key(id.as_str()))
            .map(|(_, area)| *area);
        if occupied
            .iter()
            .copied()
            .chain(other_originals)
            .any(|area| destination.overlaps(area))
        {
            return Err(format!(
                "「{}」的目标与其他图标、卡片或保护区重叠。",
                icon.title
            ));
        }
        occupied.push(destination);
        actual.remove(id);
        manual_entries.push(Entry {
            id: id.clone(),
            title: icon.title.clone(),
            before: icon.screen,
            after: *target,
            reason: "手动位置".into(),
        });
    }
    entries.extend(manual_entries);
    if matches!(
        rules.strategy,
        Strategy::ByName | Strategy::ByType | Strategy::ByUsage
    ) {
        actual.clear();
        actual.extend(
            remaining
                .iter()
                .filter(|icon| is_locked(icon))
                .map(|icon| (&icon.id, Bounds::at(icon.screen, view.spacing))),
        );
    }
    for icon in remaining {
        if rules.manual.contains_key(&icon.id) {
            continue;
        }
        actual.remove(&icon.id);
        let before = icon.screen;
        let monitor = view
            .monitors
            .iter()
            .find(|m| m.work_area.contains_point(before));
        let protected = is_locked(icon);
        let (after, reason) = if protected {
            (before, "锁定或系统图标")
        } else if let Some(monitor) = monitor {
            let blocks: Vec<_> = occupied
                .iter()
                .copied()
                .chain(actual.values().copied())
                .collect();
            let original = Bounds::at(before, view.spacing);
            if matches!(rules.strategy, Strategy::MinimumMove)
                && monitor.work_area.contains(original)
                && !blocks.iter().any(|b| original.overlaps(*b))
            {
                (before, "原位可用")
            } else if let Some(target) = search(
                monitor.work_area,
                view.spacing,
                view.view_origin,
                icon,
                &blocks,
                rules.strategy,
            ) {
                (
                    target,
                    match rules.strategy {
                        Strategy::MinimumMove => "本屏最近空位",
                        Strategy::ByName => "按名称排列",
                        Strategy::ByEdge => "屏幕边缘归位",
                        Strategy::ByUsage => "按本机近期打开记录排列",
                        Strategy::ByType if rules.suggested_groups.contains_key(&icon.id) => {
                            "按已确认的 AI 分类排列"
                        }
                        Strategy::ByType => "按类型排列",
                    },
                )
            } else {
                missed = true;
                (before, "本屏没有可用空位")
            }
        } else {
            missed = true;
            (before, "图标未落在可识别工作区")
        };
        occupied.push(Bounds::at(after, view.spacing));
        entries.push(Entry {
            id: icon.id.clone(),
            title: icon.title.clone(),
            before,
            after,
            reason: reason.into(),
        });
    }
    if missed {
        warnings.push("部分图标保持原位，预览仍可能包含无法消解的占位。");
    }
    let moved = entries.iter().filter(|e| e.before != e.after).count();
    let created_at = millis();
    Ok(Proposal {
        id: uuid::Uuid::new_v4().to_string(),
        snapshot_id: snapshot.id.clone(),
        signature: snapshot.signature.clone(),
        created_at,
        expires_at: created_at + 120_000,
        moved,
        unchanged: entries.len() - moved,
        warnings: warnings.into_iter().map(str::to_owned).collect(),
        entries,
        shell_sort: None,
        blocked: missed || view.auto_arrange != Some(false) || view.snap_to_grid.is_none(),
    })
}

pub(super) fn restore(
    current: &Snapshot,
    baseline: &Snapshot,
    rules: Rules,
) -> Result<Proposal, String> {
    let view = &current.view;
    if view.auto_arrange == Some(true) {
        if baseline.view.auto_arrange != Some(true) {
            return Err("恢复手动坐标前，请先在 Windows 桌面右键「查看」中关闭自动排列。".into());
        }
        let columns = baseline
            .view
            .sort_columns
            .clone()
            .ok_or("该快照没有可恢复的 Windows 排序规则。")?;
        return system_sort(current, columns, "恢复原排序", &rules);
    }
    if baseline.view.auto_arrange == Some(true) {
        return Err("请先在 Windows 桌面右键「查看」中启用自动排列，再恢复原排序。".into());
    }
    if !view.projection_valid || view.spacing.x <= 0 || view.spacing.y <= 0 {
        return Err("当前屏幕坐标不可用，请恢复显示环境后重新读取。".into());
    }
    let mut blocked_areas = view.reserved.clone();
    blocked_areas.extend(rules.protected);
    let same_coordinate_space = baseline.view.projection_valid
        && view.monitors == baseline.view.monitors
        && view.view_origin == baseline.view.view_origin
        && view.spacing == baseline.view.spacing
        && view.snap_to_grid == baseline.view.snap_to_grid;
    let old_positions: std::collections::BTreeMap<_, _> = baseline
        .view
        .icons
        .iter()
        .map(|icon| (&icon.id, icon.screen))
        .collect();
    let mut candidates = std::collections::BTreeMap::new();
    for icon in &view.icons {
        if icon.category == Category::Shell || rules.locked.contains(&icon.id) {
            continue;
        }
        let Some(&target) = old_positions.get(&icon.id) else {
            continue;
        };
        if target == icon.screen {
            continue;
        }
        let bounds = Bounds::at(target, view.spacing);
        let in_work_area = view
            .monitors
            .iter()
            .any(|m| m.work_area.contains(bounds) && m.work_area.contains_point(icon.screen));
        // Explorer may retain positions created under a different grid origin.
        // A coordinate observed in the same display space is valid for restore.
        let aligned = same_coordinate_space
            || view.snap_to_grid != Some(true)
            || ((i64::from(target.x) - i64::from(view.view_origin.x)) % i64::from(view.spacing.x)
                == 0
                && (i64::from(target.y) - i64::from(view.view_origin.y))
                    % i64::from(view.spacing.y)
                    == 0);
        if in_work_area && aligned && !blocked_areas.iter().any(|area| area.overlaps(bounds)) {
            candidates.insert(&icon.id, target);
        }
    }
    loop {
        let rejected = candidates.iter().find_map(|(id, point)| {
            let bounds = Bounds::at(*point, view.spacing);
            view.icons
                .iter()
                .any(|other| {
                    &other.id != *id
                        && bounds.overlaps(Bounds::at(
                            candidates.get(&other.id).copied().unwrap_or(other.screen),
                            view.spacing,
                        ))
                })
                .then_some(*id)
        });
        match rejected {
            Some(id) => {
                candidates.remove(id);
            }
            None => break,
        }
    }
    let missing = baseline.view.icons.len().saturating_sub(
        view.icons
            .iter()
            .filter(|icon| old_positions.contains_key(&icon.id))
            .count(),
    );
    let mut unresolved = 0;
    let entries = view
        .icons
        .iter()
        .map(|icon| {
            let after = candidates.get(&icon.id).copied().unwrap_or(icon.screen);
            let reason = if after != icon.screen {
                "恢复原坐标"
            } else if old_positions
                .get(&icon.id)
                .is_some_and(|point| *point != icon.screen)
            {
                unresolved += 1;
                "原坐标不可恢复"
            } else {
                "保持原位"
            };
            Entry {
                id: icon.id.clone(),
                title: icon.title.clone(),
                before: icon.screen,
                after,
                reason: reason.into(),
            }
        })
        .collect::<Vec<_>>();
    let moved = candidates.len();
    let created_at = millis();
    let warnings = if unresolved + missing > 0 {
        vec![format!(
            "{missing} 个原项目已不存在，{unresolved} 个项目由于锁定或占位保持原位。"
        )]
    } else {
        Vec::new()
    };
    Ok(Proposal {
        id: uuid::Uuid::new_v4().to_string(),
        snapshot_id: current.id.clone(),
        signature: current.signature.clone(),
        created_at,
        expires_at: created_at + 120_000,
        moved,
        unchanged: entries.len() - moved,
        warnings,
        entries,
        shell_sort: None,
        blocked: view.auto_arrange != Some(false) || view.snap_to_grid.is_none(),
    })
}

#[cfg(test)]
mod tests {
    use super::super::model::{DesktopView, Monitor};
    use super::*;
    fn fixture() -> Snapshot {
        let point = Point { x: -190, y: 50 };
        Snapshot::capture(
            DesktopView {
                explorer_pid: 5,
                shell_window: 100,
                session: 1,
                view_origin: Point { x: -200, y: 0 },
                projection_valid: true,
                spacing: Point { x: 50, y: 50 },
                auto_arrange: Some(false),
                snap_to_grid: Some(true),
                sort_columns: None,
                monitors: vec![Monitor {
                    id: "left".into(),
                    work_area: Bounds {
                        x: -200,
                        y: 50,
                        width: 200,
                        height: 200,
                    },
                    dpi: 144,
                }],
                reserved: vec![Bounds {
                    x: -200,
                    y: 50,
                    width: 50,
                    height: 50,
                }],
                icons: vec![
                    Icon {
                        id: "a".into(),
                        title: "文档".into(),
                        category: Category::Document,
                        file_key: None,
                        view: point,
                        screen: point,
                    },
                    Icon {
                        id: "b".into(),
                        title: "系统".into(),
                        category: Category::Shell,
                        file_key: None,
                        view: Point { x: -100, y: 50 },
                        screen: Point { x: -100, y: 50 },
                    },
                ],
            },
            "guest",
        )
        .unwrap()
    }
    #[test]
    fn moves_collisions_to_nearest_grid_point_without_moving_system_items() {
        let snapshot = fixture();
        let proposal = plan(
            &snapshot,
            Rules {
                strategy: Strategy::MinimumMove,
                locked: HashSet::new(),
                protected: vec![],
                manual: Default::default(),
                suggested_groups: Default::default(),
                recent: Default::default(),
            },
        )
        .unwrap();
        assert_eq!(proposal.moved, 1);
        assert_eq!(proposal.entries[1].before, proposal.entries[1].after);
        let p = proposal.entries[0].after;
        assert_eq!((p.x + 200).rem_euclid(50), 0);
        assert!(!snapshot.view.reserved[0].overlaps(Bounds::at(p, snapshot.view.spacing)));
    }
    #[test]
    fn view_signature_depends_on_positions_and_scope_but_not_enumeration_order() {
        let original = fixture();
        let mut reordered = original.view.clone();
        reordered.icons.reverse();
        assert_eq!(
            Snapshot::capture(reordered.clone(), "guest")
                .unwrap()
                .signature,
            original.signature
        );
        assert_ne!(
            Snapshot::capture(reordered.clone(), "other")
                .unwrap()
                .signature,
            original.signature
        );
        reordered.icons[0].view.x += 1;
        assert_ne!(
            Snapshot::capture(reordered, "guest").unwrap().signature,
            original.signature
        );
    }
    #[test]
    fn ordered_strategies_exchange_occupied_slots_in_a_full_column() {
        let mut snapshot = fixture();
        snapshot.view.reserved.clear();
        snapshot.view.monitors[0].work_area = Bounds {
            x: -200,
            y: 0,
            width: 50,
            height: 150,
        };
        let base = snapshot.view.icons[0].clone();
        snapshot.view.icons = ["file10", "file2", "system"]
            .into_iter()
            .enumerate()
            .map(|(i, name)| {
                let point = Point {
                    x: -200,
                    y: i as i32 * 50,
                };
                Icon {
                    id: name.into(),
                    title: name.into(),
                    view: point,
                    screen: point,
                    category: [Category::Media, Category::Document, Category::Shell][i],
                    ..base.clone()
                }
            })
            .collect();
        for strategy in ["by_name", "by_type"] {
            let rules =
                serde_json::from_value(serde_json::json!({ "strategy": strategy })).unwrap();
            let proposal = plan(&snapshot, rules).unwrap();
            assert!(!proposal.blocked);
            assert_eq!(proposal.moved, 2);
            assert_eq!(
                proposal
                    .entries
                    .iter()
                    .find(|i| i.id == "file2")
                    .unwrap()
                    .after
                    .y,
                0
            );
            assert_eq!(
                proposal
                    .entries
                    .iter()
                    .find(|i| i.id == "system")
                    .unwrap()
                    .after
                    .y,
                100
            );
        }
        snapshot.view.auto_arrange = Some(true);
        let rules = serde_json::from_value(serde_json::json!({"strategy":"by_name"})).unwrap();
        assert!(plan(&snapshot, rules).is_err());
    }

    #[test]
    fn manual_positions_obey_the_current_shell_lattice_and_reserved_areas() {
        let snapshot = fixture();
        let rules = |target| Rules {
            strategy: Strategy::MinimumMove,
            locked: HashSet::new(),
            protected: vec![],
            manual: std::collections::BTreeMap::from([("a".into(), target)]),
            suggested_groups: Default::default(),
            recent: Default::default(),
        };
        let intended = Point { x: -150, y: 100 };
        assert_eq!(
            plan(&snapshot, rules(intended)).unwrap().entries[0].after,
            intended
        );
        assert!(plan(&snapshot, rules(Point { x: -200, y: 50 })).is_err());
        assert!(plan(&snapshot, rules(Point { x: -149, y: 100 })).is_err());
    }
    #[test]
    fn fails_to_plan_mismatched_dpi_and_protects_a_locked_item() {
        let mut snapshot = fixture();
        let rules = || Rules {
            strategy: Strategy::ByType,
            locked: HashSet::from(["a".into()]),
            protected: vec![],
            manual: Default::default(),
            suggested_groups: Default::default(),
            recent: Default::default(),
        };
        assert_eq!(plan(&snapshot, rules()).unwrap().moved, 0);
        snapshot.view.projection_valid = false;
        assert!(plan(&snapshot, rules()).is_err());
    }

    #[test]
    fn restore_preserves_shell_coordinates_with_a_nonzero_grid_offset() {
        let mut baseline = fixture();
        baseline.view.reserved.clear();
        let mut current = baseline.clone();
        current.view.icons[0].screen = Point { x: -150, y: 150 };
        let rules = || Rules {
            strategy: Strategy::MinimumMove,
            locked: HashSet::new(),
            protected: Vec::new(),
            manual: Default::default(),
            suggested_groups: Default::default(),
            recent: Default::default(),
        };
        let recovery = restore(&current, &baseline, rules()).unwrap();
        assert_eq!(recovery.entries[0].after, baseline.view.icons[0].screen);
        assert_eq!(recovery.moved, 1);
        current.view.monitors[0].dpi = 96;
        let incompatible = restore(&current, &baseline, rules()).unwrap();
        assert_eq!(incompatible.moved, 0);
    }
}
