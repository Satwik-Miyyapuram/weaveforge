param([int]$Runs = 5, [switch]$Screens)
$out = "C:\Users\Satwik\Documents\MSc\weaveforge\dev\out"
$S = $PSScriptRoot
function Tree($rootId) {
  $all = Get-CimInstance Win32_Process
  $kids = @{}; foreach ($x in $all) { $kids[[int]$x.ParentProcessId] += @($x) }
  $tree = @(); $q = @($all | Where-Object { $_.ProcessId -eq $rootId })
  while ($q.Count) { $n = $q[0]; $q = @($q | Select-Object -Skip 1); $tree += $n; $q += @($kids[[int]$n.ProcessId] | Where-Object { $_ }) }
  $tree
}
function Role($n) {
  $r = if ($n.CommandLine -match "--type=([\w-]+)") { $Matches[1] } elseif ($n.Name -like "msedgewebview2*") { "browser" } else { $n.Name }
  if ($n.CommandLine -match "--utility-sub-type=([\w.]+)") { $r += ":" + ($Matches[1] -replace "^.*\.","") }
  $r
}
for ($run = 1; $run -le $Runs; $run++) {
  Get-Process weaveforge-shell -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$out*" } | ForEach-Object { $_.CloseMainWindow() | Out-Null }
  Start-Sleep 8
  Get-Process weaveforge-shell -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$out*" } | Stop-Process -Force
  Start-Sleep 6
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9223"
  $launch = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
  $p = Start-Process -FilePath "$out\weaveforge-shell.exe" -WorkingDirectory $out -PassThru
  for ($i = 0; $i -lt 240; $i++) { try { $null = Invoke-RestMethod http://127.0.0.1:9223/json -TimeoutSec 1; break } catch { Start-Sleep -Milliseconds 100 } }
  "=== RUN $run launch $launch cdp_up " + ([DateTimeOffset]::Now.ToUnixTimeMilliseconds() - $launch)
  node "$S/cold-tl.mjs" $launch
  # process start phases, ms after launch
  $shellStart = ([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()
  "phase shell_proc_start " + ($shellStart - $launch)
  foreach ($n in (Tree $p.Id)) { if ($n.ProcessId -ne $p.Id) { "phase " + (Role $n) + " " + (([DateTimeOffset]$n.CreationDate).ToUnixTimeMilliseconds() - $launch) } }
  Start-Sleep 25
  $tw = 0; $tp = 0
  foreach ($n in (Tree $p.Id)) {
    $gp = Get-Process -Id $n.ProcessId -ErrorAction SilentlyContinue; if (-not $gp) { continue }
    $ws = [math]::Round($gp.WorkingSet64/1MB,1); $pv = [math]::Round($gp.PrivateMemorySize64/1MB,1); $tw += $ws; $tp += $pv
    "mem {0,-30} ws {1,7} private {2,7}" -f (Role $n), $ws, $pv
  }
  "mem TOTAL ws $tw private $tp"
}
if ($Screens) {
  "=== SCREENS"
  node "$S/m-screens.mjs"
}
"=== END"
