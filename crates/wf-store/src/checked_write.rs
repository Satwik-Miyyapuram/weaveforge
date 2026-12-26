//! The checked write every user file goes through.
//!
//! A write first compares the file on disk with the hash the caller last saw. If they differ,
//! nothing is touched and the caller gets the disk hash back. Otherwise the new bytes go to a
//! temp file beside the target, are fsynced, and renamed over it. The replaced bytes are kept
//! as a `.wfprev` sibling until the write is confirmed; if another process changed the file in
//! the meantime, those bytes move to a conflict copy so nothing is lost. Deletes go to the
//! workspace trash and renames never overwrite a file.
//!
//! On a file system with hard links, a create-only write (expected `Some("")` on a missing file)
//! is linked into place with `hard_link`, which fails if the file appeared since the check, so it
//! never replaces anything. Where linking fails, it takes the replace path below instead.
//!
//! Narrowed window: a replace write re-checks the hash after `.wfprev` is made and before the
//! rename, and refuses if the file changed. A file another process writes between that re-check
//! and the rename is still replaced, and its bytes are not kept. Closing that last gap needs a
//! no-replace swap (renameat2 / MoveFileExW), which is not implemented.

use std::ffi::OsString;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use wf_core::ink::ink_paths::ink_strokes_dir;
use wf_core::sync::folder_layout::{conflict_copy_path, day_stamp, numbered_path, trash_path};
use wf_core::sync::frontmatter::{bytes_digest, canonical_digest, canonical_text};
use wf_core::sync::text_merge::{TextMerge, merge_text};

use crate::vault::{Vault, VaultError, WALK_DEPTH_MAX, io_err, is_generated_temp, temp_beside};

/// Marks the replaced bytes kept beside a file while a checked write is confirmed.
pub const PREV_SUFFIX: &str = ".wfprev";

/// How many numbered names are tried before giving up on finding a free one.
const FREE_NAME_TRIES: u32 = 1000;

/// How many times a merging write re-reads the disk when the file keeps changing under it.
const MERGE_TRIES: u32 = 5;

/// What a checked write did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WriteOutcome {
    /// The new bytes are on disk.
    Written {
        /// Digest of the file as it is on disk after the write.
        hash: String,
    },
    /// The file no longer matched the expected hash, so nothing was written.
    Changed {
        /// Digest of the file on disk now; empty when the file is missing.
        disk_hash: String,
    },
}

/// What a merging write did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MergeWrite {
    /// The edits merged cleanly and the merged text is on disk.
    Merged {
        /// Digest of the merged file on disk.
        hash: String,
    },
    /// The edits clashed; the app's text is on disk and the disk text was kept as a copy.
    Conflict {
        /// Digest of the app's text now on disk.
        hash: String,
        /// Relative path of the copy holding the disk text.
        conflict_copy: String,
    },
}

impl Vault {
    /// Write text to a file if it still matches `expected` (`None` writes unconditionally).
    ///
    /// The text is stored in canonical form (NFC, LF line endings).
    ///
    /// # Errors
    /// Refused paths, escapes, or any filesystem failure.
    pub fn write_text_checked(
        &self,
        rel: &str,
        text: &str,
        expected: Option<&str>,
    ) -> Result<WriteOutcome, VaultError> {
        let data = canonical_text(text);
        self.write_checked_with_hook(rel, data.as_bytes(), true, expected, &mut || {}, &mut || {})
    }

    /// Write bytes to a file if it still matches `expected` (`None` writes unconditionally).
    ///
    /// # Errors
    /// Refused paths, escapes, or any filesystem failure.
    pub fn write_bytes_checked(
        &self,
        rel: &str,
        bytes: &[u8],
        expected: Option<&str>,
    ) -> Result<WriteOutcome, VaultError> {
        self.write_checked_with_hook(rel, bytes, false, expected, &mut || {}, &mut || {})
    }

    /// [`Vault::write_text_checked`] and [`Vault::write_bytes_checked`] with two hooks:
    /// `before_swap` runs after the temp file is written, and `after_prev` runs after the replaced
    /// bytes are kept as `.wfprev`, just before the re-check. Tests use them to simulate another
    /// process editing the file in those windows.
    ///
    /// # Errors
    /// Refused paths, escapes, or any filesystem failure.
    #[doc(hidden)]
    #[expect(
        clippy::too_many_lines,
        reason = "one ordered write-recheck-swap sequence; splitting it hides the safety order"
    )]
    pub fn write_checked_with_hook(
        &self,
        rel: &str,
        data: &[u8],
        text: bool,
        expected: Option<&str>,
        before_swap: &mut dyn FnMut(),
        after_prev: &mut dyn FnMut(),
    ) -> Result<WriteOutcome, VaultError> {
        let target = self.resolve(rel)?;
        let disk = read_disk(&target, rel)?;
        if let Some(outcome) = check_expected(disk.as_deref(), text, expected) {
            return Ok(outcome);
        }
        let disk_hash = disk.as_deref().map(|bytes| hash_of(bytes, text));
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|source| io_err("create folder", rel, source))?;
        }
        let bytes = if text {
            keep_disk_form(disk.as_deref(), data)
        } else {
            data.to_vec()
        };
        let temp = temp_beside(&target);
        if let Err(source) = write_temp(&temp, &bytes) {
            let _ = fs::remove_file(&temp);
            return Err(io_err("write", rel, source));
        }
        before_swap();
        if disk.is_none() && expected == Some("") {
            match fs::hard_link(&temp, &target) {
                Ok(()) => {
                    let _ = fs::remove_file(&temp);
                    sync_parent(&target);
                    return written(&target, rel, text);
                }
                Err(source) if source.kind() == io::ErrorKind::AlreadyExists => {
                    let _ = fs::remove_file(&temp);
                    let now = read_disk(&target, rel)?;
                    return Ok(WriteOutcome::Changed {
                        disk_hash: now.map(|bytes| hash_of(&bytes, text)).unwrap_or_default(),
                    });
                }
                // Any other link error (no hard-link support, a cross-device or permission
                // failure) falls back to the replace path, which still checks first and keeps
                // the window described in the module doc.
                Err(_) => {}
            }
        }
        let prev = match make_prev(&target) {
            Ok(prev) => prev,
            Err(source) => {
                let _ = fs::remove_file(&temp);
                return Err(io_err("write", rel, source));
            }
        };
        after_prev();
        // Re-check right before the rename. A change since the first check is refused, and the
        // bytes it left on disk are kept, not replaced. A write that lands after this re-check
        // and before the rename is still replaced (module doc).
        let now = match read_disk(&target, rel) {
            Ok(now) => now,
            Err(error) => {
                // Nothing was renamed. The temp goes; `.wfprev` stays, because the file on disk is
                // unknown and the prev may hold the only copy of the replaced bytes.
                let _ = fs::remove_file(&temp);
                return Err(error);
            }
        };
        if let Some(outcome) = check_expected(now.as_deref(), text, expected) {
            let _ = fs::remove_file(&temp);
            if let Some(prev) = prev {
                self.release_refused_prev(rel, &prev, now.as_deref());
            }
            return Ok(outcome);
        }
        if let Err(source) = fs::rename(&temp, &target) {
            let _ = fs::remove_file(&temp);
            if let Some(prev) = &prev {
                let _ = fs::remove_file(prev);
            }
            return Err(io_err("rename", rel, source));
        }
        sync_parent(&target);
        if let Some(prev) = prev {
            let displaced = match expected {
                Some(expected) => expected.to_owned(),
                None => disk_hash.unwrap_or_default(),
            };
            // The new bytes are already in place, so a settle failure must not report the write
            // as failed. The replaced bytes stay in `prev`, which is never deleted by a sweep.
            let _ = self.settle_prev(rel, &prev, &displaced, text);
        }
        written(&target, rel, text)
    }

    /// [`Vault::write_file`] with a hook that runs before the swap, as in
    /// [`Vault::write_checked_with_hook`]; tests use it to edit the file mid-write.
    ///
    /// # Errors
    /// Refused paths, escapes, or any filesystem failure.
    #[doc(hidden)]
    pub fn write_file_with_hook(
        &self,
        rel: &str,
        data: &[u8],
        before_swap: &mut dyn FnMut(),
    ) -> Result<(), VaultError> {
        // `None` takes whatever is on disk now as the expected bytes, so a change landing
        // while the write runs is kept as a conflict copy instead of being replaced. With no
        // expected digest the write never reports `Changed`, so the outcome carries nothing.
        self.write_checked_with_hook(rel, data, false, None, before_swap, &mut || {})
            .map(drop)
    }

    /// Move a file into the workspace trash; returns the trashed path, relative to the root.
    ///
    /// # Errors
    /// Refused paths, escapes, a missing file, or a failed move.
    pub fn delete_to_trash(&self, rel: &str) -> Result<String, VaultError> {
        self.delete_to_trash_with_hook(rel, &mut |_| {})
    }

    /// [`Vault::delete_to_trash`] with a hook that runs after a trash name is picked and before
    /// the move. Tests use it to simulate another process taking that name in between.
    ///
    /// # Errors
    /// Refused paths, escapes, a missing file, or a failed move.
    #[doc(hidden)]
    pub fn delete_to_trash_with_hook(
        &self,
        rel: &str,
        after_pick: &mut dyn FnMut(&Path),
    ) -> Result<String, VaultError> {
        let target = self.resolve(rel)?;
        // `symlink_metadata`, not `exists`: a dangling link is still a file the user can delete.
        let Ok(meta) = fs::symlink_metadata(&target) else {
            return Err(io_err(
                "delete",
                rel,
                io::Error::from(io::ErrorKind::NotFound),
            ));
        };
        let base = trash_path(rel, &day_stamp(now_ms()));
        // The picked name can be taken by another process before the move (F97-P2-5). A file
        // moves without replacing; a folder rename never replaces a file or a non-empty folder.
        // Either way a taken name fails the move, and the next free name is tried.
        for _ in 0..FREE_NAME_TRIES {
            let dest_rel = self.free_path(&base)?;
            let dest = self.resolve(&dest_rel)?;
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent)
                    .map_err(|source| io_err("create folder", rel, source))?;
            }
            after_pick(&dest);
            let (moved, name_taken) = if meta.is_file() {
                // Only the link step reports `AlreadyExists`; a failed removal of the old name
                // after it must not pick yet another name.
                let moved = trash_file(&target, &dest);
                let name_taken = moved
                    .as_ref()
                    .is_err_and(|err| err.kind() == io::ErrorKind::AlreadyExists);
                (moved, name_taken)
            } else {
                let moved = fs::rename(&target, &dest);
                let name_taken = moved.is_err() && taken(&dest);
                (moved, name_taken)
            };
            match moved {
                Ok(()) => {
                    sync_parent(&target);
                    sync_parent(&dest);
                    return Ok(dest_rel);
                }
                Err(_) if name_taken => {}
                Err(source) => return Err(io_err("delete", rel, source)),
            }
        }
        Err(io_err(
            "delete",
            rel,
            io::Error::new(io::ErrorKind::AlreadyExists, "no free file name"),
        ))
    }

    /// Move a file to a new path without overwriting: a different file already at `to` is
    /// first moved to a conflict copy. Returns that copy's path, if one was made.
    ///
    /// # Errors
    /// Refused or escaping paths, a missing source, or a failed move.
    pub fn rename_checked(&self, from: &str, to: &str) -> Result<Option<String>, VaultError> {
        let src = self.resolve(from)?;
        let dest = self.resolve(to)?;
        let src_real = fs::canonicalize(&src).map_err(|source| io_err("rename", from, source))?;
        let mut aside_rel = None;
        if is_other_file(&src_real, &dest) {
            let aside = self.free_conflict_path(to)?;
            let aside_path = self.resolve(&aside)?;
            fs::rename(&dest, &aside_path).map_err(|source| io_err("rename", to, source))?;
            aside_rel = Some(aside);
        }
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|source| io_err("create folder", to, source))?;
        }
        move_without_replace(&src, &dest).map_err(|source| io_err("rename", from, source))?;
        sync_parent(&src);
        sync_parent(&dest);
        Ok(aside_rel)
    }

    /// Remove leftover generated temp files older than `older_than`; returns how many. Kept
    /// `.wfprev` files are not touched.
    ///
    /// # Errors
    /// Currently never; unreadable entries are skipped.
    pub fn sweep_stale_temps(&self, older_than: Duration) -> Result<usize, VaultError> {
        let cutoff = SystemTime::now()
            .checked_sub(older_than)
            .unwrap_or(UNIX_EPOCH);
        let mut removed = 0;
        sweep_dir(self.root(), 0, cutoff, &mut removed);
        Ok(removed)
    }

    /// Write `mine` over a file that may have changed since `base`, merging the two edits.
    ///
    /// A clean merge is written as the merged text. A clash keeps `mine` in the file and the
    /// disk text in a conflict copy.
    ///
    /// # Errors
    /// Refused paths, escapes, or any filesystem failure.
    pub fn write_text_merging(
        &self,
        rel: &str,
        base: &str,
        mine: &str,
    ) -> Result<MergeWrite, VaultError> {
        self.write_text_merging_with_hook(rel, base, mine, &mut || {})
    }

    /// [`Vault::write_text_merging`] with a hook that runs after each merge and before its
    /// checked write, so tests can change the file mid-merge.
    #[doc(hidden)]
    pub fn write_text_merging_with_hook(
        &self,
        rel: &str,
        base: &str,
        mine: &str,
        before_write: &mut dyn FnMut(),
    ) -> Result<MergeWrite, VaultError> {
        let target = self.resolve(rel)?;
        // Each attempt reads the disk, merges, and writes only if the file still has the hash
        // that was merged from. A write that loses that race starts over with the newer disk text.
        for _ in 0..MERGE_TRIES {
            let raw = read_disk(&target, rel)?;
            // A missing file is expected to stay missing, so a file created in the meantime
            // is seen as a change and the loop merges against it instead of overwriting it.
            let expected = raw
                .as_deref()
                .map_or_else(String::new, |bytes| hash_of(bytes, true));
            let disk_bytes = raw.unwrap_or_else(|| base.as_bytes().to_vec());
            let clean = match std::str::from_utf8(strip_bom(&disk_bytes)) {
                Ok(disk) => match merge_text(base, mine, disk) {
                    TextMerge::Clean(text) => Some(text),
                    TextMerge::Conflict => None,
                },
                // Lossy text could not be merged without losing bytes, so it is a clash.
                Err(_) => None,
            };
            before_write();
            match clean {
                Some(text) => {
                    match self.write_text_checked(rel, &text, Some(expected.as_str()))? {
                        WriteOutcome::Written { hash } => return Ok(MergeWrite::Merged { hash }),
                        WriteOutcome::Changed { .. } => {}
                    }
                }
                None => {
                    // The copy must hold the bytes that `mine` is about to replace, so it is
                    // written first. If this attempt loses the race, its copy is removed again
                    // (we just created it), so only the winning attempt leaves one copy.
                    let conflict_copy = self.free_conflict_path(rel)?;
                    let copy_path = self.resolve(&conflict_copy)?;
                    // A file that appeared at the copy's name is never overwritten; the attempt
                    // starts over so the displaced bytes still get a copy of their own.
                    if let WriteOutcome::Changed { .. } =
                        self.write_bytes_checked(&conflict_copy, &disk_bytes, Some(""))?
                    {
                        continue;
                    }
                    match self.write_text_checked(rel, mine, Some(expected.as_str()))? {
                        WriteOutcome::Written { hash } => {
                            self.copy_ink_beside(rel, &conflict_copy);
                            return Ok(MergeWrite::Conflict {
                                hash,
                                conflict_copy,
                            });
                        }
                        WriteOutcome::Changed { .. } => {
                            let _ = fs::remove_file(&copy_path);
                        }
                    }
                }
            }
        }
        Err(io_err(
            "write",
            rel,
            io::Error::other("the file kept changing during the merge"),
        ))
    }

    /// The first of `base`, `base 2`, `base 3`... that is not taken yet.
    fn free_path(&self, base: &str) -> Result<String, VaultError> {
        let free = first_free(1..=FREE_NAME_TRIES, |n| {
            Ok::<_, VaultError>(taken(&self.resolve(&numbered_path(base, n))?))
        })?;
        if let Some(n) = free {
            return Ok(numbered_path(base, n));
        }
        Err(io_err(
            "create",
            base,
            io::Error::new(io::ErrorKind::AlreadyExists, "no free file name"),
        ))
    }

    /// The first free conflict copy name for `rel` today: `name (conflict <day>).ext`,
    /// then `name (conflict <day> 2).ext`...
    fn free_conflict_path(&self, rel: &str) -> Result<String, VaultError> {
        let day = day_stamp(now_ms());
        let free = first_free(1..=FREE_NAME_TRIES, |n| {
            Ok::<_, VaultError>(taken(&self.resolve(&conflict_copy_path(rel, &day, n))?))
        })?;
        if let Some(n) = free {
            return Ok(conflict_copy_path(rel, &day, n));
        }
        Err(io_err(
            "create",
            rel,
            io::Error::new(io::ErrorKind::AlreadyExists, "no free file name"),
        ))
    }

    /// Compare the replaced bytes with what was expected; keep them if they differ.
    fn settle_prev(
        &self,
        rel: &str,
        prev: &Path,
        displaced: &str,
        text: bool,
    ) -> Result<(), VaultError> {
        let bytes = fs::read(prev).map_err(|source| io_err("read", rel, source))?;
        if hash_of(&bytes, text) == displaced {
            let _ = fs::remove_file(prev);
            return Ok(());
        }
        let copy = self.free_conflict_path(rel)?;
        let dest = self.resolve(&copy)?;
        copy_prev_to(prev, &dest).map_err(|source| io_err("write", rel, source))?;
        self.copy_ink_beside(rel, &copy);
        Ok(())
    }

    /// Give the conflict copy `copy` of the note `rel` its own copy of the note's ink, which
    /// pairs with a note by name. Best effort: a page already at the copy's name is kept, and a
    /// failure leaves the copy without ink rather than failing the write.
    fn copy_ink_beside(&self, rel: &str, copy: &str) {
        let (Ok(from), Ok(to)) = (ink_strokes_dir(rel), ink_strokes_dir(copy)) else {
            return;
        };
        let (Ok(from), Ok(to)) = (self.resolve(&from), self.resolve(&to)) else {
            return;
        };
        let Ok(pages) = fs::read_dir(&from) else {
            return;
        };
        if fs::create_dir_all(&to).is_err() {
            return;
        }
        for page in pages.flatten() {
            if !page.file_type().is_ok_and(|kind| kind.is_file()) {
                continue;
            }
            let target = to.join(page.file_name());
            if !taken(&target) {
                let _ = fs::copy(page.path(), &target);
            }
        }
    }

    /// Drop the `.wfprev` of a refused write. When its bytes equal what is on disk now, it is only
    /// another name for the live file (a hard link), so it is removed. Otherwise the replaced bytes
    /// are the only copy left, and they are kept as a conflict copy that is a real file. If the copy
    /// cannot be made, the `.wfprev` stays.
    fn release_refused_prev(&self, rel: &str, prev: &Path, now: Option<&[u8]>) {
        let same_as_disk = matches!((fs::read(prev), now), (Ok(kept), Some(now)) if kept == now);
        if same_as_disk {
            let _ = fs::remove_file(prev);
            return;
        }
        let outcome = self.free_conflict_path(rel).and_then(|copy| {
            let dest = self.resolve(&copy)?;
            copy_prev_to(prev, &dest).map_err(|source| io_err("write", rel, source))?;
            self.copy_ink_beside(rel, &copy);
            Ok(())
        });
        if let Err(error) = outcome {
            // The `.wfprev` stays, so the replaced bytes are still on disk. Say so rather than
            // drop the failure.
            eprintln!(
                "wf-store: could not keep the replaced bytes of {rel} as a conflict copy; \
                 they remain in {}: {error}",
                prev.display()
            );
        }
    }
}

/// Write a real copy of `prev` to the new file `dest`, then remove `prev`. A copy is never a hard
/// link, so changing one of the two files cannot change the other.
fn copy_prev_to(prev: &Path, dest: &Path) -> io::Result<()> {
    copy_prev_with(prev, dest, fs::File::sync_all)
}

/// `copy_prev_to` with the step that finishes the copy (the fsync) passed in. When writing or
/// finishing fails, the partial `dest` is removed and `prev` is kept, so no half copy is left
/// behind as a conflict copy.
fn copy_prev_with(
    prev: &Path,
    dest: &Path,
    finish: impl FnOnce(&fs::File) -> io::Result<()>,
) -> io::Result<()> {
    let bytes = fs::read(prev)?;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dest)?;
    let copied = file.write_all(&bytes).and_then(|()| finish(&file));
    drop(file);
    if let Err(error) = copied {
        let _ = fs::remove_file(dest);
        return Err(error);
    }
    fs::remove_file(prev)
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;

    /// A fresh directory under the system temp dir, unique per test run.
    fn scratch(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "wf-copy-prev-{name}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn copy_prev_copies_the_bytes_and_removes_prev() {
        let dir = scratch("ok");
        let prev = dir.join("file.md.wfprev");
        let dest = dir.join("conflict.md");
        fs::write(&prev, b"replaced bytes").unwrap();

        copy_prev_to(&prev, &dest).unwrap();

        assert_eq!(fs::read(&dest).unwrap(), b"replaced bytes");
        assert!(!prev.exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_failed_finish_removes_the_partial_copy_and_keeps_prev() {
        let dir = scratch("fail");
        let prev = dir.join("file.md.wfprev");
        let dest = dir.join("conflict.md");
        fs::write(&prev, b"the only copy").unwrap();

        let result = copy_prev_with(&prev, &dest, |_| {
            Err(io::Error::other("injected sync failure"))
        });

        assert!(result.is_err());
        assert!(!dest.exists(), "a partial conflict copy must not be left");
        assert_eq!(fs::read(&prev).unwrap(), b"the only copy");
        fs::remove_dir_all(&dir).unwrap();
    }
}

/// The outcome of a write that put the new bytes at `target`, with their digest read back.
fn written(target: &Path, rel: &str, text: bool) -> Result<WriteOutcome, VaultError> {
    let now = fs::read(target).map_err(|source| io_err("read", rel, source))?;
    Ok(WriteOutcome::Written {
        hash: hash_of(&now, text),
    })
}

/// The bytes to write for a text save of `canonical` (LF, NFC). Where the file already exists,
/// the lines the save did not change keep their stored bytes (line ending and Unicode form), and
/// a byte order mark is kept, so a save rewrites only what changed. A new file, a file that is not
/// UTF-8, or a change too large to align line by line gets the canonical text, with the file's
/// line ending when there is one.
fn keep_disk_form(disk: Option<&[u8]>, canonical: &[u8]) -> Vec<u8> {
    const BOM: &[u8] = b"\xEF\xBB\xBF";
    let Some(disk) = disk else {
        return canonical.to_vec();
    };
    let (bom, body) = match disk.strip_prefix(BOM) {
        Some(rest) => (BOM, rest),
        None => (&[][..], disk),
    };
    let (Ok(old), Ok(new)) = (std::str::from_utf8(body), std::str::from_utf8(canonical)) else {
        return canonical.to_vec();
    };
    let eol = if old.contains("\r\n") { "\r\n" } else { "\n" };
    let old_lines: Vec<&str> = old.split_inclusive('\n').collect();
    let new_lines: Vec<&str> = new.split_inclusive('\n').collect();
    // A line matches when its canonical content and its line ending presence are the same.
    let key = |line: &str| {
        let content = match line.strip_suffix('\n') {
            Some(rest) => rest.strip_suffix('\r').unwrap_or(rest),
            None => line,
        };
        (canonical_text(content), line.ends_with('\n'))
    };
    let old_keys: Vec<_> = old_lines.iter().map(|line| key(line)).collect();
    let new_keys: Vec<_> = new_lines.iter().map(|line| key(line)).collect();
    let (n, m) = (old_keys.len(), new_keys.len());
    if n.saturating_mul(m) > MAX_ALIGN_CELLS {
        let mut out = bom.to_vec();
        out.extend_from_slice(new.replace('\n', eol).as_bytes());
        return out;
    }
    // Longest common subsequence of lines, from the end, so the walk below can go forwards.
    let cell = |i: usize, j: usize| i * (m + 1) + j;
    let mut lcs = vec![0u32; (n + 1) * (m + 1)];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            lcs[cell(i, j)] = if old_keys[i] == new_keys[j] {
                lcs[cell(i + 1, j + 1)] + 1
            } else {
                lcs[cell(i + 1, j)].max(lcs[cell(i, j + 1)])
            };
        }
    }
    let mut out = bom.to_vec();
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        if old_keys[i] == new_keys[j] {
            out.extend_from_slice(old_lines[i].as_bytes());
            i += 1;
            j += 1;
        } else if lcs[cell(i + 1, j)] >= lcs[cell(i, j + 1)] {
            i += 1;
        } else {
            push_new_line(&mut out, new_lines[j], eol);
            j += 1;
        }
    }
    for line in &new_lines[j..] {
        push_new_line(&mut out, line, eol);
    }
    out
}

/// Append a line of the new text with the file's line ending, or none when it has none.
fn push_new_line(out: &mut Vec<u8>, line: &str, eol: &str) {
    match line.strip_suffix('\n') {
        Some(content) => {
            out.extend_from_slice(content.as_bytes());
            out.extend_from_slice(eol.as_bytes());
        }
        None => out.extend_from_slice(line.as_bytes()),
    }
}

/// Largest line-alignment table `keep_disk_form` builds; beyond it the whole text is rewritten.
const MAX_ALIGN_CELLS: usize = 4_000_000;

/// The bytes without a leading UTF-8 byte order mark.
fn strip_bom(bytes: &[u8]) -> &[u8] {
    bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes)
}

/// Digest of text files by canonical text, other files by raw bytes. A "text" file that is not
/// valid UTF-8 is hashed by its raw bytes too: a lossy decode would give two different invalid
/// byte strings the same hash (F97-P2-6).
fn hash_of(bytes: &[u8], text: bool) -> String {
    match text.then(|| std::str::from_utf8(strip_bom(bytes))) {
        Some(Ok(decoded)) => canonical_digest(decoded),
        _ => bytes_digest(bytes),
    }
}

/// The file's bytes, or `None` when it does not exist.
fn read_disk(target: &Path, rel: &str) -> Result<Option<Vec<u8>>, VaultError> {
    match fs::read(target) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(source) if source.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(source) => Err(io_err("read", rel, source)),
    }
}

/// The outcome to report when the file no longer matches `expected`; `None` to go ahead.
/// A missing file has the hash `""`, so `Some("")` means "create only if still absent".
fn check_expected(disk: Option<&[u8]>, text: bool, expected: Option<&str>) -> Option<WriteOutcome> {
    let expected = expected?;
    let disk_hash = disk.map_or_else(String::new, |bytes| hash_of(bytes, text));
    let seen_as_decoded = disk.is_some_and(|bytes| text && expected == lossy_digest(bytes));
    (!seen_as_decoded && !may_replace(Some(expected), disk_hash.as_str()))
        .then_some(WriteOutcome::Changed { disk_hash })
}

/// Digest of the lossy text a reader of a non-UTF-8 file sees (`Vault::read_text`). Callers that
/// only hold that text expect this digest (1.0.0 review P2-1). The race check in `settle_prev`
/// still hashes raw bytes, so differing invalid bytes are kept (F97-P2-6).
fn lossy_digest(bytes: &[u8]) -> String {
    canonical_digest(&String::from_utf8_lossy(strip_bom(bytes)))
}

/// Law V1 (`docs/building/core/laws.md`): bytes on disk may be replaced only when the caller
/// has seen them, or has asked for an unchecked write by expecting nothing.
fn may_replace<T: PartialEq + ?Sized>(expected: Option<&T>, disk: &T) -> bool {
    expected.is_none_or(|expected| expected == disk)
}

/// The first `n` in `candidates` that `is_taken` says is free, or `None` when all are taken.
/// Law V4: trash, conflict-copy and `.wfprev` names come from here, so none lands on a file.
fn first_free<E>(
    candidates: impl IntoIterator<Item = u32>,
    mut is_taken: impl FnMut(u32) -> Result<bool, E>,
) -> Result<Option<u32>, E> {
    for n in candidates {
        if !is_taken(n)? {
            return Ok(Some(n));
        }
    }
    Ok(None)
}

/// Write the new bytes to the temp file and fsync them.
pub(crate) fn write_temp(temp: &Path, data: &[u8]) -> io::Result<()> {
    let mut file = fs::File::create(temp)?;
    file.write_all(data)?;
    file.sync_all()
}

/// Keep a copy of the current file as `<name>.wfprev`, by hard link when possible.
/// `None` when there is no file yet.
fn make_prev(target: &Path) -> io::Result<Option<PathBuf>> {
    if fs::symlink_metadata(target).is_err() {
        return Ok(None);
    }
    let prev = free_prev(target)?;
    if fs::hard_link(target, &prev).is_err()
        && let Err(source) = fs::copy(target, &prev)
    {
        let _ = fs::remove_file(&prev);
        return Err(source);
    }
    Ok(Some(prev))
}

/// The first `<name>.wfprev` (then `<name>.<n>.wfprev`) beside `target` that is not taken. An
/// existing `.wfprev` may hold the only copy of bytes a crash or a failed settle left behind, so
/// it is never overwritten.
fn free_prev(target: &Path) -> io::Result<PathBuf> {
    let base: OsString = target.file_name().unwrap_or_default().to_owned();
    let prev_name = |n: u32| {
        let mut name = base.clone();
        if n > 0 {
            name.push(format!(".{n}"));
        }
        name.push(PREV_SUFFIX);
        target.with_file_name(name)
    };
    let free = first_free(0..FREE_NAME_TRIES, |n| {
        Ok::<_, io::Error>(taken(&prev_name(n)))
    })?;
    if let Some(n) = free {
        return Ok(prev_name(n));
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "no free .wfprev name",
    ))
}

/// Whether something already exists at `path`, even a dangling link.
fn taken(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

/// Whether `dest` exists and is not the file at `src_real` (case-only renames on a
/// case-insensitive disk point at the same file).
fn is_other_file(src_real: &Path, dest: &Path) -> bool {
    if !taken(dest) {
        return false;
    }
    !fs::canonicalize(dest).is_ok_and(|real| real.as_path() == src_real)
}

/// Moves `src` to `dest`, never replacing a file at `dest`.
/// On Windows, uses `MoveFileExW(..., 0)` directly (atomic, no-replace), with a case-only
/// rename exception. Elsewhere, uses atomic hard-link + unlink, with a case-only rename
/// exception.
fn move_without_replace(src: &Path, dest: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        move_windows_no_replace(src, dest)
    }
    #[cfg(not(windows))]
    {
        move_with_link(
            src,
            dest,
            |s, d| fs::hard_link(s, d),
            |p| fs::remove_file(p),
        )
    }
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn move_file_ex_no_replace(src: &Path, dest: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MoveFileExW(
            lp_existing_file_name: *const u16,
            lp_new_file_name: *const u16,
            dw_flags: u32,
        ) -> i32;
    }

    // Raw Win32 `MoveFileExW` enforces legacy `MAX_PATH` (260) unless given an extended-length
    // `\\?\` path (unlike `std::fs`, which adds it automatically). Normalize via `absolute` and
    // prepend `\\?\` (or `\\?\UNC\` for UNC paths) so long vault/trash paths work on Windows.
    let encode = |path: &Path| -> io::Result<Vec<u16>> {
        const BS: u16 = b'\\' as u16;
        const Q: u16 = b'?' as u16;
        const DOT: u16 = b'.' as u16;
        let abs = std::path::absolute(path)?;
        let raw: Vec<u16> = abs.as_os_str().encode_wide().collect();
        if raw.contains(&0) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "path contains interior NUL",
            ));
        }
        let mut wide = if raw.starts_with(&[BS, BS, Q, BS]) || raw.starts_with(&[BS, BS, DOT, BS]) {
            raw
        } else if let Some(rest) = raw.strip_prefix(&[BS, BS]) {
            let mut out: Vec<u16> = r"\\?\UNC\".encode_utf16().collect();
            out.extend_from_slice(rest);
            out
        } else {
            let mut out: Vec<u16> = r"\\?\".encode_utf16().collect();
            out.extend_from_slice(&raw);
            out
        };
        wide.push(0);
        Ok(wide)
    };
    let src_wide = encode(src)?;
    let dest_wide = encode(dest)?;
    // SAFETY: `src_wide` and `dest_wide` are valid, non-null, NUL-terminated UTF-16 paths
    // alive for the duration of the synchronous Win32 `MoveFileExW` call. Flags = 0 omits
    // `MOVEFILE_REPLACE_EXISTING`, so Windows refuses to overwrite an existing destination.
    let ok = unsafe { MoveFileExW(src_wide.as_ptr(), dest_wide.as_ptr(), 0) };
    if ok != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(windows)]
fn move_windows_no_replace(src: &Path, dest: &Path) -> io::Result<()> {
    match move_file_ex_no_replace(src, dest) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists && is_same_file(src, dest) => {
            fs::rename(src, dest)
        }
        Err(err) => Err(err),
    }
}

#[cfg(any(not(windows), test))]
fn unlink_after_link(
    src: &Path,
    dest: &Path,
    remove: impl Fn(&Path) -> io::Result<()>,
) -> io::Result<()> {
    match remove(src) {
        Ok(()) => Ok(()),
        Err(_) if !taken(src) => Ok(()),
        Err(err) => {
            let _ = fs::remove_file(dest);
            Err(err)
        }
    }
}

/// `move_without_replace` with the link and remove steps injected, so tests can simulate a
/// filesystem that refuses hard links or a source name that cannot be removed. When the old
/// name cannot go, the new link is taken back, so the file stays at `src` only.
#[cfg(any(not(windows), test))]
fn move_with_link(
    src: &Path,
    dest: &Path,
    link: impl Fn(&Path, &Path) -> io::Result<()>,
    remove: impl Fn(&Path) -> io::Result<()>,
) -> io::Result<()> {
    match link(src, dest) {
        Ok(()) => unlink_after_link(src, dest, remove),
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists && is_same_file(src, dest) => {
            fs::rename(src, dest)
        }
        Err(err) => Err(err),
    }
}

/// Moves a regular file `src` to `dest` without replacing an existing file at `dest`.
/// On Windows, uses `MoveFileExW(..., 0)` directly (works in AppContainer, on read-only
/// files, and on exFAT/FAT32/SMB without creating duplicate hard links). Elsewhere, uses
/// atomic hard-link + unlink with a case-only rename exception and a fallback to a probed
/// rename on filesystems without hard links.
pub(crate) fn move_file_without_replace(src: &Path, dest: &Path) -> io::Result<()> {
    trash_file(src, dest)
}

/// Moves a file into the trash without replacing one already there. Where the filesystem has
/// no hard links (exFAT, some network shares) it falls back to a plain rename, as before.
fn trash_file(src: &Path, dest: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        move_windows_no_replace(src, dest)
    }
    #[cfg(not(windows))]
    {
        trash_with_link(src, dest, |s, d| fs::hard_link(s, d))
    }
}

/// `trash_file` with the link step injected. Only "no hard links here" errors from the link
/// step fall back to a rename; unlink errors and permission/sharing errors are returned as-is.
#[cfg(any(not(windows), test))]
fn trash_with_link(
    src: &Path,
    dest: &Path,
    link: impl Fn(&Path, &Path) -> io::Result<()>,
) -> io::Result<()> {
    trash_with_link_and_remove(src, dest, link, |p| fs::remove_file(p))
}

/// `trash_with_link` with both link and remove steps injected, keeping link error handling
/// strictly separate from unlink error handling.
#[cfg(any(not(windows), test))]
fn trash_with_link_and_remove(
    src: &Path,
    dest: &Path,
    link: impl Fn(&Path, &Path) -> io::Result<()>,
    remove: impl Fn(&Path) -> io::Result<()>,
) -> io::Result<()> {
    match link(src, dest) {
        Ok(()) => unlink_after_link(src, dest, remove),
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists && is_same_file(src, dest) => {
            fs::rename(src, dest)
        }
        Err(err) if is_no_hard_link(&err) => {
            if is_same_file(src, dest) {
                fs::rename(src, dest)
            } else if !taken(dest) {
                rename_without_replace(src, dest)
            } else {
                Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "the target already exists",
                ))
            }
        }
        Err(err) => Err(err),
    }
}

/// True when the filesystem cannot make hard links at all.
#[cfg(any(not(windows), test))]
fn is_no_hard_link(err: &io::Error) -> bool {
    if matches!(
        err.kind(),
        io::ErrorKind::Unsupported | io::ErrorKind::InvalidInput
    ) {
        return true;
    }
    match err.raw_os_error() {
        // EPERM (1) from vfat, exFAT and Android shared storage; EXDEV (18) across mounts.
        #[cfg(unix)]
        Some(1) | Some(18) => true,
        // ERROR_NOT_SUPPORTED (50) and ERROR_INVALID_FUNCTION (1): what Windows volumes without
        // hard links (exFAT, some network shares) return.
        #[cfg(windows)]
        Some(50) | Some(1) => true,
        _ => false,
    }
}

/// Flushes the folder entry a rename or link just changed, so a power cut on ext4 or f2fs
/// cannot lose the new name after the save was reported done. Best effort: the bytes are
/// already synced, and some volumes (Android shared storage) refuse to open a folder. Windows
/// has no folder fsync; NTFS journals the entry itself.
pub(crate) fn sync_parent(path: &Path) {
    #[cfg(unix)]
    if let Some(parent) = path.parent() {
        let _ = fs::File::open(parent).and_then(|dir| dir.sync_all());
    }
    #[cfg(not(unix))]
    let _ = path;
}

/// Renames `src` to `dest` without replacing a file at `dest`, for filesystems without hard
/// links. A `create_new` probe refuses a name that already exists. The probe is closed before
/// the rename, because an open handle can make the rename fail on Windows. If the rename
/// fails, the probe is removed only while it is still empty, so a file written there by
/// someone else is never deleted.
#[cfg(any(not(windows), test))]
fn rename_without_replace(src: &Path, dest: &Path) -> io::Result<()> {
    rename_with(src, dest, |s, d| fs::rename(s, d))
}

/// `rename_without_replace` with the rename step injected, so tests can fail the rename after
/// the probe exists.
#[cfg(any(not(windows), test))]
fn rename_with(
    src: &Path,
    dest: &Path,
    rename: impl Fn(&Path, &Path) -> io::Result<()>,
) -> io::Result<()> {
    // The probe handle is dropped here, before the rename.
    drop(
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(dest)?,
    );
    rename(src, dest).inspect_err(|_| {
        if fs::metadata(dest).is_ok_and(|m| m.len() == 0) {
            let _ = fs::remove_file(dest);
        }
    })
}

fn is_same_file(a: &Path, b: &Path) -> bool {
    matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(x), Ok(y)) if x == y)
}

/// Current time as milliseconds since the Unix epoch.
fn now_ms() -> i64 {
    crate::now_ms()
}

/// Remove stale generated temp files under `dir`, not following links or entering `.git`.
fn sweep_dir(dir: &Path, depth: usize, cutoff: SystemTime, removed: &mut usize) {
    if depth > WALK_DEPTH_MAX {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            if entry.file_name().to_str() != Some(".git") {
                sweep_dir(&entry.path(), depth + 1, cutoff, removed);
            }
        } else if kind.is_file()
            && is_stale_temp(&entry, cutoff)
            && fs::remove_file(entry.path()).is_ok()
        {
            *removed += 1;
        }
    }
}

/// Whether a generated temp file was last modified at or before `cutoff`. `.wfprev` files are
/// never swept: one may hold the only copy of bytes a crash left behind.
fn is_stale_temp(entry: &fs::DirEntry, cutoff: SystemTime) -> bool {
    let file_name = entry.file_name();
    let Some(name) = file_name.to_str() else {
        return false;
    };
    if !is_generated_temp(name) {
        return false;
    }
    entry
        .metadata()
        .and_then(|meta| meta.modified())
        .is_ok_and(|modified| modified <= cutoff)
}

/// The laws on [`may_replace`] and [`first_free`], stated once and checked two ways:
/// exhaustively over small inputs by `cargo test`, and for every input in the same bounds by
/// Kani (`cargo kani -p wf-store`). See `docs/building/core/laws.md`.
#[cfg(any(test, kani))]
mod laws {
    use super::{first_free, may_replace};

    /// Law V1: with an expectation, replace exactly when it matches the disk; without one
    /// (an unchecked write), always.
    pub(super) fn check_may_replace(expected: Option<u8>, disk: u8) {
        let allowed = may_replace(expected.as_ref(), &disk);
        match expected {
            Some(seen) => assert_eq!(allowed, seen == disk),
            None => assert!(allowed),
        }
    }

    /// Law V4: the chosen name is in range and free, every earlier one is taken, and `None`
    /// means every candidate was taken. `taken` holds one bit per candidate number below 16.
    pub(super) fn check_first_free(taken: u16, start: u32, tries: u32) {
        let is_taken = |n: u32| n < 16 && taken & (1u16 << n) != 0;
        let end = start + tries;
        let chosen = first_free(start..end, |n| Ok::<_, ()>(is_taken(n)));
        assert!(chosen.is_ok(), "the predicate never fails");
        if let Ok(Some(n)) = chosen {
            assert!((start..end).contains(&n));
            assert!(!is_taken(n));
            assert!((start..n).all(is_taken));
        } else {
            assert!((start..end).all(is_taken));
        }
    }
}

#[cfg(test)]
mod law_tests {
    use super::laws::{check_first_free, check_may_replace};

    #[test]
    fn may_replace_only_seen_bytes_for_every_byte_pair() {
        for disk in 0..=u8::MAX {
            check_may_replace(None, disk);
            for seen in 0..=u8::MAX {
                check_may_replace(Some(seen), disk);
            }
        }
    }

    #[test]
    fn free_name_is_never_taken_for_every_taken_set() {
        for taken in 0..=u16::MAX {
            for start in 0..=1 {
                for tries in 0..=15 {
                    check_first_free(taken, start, tries);
                }
            }
        }
    }
}

/// Kani proofs of the same laws for every input; `cargo` never builds them. Run with
/// `cargo kani -p wf-store`.
#[cfg(kani)]
mod proofs {
    use super::laws::{check_first_free, check_may_replace};

    #[kani::proof]
    fn may_replace_only_seen_bytes() {
        check_may_replace(kani::any(), kani::any());
    }

    #[kani::proof]
    #[kani::unwind(17)]
    fn free_name_is_never_taken() {
        let start: u32 = kani::any();
        let tries: u32 = kani::any();
        kani::assume(start <= 1 && tries <= 15);
        check_first_free(kani::any(), start, tries);
    }
}

#[cfg(test)]
mod move_tests {
    use super::{
        is_no_hard_link, move_file_without_replace, move_with_link, move_without_replace,
        rename_with, rename_without_replace, trash_with_link, trash_with_link_and_remove,
    };
    use std::fs;
    use std::io;

    #[test]
    fn move_takes_the_link_back_when_the_old_name_cannot_go() {
        let dir = std::env::temp_dir().join(format!("wf-nr-unlink-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.md");
        let dest = dir.join("dest.md");
        fs::write(&src, "kept").unwrap();

        let busy = |_: &std::path::Path| Err(io::Error::from(io::ErrorKind::PermissionDenied));
        let err = move_with_link(&src, &dest, |s, d| fs::hard_link(s, d), busy)
            .expect_err("old name stays");
        assert_eq!(err.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(fs::read_to_string(&src).unwrap(), "kept");
        assert!(!dest.exists(), "the new link is taken back");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn trash_falls_back_to_rename_when_hard_links_are_unsupported() {
        let dir = std::env::temp_dir().join(format!("wf-nr-nolink-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.md");
        let dest = dir.join("dest.md");
        fs::write(&src, "moved").unwrap();

        let no_links = |_: &std::path::Path, _: &std::path::Path| {
            Err(io::Error::from(io::ErrorKind::Unsupported))
        };
        trash_with_link(&src, &dest, no_links).unwrap();
        assert!(!src.exists());
        assert_eq!(fs::read_to_string(&dest).unwrap(), "moved");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn trash_does_not_fall_back_to_rename_on_a_permission_error() {
        let dir = std::env::temp_dir().join(format!("wf-nr-denied-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.md");
        let dest = dir.join("dest.md");
        fs::write(&src, "kept").unwrap();

        let denied = |_: &std::path::Path, _: &std::path::Path| {
            Err(io::Error::from(io::ErrorKind::PermissionDenied))
        };
        let err = trash_with_link(&src, &dest, denied).expect_err("must not move");
        assert_eq!(err.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(fs::read_to_string(&src).unwrap(), "kept");
        assert!(!dest.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rename_fallback_leaves_no_placeholder_when_the_rename_fails() {
        let dir = std::env::temp_dir().join(format!("wf-nr-placeholder-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("missing.md");
        let dest = dir.join("dest.md");

        let _ = rename_without_replace(&src, &dest).expect_err("source is missing");
        assert!(!dest.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn move_refuses_an_existing_destination_and_keeps_both_files() {
        let dir = std::env::temp_dir().join(format!("wf-nr-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.md");
        let dest = dir.join("dest.md");
        fs::write(&src, "moved").unwrap();
        fs::write(&dest, "created in the race window").unwrap();

        let err = move_without_replace(&src, &dest).expect_err("must not replace");
        assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(
            fs::read_to_string(&dest).unwrap(),
            "created in the race window"
        );
        assert_eq!(fs::read_to_string(&src).unwrap(), "moved");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn move_to_a_free_destination_removes_the_source() {
        let dir = std::env::temp_dir().join(format!("wf-nr-free-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.md");
        let dest = dir.join("dest.md");
        fs::write(&src, "moved").unwrap();

        move_without_replace(&src, &dest).unwrap();
        assert!(!src.exists());
        assert_eq!(fs::read_to_string(&dest).unwrap(), "moved");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rename_fallback_keeps_a_file_that_appears_at_the_destination() {
        let dir = std::env::temp_dir().join(format!("wf-nr-fallback-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.md");
        let dest = dir.join("dest.md");
        fs::write(&src, "moved").unwrap();
        fs::write(&dest, "created in the race window").unwrap();

        let err = rename_without_replace(&src, &dest).expect_err("must not replace");
        assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(
            fs::read_to_string(&dest).unwrap(),
            "created in the race window"
        );
        assert_eq!(fs::read_to_string(&src).unwrap(), "moved");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rename_fallback_moves_to_a_free_destination() {
        let dir = std::env::temp_dir().join(format!("wf-nr-fallback-free-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.md");
        let dest = dir.join("dest.md");
        fs::write(&src, "moved").unwrap();

        rename_without_replace(&src, &dest).unwrap();
        assert!(!src.exists());
        assert_eq!(fs::read_to_string(&dest).unwrap(), "moved");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rename_fallback_keeps_a_non_empty_destination_when_the_rename_fails() {
        let dir = std::env::temp_dir().join(format!("wf-nr-nonempty-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.md");
        let dest = dir.join("dest.md");
        fs::write(&src, "moved").unwrap();

        // Someone writes to the probe, then the rename fails: the len == 0 guard must keep it.
        let write_then_fail = |_: &std::path::Path, d: &std::path::Path| -> io::Result<()> {
            fs::write(d, "written after the probe").unwrap();
            Err(io::Error::from(io::ErrorKind::PermissionDenied))
        };
        let err = rename_with(&src, &dest, write_then_fail).expect_err("rename fails");
        assert_eq!(err.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(
            fs::read_to_string(&dest).unwrap(),
            "written after the probe"
        );
        assert_eq!(fs::read_to_string(&src).unwrap(), "moved");
        let _ = fs::remove_dir_all(&dir);
    }

    // wf-store has no libc dependency, so the errno values are literal numbers.
    #[cfg(unix)]
    #[test]
    fn unix_eperm_and_exdev_links_mean_no_hard_link() {
        // EPERM = 1 (vfat, exFAT, Android shared storage), EXDEV = 18 (across mounts).
        assert!(is_no_hard_link(&io::Error::from_raw_os_error(1)));
        assert!(is_no_hard_link(&io::Error::from_raw_os_error(18)));
        // EACCES = 13 is a real permission error and must still fail.
        assert!(!is_no_hard_link(&io::Error::from_raw_os_error(13)));
    }

    #[cfg(windows)]
    #[test]
    fn windows_not_supported_codes_mean_no_hard_link() {
        // ERROR_NOT_SUPPORTED = 50, ERROR_INVALID_FUNCTION = 1.
        assert!(is_no_hard_link(&io::Error::from_raw_os_error(50)));
        assert!(is_no_hard_link(&io::Error::from_raw_os_error(1)));
        // ERROR_ACCESS_DENIED = 5 must still fail.
        assert!(!is_no_hard_link(&io::Error::from_raw_os_error(5)));
    }

    #[test]
    fn move_file_refuses_existing_destination_and_keeps_both_files() {
        let dir = std::env::temp_dir().join(format!("wf-nr-mf-exists-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.md");
        let dest = dir.join("dest.md");
        fs::write(&src, "from").unwrap();
        fs::write(&dest, "existing").unwrap();

        let err = move_file_without_replace(&src, &dest).expect_err("must not overwrite");
        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read_to_string(&src).unwrap(), "from");
        assert_eq!(fs::read_to_string(&dest).unwrap(), "existing");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn move_file_supports_case_only_rename() {
        let dir = std::env::temp_dir().join(format!("wf-nr-case-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("case-note.md");
        let dest = dir.join("Case-Note.md");
        fs::write(&src, "same file").unwrap();

        move_file_without_replace(&src, &dest).unwrap();
        assert_eq!(fs::read_to_string(&dest).unwrap(), "same file");
        let names: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["Case-Note.md"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn trash_does_not_fall_back_when_remove_fails_with_no_hard_link_code() {
        let dir = std::env::temp_dir().join(format!("wf-nr-unlink-code-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.md");
        let dest = dir.join("dest.md");
        fs::write(&src, "kept").unwrap();

        // Raw OS error 1 is EPERM on Unix and ERROR_INVALID_FUNCTION on Windows — both are
        // classified as `is_no_hard_link`, but coming from `remove` must NEVER trigger rename.
        // Simulate a successful link with `fs::copy` so this runs even in Windows AppContainer
        // where `fs::hard_link` itself returns ERROR_ACCESS_DENIED (5).
        let sim_link = |s: &std::path::Path, d: &std::path::Path| fs::copy(s, d).map(|_| ());
        let remove_err = |_: &std::path::Path| Err(io::Error::from_raw_os_error(1));
        let err = trash_with_link_and_remove(&src, &dest, sim_link, remove_err)
            .expect_err("unlink failure must not fall back to rename");
        assert_eq!(err.raw_os_error(), Some(1));
        assert_eq!(fs::read_to_string(&src).unwrap(), "kept");
        assert!(!dest.exists(), "the new link must be rolled back");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn trash_no_hard_link_handles_case_only_rename_and_refuses_existing_dest() {
        let dir = std::env::temp_dir().join(format!("wf-nr-nolink-case-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let no_links = |_: &std::path::Path, _: &std::path::Path| {
            Err(io::Error::from(io::ErrorKind::Unsupported))
        };

        // Case-only rename under no-hard-link must succeed.
        let lower = dir.join("alpha.md");
        let upper = dir.join("Alpha.md");
        fs::write(&lower, "alpha").unwrap();
        trash_with_link(&lower, &upper, no_links).unwrap();
        assert_eq!(fs::read_to_string(&upper).unwrap(), "alpha");

        // Distinct existing target under no-hard-link must fail with AlreadyExists.
        let other = dir.join("other.md");
        fs::write(&other, "other").unwrap();
        let err = trash_with_link(&upper, &other, no_links).expect_err("must not overwrite");
        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read_to_string(&upper).unwrap(), "alpha");
        assert_eq!(fs::read_to_string(&other).unwrap(), "other");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    #[allow(
        clippy::permissions_set_readonly_false,
        reason = "Windows-only test cleanup before removing temp dir"
    )]
    fn windows_read_only_file_rename_leaves_no_duplicate_link() {
        let dir = std::env::temp_dir().join(format!("wf-nr-win-ro-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("readonly.md");
        let dest = dir.join("renamed.md");
        fs::write(&src, "immutable content").unwrap();
        let mut perms = fs::metadata(&src).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&src, perms).unwrap();

        move_file_without_replace(&src, &dest).unwrap();
        assert!(!src.exists(), "source must not remain as a duplicate link");
        assert_eq!(fs::read_to_string(&dest).unwrap(), "immutable content");
        let names: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["renamed.md"]);

        // Read-only source against an existing target must fail without aliasing.
        let existing = dir.join("existing.md");
        fs::write(&existing, "do not overwrite").unwrap();
        let err = move_file_without_replace(&dest, &existing).expect_err("must not overwrite");
        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read_to_string(&dest).unwrap(), "immutable content");
        assert_eq!(fs::read_to_string(&existing).unwrap(), "do not overwrite");

        let mut clear = fs::metadata(&dest).unwrap().permissions();
        clear.set_readonly(false);
        fs::set_permissions(&dest, clear).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }
}
