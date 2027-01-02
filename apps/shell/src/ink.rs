//! Client for the Windows Ink handwriting helper: NDJSON over a child process.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, Mutex, Weak};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use crate::util::lock_or_recover;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use specta::Type;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{mpsc, oneshot, watch};

/// Lines waiting for the helper; pen updates beyond this are dropped, not queued.
const OUTBOX_CAPACITY: usize = 256;

/// Per-request answer timeout.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
/// How long the helper has to print its ready line.
pub const READY_TIMEOUT: Duration = Duration::from_secs(30);
/// Close the .NET helper process after this long with no requests, reclaiming its RSS.
const IDLE_EVICT: Duration = Duration::from_secs(60);
/// How often the idle watcher checks `last_used`.
const IDLE_WATCH_EVERY: Duration = Duration::from_secs(15);
/// Longest protocol line accepted from the helper, in bytes.
pub const INK_MAX_LINE_BYTES: usize = 1024 * 1024;

/// Error text when the helper cannot be used on this machine.
pub const INK_NOT_AVAILABLE: &str = "The Windows handwriting recogniser is not available. Turn it on in Windows Settings › Time & language › Language & region: open your language's options and add Handwriting.";
/// Error text when the helper does not answer within the timeout.
pub const INK_TIMED_OUT: &str = "The handwriting recogniser did not answer in time.";
/// Error text when the helper exits before answering.
pub const INK_STOPPED: &str = "The handwriting recogniser stopped before answering.";
/// Error text when the helper is too far behind to take another request.
pub const INK_BUSY: &str = "The handwriting recogniser is busy. Try again in a moment.";
/// Error text for requests cut off by `dispose`.
pub const INK_DISPOSED: &str = "The handwriting recogniser was stopped.";
/// Error text when the helper reports failure without a message.
pub const INK_FAILED: &str = "The handwriting recogniser failed.";
/// Diagnostic when the helper never sends its ready line.
pub const INK_NO_READY: &str = "ink-recogniser: no ready line; giving up on this helper";
/// Diagnostic prefix for a protocol line that is not JSON; the line follows.
pub const INK_UNPARSEABLE_LINE: &str = "ink-recogniser: unparseable line";
/// Diagnostic prefix for a failed spawn; `<path>: <error>` follows.
pub const INK_START_FAILED: &str = "ink-recogniser: could not start";
/// Diagnostic when a protocol line exceeds `INK_MAX_LINE_BYTES`.
pub const INK_LINE_TOO_LONG: &str = "ink-recogniser: line too long; giving up on this helper";
/// Diagnostic when the helper says it is ready; the version follows.
pub const INK_READY: &str = "ink-recogniser: ready";
/// Prefix of a line the helper printed on stderr.
pub const INK_STDERR: &str = "ink-recogniser stderr:";

/// Writes and reads of the helper process; the far end is injectable for tests.
pub type HelperIo = (
    Box<dyn AsyncWrite + Send + Unpin>,
    Box<dyn AsyncRead + Send + Unpin>,
);
/// Starts a helper at the given path and returns its stdin and stdout.
pub type Spawner = Arc<dyn Fn(&Path) -> io::Result<HelperIo> + Send + Sync>;

type Diagnostic = Arc<dyn Fn(&str) + Send + Sync>;

/// One stroke list per line; each stroke is a flat list of coordinates.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InkRecognitionLineInput {
    /// Strokes of this line, each a flat `[x, y, t, ...]` list.
    pub strokes: Vec<Vec<f64>>,
}

/// A page of ink to recognise.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InkRecognitionRequest {
    /// Lines in reading order.
    pub lines: Vec<InkRecognitionLineInput>,
    /// Expected words; absent when not sent.
    pub vocabulary: Option<Vec<String>>,
    /// BCP 47 language tag; absent when not sent.
    pub lang: Option<String>,
}

/// One recognised word.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InkRecognitionWord {
    /// Readings of the word, best first.
    #[serde(default)]
    pub candidates: Vec<String>,
    /// Per candidate, whether it is in the vocabulary; null when not given.
    #[serde(default)]
    pub known: Option<Vec<bool>>,
    /// Joins with the next word; null when not given.
    #[serde(default)]
    pub join: Option<String>,
}

/// One recognised line.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InkRecognitionLine {
    /// Line text.
    pub text: String,
    /// Engine confidence, 0 to 1.
    pub confidence: f64,
    /// Other readings of the whole line, best first; empty when none.
    #[serde(default)]
    pub alternatives: Vec<String>,
    /// Words in the line; empty when the engine gives none.
    #[serde(default)]
    pub words: Vec<InkRecognitionWord>,
}

/// The helper's answer to a recognise request.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InkRecognitionResult {
    /// Engine that produced the answer; `windows-ink@1` when the helper leaves it out.
    #[serde(default = "default_engine")]
    pub engine: String,
    /// Engine time in milliseconds; 0 when left out.
    #[serde(default)]
    pub ms: f64,
    /// Recognised lines in the order sent; empty when left out.
    #[serde(default)]
    pub lines: Vec<InkRecognitionLine>,
}

/// The engine name the TS client assumes when the helper does not say.
fn default_engine() -> String {
    "windows-ink@1".to_owned()
}

/// Pen state forwarded to the helper for haptic feedback.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum InkHapticsMessage {
    /// The active pen tool changed.
    Tool {
        /// Tool name.
        tool: String,
    },
    /// A pen sample.
    Update {
        /// Normalised pen pressure.
        pressure: f64,
        /// Pen speed.
        velocity: f64,
    },
    /// The pen left the surface.
    Stop,
}

/// Longest tool name sent to the helper, in characters, as the Electron client does.
const HAPTICS_TOOL_MAX_CHARS: usize = 32;

/// The helper's line for a page's pen message; `None` when a number cannot be written.
fn haptics_line(message: &InkHapticsMessage) -> Option<String> {
    match message {
        InkHapticsMessage::Tool { tool } => {
            let tool: String = tool.chars().take(HAPTICS_TOOL_MAX_CHARS).collect();
            Some(format!(
                r#"{{"type":"haptics-tool","tool":{}}}"#,
                serde_json::to_string(&tool).ok()?
            ))
        }
        InkHapticsMessage::Update { pressure, velocity } => Some(format!(
            r#"{{"type":"haptics-update","pressure":{},"velocity":{}}}"#,
            serde_json::to_string(pressure).ok()?,
            serde_json::to_string(velocity).ok()?
        )),
        InkHapticsMessage::Stop => Some(r#"{"type":"haptics-stop"}"#.to_owned()),
    }
}

/// Builds a request from untrusted JSON; `None` when the shape is wrong.
#[must_use]
pub fn read_ink_request(request: &Value) -> Option<InkRecognitionRequest> {
    let object = request.as_object()?;
    let lines = object
        .get("lines")?
        .as_array()?
        .iter()
        .map(read_ink_line)
        .collect::<Option<Vec<_>>>()?;
    let vocabulary = match object.get("vocabulary") {
        None => None,
        Some(value) => Some(
            value
                .as_array()?
                .iter()
                .map(|word| word.as_str().map(str::to_owned))
                .collect::<Option<Vec<_>>>()?,
        ),
    };
    let lang = match object.get("lang") {
        None => None,
        Some(value) => Some(value.as_str()?.to_owned()),
    };
    Some(InkRecognitionRequest {
        lines,
        vocabulary,
        lang,
    })
}

fn read_ink_line(line: &Value) -> Option<InkRecognitionLineInput> {
    let strokes = line
        .get("strokes")?
        .as_array()?
        .iter()
        .map(|stroke| {
            stroke
                .as_array()?
                .iter()
                .map(Value::as_f64)
                .collect::<Option<Vec<f64>>>()
        })
        .collect::<Option<Vec<Vec<f64>>>>()?;
    Some(InkRecognitionLineInput { strokes })
}

/// Location of the bundled helper; `None` off Windows or on an unsupported CPU.
///
/// An ARM64 machine prefers its native `win-arm64` helper and falls back to
/// `win-x64` (emulated) when the installer shipped only that one.
#[must_use]
pub fn ink_recogniser_path(platform: &str, arch: &str, resources: &Path) -> Option<PathBuf> {
    if platform != "windows" {
        return None;
    }
    let candidates: &[&str] = match arch {
        "aarch64" => &["win-arm64", "win-x64"],
        "x86_64" => &["win-x64"],
        _ => return None,
    };
    let helper = |rid: &str| {
        resources
            .join("native")
            .join("ink-recogniser")
            .join(rid)
            .join("ink-recogniser.exe")
    };
    candidates
        .iter()
        .map(|rid| helper(rid))
        .find(|path| path.is_file())
        .or_else(|| candidates.first().map(|rid| helper(rid)))
}

/// Settings for an `InkRecogniser`.
pub struct InkOptions {
    /// Helper executable; `None` when this platform has no helper.
    pub executable: Option<PathBuf>,
    /// Starts the helper; swapped for a fake in tests.
    pub spawner: Spawner,
    /// Per-request timeout.
    pub timeout: Duration,
    /// Time allowed for the ready line.
    pub ready_timeout: Duration,
    /// Receives diagnostic lines.
    pub on_diagnostic: Arc<dyn Fn(&str) + Send + Sync>,
}

/// Spawns the helper as a child process with stdin and stdout piped; each line it prints
/// on stderr goes to `on_stderr`.
#[must_use]
pub fn process_spawner(on_stderr: Arc<dyn Fn(&str) + Send + Sync>) -> Spawner {
    Arc::new(move |path: &Path| -> io::Result<HelperIo> {
        let mut command = Command::new(path);
        let _ = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        // The helper is a console exe; without this Windows opens a console window for it (#700).
        #[cfg(windows)]
        let _ = command.creation_flags(windows::Win32::System::Threading::CREATE_NO_WINDOW.0);
        let mut child = command.spawn()?;
        if let Some(stderr) = child.stderr.take() {
            drop(tokio::spawn(forward_stderr(stderr, Arc::clone(&on_stderr))));
        }
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| io::Error::other("helper has no stdin"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| io::Error::other("helper has no stdout"))?;
        let writer: Box<dyn AsyncWrite + Send + Unpin> = Box::new(OwnedStdin {
            stdin,
            _child: Box::new(child),
        });
        let reader: Box<dyn AsyncRead + Send + Unpin> = Box::new(stdout);
        Ok((writer, reader))
    })
}

/// Hands each non-empty stderr line to `diagnostic` as `INK_STDERR line`, cut to 200 chars.
pub async fn forward_stderr(
    stderr: impl AsyncRead + Unpin,
    diagnostic: Arc<dyn Fn(&str) + Send + Sync>,
) {
    let mut lines = BufReader::new(stderr).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let line = line.trim();
        if !line.is_empty() {
            let snippet: String = line.chars().take(200).collect();
            diagnostic(&format!("{INK_STDERR} {snippet}"));
        }
    }
}

/// Keeps the child alive for as long as its stdin is written to.
struct OwnedStdin {
    stdin: ChildStdin,
    _child: Box<Child>,
}

impl AsyncWrite for OwnedStdin {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.get_mut().stdin).poll_write(cx, buf)
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().stdin).poll_flush(cx)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().stdin).poll_shutdown(cx)
    }
}

/// Recogniser client; the helper starts lazily on first use.
pub struct InkRecogniser {
    executable: Option<PathBuf>,
    spawner: Spawner,
    timeout: Duration,
    ready_timeout: Duration,
    diagnostic: Diagnostic,
    slot: Arc<Mutex<Slot>>,
    start_gate: tokio::sync::Mutex<()>,
}

#[derive(Clone, Copy, PartialEq)]
enum Ready {
    Waiting,
    Up,
    Closed,
}

type Reply = Result<Value, String>;

struct State {
    open: bool,
    next_id: u64,
    version: Option<String>,
    haptics: Option<bool>,
    pending: HashMap<u64, oneshot::Sender<Reply>>,
    last_used: Instant,
}

struct Shared {
    state: Mutex<State>,
    ready: watch::Sender<Ready>,
    /// Signalled on `close` so `write_lines` exits and drops `OwnedStdin` (killing the child).
    closed: watch::Sender<bool>,
}

struct Session {
    shared: Arc<Shared>,
    outbox: mpsc::Sender<String>,
}

#[derive(Default)]
struct Slot {
    disposed: bool,
    session: Option<Arc<Session>>,
    /// Remember a `false` haptics probe across idle shutdowns so non-haptic
    /// machines do not respawn the .NET helper just to probe haptics again.
    haptics_unavailable: bool,
}

#[derive(Serialize)]
struct RecogniseOut<'a> {
    id: u64,
    r#type: &'static str,
    lines: &'a [InkRecognitionLineInput],
    #[serde(skip_serializing_if = "Option::is_none")]
    vocabulary: Option<&'a [String]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lang: Option<&'a str>,
}

impl InkRecogniser {
    /// Creates a recogniser that has not started its helper.
    #[must_use]
    pub fn new(options: InkOptions) -> Self {
        Self {
            executable: options.executable,
            spawner: options.spawner,
            timeout: options.timeout,
            ready_timeout: options.ready_timeout,
            diagnostic: options.on_diagnostic,
            slot: Arc::new(Mutex::new(Slot::default())),
            start_gate: tokio::sync::Mutex::new(()),
        }
    }

    /// Starts the helper if needed and waits for its ready line.
    pub async fn available(&self) -> bool {
        self.ready_session().await.is_some()
    }

    /// Recognises one page of ink.
    pub async fn recognise(
        &self,
        request: InkRecognitionRequest,
    ) -> Result<InkRecognitionResult, String> {
        let session = self
            .ready_session()
            .await
            .ok_or_else(|| INK_NOT_AVAILABLE.to_owned())?;
        let reply = self
            .ask_serialized(&session, |id| {
                serde_json::to_string(&RecogniseOut {
                    id,
                    r#type: "recognise",
                    lines: &request.lines,
                    vocabulary: request.vocabulary.as_deref(),
                    lang: request.lang.as_deref(),
                })
                .unwrap_or_default()
            })
            .await?;
        serde_json::from_value(reply).map_err(|_| INK_FAILED.to_owned())
    }

    /// Asks the helper whether haptics are available; the answer is cached.
    pub async fn haptics_available(&self) -> bool {
        if lock_or_recover(&self.slot).haptics_unavailable {
            return false;
        }
        let Some(session) = self.ready_session().await else {
            return false;
        };
        let cached = lock_or_recover(&session.shared.state).haptics;
        if let Some(known) = cached {
            return known;
        }
        let Ok(reply) = self.ask(&session, json!({"type": "haptics-probe"})).await else {
            lock_or_recover(&session.shared.state).haptics = Some(false);
            lock_or_recover(&self.slot).haptics_unavailable = true;
            return false;
        };
        let available = reply.get("available").and_then(Value::as_bool) == Some(true);
        lock_or_recover(&session.shared.state).haptics = Some(available);
        if !available {
            lock_or_recover(&self.slot).haptics_unavailable = true;
        }
        available
    }

    /// Sends a haptics message without waiting; never starts the helper.
    pub fn haptics(&self, message: &InkHapticsMessage) {
        let Some(session) = self.live_session() else {
            return;
        };
        if lock_or_recover(&session.shared.state).haptics != Some(true) {
            return;
        }
        // Haptics are best effort: keep half the queue free for recognise requests.
        if session.outbox.capacity() < OUTBOX_CAPACITY / 2 {
            return;
        }
        if let Some(line) = haptics_line(message) {
            lock_or_recover(&session.shared.state).last_used = Instant::now();
            let _ = session.send(line);
        }
    }

    /// Stops the helper; later calls start nothing.
    pub fn dispose(&self) {
        let session = {
            let mut slot = lock_or_recover(&self.slot);
            slot.disposed = true;
            slot.session.take()
        };
        if let Some(session) = session {
            session.shared.close(INK_DISPOSED);
        }
    }

    /// Helper version from its ready line, when it is running.
    #[must_use]
    pub fn version(&self) -> Option<String> {
        let session = self.live_session()?;
        lock_or_recover(&session.shared.state).version.clone()
    }

    /// Helper executable this recogniser would start.
    #[must_use]
    pub fn executable(&self) -> Option<PathBuf> {
        self.executable.clone()
    }

    fn live_session(&self) -> Option<Arc<Session>> {
        let slot = lock_or_recover(&self.slot);
        if slot.disposed {
            return None;
        }
        slot.session
            .clone()
            .filter(|session| session.shared.is_open())
    }

    async fn live_or_start(&self) -> Option<Arc<Session>> {
        if let Some(session) = self.live_session() {
            return Some(session);
        }
        let _start = self.start_gate.lock().await;
        let executable = {
            let mut slot = lock_or_recover(&self.slot);
            if slot.disposed {
                return None;
            }
            // Drop a dead session so its child is killed; the next call starts a fresh one.
            if slot
                .session
                .as_ref()
                .is_some_and(|session| !session.shared.is_open())
            {
                slot.session = None;
            }
            if let Some(session) = slot.session.clone() {
                return Some(session);
            }
            self.executable.clone()?
        };
        let spawner = Arc::clone(&self.spawner);
        let spawned = {
            let executable = executable.clone();
            tokio::task::spawn_blocking(move || spawner(&executable))
                .await
                .unwrap_or_else(|err| Err(io::Error::other(err)))
        };
        match spawned {
            Ok((writer, reader)) => {
                let mut slot = lock_or_recover(&self.slot);
                if slot.disposed {
                    return None;
                }
                let session = Session::start(
                    writer,
                    reader,
                    Arc::clone(&self.diagnostic),
                    Arc::downgrade(&self.slot),
                );
                slot.session = Some(Arc::clone(&session));
                Some(session)
            }
            Err(error) => {
                (self.diagnostic)(&format!(
                    "{INK_START_FAILED} {}: {error}",
                    executable.display()
                ));
                None
            }
        }
    }

    async fn ready_session(&self) -> Option<Arc<Session>> {
        let session = self.live_or_start().await?;
        let mut ready = session.shared.ready.subscribe();
        let outcome = tokio::time::timeout(
            self.ready_timeout,
            ready.wait_for(|state| *state != Ready::Waiting),
        )
        .await;
        match outcome {
            Ok(Ok(state)) if *state == Ready::Up && session.shared.is_open() => {
                lock_or_recover(&session.shared.state).last_used = Instant::now();
                Some(session)
            }
            Ok(_) => None,
            Err(_) => {
                (self.diagnostic)(INK_NO_READY);
                let mut slot = lock_or_recover(&self.slot);
                if slot
                    .session
                    .as_ref()
                    .is_some_and(|current| Arc::ptr_eq(current, &session))
                {
                    slot.session = None;
                }
                drop(slot);
                session.shared.close(INK_STOPPED);
                None
            }
        }
    }

    async fn ask(&self, session: &Session, mut body: Value) -> Reply {
        self.ask_serialized(session, move |id| {
            if let Some(object) = body.as_object_mut() {
                let _ = object.insert("id".to_owned(), json!(id));
            }
            body.to_string()
        })
        .await
    }

    async fn ask_serialized(&self, session: &Session, encode: impl FnOnce(u64) -> String) -> Reply {
        let (id, reply) = {
            let mut state = lock_or_recover(&session.shared.state);
            if !state.open {
                return Err(INK_STOPPED.to_owned());
            }
            state.next_id += 1;
            state.last_used = Instant::now();
            let id = state.next_id;
            let (sender, receiver) = oneshot::channel();
            let _ = state.pending.insert(id, sender);
            (id, receiver)
        };
        if !session.send(encode(id)) {
            let _ = lock_or_recover(&session.shared.state).pending.remove(&id);
            let reason = if session.outbox.is_closed() {
                INK_STOPPED
            } else {
                INK_BUSY
            };
            return Err(reason.to_owned());
        }
        match tokio::time::timeout(self.timeout, reply).await {
            Ok(Ok(outcome)) => outcome,
            Ok(Err(_)) => Err(INK_STOPPED.to_owned()),
            Err(_) => {
                let _ = lock_or_recover(&session.shared.state).pending.remove(&id);
                Err(INK_TIMED_OUT.to_owned())
            }
        }
    }
}

impl Session {
    fn start(
        writer: Box<dyn AsyncWrite + Send + Unpin>,
        reader: Box<dyn AsyncRead + Send + Unpin>,
        diagnostic: Diagnostic,
        slot: Weak<Mutex<Slot>>,
    ) -> Arc<Self> {
        let shared = Arc::new(Shared::new());
        let (outbox, lines) = mpsc::channel(OUTBOX_CAPACITY);
        let session = Arc::new(Self {
            shared: Arc::clone(&shared),
            outbox,
        });
        let _writer = tokio::spawn(write_lines(writer, lines, shared.closed.subscribe()));
        let reader_session = Arc::downgrade(&session);
        let reader_slot = Weak::clone(&slot);
        let _reader = tokio::spawn(read_replies(
            Arc::clone(&shared),
            reader,
            diagnostic,
            reader_slot,
            reader_session,
        ));
        let idle_session = Arc::downgrade(&session);
        let _idle = tokio::spawn(async move {
            loop {
                tokio::time::sleep(IDLE_WATCH_EVERY).await;
                let Some(current) = idle_session.upgrade() else {
                    return;
                };
                let evict = {
                    let state = lock_or_recover(&current.shared.state);
                    if !state.open {
                        return;
                    }
                    state.pending.is_empty() && state.last_used.elapsed() >= IDLE_EVICT
                };
                if evict {
                    clear_slot(&slot, &current);
                    current.shared.close(INK_STOPPED);
                    return;
                }
            }
        });
        session
    }

    fn send(&self, mut line: String) -> bool {
        line.push('\n');
        // Full means the helper stopped reading: drop rather than grow without limit.
        self.outbox.try_send(line).is_ok()
    }
}

/// Clears `slot.session` if it still points to `session`, releasing the `Arc<Session>`.
fn clear_slot(slot: &Weak<Mutex<Slot>>, session: &Arc<Session>) {
    if let Some(slot) = slot.upgrade() {
        let mut guard = lock_or_recover(&slot);
        if guard
            .session
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, session))
        {
            guard.session = None;
        }
    }
}

impl Shared {
    fn new() -> Self {
        let (ready, _) = watch::channel(Ready::Waiting);
        let (closed, _) = watch::channel(false);
        Self {
            state: Mutex::new(State {
                open: true,
                next_id: 0,
                version: None,
                haptics: None,
                pending: HashMap::new(),
                last_used: Instant::now(),
            }),
            ready,
            closed,
        }
    }

    fn is_open(&self) -> bool {
        lock_or_recover(&self.state).open
    }

    fn become_ready(&self, version: String) {
        {
            let mut state = lock_or_recover(&self.state);
            if !state.open {
                return;
            }
            state.version = Some(version);
        }
        let _ = self.ready.send_if_modified(|ready| {
            if *ready == Ready::Waiting {
                *ready = Ready::Up;
                true
            } else {
                false
            }
        });
    }

    /// Ends the session: fails every pending call with `message` and signals `write_lines` to exit.
    fn close(&self, message: &str) {
        let pending = {
            let mut state = lock_or_recover(&self.state);
            state.open = false;
            std::mem::take(&mut state.pending)
        };
        for (_, sender) in pending {
            let _ = sender.send(Err(message.to_owned()));
        }
        let _ = self.ready.send_if_modified(|ready| {
            if *ready == Ready::Waiting {
                *ready = Ready::Closed;
                true
            } else {
                false
            }
        });
        let _ = self.closed.send_replace(true);
    }
}

/// Writes queued lines in order, so haptics and requests keep their sequence.
/// Exits immediately when `closed` flips true — even if the helper's stdin pipe is full and
/// `write_all`/`flush` are blocked — so `OwnedStdin` drops and kills the child.
async fn write_lines(
    mut writer: Box<dyn AsyncWrite + Send + Unpin>,
    mut lines: mpsc::Receiver<String>,
    mut closed: watch::Receiver<bool>,
) {
    loop {
        if *closed.borrow() {
            break;
        }
        let next = tokio::select! {
            biased;
            res = closed.wait_for(|&is_closed| is_closed) => {
                let _ = res;
                None
            }
            next = lines.recv() => next,
        };
        let Some(line) = next else {
            break;
        };
        let written = tokio::select! {
            biased;
            res = closed.wait_for(|&is_closed| is_closed) => {
                let _ = res;
                false
            }
            res = async {
                writer.write_all(line.as_bytes()).await?;
                writer.flush().await
            } => res.is_ok(),
        };
        if !written {
            break;
        }
    }
}

async fn read_replies(
    shared: Arc<Shared>,
    reader: Box<dyn AsyncRead + Send + Unpin>,
    diagnostic: Diagnostic,
    slot: Weak<Mutex<Slot>>,
    session: Weak<Session>,
) {
    let mut reader = BufReader::new(reader);
    let window = INK_MAX_LINE_BYTES + 1;
    let limit = u64::try_from(window).unwrap_or(u64::MAX);
    loop {
        let mut line = Vec::new();
        match (&mut reader).take(limit).read_until(b'\n', &mut line).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if line.len() >= window && line.last() != Some(&b'\n') {
            diagnostic(INK_LINE_TOO_LONG);
            break;
        }
        let text = String::from_utf8_lossy(&line);
        let text = text.trim();
        if text.is_empty() {
            continue;
        }
        match serde_json::from_str::<Value>(text) {
            Ok(reply) => {
                if reply.get("type").and_then(Value::as_str) == Some("ready") {
                    let version = reply.get("version").and_then(Value::as_str).unwrap_or("");
                    diagnostic(format!("{INK_READY} {version}").trim_end());
                }
                handle_reply(&shared, reply);
            }
            Err(_) => {
                let snippet: String = text.chars().take(200).collect();
                diagnostic(&format!("{INK_UNPARSEABLE_LINE} {snippet}"));
            }
        }
    }
    if let Some(current) = session.upgrade() {
        clear_slot(&slot, &current);
    }
    shared.close(INK_STOPPED);
}

fn handle_reply(shared: &Shared, reply: Value) {
    let id = reply.get("id").and_then(Value::as_u64);
    let kind = reply.get("type").and_then(Value::as_str).map(str::to_owned);
    match kind.as_deref() {
        Some("ready") => {
            let version = reply.get("version").and_then(Value::as_str);
            shared.become_ready(version.unwrap_or_default().to_owned());
            deliver(shared, id, Ok(reply));
        }
        Some("recognised" | "haptics") => deliver(shared, id, Ok(reply)),
        Some("error") => {
            let message = reply
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or(INK_FAILED)
                .to_owned();
            deliver(shared, id, Err(message));
        }
        _ => {}
    }
}

/// Hands a reply to its caller; a late reply with no caller is dropped.
fn deliver(shared: &Shared, id: Option<u64>, reply: Reply) {
    let Some(id) = id else {
        return;
    };
    let sender = lock_or_recover(&shared.state).pending.remove(&id);
    if let Some(sender) = sender {
        let _ = sender.send(reply);
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;
    use std::pin::Pin;
    use std::task::{Context, Poll};

    struct StalledWriter {
        on_drop: Option<oneshot::Sender<()>>,
    }

    impl Drop for StalledWriter {
        fn drop(&mut self) {
            if let Some(tx) = self.on_drop.take() {
                let _ = tx.send(());
            }
        }
    }

    impl AsyncWrite for StalledWriter {
        fn poll_write(
            self: Pin<&mut Self>,
            _cx: &mut Context<'_>,
            _buf: &[u8],
        ) -> Poll<io::Result<usize>> {
            Poll::Pending
        }

        fn poll_flush(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
            Poll::Pending
        }

        fn poll_shutdown(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
            Poll::Pending
        }
    }

    #[tokio::test]
    async fn write_lines_exits_and_drops_writer_when_closed_during_blocked_write() {
        let (drop_tx, drop_rx) = oneshot::channel();
        let writer: Box<dyn AsyncWrite + Send + Unpin> = Box::new(StalledWriter {
            on_drop: Some(drop_tx),
        });
        let (line_tx, line_rx) = mpsc::channel(4);
        let (closed_tx, closed_rx) = watch::channel(false);

        let task = tokio::spawn(write_lines(writer, line_rx, closed_rx));
        line_tx
            .send("{\"type\":\"ping\"}\n".to_owned())
            .await
            .unwrap();
        // Give `write_lines` a turn to enter the blocked `write_all`.
        tokio::task::yield_now().await;

        let _ = closed_tx.send_replace(true);
        tokio::time::timeout(Duration::from_secs(1), drop_rx)
            .await
            .expect("write_lines must drop stalled writer promptly when closed")
            .unwrap();
        tokio::time::timeout(Duration::from_secs(1), task)
            .await
            .expect("write_lines task must finish")
            .unwrap();
    }
}
