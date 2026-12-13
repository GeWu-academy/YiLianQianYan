use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub(super) fn digest(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct Point {
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(crate) struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Bounds {
    pub(super) fn at(point: Point, extent: Point) -> Self {
        Self {
            x: point.x,
            y: point.y,
            width: extent.x,
            height: extent.y,
        }
    }
    pub fn overlaps(self, other: Self) -> bool {
        self.x < other.right()
            && other.x < self.right()
            && self.y < other.bottom()
            && other.y < self.bottom()
    }
    pub fn right(self) -> i32 {
        self.x.saturating_add(self.width)
    }
    pub fn bottom(self) -> i32 {
        self.y.saturating_add(self.height)
    }
    pub fn contains(self, inner: Self) -> bool {
        inner.x >= self.x
            && inner.y >= self.y
            && inner.right() <= self.right()
            && inner.bottom() <= self.bottom()
    }
    pub(super) fn contains_point(self, point: Point) -> bool {
        point.x >= self.x && point.y >= self.y && point.x < self.right() && point.y < self.bottom()
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct Monitor {
    pub id: String,
    pub work_area: Bounds,
    pub dpi: u32,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Category {
    App,
    Document,
    Image,
    Media,
    Other,
    Shell,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct Icon {
    pub id: String,
    pub title: String,
    pub category: Category,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_key: Option<String>,
    pub view: Point,
    pub screen: Point,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct SortColumn {
    pub format_id: String,
    pub property_id: u32,
    pub direction: i32,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct DesktopView {
    pub explorer_pid: u32,
    pub shell_window: u64,
    pub session: u32,
    pub view_origin: Point,
    pub projection_valid: bool,
    pub spacing: Point,
    pub auto_arrange: Option<bool>,
    pub snap_to_grid: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort_columns: Option<Vec<SortColumn>>,
    pub monitors: Vec<Monitor>,
    pub reserved: Vec<Bounds>,
    pub icons: Vec<Icon>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct Snapshot {
    pub(super) id: String,
    pub(super) captured_at: u64,
    pub(super) signature: String,
    pub(super) view: DesktopView,
}

pub(super) fn millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

impl Snapshot {
    pub(super) fn capture(mut view: DesktopView, scope: &str) -> Result<Self, String> {
        view.icons.sort_by(|a, b| a.id.cmp(&b.id));
        view.monitors.sort_by(|a, b| a.id.cmp(&b.id));
        view.reserved.sort_by_key(|r| (r.x, r.y, r.width, r.height));
        if view.icons.windows(2).any(|pair| pair[0].id == pair[1].id) {
            return Err("Explorer 返回了无法区分的图标，请重新读取。".into());
        }
        let signature = digest(serde_json::to_vec(&(scope, &view)).map_err(|e| e.to_string())?);
        Ok(Self {
            id: uuid::Uuid::new_v4().to_string(),
            captured_at: millis(),
            signature,
            view,
        })
    }
}
