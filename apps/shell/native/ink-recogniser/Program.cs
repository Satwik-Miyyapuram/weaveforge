// The Windows Ink recogniser, as a helper process (§5.3 of the ink notes plan).
//
// It reads one JSON object per line on stdin and writes one per line on stdout.
// Everything about *why* it is an executable rather than a native addon is in
// InkRecogniser.csproj; what this file is responsible for is the protocol, and
// the protocol is deliberately boring:
//
//   in   {"id":1,"type":"recognise","lines":[{"strokes":[[x,y,p,x,y,p,...]]}],
//         "vocabulary":["Graph-prior module"],"lang":"en-US"}
//   out  {"id":1,"type":"recognised","engine":"windows-ink@1",
//         "lines":[{"text":"...","confidence":1,
//                   "words":[{"candidates":["brown","lorown"],"known":[true,false],
//                             "join":"browned"}]}],
//         "ms":7}
//
//   in   {"id":2,"type":"haptics-probe"}
//   out  {"id":2,"type":"haptics","available":true,"device":"pen 3 at pointer 5"}
//        (`available` is the OS having the API; `device` is set only if a haptic
//        pen was in range at that moment, and is a diagnostic, not a condition)
//
//   in   {"type":"haptics-tool","tool":"pen"}            (no answer)
//   in   {"type":"haptics-update","pressure":0.6,"velocity":0.9}
//   in   {"type":"haptics-stop"}
//
//   in   {"type":"quit"}
//   out  (exit)
//
// The haptics messages (ink-native-bridges.md §4, PenHapticsEngine.cs) carry no
// id and get no answer: they arrive at up to 120 Hz during a stroke, and a reply
// per sample would be the pipe's whole bandwidth. Only the probe answers.
//
// and, once at startup, {"type":"ready","engine":"windows-ink@1","version":"..."}.
//
// Four things about the recognition are worth knowing before reading it:
//
//   1. `InkAnalyzer` is the OS's own engine, offline and already installed. It
//      consumes the *trajectory* — x, y, pressure — rather than a bitmap, which is
//      the whole reason it works a page in milliseconds rather than needing
//      240–330 MB of image model and 6–20 seconds a page.
//   2. **It exposes no confidence score.** There is no per-line number to map into
//      [0,1], so `confidence` stays `1` for a line the analyser produced text for
//      and `0` for one it did not — and the evidence goes out beside it instead:
//      each word's readings (`RecognizedText` first, then `TextAlternates`), with
//      the OS spell checker's verdict on each (SpellCheck.cs). The client picks a
//      reading and derives a confidence from those (packages/core/src/ink/
//      decode.ts), which is a measurement of something rather than a number
//      invented here.
//   3. **It takes no vocabulary hints either.** §5.4 says "Windows Ink accepts a
//      word list as a recognition guide"; `InkAnalyzer` and
//      `InkRecognizerContainer` expose no such parameter. The vocabulary is used
//      on the client instead, twice: to prefer a reading that is a known term,
//      and in §5.4's post-match against known titles. `lang` picks the spell
//      checker's dictionary.
//   4. Strokes arrive in tenths of a millimetre and are handed to WinRT in
//      device-independent pixels (96 DIP/in = 96 / 254 DIP per 0.1 mm). Extreme
//      tiny or giant handwriting is uniformly rescaled into the recogniser's
//      sweet spot (~22–42 DIP letter height) while preserving geometry.

using System.Numerics;
using System.Text;
using System.Text.Json;
using System.Runtime.InteropServices;
using System.Text.Json.Serialization;
using Windows.Foundation;
using Windows.UI.Input.Inking;
using Windows.UI.Input.Inking.Analysis;

namespace WeaveForge.InkRecogniser;

internal static class Program
{
    private const string EngineId = "windows-ink@1";

    /// <summary>One point per tenth of a millimetre: x, y, pressure.</summary>
    private const int Stride = 3;

    /// <summary>Device-independent pixels (96 dpi) per 0.1 mm ink unit.</summary>
    private const double InkUnitsToDip = 96.0 / 254.0;

    /// <summary>Adaptive normalization band (in DIPs) for typical stroke height.</summary>
    private const double MinMedianStrokeDip = 14.0;
    private const double TargetSmallStrokeDip = 24.0;
    private const double MaxMedianStrokeDip = 64.0;
    private const double TargetLargeStrokeDip = 44.0;

    /// <summary>Points one stroke may hold. Past this it is a clock, not a pen.</summary>
    private const int MaxPointsPerStroke = 100_000;

    /// <summary>Readings kept per word. See `Words`.</summary>
    private const int MaxReadings = 6;

    /// <summary>Two-word readings added to a word no reading of which is a word.</summary>
    private const int MaxSplits = 2;

    /// <summary>The shortest half a split may leave. See `Splits`.</summary>
    private const int MinSplitPart = 3;

    /// <summary>Readings per side tried when joining two words: 3 × 3 spell checks at most.</summary>
    private const int MaxJoinReadings = 3;

    /// <summary>The pen's actuator, when the pen has one. See PenHapticsEngine.cs.</summary>
    private static readonly PenHapticsEngine Haptics = new();

    /// <summary>
    /// The whole program runs on one STA thread, and that is not a detail.
    ///
    /// WinRT objects belong to an apartment. A console app's main thread is MTA by
    /// default and an `async` `Main` resumes its continuations on thread-pool
    /// threads, so `InkAnalyzer` and `InkRecognizerContainer` ended up created in
    /// one apartment and released in another — which does not throw, it
    /// **fail-fasts** the process with `0xC0000409` *after* the answers have been
    /// written. The client saw correct recognition followed by a crash.
    ///
    /// So: one dedicated STA thread, synchronous throughout, and `AnalyzeAsync`
    /// blocked on with `AsTask()` rather than awaited. Verified by the exit code
    /// in the contract test, which is the only place this is visible.
    /// </summary>
    [STAThread]
    private static int Main()
    {
        var finished = new ManualResetEventSlim(false);
        var thread = new Thread(() =>
        {
            try
            {
                Run();
            }
            catch (Exception error)
            {
                Console.Error.WriteLine($"ink-recogniser: {error}");
            }
            finally
            {
                finished.Set();
            }
        });
        try
        {
            // Windows-only, which this project's target framework already says.
            thread.SetApartmentState(ApartmentState.STA);
        }
        catch (PlatformNotSupportedException)
        {
            // Not a reason to refuse to run: the analyser will fail on its own if
            // there is no apartment to give it.
        }
        thread.Start();
        finished.Wait();
        return 0;
    }

    /// <summary>The request loop: one line in, one line out, until stdin ends.</summary>
    private static void Run()
    {
        // UTF-8 both ways with no BOM, and the text layer is not ASCII: β and §
        // have to survive, and a console on the ANSI code page would mangle them.
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);

        Write(Serialize(new ReadyResponse("ready", EngineId, Describe())));

        string? line;
        while ((line = Console.In.ReadLine()) is not null)
        {
            if (string.IsNullOrWhiteSpace(line)) continue;
            string? response;
            try
            {
                response = Handle(line);
            }
            catch (Exception error)
            {
                // A failure is answered rather than thrown: the client is waiting
                // on a line, and a process that dies silently looks like a hang.
                response = Serialize(new ErrorResponse("error", error.Message, null));
            }
            if (response is null) break; // quit
            if (response.Length > 0) Write(response);
        }
        Stop(0);
    }

    /// <summary>
    /// End the process the hard way, because the polite way crashes on this stack.
    ///
    /// Windows Ink's own objects — an `InkStroke` graph, an analysis result — make
    /// the process **fail-fast with `0xC0000409` while it shuts down**, after every
    /// answer has been written and flushed. Isolated with controls, in this order:
    ///
    /// | Program | Exit |
    /// | --- | --- |
    /// | a trivial .NET console app | 0 |
    /// | + `InkAnalyzer` + `AnalyzeAsync`, one stroke | 0 |
    /// | + a page's worth of strokes and the tree walk | **`0xC0000409`** |
    /// | the same, with `GC.Collect()` + `WaitForPendingFinalizers()` before the end | **0**, then `0xC0000409` at teardown |
    /// | the same, ending with `TerminateProcess(GetCurrentProcess(), 0)` | 0 |
    ///
    /// So collecting the objects is safe, returning from `Main` is safe even, and
    /// *terminating* is where it dies — and `Environment.Exit(0)` does not avoid it
    /// because that still runs DLL detach. `TerminateProcess` does not, and exits 0.
    ///
    /// This matters because the client reads the exit code: without it the app would
    /// see correct recognition followed by "the helper crashed", restart a process
    /// that was working, and raise a Windows Error Reporting event every time a page
    /// was recognised. It is a workaround for a teardown bug rather than a symptom
    /// of a live one — nothing here is lost except the runtime's own cleanup of
    /// objects the process is about to discard anyway — and it is the kind of thing
    /// that should be deleted the moment a Windows update stops needing it.
    /// </summary>
    private static void Stop(int code)
    {
        Console.Out.Flush();
        if (OperatingSystem.IsWindows())
        {
            TerminateProcess(GetCurrentProcess(), (uint)code);
        }
        Environment.Exit(code);
    }

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll")]
    private static extern bool TerminateProcess(IntPtr process, uint exitCode);

    /// <summary>
    /// Serialize through the source-generated context, not reflection.
    ///
    /// `PublishTrimmed` turns reflection-based serialization *off* — the runtime
    /// refuses it outright rather than trimming a path that would fail later — so
    /// a trimmed helper must generate its serializers at compile time. That is the
    /// right trade for a program this small anyway: the context is the schema, and
    /// a field renamed on one side fails the build on the other.
    /// </summary>
    private static string Serialize<T>(T value) =>
        JsonSerializer.Serialize(value, typeof(T), InkJsonContext.Default);

    private static void Write(string line)
    {
        Console.Out.WriteLine(line);
        Console.Out.Flush();
    }

    /// <summary>
    /// Handle one request line: the answer, `""` for a message that gets none, or
    /// null when the caller asked to quit.
    /// </summary>
    private static string? Handle(string line)
    {
        using var document = JsonDocument.Parse(line);
        var root = document.RootElement;
        var id = root.TryGetProperty("id", out var idElement) && idElement.TryGetInt32(out var parsed)
            ? parsed
            : (int?)null;
        var type = root.TryGetProperty("type", out var typeElement) ? typeElement.GetString() : null;

        switch (type)
        {
            case "quit":
                return null;
            case "ping":
                return Serialize(new ReadyResponse("ready", EngineId, Describe(), id));
            case "recognise":
                return Recognise(root, id);
            case "haptics-probe":
                return Serialize(new HapticsResponse("haptics", Haptics.Probe(), Haptics.Device, id));
            case "haptics-tool":
                Haptics.SetTool(root.TryGetProperty("tool", out var tool) ? tool.GetString() ?? "pen" : "pen");
                return string.Empty;
            case "haptics-update":
                Haptics.Update(Number(root, "pressure"), Number(root, "velocity"));
                return string.Empty;
            case "haptics-stop":
                Haptics.Stop();
                return string.Empty;
            default:
                return Serialize(new ErrorResponse("error", $"unknown request type {type ?? "(none)"}", id));
        }
    }

    /// <summary>
    /// Recognise one page's lines.
    ///
    /// Every requested line's strokes go in together, each tagged with its own id
    /// so the answer can be mapped back exactly: `InkAnalysisNode.GetStrokeIds()`
    /// returns the ids of the strokes under a node, which is the mapping the text
    /// layer needs and is not a guess from bounding boxes. The analyser is the OS's
    /// and does its own line finding, so a requested line whose strokes it merges
    /// or splits comes back joined — one paragraph per line is what the note's text
    /// layer is, and the engine's finer segmentation is not what the writer asked
    /// for.
    /// </summary>
    private static string Recognise(JsonElement root, int? id)
    {
        var started = Environment.TickCount64;
        var request = JsonSerializer.Deserialize(root.GetRawText(), InkJsonContext.Default.RecogniseRequest);
        var requested = request?.Lines ?? [];
        if (requested.Count == 0)
        {
            return Serialize(new RecognisedResponse("recognised", EngineId, [], Elapsed(started), id));
        }

        var (scale, originX, originY, medianBodyDip) = ComputeScaleAndOrigin(requested);
        var builder = new InkStrokeBuilder();
        var strokes = new List<InkStroke>();
        var drawingIds = new HashSet<uint>();
        var strokeBoxes = new List<(uint Id, double MinX, double MaxX, double MinY, double MaxY, Point Start, Point End)>();
        // The id the builder assigned, mapped to the line the caller sent it in.
        // `InkStroke.Id` is read-only and the builder numbers strokes from 1, but
        // reading it back rather than assuming the sequence means the mapping
        // cannot drift if that ever changes.
        var ownerOfStroke = new Dictionary<uint, int>();
        for (var index = 0; index < requested.Count; index++)
        {
            foreach (var flat in requested[index].Strokes ?? [])
            {
                if (flat.Length < Stride) continue;
                var points = new List<InkPoint>(Math.Min(flat.Length / Stride + 1, MaxPointsPerStroke));
                var minX = double.PositiveInfinity;
                var maxX = double.NegativeInfinity;
                var minY = double.PositiveInfinity;
                var maxY = double.NegativeInfinity;
                var pathLen = 0.0;
                var prevX = 0.0;
                var prevY = 0.0;
                for (var at = 0; at + Stride <= flat.Length && points.Count < MaxPointsPerStroke; at += Stride)
                {
                    var x = (flat[at] - originX) * scale + 16.0;
                    var y = (flat[at + 1] - originY) * scale + 16.0;
                    if (points.Count > 0)
                    {
                        var dx = x - prevX;
                        var dy = y - prevY;
                        pathLen += Math.Sqrt(dx * dx + dy * dy);
                    }
                    prevX = x;
                    prevY = y;
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                    if (y < minY) minY = y;
                    if (y > maxY) maxY = y;
                    points.Add(new InkPoint(
                        new Point(x, y),
                        (float)Math.Clamp(flat[at + 2] / 255.0, 0f, 1f)));
                }
                if (points.Count == 0) continue;
                // Preserve single-point or zero-length taps (i-dots, j-dots, periods) as a tiny visible mark.
                if (points.Count == 1 || (maxX - minX < 0.25 && maxY - minY < 0.25))
                {
                    var first = points[0];
                    points.Clear();
                    points.Add(first);
                    points.Add(new InkPoint(new Point(first.Position.X + 0.6, first.Position.Y + 0.2), first.Pressure));
                }
                var stroke = builder.CreateStrokeFromInkPoints(points, Matrix3x2.Identity);
                strokes.Add(stroke);
                ownerOfStroke[stroke.Id] = index;
                strokeBoxes.Add((stroke.Id, minX, maxX, minY, maxY, points[0].Position, points[^1].Position));
                // Long straight flat horizontal strokes (underlines, section dividers) confuse
                // InkAnalyzer if forced to Writing; require near-straight path length
                // (pathLen <= 1.25 * spanX) so continuous cursive words like "minimum" are never dropped.
                var spanX = maxX - minX;
                var spanY = maxY - minY;
                var isStraightHorizontal = spanX > 1.0 && pathLen <= 1.25 * spanX;
                var isUnderline = isStraightHorizontal
                    && medianBodyDip > 1.0
                    && spanX > 3.5 * medianBodyDip
                    && spanY < 0.30 * medianBodyDip
                    && spanX > 8.0 * Math.Max(spanY, 0.5);
                var isStandaloneRule = isStraightHorizontal
                    && spanX >= 85.0
                    && spanY <= 12.0
                    && spanY < 0.12 * spanX;
                if (isUnderline || isStandaloneRule)
                {
                    drawingIds.Add(stroke.Id);
                }
            }
        }

        // Closed boxes/ovals drawn around a word (enclosing >= 2 other strokes) destroy
        // InkAnalyzer's reading if forced to Writing; mark the enclosing stroke Drawing.
        if (strokeBoxes.Count >= 3 && medianBodyDip > 1.0)
        {
            foreach (var box in strokeBoxes)
            {
                var spanX = box.MaxX - box.MinX;
                var spanY = box.MaxY - box.MinY;
                if (spanX < 2.0 * medianBodyDip || spanY < 1.0 * medianBodyDip) continue;
                var dxEnd = box.Start.X - box.End.X;
                var dyEnd = box.Start.Y - box.End.Y;
                var closeDist = Math.Sqrt(dxEnd * dxEnd + dyEnd * dyEnd);
                if (closeDist > 0.35 * Math.Max(spanX, spanY)) continue;
                var enclosed = 0;
                foreach (var inner in strokeBoxes)
                {
                    if (inner.Id == box.Id) continue;
                    var cx = (inner.MinX + inner.MaxX) * 0.5;
                    var cy = (inner.MinY + inner.MaxY) * 0.5;
                    if (cx > box.MinX && cx < box.MaxX && cy > box.MinY && cy < box.MaxY
                        && (inner.MaxX - inner.MinX) < 0.85 * spanX)
                    {
                        enclosed++;
                        if (enclosed >= 2) break;
                    }
                }
                if (enclosed >= 2) drawingIds.Add(box.Id);
            }
        }

        var writingStrokes = drawingIds.Count == 0
            ? strokes
            : strokes.Where(s => !drawingIds.Contains(s.Id)).ToList();

        var lines = EmptyLines(requested.Count);
        if (writingStrokes.Count > 0)
        {
            var analyzer = new InkAnalyzer();
            analyzer.AddDataForStrokes(writingStrokes);
            // Every remaining stroke (after excluding underlines, dividers, and enclosing
            // boxes/circles) is writing: left to its own classifier the analyser files a
            // two-point stroke — a "1" simplified to its ends, a dash, a "t" bar — as a
            // drawing, and drops the whole line.
            foreach (var stroke in writingStrokes)
            {
                analyzer.SetStrokeDataKind(stroke.Id, InkAnalysisStrokeKind.Writing);
            }
            // Blocking rather than awaiting: this thread is the apartment, and
            // `AsTask()` runs the operation's completion on the thread pool, so
            // there is nothing for this thread to pump. See `Main`.
            var result = analyzer.AnalyzeAsync().AsTask().GetAwaiter().GetResult();
            if (result.Status == InkAnalysisStatus.Updated)
            {
                var text = new List<string>[requested.Count];
                var words = new List<RecognisedWord>[requested.Count];
                var checker = SpellCheck.For(request?.Lang);
                // Collect every recognised line (with any leading list bullet) in reading order.
                var entries = AnalysisLines(analyzer.AnalysisRoot).ToList();
                entries.Sort(CompareAnalysisEntries);
                foreach (var (line, bulletPrefix) in entries)
                {
                    var rawSaid = line.RecognizedText ?? string.Empty;
                    var said = string.IsNullOrEmpty(bulletPrefix)
                        ? rawSaid
                        : (rawSaid.Length > 0 ? $"{bulletPrefix} {rawSaid}" : bulletPrefix);
                    // Assign each analysis line to its single primary owner (most strokes)
                    // so a line whose strokes spanned two requested buckets is never duplicated.
                    var primaryOwner = PrimaryOwner(line, ownerOfStroke);
                    if (primaryOwner < 0) continue;
                    var read = Words(line, checker);
                    if (!string.IsNullOrEmpty(bulletPrefix))
                    {
                        read.Insert(0, new RecognisedWord([bulletPrefix], null, null));
                    }
                    if (said.Length > 0) (text[primaryOwner] ??= []).Add(said);
                    (words[primaryOwner] ??= []).AddRange(read);
                }
                for (var index = 0; index < requested.Count; index++)
                {
                    var said = text[index];
                    if (said is not { Count: > 0 }) continue;
                    lines[index] = new RecognisedLine(
                        string.Join(" ", said),
                        // No score exists; `1` is "the engine produced text for
                        // this line", not a measurement. See the note at the top.
                        1,
                        null,
                        words[index] is { Count: > 0 } found ? found : null);
                }
            }
        }

        return Serialize(new RecognisedResponse("recognised", EngineId, lines, Elapsed(started), id));
    }

    /// <summary>
    /// Computes the coordinate scale (ink units → DIPs) and bounding-box origin.
    /// Uses true 96-DPI physical DIPs normally, and uniformly normalizes extreme
    /// tiny or huge handwriting into the analyser's sweet spot.
    /// </summary>
    private static (double Scale, double OriginX, double OriginY, double ScaledMedianDip) ComputeScaleAndOrigin(List<RecogniseLine> requested)
    {
        var heights = new List<double>();
        var originX = double.PositiveInfinity;
        var originY = double.PositiveInfinity;
        foreach (var reqLine in requested)
        {
            foreach (var flat in reqLine.Strokes ?? [])
            {
                if (flat.Length < Stride) continue;
                var yMin = double.PositiveInfinity;
                var yMax = double.NegativeInfinity;
                for (var at = 0; at + Stride <= flat.Length; at += Stride)
                {
                    var x = flat[at];
                    var y = flat[at + 1];
                    if (x < originX) originX = x;
                    if (y < originY) originY = y;
                    if (y < yMin) yMin = y;
                    if (y > yMax) yMax = y;
                }
                var h = (yMax - yMin) * InkUnitsToDip;
                if (h > 0.5) heights.Add(h);
            }
        }
        if (!double.IsFinite(originX)) originX = 0.0;
        if (!double.IsFinite(originY)) originY = 0.0;
        if (heights.Count == 0) return (InkUnitsToDip, originX, originY, 0.0);

        heights.Sort();
        var q75 = heights[(heights.Count * 3) / 4];
        var body = heights.Where(h => h >= 0.35 * q75).ToList();
        var medianDip = body.Count > 0 ? body[body.Count / 2] : heights[heights.Count / 2];

        var scale = InkUnitsToDip;
        if (medianDip > 0.1 && medianDip < MinMedianStrokeDip)
        {
            scale = InkUnitsToDip * Math.Min(TargetSmallStrokeDip / medianDip, 6.0);
        }
        else if (medianDip > MaxMedianStrokeDip)
        {
            scale = InkUnitsToDip * Math.Max(TargetLargeStrokeDip / medianDip, 0.25);
        }
        return (scale, originX, originY, medianDip * (scale / InkUnitsToDip));
    }

    private static int PrimaryOwner(InkAnalysisLine line, Dictionary<uint, int> ownerOfStroke)
    {
        Dictionary<int, int>? counts = null;
        var bestOwner = -1;
        var bestCount = 0;
        foreach (var strokeId in line.GetStrokeIds())
        {
            if (!ownerOfStroke.TryGetValue(strokeId, out var owner)) continue;
            counts ??= new Dictionary<int, int>();
            var next = counts.TryGetValue(owner, out var cur) ? cur + 1 : 1;
            counts[owner] = next;
            if (next > bestCount || (next == bestCount && (bestOwner < 0 || owner < bestOwner)))
            {
                bestOwner = owner;
                bestCount = next;
            }
        }
        return bestOwner;
    }

    private static int CompareAnalysisEntries((InkAnalysisLine Line, string? Bullet) a, (InkAnalysisLine Line, string? Bullet) b)
    {
        var ra = a.Line.BoundingRect;
        var rb = b.Line.BoundingRect;
        var midA = ra.Top + ra.Height / 2.0;
        var midB = rb.Top + rb.Height / 2.0;
        var band = Math.Max(Math.Min(ra.Height, rb.Height) * 0.5, 4.0);
        if (Math.Abs(midA - midB) > band) return midA.CompareTo(midB);
        return ra.Left.CompareTo(rb.Left);
    }

    /// <summary>Every recognised line in the analysis tree, preserving list bullets.</summary>
    private static IEnumerable<(InkAnalysisLine Line, string? Bullet)> AnalysisLines(IInkAnalysisNode root)
    {
        string? pendingBullet = null;
        foreach (var child in root.Children ?? [])
        {
            if (child is InkAnalysisInkBullet bullet)
            {
                var bulletText = bullet.RecognizedText?.Trim();
                pendingBullet = string.IsNullOrEmpty(bulletText) ? "-" : bulletText;
                continue;
            }
            if (child is InkAnalysisLine line)
            {
                yield return (line, pendingBullet);
                pendingBullet = null;
                continue;
            }
            foreach (var nested in AnalysisLines(child))
            {
                if (pendingBullet is not null && nested.Bullet is null)
                {
                    yield return (nested.Line, pendingBullet);
                    pendingBullet = null;
                }
                else
                {
                    yield return nested;
                }
            }
        }
    }

    /// <summary>
    /// Each word of a line with every reading the engine offered for it, the
    /// engine's own choice first, and the spell checker's verdict on each.
    ///
    /// `TextAlternates` usually repeats the chosen reading, so the list is
    /// deduplicated; it is capped because a reading past the sixth is noise and
    /// each one costs a spell check. `known` is left off when this machine has no
    /// checker for the language, which the client reads as "not judged".
    /// </summary>
    private static List<RecognisedWord> Words(InkAnalysisLine line, ISpellChecker? checker)
    {
        var found = new List<RecognisedWord>();
        foreach (var child in line.Children ?? [])
        {
            if (child is not InkAnalysisInkWord word) continue;
            var candidates = new List<string>();
            foreach (var reading in new[] { word.RecognizedText }.Concat(word.TextAlternates ?? []))
            {
                if (string.IsNullOrWhiteSpace(reading) || candidates.Contains(reading)) continue;
                candidates.Add(reading);
                if (candidates.Count == MaxReadings) break;
            }
            if (candidates.Count == 0) continue;
            // Leading list bullet fused to the first word (e.g. "-bullet" -> "-" + "bullet").
            if (found.Count == 0
                && candidates[0].Length >= 3
                && (candidates[0][0] == '-' || candidates[0][0] == '•')
                && char.IsLetter(candidates[0][1]))
            {
                var rest = candidates[0][1..];
                if (checker is null || IsKnownReading(checker, rest))
                {
                    found.Add(new RecognisedWord([candidates[0][..1]], null, null));
                    candidates = candidates
                        .Select(c => c.Length >= 2 && (c[0] == '-' || c[0] == '•') ? c[1..] : c)
                        .Where(c => !string.IsNullOrWhiteSpace(c))
                        .Distinct()
                        .ToList();
                }
            }
            List<bool>? known = null;
            if (checker is not null)
            {
                try
                {
                    known = candidates.Select(reading => IsKnownReading(checker, reading)).ToList();
                }
                catch
                {
                    known = null;
                }
            }
            if (known is not null && !known.Contains(true) && checker is not null)
            {
                foreach (var split in Splits(candidates[0], checker))
                {
                    if (candidates.Contains(split)) continue;
                    candidates.Add(split);
                    known.Add(true);
                }
            }
            found.Add(new RecognisedWord(candidates, known, null));
        }
        if (checker is null) return found;
        for (var index = 0; index + 1 < found.Count; index++)
        {
            var join = Join(found[index], found[index + 1], checker);
            if (join is not null) found[index] = found[index] with { Join = join };
        }
        return found;
    }

    /// <summary>
    /// Spell-checks a word after stripping surrounding punctuation so `"world,"`
    /// or `"(test)"` is not falsely marked unknown and replaced by an unpunctuated
    /// alternate. Pure punctuation/numbers return true (not misspelled).
    /// </summary>
    private static bool IsKnownReading(ISpellChecker checker, string reading)
    {
        var (prefix, core, suffix) = TrimWordPunctuation(reading);
        _ = prefix;
        _ = suffix;
        if (core.Length == 0 || !core.Any(char.IsLetter)) return true;
        return SpellCheck.IsWord(checker, core);
    }

    private static (string Prefix, string Core, string Suffix) TrimWordPunctuation(string reading)
    {
        var start = 0;
        while (start < reading.Length && !char.IsLetterOrDigit(reading[start])) start++;
        var end = reading.Length;
        while (end > start && !char.IsLetterOrDigit(reading[end - 1])) end--;
        return (reading[..start], reading[start..end], reading[end..]);
    }

    /// <summary>
    /// A merged word read as two: "seedsmatters" → "seeds matters". Tried only
    /// when none of a word's readings is a word, and only where both halves are
    /// — so a reading the engine got right is never cut. Halves under three
    /// letters are left out: nearly every pair of letters is a word to some
    /// dictionary, and "lolocks" is not "lo locks".
    /// </summary>
    private static List<string> Splits(string reading, ISpellChecker checker)
    {
        var found = new List<string>();
        var (prefix, core, suffix) = TrimWordPunctuation(reading);
        if (core.Length < 2 * MinSplitPart || core.Length > 30 || !core.All(char.IsLetter)) return found;
        for (var cut = MinSplitPart; cut <= core.Length - MinSplitPart && found.Count < MaxSplits; cut++)
        {
            var left = core[..cut];
            var right = core[cut..];
            if (SpellCheck.IsWord(checker, left) && SpellCheck.IsWord(checker, right))
                found.Add($"{prefix}{left} {right}{suffix}");
        }
        return found;
    }

    /// <summary>
    /// One word read as two: "dr aft" → "draft". The first joined pair of
    /// readings the dictionary knows, from the engine's picks outward; the client
    /// decides whether to use it, because "a part" and "apart" are both right
    /// somewhere.
    /// </summary>
    private static string? Join(RecognisedWord first, RecognisedWord second, ISpellChecker checker)
    {
        foreach (var left in first.Candidates.Take(MaxJoinReadings))
        {
            if (left.Contains(' ') || !left.All(char.IsLetter)) continue;
            foreach (var right in second.Candidates.Take(MaxJoinReadings))
            {
                if (right.Contains(' ') || !right.All(char.IsLetter)) continue;
                var joined = left + right;
                if (joined.Length >= 4 && SpellCheck.IsWord(checker, joined)) return joined;
            }
        }
        return null;
    }

    private static List<RecognisedLine> EmptyLines(int count)
    {
        var lines = new List<RecognisedLine>(count);
        for (var index = 0; index < count; index++) lines.Add(new RecognisedLine(string.Empty, 0, null, null));
        return lines;
    }

    private static float Number(JsonElement root, string name) =>
        root.TryGetProperty(name, out var element) && element.TryGetDouble(out var value) && !double.IsNaN(value)
            ? (float)value
            : 0f;

    private static int Elapsed(long started) => (int)Math.Max(0, Environment.TickCount64 - started);

    /// <summary>
    /// What this machine can recognise with, for the client's `available()`.
    ///
    /// **It does not call `InkRecognizerContainer.GetRecognizers()`.** That is the
    /// only API that lists the installed handwriting recognisers, and on this
    /// machine (Snapdragon X, Windows 11 arm64, .NET 9) touching it **fail-fasts
    /// the process at teardown** with `0xC0000409` — after every answer has been
    /// written, so the client sees perfectly good recognition followed by a crash
    /// exit code. Isolated by a control: a trivial console app exits 0, the same
    /// app plus `InkAnalyzer` and `AnalyzeAsync` exits 0, and the same app plus
    /// `InkRecognizerContainer` exits `0xC0000409`. The analyser is the thing this
    /// helper exists for, so the container is not used at all.
    ///
    /// What replaces it is the evidence that actually matters: an `InkAnalyzer`
    /// constructs, which is the engine being present. The recogniser *names* were
    /// only ever a diagnostic, and losing them costs nothing but a line of text in
    /// `version`.
    /// </summary>
    private static string Describe()
    {
        try
        {
            _ = new InkAnalyzer();
            return $"windows-ink analyser ready on {Environment.OSVersion.VersionString}";
        }
        catch (Exception error)
        {
            return $"unavailable: {error.Message}";
        }
    }

    // `internal`, not `private`: the source-generated serializer context below is
    // a sibling type and cannot see a private nested type. These are the wire
    // format, so they are the assembly's business rather than this class's.
    internal sealed record ReadyResponse(string Type, string Engine, string? Version, int? Id = null);

    internal sealed record ErrorResponse(string Type, string Message, int? Id);

    internal sealed record RecognisedResponse(
        string Type,
        string Engine,
        List<RecognisedLine> Lines,
        int Ms,
        int? Id);

    internal sealed record HapticsResponse(string Type, bool Available, string? Device, int? Id);

    internal sealed record RecognisedLine(
        string Text,
        double Confidence,
        List<string>? Alternatives,
        List<RecognisedWord>? Words);

    /// <summary>One word's readings, best first, and whether each is a word.</summary>
    internal sealed record RecognisedWord(List<string> Candidates, List<bool>? Known, string? Join);

    internal sealed class RecogniseRequest
    {
        [JsonPropertyName("lines")]
        public List<RecogniseLine>? Lines { get; set; }

        /// <summary>Accepted and ignored here: the client applies it. See above.</summary>
        [JsonPropertyName("vocabulary")]
        public List<string>? Vocabulary { get; set; }

        /// <summary>The spell checker's dictionary; the OS picks its own ink model.</summary>
        [JsonPropertyName("lang")]
        public string? Lang { get; set; }
    }

    internal sealed class RecogniseLine
    {
        [JsonPropertyName("strokes")]
        public List<double[]>? Strokes { get; set; }
    }
}

/// <summary>
/// The protocol's schema, generated at compile time.
///
/// Every type that crosses the wire is listed here; a type that is not is a build
/// error rather than a runtime one, which is the point of listing them.
/// </summary>
[JsonSourceGenerationOptions(
    PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(Program.ReadyResponse))]
[JsonSerializable(typeof(Program.ErrorResponse))]
[JsonSerializable(typeof(Program.RecognisedResponse))]
[JsonSerializable(typeof(Program.HapticsResponse))]
[JsonSerializable(typeof(Program.RecogniseRequest))]
internal sealed partial class InkJsonContext : JsonSerializerContext;
