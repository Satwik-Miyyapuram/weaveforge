param([string]$Repo = "C:/Users/Satwik/Documents/MSc/weaveforge/repo")
# Rust build timing: warm rebuild, then a one-line touch rebuild, under release+incremental and dev.
# Prints "step <name> secs <s> peakRustcMB <mb>" lines. One cargo at a time.
$ErrorActionPreference = "Continue"
Set-Location $Repo
$touch = "apps/shell/src/menu.rs"

function Step([string]$name, [string[]]$cargoArgs, [hashtable]$envs) {
  foreach ($k in $envs.Keys) { Set-Item "env:$k" $envs[$k] }
  $peak = [ref]0.0
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $p = Start-Process cargo -ArgumentList $cargoArgs -NoNewWindow -PassThru -RedirectStandardError "$env:TEMP/r-time-$name.err"
  while (-not $p.HasExited) {
    $mb = (Get-Process rustc -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum / 1MB
    if ($mb -gt $peak.Value) { $peak.Value = $mb }
    Start-Sleep -Milliseconds 500
  }
  $sw.Stop()
  foreach ($k in $envs.Keys) { Remove-Item "env:$k" -ErrorAction SilentlyContinue }
  $tail = Get-Content "$env:TEMP/r-time-$name.err" -Tail 3
  "step $name secs $([math]::Round($sw.Elapsed.TotalSeconds,1)) peakRustcMB $([math]::Round($peak.Value)) exit $($p.ExitCode)"
  $tail | ForEach-Object { "  | $_" }
  Remove-Item "$env:TEMP/r-time-$name.err" -ErrorAction SilentlyContinue
}

function Touch { (Get-Item $touch).LastWriteTime = Get-Date }

$rel = @{ CARGO_PROFILE_RELEASE_INCREMENTAL = "true" }
$ca = @("build", "-p", "weaveforge-shell", "--bin", "weaveforge-shell")
Step "release-warm" ($ca + "--release" + "--timings") $rel
Touch
Step "release-touch" ($ca + "--release" + "--timings") $rel
Touch
Step "release-touch2" ($ca + "--release") $rel
Step "dev-warm" ($ca + "--timings") @{}
Touch
Step "dev-touch" ($ca + "--timings") @{}
Touch
Step "dev-touch2" $ca @{}
"=== END"
