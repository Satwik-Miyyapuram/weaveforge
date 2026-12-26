//! Small internal helpers shared across shell modules.

use std::fmt::Write as _;
use std::fs;
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError, RwLock, RwLockReadGuard, RwLockWriteGuard};

/// Locks `mutex`, recovering the inner value if a previous holder panicked.
pub(crate) fn lock_or_recover<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Acquires a shared read lock on `lock`, recovering the inner value if poisoned.
pub(crate) fn read_or_recover<T>(lock: &RwLock<T>) -> RwLockReadGuard<'_, T> {
    lock.read().unwrap_or_else(PoisonError::into_inner)
}

/// Acquires an exclusive write lock on `lock`, recovering the inner value if poisoned.
pub(crate) fn write_or_recover<T>(lock: &RwLock<T>) -> RwLockWriteGuard<'_, T> {
    lock.write().unwrap_or_else(PoisonError::into_inner)
}

/// Encodes `bytes` as lowercase hexadecimal with a single allocation.
pub(crate) fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

/// Clears the read-only attribute iteratively under `path` (without following symlinks) so
/// Windows can delete git object/pack directories cleanly without risking stack overflow.
pub(crate) fn clear_read_only(path: &Path) {
    let mut stack = vec![path.to_path_buf()];
    while let Some(current) = stack.pop() {
        let Ok(meta) = fs::symlink_metadata(&current) else {
            continue;
        };
        let file_type = meta.file_type();
        if file_type.is_symlink() {
            continue;
        }
        let mut permissions = meta.permissions();
        if permissions.readonly() {
            #[allow(clippy::permissions_set_readonly_false)]
            permissions.set_readonly(false);
            let _ = fs::set_permissions(&current, permissions);
        }
        if file_type.is_dir()
            && let Ok(entries) = fs::read_dir(&current)
        {
            for entry in entries.flatten() {
                stack.push(entry.path());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_encode_formats_lowercase_bytes() {
        assert_eq!(hex_encode(&[]), "");
        assert_eq!(hex_encode(&[0x00, 0x0a, 0xde, 0xad, 0xff]), "000adeadff");
    }

    #[test]
    fn lock_or_recover_returns_inner_after_poison() {
        let m = Mutex::new(42_u32);
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let mut guard = m.lock().unwrap_or_else(PoisonError::into_inner);
            *guard = 99;
            panic!("intentional poison");
        }));
        assert_eq!(*lock_or_recover(&m), 99);
    }

    #[test]
    #[allow(clippy::unwrap_used, clippy::expect_used)]
    fn clear_read_only_handles_deep_nesting_iteratively() {
        let root = std::env::temp_dir().join(format!("wf-ro-deep-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let mut dir = root.clone();
        for _ in 0..64 {
            dir.push("a");
        }
        fs::create_dir_all(&dir).unwrap();
        let leaf = dir.join("f");
        fs::write(&leaf, b"x").unwrap();
        let mut perms = fs::metadata(&leaf).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&leaf, perms).unwrap();
        assert!(fs::metadata(&leaf).unwrap().permissions().readonly());

        clear_read_only(&root);

        assert!(!fs::metadata(&leaf).unwrap().permissions().readonly());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    #[allow(clippy::unwrap_used, clippy::expect_used)]
    fn clear_read_only_does_not_touch_symlink_targets() {
        let root = std::env::temp_dir().join(format!("wf-ro-sym-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let outside = root.join("outside");
        let tree = root.join("tree");
        fs::create_dir_all(&outside).unwrap();
        fs::create_dir_all(&tree).unwrap();

        let target = outside.join("keep-ro.txt");
        fs::write(&target, b"secret").unwrap();
        let mut perms = fs::metadata(&target).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&target, perms).unwrap();

        let link = tree.join("link.txt");
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&target, &link);
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_file(&target, &link);
        if cfg!(windows) && linked.is_err() {
            // Windows without developer mode cannot create file symlinks; still clean up.
            clear_read_only(&root);
            let _ = fs::remove_dir_all(&root);
            return;
        }
        linked.unwrap();

        clear_read_only(&tree);

        assert!(
            fs::metadata(&target).unwrap().permissions().readonly(),
            "symlink target must remain read-only"
        );
        clear_read_only(&outside);
        let _ = fs::remove_dir_all(&root);
    }
}
