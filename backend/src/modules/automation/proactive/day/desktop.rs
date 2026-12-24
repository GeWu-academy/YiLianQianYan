//! Compact, live view of the day plan. No message references or history on the wallpaper.
use super::*;

#[derive(Serialize)]
pub(crate) struct Agenda {
    date: String,
    revision: u64,
    done: usize,
    today: Vec<Row>,
    upcoming: Vec<Row>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    deferred: Vec<Row>,
}
#[derive(Serialize)]
struct Row {
    id: String,
    title: String,
    date: String,
    deadline: Option<String>,
    before: bool,
    deadline_only: bool,
    start: Option<u16>,
    minutes: u16,
}

impl Agenda {
    pub(crate) fn contains(&self, id: &str) -> bool {
        self.today
            .iter()
            .chain(&self.upcoming)
            .any(|row| row.id == id)
    }
}
fn project(book: &Book) -> Agenda {
    let row = |item: &Item, start| Row {
        id: item.id.clone(),
        title: item.title.clone(),
        date: item.date.clone(),
        deadline: item.deadline.clone(),
        deadline_only: item.deadline_only,
        before: item.before,
        start,
        minutes: item.minutes,
    };
    let mut remaining: HashMap<_, _> = book
        .plan
        .items
        .iter()
        .filter(|i| !i.deferred && i.completed.is_none())
        .map(|i| (&i.id, i))
        .collect();
    let today = schedule::build(book)
        .0
        .into_iter()
        .filter_map(|slot| remaining.remove(&slot.id).map(|item| row(item, slot.start)))
        .collect();
    Agenda {
        date: book.date.clone(),
        revision: book.revision,
        done: book.summary().done,
        today,
        deferred: book
            .plan
            .items
            .iter()
            .filter(|item| item.deferred && item.completed.is_none())
            .map(|item| row(item, None))
            .collect(),
        upcoming: book
            .plan
            .upcoming
            .iter()
            .map(|item| row(item, None))
            .collect(),
    }
}

pub(crate) fn read(server: &AppServer) -> Result<Agenda, String> {
    let mut book = State::read(server)?.daily;
    let now = Local::now();
    book.rollover(now.date_naive(), (now.hour() * 60 + now.minute()) as u16);
    Ok(project(&book))
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Action {
    Finish,
    Today,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Change {
    pub scope: String,
    date: String,
    revision: u64,
    id: String,
    action: Action,
}

pub(crate) async fn lock(server: &AppServer) -> tokio::sync::MutexGuard<'_, ()> {
    server.proactive.lock.lock().await
}

// The caller holds both the day writer lock and the current profile gate.
pub(crate) fn change(server: &AppServer, input: &Change) -> Result<Agenda, String> {
    let mut state = State::read(server)?;
    let now = Local::now();
    let minute = (now.hour() * 60 + now.minute()) as u16;
    let book = &mut state.daily;
    book.rollover(now.date_naive(), minute);
    if input.date != book.date
        || input.revision != book.revision
        || !project(book).contains(&input.id)
    {
        return Err("计划已更新".into());
    }
    let mut edit = Edit {
        id: input.id.clone(),
        revision: Some(input.revision),
        ..Default::default()
    };
    match input.action {
        Action::Finish => edit.action = "finish".into(),
        Action::Today => {
            let item = &book.plan.upcoming[book.future_pos(&input.id)?];
            if item.deadline_only {
                return Err("请先选择排期".into());
            }
            edit.action = "reschedule".into();
            edit.title = item.title.clone();
            edit.deadline = item.deadline.clone();
            edit.minutes = item.minutes;
            edit.planned = Some(book.date.clone());
        }
    }
    book.apply(edit, minute, now.timestamp_millis(), &state.goals)?;
    book.revision += 1;
    state.save(server)?;
    Ok(project(&state.daily))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn calendar_projects_pending_items_without_message_contents_or_duplicate_slots() {
        let mut book = Book {
            date: "2026-12-19".into(),
            ..Default::default()
        };
        let task = |name: &str| Item {
            id: name.into(),
            title: name.into(),
            minutes: 30,
            source: "private".into(),
            ..Default::default()
        };
        book.plan.items = vec![
            task("now"),
            Item {
                deferred: true,
                ..task("later")
            },
            Item {
                completed: Some(book.date.clone()),
                ..task("done")
            },
        ];
        book.plan.upcoming.push(Item {
            date: "2027-01-01".into(),
            deadline: Some("2027-01-01".into()),
            deadline_only: true,
            minutes: 0,
            ..task("deadline")
        });
        let view = project(&book);
        assert_eq!(view.today.len(), 1);
        assert_eq!(view.deferred[0].id, "later");
        assert_eq!(view.upcoming[0].start, None);
        assert!(!view.contains("later"));
        assert!(!view.contains("done"));
        assert!(!serde_json::to_string(&view).unwrap().contains("private"));
    }
}
