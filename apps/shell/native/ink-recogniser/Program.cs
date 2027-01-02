// The Windows Ink recogniser helper process (§5.3 of the ink notes plan; see README.md).
// Reads one JSON object per line on stdin and writes one per line on stdout.
// Runs on a single dedicated STA thread and exits via TerminateProcess to avoid
// a WinRT teardown fail-fast (0xC0000409) after responses are flushed.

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
    private const int Stride = 3; // x, y, pressure (0.1 mm units)
    private const double InkUnitsToDip = 96.0 / 254.0;
    private const double MinMedianStrokeDip = 14.0;
    private const double TargetSmallStrokeDip = 24.0;
    private const double MaxMedianStrokeDip = 64.0;
    private const double TargetLargeStrokeDip = 44.0;
    private const int MaxPointsPerStroke = 100_000;
    private const int MaxReadings = 6;
    private const int MaxSplits = 2;
    private const int MinSplitPart = 3;
    private const int MaxJoinReadings = 3;

    private static readonly HashSet<string> NegativeMathTokens = new(StringComparer.OrdinalIgnoreCase)
    {
        "log", "ln", "sin", "cos", "tan", "sec", "csc", "cot",
        "exp", "inf", "min", "max", "arg", "det", "dim", "lim",
        "mod", "sgn", "sum", "var", "cov", "abs", "sqrt"
    };

    private static readonly PenHapticsEngine Haptics = new();

    /// <summary>Runs the entire loop on one dedicated STA thread (required by WinRT InkAnalyzer).</summary>
    [STAThread]
    private static int Main()
    {
        var finished = new ManualResetEventSlim(false);
        var thread = new Thread(() =>
        {
            try { Run(); }
            catch (Exception error) { Console.Error.WriteLine($"ink-recogniser: {error}"); }
            finally { finished.Set(); }
        });
        try { thread.SetApartmentState(ApartmentState.STA); }
        catch (PlatformNotSupportedException) { }
        thread.Start();
        finished.Wait();
        return 0;
    }

    private static void Run()
    {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        Write(Serialize(new ReadyResponse("ready", EngineId, Describe())));

        string? line;
        while ((line = Console.In.ReadLine()) is not null)
        {
            if (string.IsNullOrWhiteSpace(line)) continue;
            string? response;
            try { response = Handle(line); }
            catch (Exception error) { response = Serialize(new ErrorResponse("error", error.Message, null)); }
            if (response is null) break;
            if (response.Length > 0) Write(response);
        }
        Stop(0);
    }

    /// <summary>Flush stdout and terminate directly to avoid WinRT DLL-detach 0xC0000409 (see README.md).</summary>
    private static void Stop(int code)
    {
        Console.Out.Flush();
        if (OperatingSystem.IsWindows()) TerminateProcess(GetCurrentProcess(), (uint)code);
        Environment.Exit(code);
    }

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll")]
    private static extern bool TerminateProcess(IntPtr process, uint exitCode);

    private static string Serialize<T>(T value) =>
        JsonSerializer.Serialize(value, typeof(T), InkJsonContext.Default);

    private static void Write(string line) { Console.Out.WriteLine(line); Console.Out.Flush(); }

    private static string? Handle(string line)
    {
        using var document = JsonDocument.Parse(line);
        var root = document.RootElement;
        var id = root.TryGetProperty("id", out var idElement) && idElement.TryGetInt32(out var parsed) ? parsed : (int?)null;
        var type = root.TryGetProperty("type", out var typeElement) ? typeElement.GetString() : null;
        return type switch
        {
            "quit" => null,
            "ping" => Serialize(new ReadyResponse("ready", EngineId, Describe(), id)),
            "recognise" => Recognise(root, id),
            "haptics-probe" => Serialize(new HapticsResponse("haptics", Haptics.Probe(), Haptics.Device, id)),
            "haptics-tool" => DoHaptics(() => Haptics.SetTool(root.TryGetProperty("tool", out var t) ? t.GetString() ?? "pen" : "pen")),
            "haptics-update" => DoHaptics(() => Haptics.Update(Number(root, "pressure"), Number(root, "velocity"))),
            "haptics-stop" => DoHaptics(Haptics.Stop),
            _ => Serialize(new ErrorResponse("error", $"unknown request type {type ?? "(none)"}", id)),
        };
    }

    private static string DoHaptics(Action action) { action(); return string.Empty; }

    /// <summary>Recognise one page's lines, filtering out underlines, strikethroughs, scratch-outs, and enclosing boxes.</summary>
    private static string Recognise(JsonElement root, int? id)
    {
        var started = Environment.TickCount64;
        var request = root.Deserialize(InkJsonContext.Default.RecogniseRequest);
        var requested = request?.Lines ?? [];
        if (requested.Count == 0)
        {
            return Serialize(new RecognisedResponse("recognised", EngineId, [], Elapsed(started), id));
        }

        var (scale, originX, originY, medianBodyDip) = ComputeScaleAndOrigin(requested);
        var builder = new InkStrokeBuilder();
        var strokes = new List<InkStroke>();
        var strokeInfos = new List<StrokeInfo>();
        var ownerOfStroke = new Dictionary<uint, int>();
        var minRevDx = Math.Max(2.0, 0.15 * medianBodyDip);
        for (var index = 0; index < requested.Count; index++)
        {
            foreach (var flat in requested[index].Strokes ?? [])
            {
                if (flat.Length < Stride) continue;
                var rawCount = Math.Min(flat.Length / Stride, MaxPointsPerStroke);
                var points = new List<InkPoint>(rawCount + 1);
                var minX = double.PositiveInfinity;
                var maxX = double.NegativeInfinity;
                var minY = double.PositiveInfinity;
                var maxY = double.NegativeInfinity;
                var pathLen = 0.0;
                var prevX = 0.0;
                var prevY = 0.0;
                var xReversals = 0;
                var lastDir = 0;
                var anchorX = 0.0;
                for (var ptIdx = 0; ptIdx < rawCount; ptIdx++)
                {
                    var at = ptIdx * Stride;
                    var x = (flat[at] - originX) * scale + 16.0;
                    var y = (flat[at + 1] - originY) * scale + 16.0;
                    var isLast = ptIdx == rawCount - 1;
                    if (points.Count > 0)
                    {
                        var dx = x - prevX;
                        var dy = y - prevY;
                        var distSq = dx * dx + dy * dy;
                        // Thin consecutive near-duplicate points (< 0.25 DIP) while preserving endpoints.
                        if (!isLast && distSq < 0.0625) continue;
                        pathLen += Math.Sqrt(distSq);
                        if (lastDir == 0)
                        {
                            if (x - anchorX >= minRevDx) { lastDir = 1; anchorX = x; }
                            else if (anchorX - x >= minRevDx) { lastDir = -1; anchorX = x; }
                        }
                        else if (lastDir == 1)
                        {
                            if (x > anchorX) anchorX = x;
                            else if (anchorX - x >= minRevDx) { xReversals++; lastDir = -1; anchorX = x; }
                        }
                        else
                        {
                            if (x < anchorX) anchorX = x;
                            else if (x - anchorX >= minRevDx) { xReversals++; lastDir = 1; anchorX = x; }
                        }
                    }
                    else
                    {
                        anchorX = x;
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
                strokeInfos.Add(new StrokeInfo(
                    stroke.Id, index, minX, maxX, minY, maxY,
                    pathLen, xReversals, points[0].Position, points[^1].Position));
            }
        }

        var drawingIds = ClassifyDrawings(strokeInfos, medianBodyDip);
        var writingStrokes = drawingIds.Count == 0
            ? strokes
            : strokes.Where(s => !drawingIds.Contains(s.Id)).ToList();

        var lines = EmptyLines(requested.Count);
        if (writingStrokes.Count > 0)
        {
            var analyzer = new InkAnalyzer();
            analyzer.AddDataForStrokes(writingStrokes);
            foreach (var stroke in writingStrokes)
            {
                analyzer.SetStrokeDataKind(stroke.Id, InkAnalysisStrokeKind.Writing);
            }
            var result = analyzer.AnalyzeAsync().AsTask().GetAwaiter().GetResult();
            if (result.Status == InkAnalysisStatus.Updated)
            {
                var text = new List<string>[requested.Count];
                var words = new List<RecognisedWord>[requested.Count];
                var checker = SpellCheck.For(request?.Lang);
                var entries = AnalysisLines(analyzer.AnalysisRoot).ToList();
                entries.Sort(CompareAnalysisEntries);
                foreach (var (line, bulletPrefix) in entries)
                {
                    var rawSaid = line.RecognizedText ?? string.Empty;
                    var hasBulletPrefix = !string.IsNullOrEmpty(bulletPrefix);
                    var said = !hasBulletPrefix
                        ? rawSaid
                        : (rawSaid.Length > 0 ? $"{bulletPrefix} {rawSaid}" : bulletPrefix!);
                    var primaryOwner = PrimaryOwner(line, ownerOfStroke);
                    if (primaryOwner < 0) continue;
                    var read = Words(line, checker, hasBulletPrefix);
                    if (hasBulletPrefix)
                    {
                        read.Insert(0, new RecognisedWord([bulletPrefix!], null, null));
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
                        1,
                        null,
                        words[index] is { Count: > 0 } found ? found : null);
                }
            }
        }

        return Serialize(new RecognisedResponse("recognised", EngineId, lines, Elapsed(started), id));
    }

    /// <summary>
    /// Identifies non-writing strokes and crossed-out text:
    /// 1. Scratch-out scribbles (>=3 horizontal reversals, dense path overlapping strokes) -> drop scribble + strokes underneath.
    /// 2. Strikethroughs (straight horizontal/shallow-diagonal cutting through the middle band of >=2 body strokes or a wide cursive stroke) -> drop strike + crossed-out strokes.
    /// 3. Underlines &amp; standalone horizontal rules -> drop ONLY the rule/underline, keeping underlined words.
    /// 4. Enclosing closed boxes/ovals around >=2 inner strokes -> drop ONLY the box.
    /// </summary>
    private static HashSet<uint> ClassifyDrawings(List<StrokeInfo> infos, double medianBodyDip)
    {
        var drawingIds = new HashSet<uint>();
        if (infos.Count == 0) return drawingIds;

        // 1. Scratch-out scribbles: >= 3 horizontal reversals and dense path overlapping existing strokes.
        if (medianBodyDip > 1.0)
        {
            foreach (var s in infos)
            {
                if (drawingIds.Contains(s.Id)) continue;
                var spanX = s.MaxX - s.MinX;
                if (spanX < 1.2 * medianBodyDip || s.XReversals < 3 || s.PathLen < 2.2 * spanX) continue;
                var overlapped = new List<StrokeInfo>();
                var hasBodyHit = false;
                foreach (var o in infos)
                {
                    if (o.Id == s.Id || o.Owner != s.Owner || drawingIds.Contains(o.Id)) continue;
                    var oSpanX = o.MaxX - o.MinX;
                    var oSpanY = o.MaxY - o.MinY;
                    var oXMid = (o.MinX + o.MaxX) * 0.5;
                    var oYMid = (o.MinY + o.MaxY) * 0.5;
                    var xOv = Math.Min(s.MaxX, o.MaxX) - Math.Max(s.MinX, o.MinX);
                    var yOv = Math.Min(s.MaxY, o.MaxY) - Math.Max(s.MinY, o.MinY);
                    var xHit = xOv >= 0.50 * Math.Max(oSpanX, 1.0)
                        || (oSpanX <= 2.0 && oXMid >= s.MinX && oXMid <= s.MaxX);
                    var yHit = yOv >= 0.35 * Math.Max(oSpanY, 1.0)
                        || (oYMid >= s.MinY && oYMid <= s.MaxY);
                    if (!xHit || !yHit) continue;
                    overlapped.Add(o);
                    if (oSpanY >= 0.35 * medianBodyDip || oSpanX >= 0.5 * medianBodyDip) hasBodyHit = true;
                }
                if (!hasBodyHit) continue;
                drawingIds.Add(s.Id);
                foreach (var o in overlapped) drawingIds.Add(o.Id);
                AddNearbyDiacritics(infos, drawingIds, s.Owner, s.MinX, s.MaxX, s.MinY, s.MaxY, medianBodyDip);
            }

            // 2. Strikethroughs: straight horizontal / shallow-diagonal crossing middle band of >= 2 body strokes.
            foreach (var s in infos)
            {
                if (drawingIds.Contains(s.Id)) continue;
                var spanX = s.MaxX - s.MinX;
                var spanY = s.MaxY - s.MinY;
                if (spanX < 1.5 * medianBodyDip || spanY > 0.65 * medianBodyDip
                    || spanX < 2.5 * Math.Max(spanY, 0.5)) continue;
                var diag = Math.Sqrt(spanX * spanX + spanY * spanY);
                if (s.PathLen > 1.25 * diag) continue;

                var crossed = new List<StrokeInfo>();
                var crossedMinX = double.PositiveInfinity;
                var crossedMaxX = double.NegativeInfinity;
                var crossedMinY = double.PositiveInfinity;
                var crossedMaxY = double.NegativeInfinity;
                foreach (var o in infos)
                {
                    if (o.Id == s.Id || o.Owner != s.Owner || drawingIds.Contains(o.Id)) continue;
                    var oSpanX = o.MaxX - o.MinX;
                    var oSpanY = o.MaxY - o.MinY;
                    if (oSpanY < 0.35 * medianBodyDip) continue;
                    var oXMid = (o.MinX + o.MaxX) * 0.5;
                    var xOv = Math.Min(s.MaxX, o.MaxX) - Math.Max(s.MinX, o.MinX);
                    var xHit = xOv >= 0.45 * Math.Max(oSpanX, 1.0)
                        || (oSpanX < 0.35 * medianBodyDip && oXMid >= s.MinX && oXMid <= s.MaxX);
                    if (!xHit) continue;
                    var dxSE = s.End.X - s.Start.X;
                    var sy = Math.Abs(dxSE) > 1.0
                        ? s.Start.Y + (s.End.Y - s.Start.Y) * Math.Clamp((oXMid - s.Start.X) / dxSE, 0.0, 1.0)
                        : (s.MinY + s.MaxY) * 0.5;
                    if (sy < o.MinY + 0.18 * oSpanY || sy > o.MaxY - 0.18 * oSpanY) continue;
                    crossed.Add(o);
                    if (o.MinX < crossedMinX) crossedMinX = o.MinX;
                    if (o.MaxX > crossedMaxX) crossedMaxX = o.MaxX;
                    if (o.MinY < crossedMinY) crossedMinY = o.MinY;
                    if (o.MaxY > crossedMaxY) crossedMaxY = o.MaxY;
                }
                var isMultiStrokeStrike = crossed.Count >= 2 && (crossedMaxX - crossedMinX) >= 1.35 * medianBodyDip;
                var isCursiveStrike = crossed.Count == 1
                    && (crossed[0].MaxX - crossed[0].MinX) >= 1.8 * medianBodyDip
                    && crossed[0].PathLen >= 2.5 * (crossed[0].MaxX - crossed[0].MinX);
                if (!isMultiStrokeStrike && !isCursiveStrike) continue;
                drawingIds.Add(s.Id);
                foreach (var o in crossed) drawingIds.Add(o.Id);
                // Also drop edge letters of the crossed-out word intersected by a shallow-diagonal strike.
                var strikeDx = s.End.X - s.Start.X;
                foreach (var o in infos)
                {
                    if (o.Id == s.Id || o.Owner != s.Owner || drawingIds.Contains(o.Id)) continue;
                    var oSpanX = o.MaxX - o.MinX;
                    var oSpanY = o.MaxY - o.MinY;
                    if (oSpanY < 0.35 * medianBodyDip) continue;
                    var oXMid = (o.MinX + o.MaxX) * 0.5;
                    var xOv = Math.Min(s.MaxX, o.MaxX) - Math.Max(s.MinX, o.MinX);
                    var xHit = xOv >= 0.50 * Math.Max(oSpanX, 1.0)
                        || (oSpanX < 0.35 * medianBodyDip && oXMid >= s.MinX && oXMid <= s.MaxX);
                    if (!xHit) continue;
                    var sy = Math.Abs(strikeDx) > 1.0
                        ? s.Start.Y + (s.End.Y - s.Start.Y) * Math.Clamp((oXMid - s.Start.X) / strikeDx, 0.0, 1.0)
                        : (s.MinY + s.MaxY) * 0.5;
                    if (sy >= o.MinY && sy <= o.MaxY)
                    {
                        drawingIds.Add(o.Id);
                        if (o.MinY < crossedMinY) crossedMinY = o.MinY;
                        if (o.MaxY > crossedMaxY) crossedMaxY = o.MaxY;
                    }
                }
                AddNearbyDiacritics(infos, drawingIds, s.Owner, s.MinX, s.MaxX, crossedMinY, crossedMaxY, medianBodyDip);
            }
        }

        // 3. Underlines (sitting below body strokes) and standalone horizontal rules: drop ONLY the rule.
        foreach (var s in infos)
        {
            if (drawingIds.Contains(s.Id)) continue;
            var spanX = s.MaxX - s.MinX;
            var spanY = s.MaxY - s.MinY;
            var isStraightHorizontal = spanX > 1.0 && s.PathLen <= 1.25 * spanX;
            if (!isStraightHorizontal) continue;
            var isWideUnderline = medianBodyDip > 1.0
                && spanX > 3.5 * medianBodyDip
                && spanY < 0.30 * medianBodyDip
                && spanX > 8.0 * Math.Max(spanY, 0.5);
            var isStandaloneRule = spanX >= 85.0 && spanY <= 12.0 && spanY < 0.12 * spanX;
            var isShortUnderline = false;
            if (!isWideUnderline && !isStandaloneRule && medianBodyDip > 1.0
                && spanX > 2.0 * medianBodyDip && spanY < 0.25 * medianBodyDip
                && spanX > 6.0 * Math.Max(spanY, 0.5))
            {
                var sYMid = (s.MinY + s.MaxY) * 0.5;
                var aboveCount = 0;
                foreach (var o in infos)
                {
                    if (o.Id == s.Id || o.Owner != s.Owner || drawingIds.Contains(o.Id)) continue;
                    var oSpanY = o.MaxY - o.MinY;
                    if (oSpanY < 0.35 * medianBodyDip) continue;
                    var xOv = Math.Min(s.MaxX, o.MaxX) - Math.Max(s.MinX, o.MinX);
                    if (xOv <= 0.0) continue;
                    if (sYMid >= o.MaxY - 0.15 * oSpanY && sYMid <= o.MaxY + 0.9 * medianBodyDip)
                    {
                        aboveCount++;
                        if (aboveCount >= 2) { isShortUnderline = true; break; }
                    }
                }
            }
            if (isWideUnderline || isShortUnderline || isStandaloneRule) drawingIds.Add(s.Id);
        }

        // 4. Closed boxes/ovals drawn around >= 2 inner strokes: drop ONLY the box.
        if (infos.Count >= 3 && medianBodyDip > 1.0)
        {
            foreach (var box in infos)
            {
                if (drawingIds.Contains(box.Id)) continue;
                var spanX = box.MaxX - box.MinX;
                var spanY = box.MaxY - box.MinY;
                if (spanX < 2.0 * medianBodyDip || spanY < 1.0 * medianBodyDip) continue;
                var dxEnd = box.Start.X - box.End.X;
                var dyEnd = box.Start.Y - box.End.Y;
                if (Math.Sqrt(dxEnd * dxEnd + dyEnd * dyEnd) > 0.35 * Math.Max(spanX, spanY)) continue;
                var enclosed = 0;
                foreach (var inner in infos)
                {
                    if (inner.Id == box.Id || drawingIds.Contains(inner.Id)) continue;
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

        return drawingIds;
    }

    private static void AddNearbyDiacritics(
        List<StrokeInfo> infos, HashSet<uint> drawingIds, int owner,
        double minX, double maxX, double minY, double maxY, double medianBodyDip)
    {
        var padX = 0.2 * medianBodyDip;
        foreach (var o in infos)
        {
            if (o.Owner != owner || drawingIds.Contains(o.Id)) continue;
            var oSpanX = o.MaxX - o.MinX;
            var oSpanY = o.MaxY - o.MinY;
            if (oSpanY >= 0.35 * medianBodyDip || oSpanX >= 1.0 * medianBodyDip) continue;
            var oXMid = (o.MinX + o.MaxX) * 0.5;
            var oYMid = (o.MinY + o.MaxY) * 0.5;
            if (oXMid >= minX - padX && oXMid <= maxX + padX
                && oYMid >= minY - 0.8 * medianBodyDip && oYMid <= maxY + 0.4 * medianBodyDip)
            {
                drawingIds.Add(o.Id);
            }
        }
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

    /// <summary>Each word of a line with its deduplicated readings, spellcheck verdicts, splits, and joins.</summary>
    private static List<RecognisedWord> Words(InkAnalysisLine line, ISpellChecker? checker, bool hasBulletPrefix = false)
    {
        var found = new List<RecognisedWord>();
        var children = line.Children;
        var childCount = children?.Count ?? 0;
        for (var childIdx = 0; childIdx < childCount; childIdx++)
        {
            if (children![childIdx] is not InkAnalysisInkWord word) continue;
            var candidates = new List<string>();
            foreach (var reading in new[] { word.RecognizedText }.Concat(word.TextAlternates ?? []))
            {
                if (string.IsNullOrWhiteSpace(reading) || candidates.Contains(reading)) continue;
                candidates.Add(reading);
                if (candidates.Count == MaxReadings) break;
            }
            if (candidates.Count == 0) continue;
            // Leading list bullet fused to the first word (e.g. "-bullet" -> "-" + "bullet"),
            // skipped if InkAnalyzer already emitted a bullet or for negative math tokens (`-log`, `-sin`).
            if (!hasBulletPrefix
                && found.Count == 0
                && candidates[0].Length >= 3
                && (candidates[0][0] == '-' || candidates[0][0] == '•')
                && char.IsLetter(candidates[0][1]))
            {
                var rest = candidates[0][1..];
                var (_, restCore, _) = TrimWordPunctuation(rest);
                var nextStartsParen = false;
                for (var nextIdx = childIdx + 1; nextIdx < childCount; nextIdx++)
                {
                    if (children[nextIdx] is InkAnalysisInkWord nextWord
                        && !string.IsNullOrWhiteSpace(nextWord.RecognizedText))
                    {
                        nextStartsParen = nextWord.RecognizedText.TrimStart().StartsWith('(');
                        break;
                    }
                }
                var isNegativeMath = candidates[0][0] == '-'
                    && (rest.Contains('(') || nextStartsParen || NegativeMathTokens.Contains(restCore));
                if (!isNegativeMath && (checker is null || IsKnownReading(checker, rest)))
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
    /// Spell-checks a word after stripping surrounding punctuation. Pure punctuation/numbers
    /// and short alphanumeric ML/math tokens (`L2`, `F1`, `3D`, `x1`, `GPT4`, `ResNet50`)
    /// return true so spellcheck does not overwrite them with unrelated English words.
    /// </summary>
    private static bool IsKnownReading(ISpellChecker checker, string reading)
    {
        var (_, core, _) = TrimWordPunctuation(reading);
        if (core.Length == 0 || !core.Any(char.IsLetter) || IsAlphanumericToken(core)) return true;
        return SpellCheck.IsWord(checker, core);
    }

    private static bool IsAlphanumericToken(string core)
    {
        if (core.Length < 2 || core.Length > 16 || !core.All(char.IsAsciiLetterOrDigit)) return false;
        var lp = 0;
        while (lp < core.Length && char.IsAsciiLetter(core[lp])) lp++;
        if (lp > 0 && lp < core.Length) return core.AsSpan(lp).IndexOfAnyExceptInRange('0', '9') < 0;
        var dp = 0;
        while (dp < core.Length && char.IsAsciiDigit(core[dp])) dp++;
        if (dp > 0 && dp < core.Length)
        {
            for (var i = dp; i < core.Length; i++) if (!char.IsAsciiLetter(core[i])) return false;
            return true;
        }
        return false;
    }

    private static (string Prefix, string Core, string Suffix) TrimWordPunctuation(string reading)
    {
        var start = 0;
        while (start < reading.Length && !char.IsLetterOrDigit(reading[start])) start++;
        var end = reading.Length;
        while (end > start && !char.IsLetterOrDigit(reading[end - 1])) end--;
        return (reading[..start], reading[start..end], reading[end..]);
    }

    /// <summary>Splits a merged unknown word into two known words (each >= MinSplitPart letters).</summary>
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

    /// <summary>Joins two adjacent words if their concatenation is a known word, preserving trailing punctuation on the right word.</summary>
    private static string? Join(RecognisedWord first, RecognisedWord second, ISpellChecker checker)
    {
        foreach (var left in first.Candidates.Take(MaxJoinReadings))
        {
            if (left.Contains(' ') || left.Length == 0 || !left.All(char.IsLetter)) continue;
            foreach (var right in second.Candidates.Take(MaxJoinReadings))
            {
                if (right.Contains(' ')) continue;
                var (prefix, core, suffix) = TrimWordPunctuation(right);
                if (prefix.Length > 0 || core.Length == 0 || !core.All(char.IsLetter)) continue;
                var joined = left + core;
                if (joined.Length >= 4 && SpellCheck.IsWord(checker, joined)) return joined + suffix;
            }
        }
        return null;
    }

    private readonly record struct StrokeInfo(
        uint Id, int Owner,
        double MinX, double MaxX, double MinY, double MaxY,
        double PathLen, int XReversals, Point Start, Point End);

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

    private static string Describe()
    {
        try { _ = new InkAnalyzer(); return $"windows-ink analyser ready on {Environment.OSVersion.VersionString}"; }
        catch (Exception error) { return $"unavailable: {error.Message}"; }
    }

    internal sealed record ReadyResponse(string Type, string Engine, string? Version, int? Id = null);
    internal sealed record ErrorResponse(string Type, string Message, int? Id);
    internal sealed record RecognisedResponse(string Type, string Engine, List<RecognisedLine> Lines, int Ms, int? Id);
    internal sealed record HapticsResponse(string Type, bool Available, string? Device, int? Id);
    internal sealed record RecognisedLine(string Text, double Confidence, List<string>? Alternatives, List<RecognisedWord>? Words);
    internal sealed record RecognisedWord(List<string> Candidates, List<bool>? Known, string? Join);

    internal sealed class RecogniseRequest
    {
        [JsonPropertyName("lines")] public List<RecogniseLine>? Lines { get; set; }
        [JsonPropertyName("vocabulary")] public List<string>? Vocabulary { get; set; }
        [JsonPropertyName("lang")] public string? Lang { get; set; }
    }

    internal sealed class RecogniseLine
    {
        [JsonPropertyName("strokes")] public List<double[]>? Strokes { get; set; }
    }
}

[JsonSourceGenerationOptions(
    PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(Program.ReadyResponse))]
[JsonSerializable(typeof(Program.ErrorResponse))]
[JsonSerializable(typeof(Program.RecognisedResponse))]
[JsonSerializable(typeof(Program.HapticsResponse))]
[JsonSerializable(typeof(Program.RecogniseRequest))]
internal sealed partial class InkJsonContext : JsonSerializerContext;
