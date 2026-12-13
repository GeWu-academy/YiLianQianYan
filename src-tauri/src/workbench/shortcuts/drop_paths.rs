//! Explorer and the catalog may use different 8.3 spellings for the same
//! directory. Only query names of the known directory, never a dropped path.
use super::{wide, Path, PathBuf, PCWSTR};
use std::os::windows::ffi::OsStringExt;
use windows::Win32::Storage::FileSystem::{GetLongPathNameW, GetShortPathNameW};

fn spelling(path: &Path) -> Option<&str> {
    let text = path.to_str()?;
    if matches!(path.components().next(), Some(std::path::Component::Prefix(prefix))
        if matches!(prefix.kind(), std::path::Prefix::VerbatimDisk(_)))
    {
        return text.strip_prefix(r"\\?\");
    }
    Some(text)
}

fn directory_name(dir: &Path, short: bool) -> Option<PathBuf> {
    let input = wide(dir);
    let query = |output| unsafe {
        if short {
            GetShortPathNameW(PCWSTR(input.as_ptr()), output)
        } else {
            GetLongPathNameW(PCWSTR(input.as_ptr()), output)
        }
    };
    let size = query(None) as usize;
    if size == 0 {
        return None;
    }
    let mut buffer = vec![0u16; size];
    let len = query(Some(&mut buffer)) as usize;
    if len == 0 || len >= size {
        return None;
    }
    Some(std::ffi::OsString::from_wide(&buffer[..len]).into())
}

fn same_directory(candidate: &str, long: &str, short: &str) -> bool {
    let mut long_parts = long.split('\\');
    let mut short_parts = short.split('\\');
    for part in candidate.split(['\\', '/']) {
        let (Some(a), Some(b)) = (long_parts.next(), short_parts.next()) else {
            return false;
        };
        if !(part.eq_ignore_ascii_case(a) || part.eq_ignore_ascii_case(b)) {
            return false;
        }
    }
    long_parts.next().is_none() && short_parts.next().is_none()
}

pub(super) fn matches(known: &Path, dropped: &Path) -> bool {
    let (Some(a), Some(b)) = (spelling(known), spelling(dropped)) else {
        return false;
    };
    if a.eq_ignore_ascii_case(b) {
        return true;
    }
    if !(a.contains('~') || b.contains('~'))
        || !matches!(Path::new(a).components().next(),
        Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_)))
    {
        return false;
    }
    let (Some((_, name)), Some((parent, other)), Some(dir)) = (
        a.rsplit_once(['\\', '/']),
        b.rsplit_once(['\\', '/']),
        known.parent(),
    ) else {
        return false;
    };
    if !name.eq_ignore_ascii_case(other) {
        return false;
    }
    let (Some(long), Some(short)) = (directory_name(dir, false), directory_name(dir, true)) else {
        return false;
    };
    matches!((spelling(&long),spelling(&short)), (Some(l),Some(s)) if same_directory(parent,l,s))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixed_short_and_long_components_must_share_the_entire_catalog_path() {
        let long = r"C:\Users\runneradmin\AppData\Local\Temp\shortcut fixtures";
        let short = r"C:\Users\RUNNER~1\AppData\Local\Temp\SHORTC~1";
        assert!(same_directory(
            r"c:\Users\RUNNER~1\AppData\Local\Temp\shortcut fixtures",
            long,
            short
        ));
        for other in [
            r"C:\Users\RUNNER~2\AppData\Local\Temp\SHORTC~1",
            r"C:\Users\RUNNER~1\AppData\Local\Temp",
            r"C:\Users\RUNNER~1\AppData\Local\Temp\SHORTC~1\elsewhere",
            r"C:\Users\RUNNER~1\AppData\Local\Temp\..\SHORTC~1",
        ] {
            assert!(!same_directory(other, long, short));
        }
    }
}
