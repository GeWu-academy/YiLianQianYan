use super::Error;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    Workspace,
    Conversation,
    Approval,
    Clock,
    Agenda,
    Application,
    Game,
    Folder,
    Grid,
    GameShelf,
    PhotoWall,
    MusicVisualizer,
}

impl Kind {
    fn media(self) -> bool {
        matches!(
            self,
            Self::GameShelf | Self::PhotoWall | Self::MusicVisualizer
        )
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct CardDisplay {
    compact: bool,
    no_border: bool,
    no_background: bool,
    no_glow: bool,
    #[serde(skip_serializing_if = "is_zero")]
    offset_x: i16,
    #[serde(skip_serializing_if = "is_zero")]
    offset_y: i16,
}

fn is_zero(value: &i16) -> bool {
    *value == 0
}

impl CardDisplay {
    fn is_default(&self) -> bool {
        self == &Self::default()
    }
}

pub(super) fn shortcut_id_ok(id: &str) -> bool {
    let bytes = id.as_bytes();
    bytes.len() == 18
        && matches!(bytes[0], b'0'..=b'4')
        && bytes[1] == b'-'
        && bytes[2..].iter().all(u8::is_ascii_hexdigit)
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Card {
    pub id: String,
    pub kind: Kind,
    pub resource_id: Option<String>,
    pub group_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover_id: Option<String>,
    #[serde(default, skip_serializing_if = "CardDisplay::is_default")]
    pub display: CardDisplay,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shortcuts: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub shortcut_slots: BTreeMap<String, u16>,
    // A new folder is materialized with its card in the layout save transaction.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_folder_name: Option<String>,
    pub x: u16,
    pub y: u16,
    pub w: u16,
    pub h: u16,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Group {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Density {
    #[default]
    Comfortable,
    Compact,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Page {
    pub id: String,
    pub name: String,
    pub monitor_id: Option<String>,
    pub cover_id: Option<String>,
    #[serde(default)]
    pub density: Option<Density>,
    pub groups: Vec<Group>,
    pub cards: Vec<Card>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Layout {
    pub version: u32,
    pub pages: Vec<Page>,
}

fn id_ok(id: &str) -> bool {
    !id.trim().is_empty() && id.len() <= 256 && !id.chars().any(char::is_control)
}
pub(super) fn name_ok(s: &str) -> bool {
    !s.trim().is_empty() && s.chars().count() <= 100 && !s.chars().any(char::is_control)
}

impl Layout {
    pub fn validate(&self) -> Result<(), Error> {
        if !matches!(self.version, 1..=5) {
            return Err(Error::Version);
        }
        if self.pages.is_empty() {
            return Err(Error::Invalid("布局需要至少一个桌面页"));
        }
        let mut pages = HashSet::new();
        let mut groups = HashSet::new();
        let mut cards = HashSet::new();
        for page in &self.pages {
            if !id_ok(&page.id)
                || !pages.insert(&page.id)
                || !name_ok(&page.name)
                || page.monitor_id.as_deref().is_some_and(|s| !id_ok(s))
                || page.cover_id.as_deref().is_some_and(|s| !id_ok(s))
                || page.groups.len() > 64
                || page.cards.len() > 256
            {
                return Err(Error::Invalid("桌面页、标识或名称无效"));
            }
            let mut local_groups = HashSet::new();
            for group in &page.groups {
                if !id_ok(&group.id) || !groups.insert(&group.id) || !name_ok(&group.name) {
                    return Err(Error::Invalid("分组标识重复、名称或标识无效"));
                }
                local_groups.insert(group.id.as_str());
            }
            let mut cells = HashSet::new();
            for card in &page.cards {
                if card.display.offset_x.unsigned_abs() > 96
                    || card.display.offset_y.unsigned_abs() > 96
                {
                    return Err(Error::Invalid("组件偏移超出范围"));
                }
                if card.new_folder_name.as_deref().is_some_and(|name| {
                    card.kind != Kind::Folder || card.resource_id.is_some() || !name_ok(name)
                }) {
                    return Err(Error::Invalid("新收纳格的名称或绑定无效"));
                }
                if !id_ok(&card.id)
                    || !cards.insert(&card.id)
                    || card
                        .group_id
                        .as_deref()
                        .is_some_and(|g| !local_groups.contains(g))
                    || card.resource_id.as_deref().is_some_and(|id| !id_ok(id))
                    || ((card.kind.media()
                        || matches!(card.kind, Kind::Clock | Kind::Agenda | Kind::Grid))
                        && card.resource_id.is_some())
                    || card.cover_id.as_deref().is_some_and(|id| {
                        !matches!(card.kind, Kind::Game | Kind::Folder) || !id_ok(id)
                    })
                {
                    return Err(Error::Invalid("卡片标识、分组或资源引用无效"));
                }
                let right = u32::from(card.x) + u32::from(card.w);
                let bottom = u32::from(card.y) + u32::from(card.h);
                let max_width = if card.kind.media() { 12 } else { 6 };
                if !(1..=max_width).contains(&card.w) || card.h == 0 || right > 48 || bottom > 256 {
                    return Err(Error::Invalid("卡片超出可用网格"));
                }
                if !card.shortcuts.is_empty() {
                    let mut ids = HashSet::new();
                    // A shelf scrolls horizontally. Resizing it never drops games.
                    let capacity = match card.kind {
                        Kind::GameShelf => 256,
                        Kind::Grid => usize::from(card.w) * usize::from(card.h),
                        _ => 0,
                    };
                    if card.shortcuts.len() > capacity
                        || card
                            .shortcuts
                            .iter()
                            .any(|id| !shortcut_id_ok(id) || !ids.insert(id))
                    {
                        return Err(Error::Invalid("格子中的快捷方式或容量无效"));
                    }
                }
                if !card.shortcut_slots.is_empty() {
                    let mut indices = HashSet::new();
                    if card.kind != Kind::Grid
                        || card.shortcut_slots.iter().any(|(id, &index)| {
                            !card.shortcuts.contains(id)
                                || index >= 6 * 256
                                || !indices.insert(index)
                        })
                    {
                        return Err(Error::Invalid("格子中的图标位置无效"));
                    }
                }
                for y in card.y..bottom as u16 {
                    for x in card.x..right as u16 {
                        if !cells.insert((card.group_id.as_deref(), x, y)) {
                            return Err(Error::Invalid("卡片位置已被占用"));
                        }
                    }
                }
            }
        }
        Ok(())
    }

    pub fn clear_bindings(mut self) -> Self {
        for page in &mut self.pages {
            page.cover_id = None;
            page.monitor_id = None;
            for card in &mut page.cards {
                card.resource_id = None;
                card.cover_id = None;
                card.shortcuts.clear();
                card.shortcut_slots.clear();
                card.new_folder_name = None;
            }
        }
        self
    }

    pub fn with_version(mut self) -> Self {
        if self
            .pages
            .iter()
            .flat_map(|p| &p.cards)
            .any(|c| c.kind.media())
        {
            self.version = 5;
            return self;
        }
        if self
            .pages
            .iter()
            .flat_map(|p| &p.cards)
            .any(|card| !card.shortcut_slots.is_empty())
        {
            self.version = 4;
            return self;
        }
        if self
            .pages
            .iter()
            .flat_map(|p| &p.cards)
            .any(|c| c.kind == Kind::Grid || !c.display.is_default())
        {
            self.version = self.version.max(3);
            return self;
        }
        if self
            .pages
            .iter()
            .any(|p| p.cards.iter().any(|card| card.kind == Kind::Folder))
        {
            self.version = self.version.max(2);
        }
        self
    }
}
