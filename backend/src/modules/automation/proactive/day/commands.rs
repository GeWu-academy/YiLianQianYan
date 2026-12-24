use super::*;

pub(crate) async fn run(server: &AppServer, input: Option<Edit>) -> Result<View, String> {
    let _guard = server.proactive.lock.lock().await;
    let mut state = State::read(server)?;
    let now = Local::now();
    let minute = (now.hour() * 60 + now.minute()) as u16;
    let at = now.timestamp_millis();
    let enabled = state.settings.active();
    let preview = input.as_ref().is_some_and(|c| c.preview);
    if preview
        && input.as_ref().is_some_and(|c| {
            !matches!(
                c.action.as_str(),
                "save" | "deadline" | "reschedule" | "remove" | "remove_upcoming"
            )
        })
    {
        return Err("该操作不支持排期预览。".into());
    }
    let claim = input.as_ref().is_some_and(|c| c.action == "greet");
    let mut changed = state.daily.rollover(now.date_naive(), minute);
    if preview && changed {
        return Err("日期已变化，请刷新计划后再调整。".into());
    }
    if enabled && (changed || claim) && state.last_checked_at.is_none_or(|t| at - t > 120000) {
        worker::scan(server, &mut state, at)?;
        changed = true;
    }
    if enabled && state.daily.import(&state.goals, &state.settings) {
        state.daily.anchor = minute;
        changed = true;
    }
    if let Some(edit) = input.as_ref().filter(|e| e.action == "from_chat") {
        linked::check_source(server, &edit.entries)?;
    }
    let book = &mut state.daily;
    let mut greeting = None;
    if claim {
        if enabled
            && state.settings.dialogue
            && book.prefs.greeting
            && state.activity != "quiet"
            && (360..1320).contains(&minute)
            && worker::desktop_activity(3) == "busy"
            && book.greeted != book.date
        {
            book.greeted = book.date.clone();
            book.anchor = minute;
            greeting = Some(
                if minute < 660 {
                    "早上好"
                } else if minute < 840 {
                    "中午好"
                } else if minute < 1080 {
                    "下午好"
                } else {
                    "晚上好"
                }
                .to_string(),
            );
            changed = true;
        }
    } else if let Some(edit) = input {
        book.apply(edit, minute, at, &state.goals)?;
        changed = true;
    }
    if changed && !preview {
        book.revision += 1;
        state.save(server)?;
    }
    let book = &state.daily;
    let (agenda, message, advice, reason) = schedule::build(book);
    let mut history = book.daily.clone();
    history.insert(0, book.summary());
    Ok(View {
        date: book.date.clone(),
        enabled,
        paused: state.settings.paused,
        activity: state.activity,
        preferences: book.prefs.clone(),
        plan: book.plan.clone(),
        agenda,
        greeting,
        message,
        advice,
        reason,
        undo: book.undo.is_some(),
        revision: book.revision,
        history,
        studies: book.studies.clone(),
        completed_links: book.completed_links.clone(),
        samples: book.samples.clone(),
    })
}
