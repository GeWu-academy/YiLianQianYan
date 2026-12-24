//! Only return usage for matching local shortcuts. Never expose an account ID,
//! a config path or the rest of the Steam profile to the desktop webview.
use std::{
    collections::HashMap,
    fs::File,
    io::{BufRead, BufReader},
};
use windows::{
    core::w,
    Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD},
};

#[derive(Clone, Copy, Default, serde::Serialize, Debug, Eq, PartialEq)]
pub(super) struct Playtime {
    minutes: u32,
    recent: u32,
    last: u64,
}

fn active_user() -> Option<u32> {
    let mut id = 0u32;
    let mut size = 4;
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\Valve\\Steam\\ActiveProcess"),
            w!("ActiveUser"),
            RRF_RT_REG_DWORD,
            None,
            Some((&mut id as *mut u32).cast()),
            Some(&mut size),
        )
        .ok()
        .ok()?;
    }
    (id != 0).then_some(id)
}

// Steam writes quoted KeyValues with one entry per line. Read only the
// direct numeric children of Software/Valve/Steam/apps, skipping nested data.
fn parse(reader: impl BufRead) -> HashMap<u32, Playtime> {
    let mut usage = HashMap::new();
    let mut stack = Vec::<String>::new();
    let mut pending = String::new();
    let mut app = None;
    for row in reader.lines().map_while(Result::ok) {
        let line = row.trim_start_matches('\u{feff}').trim();
        match line {
            "{" => {
                if stack.len() == 5 && stack[1..] == ["software", "valve", "steam", "apps"] {
                    app = pending.parse::<u32>().ok();
                }
                stack.push(std::mem::take(&mut pending));
            }
            "}" => {
                stack.pop();
                if stack.len() < 6 {
                    app = None;
                }
            }
            _ if line.starts_with('"') => {
                let mut parts = line.split('"');
                let Some(key) = parts.nth(1) else { continue };
                let Some(value) = parts.nth(1) else {
                    pending = key.to_ascii_lowercase();
                    continue;
                };
                let Some(id) = app.filter(|_| stack.len() == 6) else {
                    continue;
                };
                let Ok(number) = value.parse::<u32>() else {
                    continue;
                };
                match key.to_ascii_lowercase().as_str() {
                    "playtime" => {
                        usage.entry(id).or_insert_with(Playtime::default).minutes = number
                    }
                    "playtime2wks" => usage.entry(id).or_default().recent = number,
                    "lastplayed" => usage.entry(id).or_default().last = number as u64 * 1000,
                    _ => {}
                }
            }
            _ => {}
        }
    }
    usage
}

pub(super) fn current_games() -> HashMap<u32, Playtime> {
    let Some(root) = super::steam::steam_path() else {
        return HashMap::new();
    };
    let account = if crate::browser::fixture_root().is_some() {
        Some(1)
    } else {
        active_user()
    };
    let Some(id) = account else {
        return HashMap::new();
    };
    let path = root
        .join("userdata")
        .join(id.to_string())
        .join("config/localconfig.vdf");
    File::open(path)
        .map(|file| parse(BufReader::new(file)))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_only_steam_games_and_ignores_other_numeric_sections() {
        let input = r#""UserLocalConfigStore"
{
 "Software"
 {
  "Valve"
  {
   "Steam"
   {
    "Apps"
    {
     "42"
     {
      "Playtime" "840"
      "playtime2wks" "37"
      "LastPlayed" "1234"
      "settings"
      {
       "Playtime" "1"
      }
     }
     "43"
     {
      "Playtime" "not a number"
     }
    }
    "Elsewhere"
    {
     "43"
     {
      "Playtime" "999"
     }
    }
   }
  }
 }
}"#;
        let games = parse(input.as_bytes());
        assert_eq!(games.len(), 1);
        assert_eq!(
            games[&42],
            Playtime {
                minutes: 840,
                recent: 37,
                last: 1234000
            }
        );
    }
}
