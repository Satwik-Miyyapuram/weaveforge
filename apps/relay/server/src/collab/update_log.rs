//! Per-document append-only update log on disk. Each record is a u32 LE length, then the bytes.

use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

/// File extension of a document's log.
const EXT: &str = ".ylog";

/// Longest item id that may name a log file.
const MAX_ID_LEN: usize = 128;

/// Whether `item_id` may name a log file: 1 to 128 ASCII letters, digits, `-` or `_`.
#[must_use]
pub fn is_safe_item_id(item_id: &str) -> bool {
    !item_id.is_empty()
        && item_id.len() <= MAX_ID_LEN
        && item_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The log file for `item_id` under `dir` (the id's bytes, as lowercase hex). `None` when the
/// id is not safe to name a file from.
#[must_use]
pub fn log_path(dir: &Path, item_id: &str) -> Option<PathBuf> {
    if !is_safe_item_id(item_id) {
        return None;
    }
    let hex: String = item_id.bytes().map(|b| format!("{b:02x}")).collect();
    Some(dir.join(format!("{hex}{EXT}")))
}

/// The item id a log file belongs to; `None` for any other file.
#[must_use]
pub fn item_from_path(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_str()?;
    let hex = name.strip_suffix(EXT)?;
    if hex.len() % 2 != 0 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let bytes = hex
        .as_bytes()
        .chunks(2)
        .map(|pair| {
            std::str::from_utf8(pair)
                .ok()
                .and_then(|digits| u8::from_str_radix(digits, 16).ok())
        })
        .collect::<Option<Vec<u8>>>()?;
    String::from_utf8(bytes).ok()
}

/// The item ids that have a log file in `dir`, sorted. Empty if `dir` is missing.
pub fn list_logs(dir: &Path) -> io::Result<Vec<String>> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err),
    };
    let mut items = Vec::new();
    for entry in entries {
        if let Some(item) = item_from_path(&entry?.path()) {
            items.push(item);
        }
    }
    items.sort();
    Ok(items)
}

/// Passes each complete record in the file at `path` to `visit`, one at a time, and returns the
/// byte length those records span. A torn record from a crash mid-append is not visited.
fn visit_records(path: &Path, mut visit: impl FnMut(&[u8]) -> io::Result<()>) -> io::Result<u64> {
    let mut reader = BufReader::new(File::open(path)?);
    let mut good: u64 = 0;
    let mut head = [0_u8; 4];
    loop {
        match reader.read_exact(&mut head) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::UnexpectedEof => break,
            Err(err) => return Err(err),
        }
        let len = u64::from(u32::from_le_bytes(head));
        // `take` reads at most `len` bytes, so a bogus length reserves no more than the file holds.
        let mut body = Vec::new();
        let _read: usize = (&mut reader).take(len).read_to_end(&mut body)?;
        if u64::try_from(body.len()) != Ok(len) {
            break;
        }
        visit(&body)?;
        good += 4 + len;
    }
    Ok(good)
}

/// Writes `tail` to a new `<log>.<nanos>.bad` file beside the log and fsyncs it. The name does
/// not end in `.ylog`, so the side file is never listed as a document log.
fn keep_aside(path: &Path, tail: &[u8]) -> io::Result<()> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or(0);
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let side = path.with_file_name(format!("{name}.{nanos}.bad"));
    let mut file = OpenOptions::new().write(true).create_new(true).open(side)?;
    file.write_all(tail)?;
    file.sync_all()
}

/// Shared file state behind [`UpdateLog`] and [`LogHandle`].
struct LogState {
    path: PathBuf,
    file: File,
}

/// Cloneable handle to a room's update log so blocking disk I/O can run on
/// `tokio::task::spawn_blocking` without holding the room mutex.
#[derive(Clone)]
pub struct LogHandle {
    state: Arc<Mutex<LogState>>,
}

impl LogHandle {
    /// Appends one update and fsyncs it.
    pub fn append(&self, update: &[u8]) -> io::Result<()> {
        let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        append_to_file(&mut guard.file, update)
    }

    /// The log file's length in bytes.
    pub fn byte_len(&self) -> io::Result<u64> {
        let guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        guard.file.metadata().map(|meta| meta.len())
    }

    /// Empties the log, after its updates are saved.
    pub fn truncate(&self) -> io::Result<()> {
        let guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        truncate_path(&guard.path)
    }

    /// Replaces the whole log with the single record `update`.
    pub fn replace_with(&self, update: &[u8]) -> io::Result<()> {
        let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        replace_log_state(&mut guard, update)
    }
}

fn append_to_file(file: &mut File, update: &[u8]) -> io::Result<()> {
    let len = u32::try_from(update.len())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "update longer than u32::MAX"))?;
    // One write, so a crash leaves at most a torn record at the tail.
    let mut record = Vec::with_capacity(4 + update.len());
    record.extend_from_slice(&len.to_le_bytes());
    record.extend_from_slice(update);
    file.write_all(&record)?;
    file.sync_data()
}

fn truncate_path(path: &Path) -> io::Result<()> {
    // An append-only handle cannot set_len on Windows, so truncate through a write handle.
    let file = OpenOptions::new().write(true).open(path)?;
    file.set_len(0)?;
    file.sync_data()
}

fn replace_log_state(state: &mut LogState, update: &[u8]) -> io::Result<()> {
    let name = state
        .path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    // Not ending in `.ylog`, so a side file left by a crash is never listed as a log.
    let side = state.path.with_file_name(format!("{name}.tmp"));
    let len = u32::try_from(update.len())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "update longer than u32::MAX"))?;
    let mut out = File::create(&side)?;
    out.write_all(&len.to_le_bytes())?;
    out.write_all(update)?;
    out.sync_all()?;
    // Windows cannot rename over a file this process still holds open, so let go of the
    // log first; `out` holds the slot until the log is reopened below.
    drop(std::mem::replace(&mut state.file, out));
    let renamed = fs::rename(&side, &state.path);
    // Reopened either way: the new log after a rename, the untouched old one after a
    // failed one. Appends must never go to the side file.
    let reopened = OpenOptions::new().append(true).read(true).open(&state.path);
    let reopen_failed = match reopened {
        Ok(file) => {
            state.file = file;
            None
        }
        Err(err) => Some(err),
    };
    if renamed.is_err() || reopen_failed.is_some() {
        let _gone: io::Result<()> = fs::remove_file(&side);
    }
    renamed?;
    reopen_failed.map_or(Ok(()), Err)
}

/// An open update log for one document.
pub struct UpdateLog {
    state: Arc<Mutex<LogState>>,
}

impl UpdateLog {
    /// Opens the log for `item_id` under `dir`, creating it (and `dir`) if needed. A torn tail
    /// left by a crash is cut off first, so later appends follow complete records.
    pub fn open(dir: &Path, item_id: &str) -> io::Result<Self> {
        fs::create_dir_all(dir)?;
        let path = log_path(dir, item_id).ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "item id is not a safe file name",
            )
        })?;
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .read(true)
            .open(&path)?;
        let good = visit_records(&path, |_| Ok(()))?;
        if good < fs::metadata(&path)?.len() {
            // Records after a bad header cannot be framed again, so cutting drops them. Keep
            // the cut bytes beside the log first, so nothing is lost on disk.
            let mut tail = Vec::new();
            let mut reader = File::open(&path)?;
            let _at: u64 = reader.seek(SeekFrom::Start(good))?;
            let _read: usize = reader.read_to_end(&mut tail)?;
            keep_aside(&path, &tail)?;
            let cut = OpenOptions::new().write(true).open(&path)?;
            cut.set_len(good)?;
            cut.sync_data()?;
        }
        Ok(Self {
            state: Arc::new(Mutex::new(LogState { path, file })),
        })
    }

    /// A cloneable handle for running disk I/O on a blocking worker thread.
    #[must_use]
    pub fn handle(&self) -> LogHandle {
        LogHandle {
            state: self.state.clone(),
        }
    }

    /// Appends one update and fsyncs it.
    pub fn append(&mut self, update: &[u8]) -> io::Result<()> {
        let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        append_to_file(&mut guard.file, update)
    }

    /// Calls `visit` with each complete update in order, reading one record at a time so the
    /// whole log is never held in memory; a torn tail is skipped.
    pub fn for_each(&self, visit: impl FnMut(&[u8]) -> io::Result<()>) -> io::Result<()> {
        let path = self
            .state
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .path
            .clone();
        visit_records(&path, visit).map(|_| ())
    }

    /// Every complete update in the file, in order; a torn tail is ignored.
    pub fn read_all(&self) -> io::Result<Vec<Vec<u8>>> {
        let mut out = Vec::new();
        self.for_each(|update| {
            out.push(update.to_vec());
            Ok(())
        })?;
        Ok(out)
    }

    /// Empties the log, after its updates are saved.
    pub fn truncate(&mut self) -> io::Result<()> {
        let guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        truncate_path(&guard.path)
    }

    /// The log file's length in bytes.
    pub fn byte_len(&self) -> io::Result<u64> {
        let guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        guard.file.metadata().map(|meta| meta.len())
    }

    /// Replaces the whole log with the single record `update`. The record is written to a side
    /// file and renamed over the log, so a crash leaves either the old log or the new one.
    pub fn replace_with(&mut self, update: &[u8]) -> io::Result<()> {
        let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        replace_log_state(&mut guard, update)
    }

    /// Deletes the log file; a log that is already gone is fine.
    pub fn remove(self) -> io::Result<()> {
        let path = self
            .state
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .path
            .clone();
        drop(self.state);
        match fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch_dir(name: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("ylog-{name}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).expect("create scratch dir");
        dir
    }

    fn record(body: &[u8]) -> Vec<u8> {
        let len = u32::try_from(body.len()).expect("short body");
        let mut out = len.to_le_bytes().to_vec();
        out.extend_from_slice(body);
        out
    }

    #[test]
    fn replace_with_leaves_one_record_and_later_appends_follow_it() {
        let dir = scratch_dir("replace");
        let mut log = UpdateLog::open(&dir, "doc1").expect("open log");
        log.append(b"one").expect("append");
        log.append(b"two").expect("append");
        log.replace_with(b"all").expect("replace");
        log.append(b"three").expect("append after replace");
        assert_eq!(
            log.read_all().expect("read"),
            vec![b"all".to_vec(), b"three".to_vec()]
        );
        assert_eq!(log.byte_len().expect("len"), 4 + 3 + 4 + 5);
        log.remove().expect("remove log");
        let left: Vec<PathBuf> = fs::read_dir(&dir)
            .expect("list dir")
            .map(|entry| entry.expect("entry").path())
            .collect();
        assert!(left.is_empty(), "side file left behind: {left:?}");
        fs::remove_dir(&dir).expect("remove scratch dir");
    }

    #[test]
    fn mid_file_corruption_keeps_valid_prefix_and_moves_tail_aside() {
        let dir = scratch_dir("midfile");
        let path = log_path(&dir, "doc1").expect("safe id");
        // One good record, then a corrupt length header followed by a valid record.
        let bad_tail = [u32::MAX.to_le_bytes().to_vec(), record(b"xy")].concat();
        fs::write(&path, [record(b"abc"), bad_tail.clone()].concat()).expect("write log");

        let log = UpdateLog::open(&dir, "doc1").expect("open log");
        assert_eq!(fs::metadata(&path).expect("log meta").len(), 7);
        assert_eq!(log.read_all().expect("read"), vec![b"abc".to_vec()]);
        drop(log);

        // The cut bytes are kept in a side file, not discarded.
        let file_name = path
            .file_name()
            .expect("log name")
            .to_string_lossy()
            .into_owned();
        let sides: Vec<PathBuf> = fs::read_dir(&dir)
            .expect("list dir")
            .map(|entry| entry.expect("entry").path())
            .filter(|p| {
                let name = p.file_name().expect("name").to_string_lossy().into_owned();
                name.starts_with(&format!("{file_name}.")) && name.ends_with(".bad")
            })
            .collect();
        assert_eq!(sides.len(), 1, "expected one side file, got {sides:?}");
        assert_eq!(fs::read(&sides[0]).expect("read side file"), bad_tail);

        for side in &sides {
            fs::remove_file(side).expect("remove side file");
        }
        fs::remove_file(&path).expect("remove log");
        fs::remove_dir(&dir).expect("remove scratch dir");
    }
}
