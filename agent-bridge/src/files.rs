//! Files in ~/.eyepatch that every Agent Bridge on the computer shares (one
//! runs for each browser profile with Eyepatch): written whole, so a reader
//! never sees half a file, and changed one at a time, so two Agent Bridges
//! changing one at once don't lose either change.

use std::path::Path;

/// Replace `path` with `contents` in one step.
pub fn write_atomic(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = path.with_file_name(format!(".{name}.{}.tmp", std::process::id()));
    std::fs::write(&tmp, contents)?;
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// Run `f` (a read-modify-write of `path`) while holding `path`'s lock, so
/// other Agent Bridges wait for it. If the lock can't be taken, `f` runs anyway.
pub fn locked<T>(path: &Path, f: impl FnOnce() -> T) -> T {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let lock = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(path.with_file_name(format!(".{name}.lock")));
    if let Err(e) = lock.as_ref().map_err(|e| e.to_string()).and_then(|f| f.lock().map_err(|e| e.to_string())) {
        crate::warn!("[files] couldn't lock {}: {e}", path.display());
    }
    f() // the lock goes when `lock` is dropped
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concurrent_changes_are_all_kept() {
        let dir = std::env::temp_dir().join(format!("eyepatch-files-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("count.json");
        write_atomic(&file, b"0").unwrap();
        let threads: Vec<_> = (0..8)
            .map(|_| {
                let file = file.clone();
                std::thread::spawn(move || {
                    for _ in 0..25 {
                        locked(&file, || {
                            let n: u32 = std::fs::read_to_string(&file).unwrap().parse().unwrap();
                            write_atomic(&file, (n + 1).to_string().as_bytes()).unwrap();
                        });
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "200");
        // Only the file and its lock are left: no temporary files.
        let mut names: Vec<_> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
        names.sort();
        assert_eq!(names, [".count.json.lock", "count.json"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
