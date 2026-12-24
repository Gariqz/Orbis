<#
.SYNOPSIS
Safe, read-only cold-start, idle RSS/Private/CPU, live app snapshot, and installer size benchmark for Orbis on Windows.

.DESCRIPTION
Compatible with Windows PowerShell 5.1 and PowerShell 7+.
Never touches %USERPROFILE%\.t3\userdata or kills pre-existing processes.

.PARAMETER Json
Emit machine-readable JSON only.

.PARAMETER Runs
Number of isolated cold-start runs (default: 5).

.PARAMETER SettleSeconds
Seconds to wait after readiness before sampling idle memory and CPU (default: 2).
#>
[CmdletBinding()]
param(
  [switch]$Json,
  [int]$Runs = 5,
  [int]$SettleSeconds = 2
)

$ErrorActionPreference = "Stop"

if ($Runs -lt 1) {
  [Console]::Error.WriteLine("Error: -Runs requires a positive integer")
  exit 2
}
if ($SettleSeconds -lt 0) {
  [Console]::Error.WriteLine("Error: -SettleSeconds must be 0 or greater")
  exit 2
}

$scriptDir = $PSScriptRoot
$repoRoot = Split-Path -Parent $scriptDir
$readinessTimeoutMs = 30000
$readinessEndpoint = "/.well-known/t3/environment"
$uvThreadpoolSize = if ([string]::IsNullOrEmpty($env:UV_THREADPOOL_SIZE)) { "4" } else { $env:UV_THREADPOOL_SIZE }

function Format-ProcessArguments {
  param(
    [string[]]$ArgList
  )
  $quoted = New-Object System.Collections.Generic.List[string]
  foreach ($arg in $ArgList) {
    if ([string]::IsNullOrEmpty($arg)) {
      $quoted.Add('""')
      continue
    }
    if ($arg -notmatch '[\s"]') {
      $quoted.Add($arg)
      continue
    }
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append('"')
    $backslashes = 0
    foreach ($ch in $arg.ToCharArray()) {
      if ($ch -eq '\') {
        $backslashes++
      } elseif ($ch -eq '"') {
        [void]$sb.Append('\', ($backslashes * 2 + 1))
        [void]$sb.Append('"')
        $backslashes = 0
      } else {
        if ($backslashes -gt 0) {
          [void]$sb.Append('\', $backslashes)
          $backslashes = 0
        }
        [void]$sb.Append($ch)
      }
    }
    if ($backslashes -gt 0) {
      [void]$sb.Append('\', ($backslashes * 2))
    }
    [void]$sb.Append('"')
    $quoted.Add($sb.ToString())
  }
  return ($quoted -join ' ')
}

function Get-FreeLoopbackPort {
  $listener = $null
  try {
    $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
    $listener.Start()
    return ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
  } finally {
    if ($null -ne $listener) {
      try { $listener.Stop() } catch {}
    }
  }
}

function Stop-OwnedProcessTree {
  param(
    [System.Diagnostics.Process]$Process
  )
  if ($null -eq $Process) {
    return
  }
  try {
    if (-not $Process.HasExited) {
      $targetPid = $Process.Id
      $taskkillCmd = Get-Command "taskkill.exe" -ErrorAction SilentlyContinue
      if ($null -ne $taskkillCmd) {
        & $taskkillCmd.Source /PID $targetPid /T /F 2>$null | Out-Null
      }
      if (-not $Process.HasExited) {
        Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue
      }
      $Process.WaitForExit(3000) | Out-Null
    }
  } catch {
    # Process may have already exited.
  } finally {
    try { $Process.Dispose() } catch {}
  }
}

function Remove-TempDirectory {
  param(
    [string]$Path
  )
  if ([string]::IsNullOrEmpty($Path) -or -not (Test-Path -LiteralPath $Path)) {
    return
  }
  for ($attempt = 0; $attempt -lt 5; $attempt++) {
    try {
      Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction Stop
      return
    } catch {
      if ($attempt -lt 4) {
        Start-Sleep -Milliseconds 100
      }
    }
  }
}

function Get-LogTailText {
  param(
    $StdoutTask,
    $StderrTask
  )
  $lines = New-Object System.Collections.Generic.List[string]
  foreach ($task in @($StdoutTask, $StderrTask)) {
    if ($null -ne $task) {
      try {
        [void]$task.Wait(500)
        if ($task.IsCompleted -and -not [string]::IsNullOrWhiteSpace($task.Result)) {
          foreach ($line in ($task.Result -split "`r?`n")) {
            if (-not [string]::IsNullOrWhiteSpace($line)) {
              $lines.Add($line)
            }
          }
        }
      } catch {}
    }
  }
  if ($lines.Count -eq 0) {
    return "(no output captured)"
  }
  $start = [Math]::Max(0, $lines.Count - 30)
  $tail = New-Object System.Collections.Generic.List[string]
  for ($i = $start; $i -lt $lines.Count; $i++) {
    $tail.Add($lines[$i])
  }
  return ($tail -join [Environment]::NewLine)
}

function Get-Quantile {
  param(
    [double[]]$Sorted,
    [double]$Q
  )
  if ($null -eq $Sorted -or $Sorted.Length -eq 0) {
    return 0.0
  }
  $pos = ($Sorted.Length - 1) * $Q
  $base = [int][Math]::Floor($pos)
  $rest = $pos - $base
  if (($base + 1) -lt $Sorted.Length) {
    return ($Sorted[$base] + $rest * ($Sorted[$base + 1] - $Sorted[$base]))
  }
  return $Sorted[$base]
}

function Get-MetricSummary {
  param(
    [double[]]$Values
  )
  if ($null -eq $Values -or $Values.Length -eq 0) {
    return [ordered]@{
      min    = 0
      p25    = 0
      median = 0
      p75    = 0
      max    = 0
      iqr    = 0
      mean   = 0
    }
  }
  $sorted = New-Object double[] $Values.Length
  [Array]::Copy($Values, $sorted, $Values.Length)
  [Array]::Sort($sorted)

  $sum = 0.0
  foreach ($v in $sorted) {
    $sum += $v
  }
  $p25 = Get-Quantile -Sorted $sorted -Q 0.25
  $p75 = Get-Quantile -Sorted $sorted -Q 0.75
  $med = Get-Quantile -Sorted $sorted -Q 0.5

  return [ordered]@{
    min    = [Math]::Round($sorted[0], 2)
    p25    = [Math]::Round($p25, 2)
    median = [Math]::Round($med, 2)
    p75    = [Math]::Round($p75, 2)
    max    = [Math]::Round($sorted[$sorted.Length - 1], 2)
    iqr    = [Math]::Round(($p75 - $p25), 2)
    mean   = [Math]::Round(($sum / $sorted.Length), 2)
  }
}

# 1. Resolve server entrypoint and Node binary.
$workspaceServerEntry = Join-Path $repoRoot "apps\server\dist\bin.mjs"
$localProgramsServerEntry = if (-not [string]::IsNullOrEmpty($env:LOCALAPPDATA)) {
  Join-Path $env:LOCALAPPDATA "Programs\Orbis\server\dist\bin.mjs"
} else {
  $null
}
$localAppServerEntry = if (-not [string]::IsNullOrEmpty($env:LOCALAPPDATA)) {
  Join-Path $env:LOCALAPPDATA "Orbis\server\dist\bin.mjs"
} else {
  $null
}

$serverEntry = $null
$serverSource = $null
if (Test-Path -LiteralPath $workspaceServerEntry -PathType Leaf) {
  $serverEntry = $workspaceServerEntry
  $serverSource = "workspace"
} elseif ($null -ne $localProgramsServerEntry -and (Test-Path -LiteralPath $localProgramsServerEntry -PathType Leaf)) {
  $serverEntry = $localProgramsServerEntry
  $serverSource = "app-bundle"
} elseif ($null -ne $localAppServerEntry -and (Test-Path -LiteralPath $localAppServerEntry -PathType Leaf)) {
  $serverEntry = $localAppServerEntry
  $serverSource = "app-bundle"
} else {
  $checked = @($workspaceServerEntry)
  if ($null -ne $localProgramsServerEntry) { $checked += $localProgramsServerEntry }
  if ($null -ne $localAppServerEntry) { $checked += $localAppServerEntry }
  [Console]::Error.WriteLine("Error: server entrypoint not found (checked: $($checked -join ', '))")
  exit 1
}

$serverDistDir = Split-Path -Parent $serverEntry
$serverRootDir = Split-Path -Parent $serverDistDir
$bundledNodeRoot = Join-Path $serverRootDir "node.exe"
$bundledNodeDist = Join-Path $serverDistDir "node.exe"

$nodeBin = $null
if (Test-Path -LiteralPath $bundledNodeRoot -PathType Leaf) {
  $nodeBin = $bundledNodeRoot
} elseif (Test-Path -LiteralPath $bundledNodeDist -PathType Leaf) {
  $nodeBin = $bundledNodeDist
} else {
  $nodeCmd = Get-Command "node" -ErrorAction SilentlyContinue
  if ($null -ne $nodeCmd -and -not [string]::IsNullOrEmpty($nodeCmd.Source)) {
    $nodeBin = $nodeCmd.Source
  }
}

if ([string]::IsNullOrEmpty($nodeBin)) {
  [Console]::Error.WriteLine("Error: Node.js binary not found (checked bundled node.exe beside '$serverEntry' and PATH 'node')")
  exit 1
}

$nodeVersionRaw = & $nodeBin -v 2>$null
$nodeVersion = if ($null -ne $nodeVersionRaw) { ([string]$nodeVersionRaw).Trim() } else { "unknown" }

# 2. Collect environment metadata.
$osCim = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction SilentlyContinue
$csCim = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction SilentlyContinue
$cpuCimList = @(Get-CimInstance -ClassName Win32_Processor -ErrorAction SilentlyContinue)

if ($null -ne $osCim) {
  $osCaption = if ($null -ne $osCim.Caption) { $osCim.Caption.Trim() } else { "Windows" }
  $osVer = if ($null -ne $osCim.Version) { $osCim.Version.Trim() } else { "" }
  $osBuild = if ($null -ne $osCim.BuildNumber) { $osCim.BuildNumber.Trim() } else { "" }
  $osLabel = $osCaption
  if (-not [string]::IsNullOrEmpty($osVer)) {
    $osLabel = "$osLabel $osVer"
  }
  if (-not [string]::IsNullOrEmpty($osBuild)) {
    $osLabel = "$osLabel ($osBuild)"
  }
} else {
  $osLabel = [System.Environment]::OSVersion.VersionString
}

$osArch = if (-not [string]::IsNullOrEmpty($env:PROCESSOR_ARCHITECTURE)) {
  $env:PROCESSOR_ARCHITECTURE
} elseif ($null -ne $osCim -and -not [string]::IsNullOrEmpty($osCim.OSArchitecture)) {
  $osCim.OSArchitecture
} else {
  "unknown"
}

$cpuBrand = "unknown"
$cpuCores = 0
if ($cpuCimList.Count -gt 0) {
  if ($null -ne $cpuCimList[0].Name) {
    $cpuBrand = $cpuCimList[0].Name.Trim()
  }
  foreach ($cpuItem in $cpuCimList) {
    if ($null -ne $cpuItem.NumberOfLogicalProcessors) {
      $cpuCores += [int]$cpuItem.NumberOfLogicalProcessors
    }
  }
}
if ($cpuCores -le 0) {
  $cpuCores = [System.Environment]::ProcessorCount
}

[int64]$totalRamBytes = 0
if ($null -ne $csCim -and $null -ne $csCim.TotalPhysicalMemory -and [int64]$csCim.TotalPhysicalMemory -gt 0) {
  $totalRamBytes = [int64]$csCim.TotalPhysicalMemory
} elseif ($null -ne $osCim -and $null -ne $osCim.TotalVisibleMemorySize) {
  $totalRamBytes = [int64]$osCim.TotalVisibleMemorySize * 1024
}
$totalRamGiB = [Math]::Round(($totalRamBytes / 1GB), 2)

# 3. Run isolated cold-start & idle footprint trials.
$runResults = New-Object System.Collections.ArrayList

for ($runIdx = 1; $runIdx -le $Runs; $runIdx++) {
  $activeTmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("orbis-bench-" + [System.Guid]::NewGuid().ToString("N"))
  [void](New-Item -ItemType Directory -Path $activeTmpDir -Force)
  $proc = $null
  $stdoutTask = $null
  $stderrTask = $null

  try {
    $port = Get-FreeLoopbackPort
    $argString = Format-ProcessArguments -ArgList @(
      "--max-old-space-size=768",
      $serverEntry,
      "serve",
      "--mode", "desktop",
      "--port", [string]$port,
      "--host", "127.0.0.1",
      "--base-dir", $activeTmpDir,
      "--no-browser"
    )

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $nodeBin
    $psi.Arguments = $argString
    $psi.WorkingDirectory = $repoRoot
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.EnvironmentVariables["UV_THREADPOOL_SIZE"] = $uvThreadpoolSize
    $psi.EnvironmentVariables["T3CODE_HOME"] = $activeTmpDir
    $psi.EnvironmentVariables["T3CODE_LOG_LEVEL"] = "Error"

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    [void]$proc.Start()
    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()

    $url = "http://127.0.0.1:$port$readinessEndpoint"
    $coldStartMs = $null
    while ($true) {
      if ($proc.HasExited) {
        $tail = Get-LogTailText -StdoutTask $stdoutTask -StderrTask $stderrTask
        [Console]::Error.WriteLine("Error: run $runIdx failed readiness check (SERVER_EXITED); log tail:")
        [Console]::Error.WriteLine($tail)
        exit 1
      }
      if ($sw.ElapsedMilliseconds -ge $readinessTimeoutMs) {
        Stop-OwnedProcessTree -Process $proc
        $proc = $null
        $tail = Get-LogTailText -StdoutTask $stdoutTask -StderrTask $stderrTask
        [Console]::Error.WriteLine("Error: run $runIdx timed out after ${readinessTimeoutMs}ms waiting for $url; log tail:")
        [Console]::Error.WriteLine($tail)
        exit 1
      }

      $statusCode = 0
      $resp = $null
      try {
        $req = [System.Net.HttpWebRequest]([System.Net.WebRequest]::Create($url))
        $req.Method = "GET"
        $req.Timeout = 1000
        $req.ReadWriteTimeout = 1000
        $req.Proxy = $null
        $resp = [System.Net.HttpWebResponse]$req.GetResponse()
        $statusCode = [int]$resp.StatusCode
      } catch [System.Net.WebException] {
        if ($null -ne $_.Exception.Response) {
          $errResp = [System.Net.HttpWebResponse]$_.Exception.Response
          $statusCode = [int]$errResp.StatusCode
          $errResp.Close()
        }
      } catch {
        $statusCode = 0
      } finally {
        if ($null -ne $resp) {
          $resp.Close()
        }
      }

      if ($statusCode -eq 200) {
        $coldStartMs = [int64]$sw.ElapsedMilliseconds
        break
      }
      Start-Sleep -Milliseconds 25
    }

    $proc.Refresh()
    $cpuBeforeMs = $proc.TotalProcessorTime.TotalMilliseconds
    $wallSw = [System.Diagnostics.Stopwatch]::StartNew()
    if ($SettleSeconds -gt 0) {
      Start-Sleep -Seconds $SettleSeconds
    }
    $wallSettleMs = [int64]$wallSw.ElapsedMilliseconds
    $proc.Refresh()

    if ($proc.HasExited) {
      $tail = Get-LogTailText -StdoutTask $stdoutTask -StderrTask $stderrTask
      [Console]::Error.WriteLine("Error: run $runIdx exited during settle window; log tail:")
      [Console]::Error.WriteLine($tail)
      exit 1
    }

    $cpuAfterMs = $proc.TotalProcessorTime.TotalMilliseconds
    $cpuDeltaMs = [int64][Math]::Max(0, [Math]::Round(($cpuAfterMs - $cpuBeforeMs), 0))
    $workingSetBytes = [int64]$proc.WorkingSet64
    $privateBytes = [int64]$proc.PrivateMemorySize64

    $idleRssKiB = [int64][Math]::Round(($workingSetBytes / 1KB), 0)
    $idleRssMiB = [Math]::Round(($workingSetBytes / 1MB), 2)
    $idlePrivateKiB = [int64][Math]::Round(($privateBytes / 1KB), 0)
    $idlePrivateMiB = [Math]::Round(($privateBytes / 1MB), 2)
    $idleCpuPct = if ($wallSettleMs -gt 0) {
      [Math]::Round((($cpuDeltaMs / $wallSettleMs) * 100.0), 2)
    } else {
      0.0
    }

    [void]$runResults.Add([ordered]@{
      run            = $runIdx
      port           = $port
      coldStartMs    = $coldStartMs
      idleRssKiB     = $idleRssKiB
      idleRssMiB     = $idleRssMiB
      idlePrivateKiB = $idlePrivateKiB
      idlePrivateMiB = $idlePrivateMiB
      idleCpuPct     = $idleCpuPct
      cpuDeltaMs     = $cpuDeltaMs
      wallSettleMs   = $wallSettleMs
    })
  } finally {
    Stop-OwnedProcessTree -Process $proc
    Remove-TempDirectory -Path $activeTmpDir
  }
}

$coldStartVals = New-Object double[] $runResults.Count
$idleRssVals = New-Object double[] $runResults.Count
$idlePrivateVals = New-Object double[] $runResults.Count
$idleCpuVals = New-Object double[] $runResults.Count
for ($i = 0; $i -lt $runResults.Count; $i++) {
  $coldStartVals[$i] = [double]$runResults[$i].coldStartMs
  $idleRssVals[$i] = [double]$runResults[$i].idleRssMiB
  $idlePrivateVals[$i] = [double]$runResults[$i].idlePrivateMiB
  $idleCpuVals[$i] = [double]$runResults[$i].idleCpuPct
}

# 4. Read-only live snapshot of running t3-code-tauri & installed disk size.
$installCandidates = @()
if (-not [string]::IsNullOrEmpty($env:LOCALAPPDATA)) {
  $installCandidates += (Join-Path $env:LOCALAPPDATA "Programs\Orbis")
  $installCandidates += (Join-Path $env:LOCALAPPDATA "Orbis")
}
if (-not [string]::IsNullOrEmpty($env:ProgramFiles)) {
  $installCandidates += (Join-Path $env:ProgramFiles "Orbis")
}

$appInstallPath = $null
$appDiskKiB = $null
$appDiskMiB = $null
foreach ($candidate in $installCandidates) {
  if (Test-Path -LiteralPath $candidate -PathType Container) {
    $appInstallPath = $candidate
    $dirMeasure = Get-ChildItem -LiteralPath $candidate -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum
    $totalBytes = if ($null -ne $dirMeasure -and $null -ne $dirMeasure.Sum) { [int64]$dirMeasure.Sum } else { [int64]0 }
    $appDiskKiB = [int64][Math]::Round(($totalBytes / 1KB), 0)
    $appDiskMiB = [Math]::Round(($totalBytes / 1MB), 2)
    break
  }
}

$shellSnap = $null
$backendNodeSnap = $null
$acpCount = 0
$acpTotalRssBytes = [int64]0

$allWinProcs = @(Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue)
$shellProcCim = $null
foreach ($wp in $allWinProcs) {
  $wpName = if ($null -ne $wp.Name) { $wp.Name } else { "" }
  if ($wpName -ieq "t3-code-tauri.exe" -or $wpName -like "t3-code-tauri*") {
    $shellProcCim = $wp
    break
  }
}

if ($null -ne $shellProcCim) {
  $shellPid = [int]$shellProcCim.ProcessId
  $shellDotNet = Get-Process -Id $shellPid -ErrorAction SilentlyContinue
  $shellWs = if ($null -ne $shellDotNet) { [int64]$shellDotNet.WorkingSet64 } elseif ($null -ne $shellProcCim.WorkingSetSize) { [int64]$shellProcCim.WorkingSetSize } else { [int64]0 }
  $shellPriv = if ($null -ne $shellDotNet) { [int64]$shellDotNet.PrivateMemorySize64 } else { [int64]0 }
  $shellCpuSec = if ($null -ne $shellDotNet) { [Math]::Round($shellDotNet.TotalProcessorTime.TotalSeconds, 2) } else { 0.0 }

  $shellSnap = [ordered]@{
    pid        = $shellPid
    rssKiB     = [int64][Math]::Round(($shellWs / 1KB), 0)
    rssMiB     = [Math]::Round(($shellWs / 1MB), 2)
    privateKiB = [int64][Math]::Round(($shellPriv / 1KB), 0)
    privateMiB = [Math]::Round(($shellPriv / 1MB), 2)
    cpuSeconds = $shellCpuSec
  }

  $backendPid = $null
  foreach ($wp in $allWinProcs) {
    $wpName = if ($null -ne $wp.Name) { $wp.Name } else { "" }
    $wpPpid = if ($null -ne $wp.ParentProcessId) { [int]$wp.ParentProcessId } else { -1 }
    if ($wpPpid -eq $shellPid -and ($wpName -ieq "node.exe" -or $wpName -like "node*")) {
      $cmdLine = if ($null -ne $wp.CommandLine) { $wp.CommandLine } else { "" }
      if ($cmdLine -like "*--bootstrap-fd*" -or ($cmdLine -like "*bin.mjs*" -and $cmdLine -notlike "*acp-mcp-bridge*")) {
        $backendPid = [int]$wp.ProcessId
        $backendDotNet = Get-Process -Id $backendPid -ErrorAction SilentlyContinue
        $bWs = if ($null -ne $backendDotNet) { [int64]$backendDotNet.WorkingSet64 } elseif ($null -ne $wp.WorkingSetSize) { [int64]$wp.WorkingSetSize } else { [int64]0 }
        $bPriv = if ($null -ne $backendDotNet) { [int64]$backendDotNet.PrivateMemorySize64 } else { [int64]0 }
        $bCpuSec = if ($null -ne $backendDotNet) { [Math]::Round($backendDotNet.TotalProcessorTime.TotalSeconds, 2) } else { 0.0 }
        $backendNodeSnap = [ordered]@{
          pid        = $backendPid
          ppid       = $wpPpid
          rssKiB     = [int64][Math]::Round(($bWs / 1KB), 0)
          rssMiB     = [Math]::Round(($bWs / 1MB), 2)
          privateKiB = [int64][Math]::Round(($bPriv / 1KB), 0)
          privateMiB = [Math]::Round(($bPriv / 1MB), 2)
          cpuSeconds = $bCpuSec
        }
        break
      }
    }
  }

  foreach ($wp in $allWinProcs) {
    $wpName = if ($null -ne $wp.Name) { $wp.Name } else { "" }
    $wpPpid = if ($null -ne $wp.ParentProcessId) { [int]$wp.ParentProcessId } else { -1 }
    $isChildOfOrbis = ($wpPpid -eq $shellPid) -or ($null -ne $backendPid -and $wpPpid -eq $backendPid)
    if ($isChildOfOrbis -and ($wpName -ieq "node.exe" -or $wpName -like "node*")) {
      $cmdLine = if ($null -ne $wp.CommandLine) { $wp.CommandLine } else { "" }
      if ($cmdLine -like "*acp-mcp-bridge*") {
        $acpCount++
        $acpProcDotNet = Get-Process -Id ([int]$wp.ProcessId) -ErrorAction SilentlyContinue
        if ($null -ne $acpProcDotNet) {
          $acpTotalRssBytes += [int64]$acpProcDotNet.WorkingSet64
        } elseif ($null -ne $wp.WorkingSetSize) {
          $acpTotalRssBytes += [int64]$wp.WorkingSetSize
        }
      }
    }
  }
}

# 5. Exact sizes of local release\Orbis-Rust-*.exe or .msi artifacts if present.
$releaseDir = Join-Path $repoRoot "release"
$installerList = New-Object System.Collections.ArrayList
if (Test-Path -LiteralPath $releaseDir -PathType Container) {
  $artifactFiles = @(Get-ChildItem -LiteralPath $releaseDir -File -ErrorAction SilentlyContinue | Where-Object {
    $_.Name -like "Orbis-Rust-*.exe" -or $_.Name -like "Orbis-Rust-*.msi"
  } | Sort-Object -Property Name)
  foreach ($file in $artifactFiles) {
    $lenBytes = [int64]$file.Length
    [void]$installerList.Add([ordered]@{
      file  = $file.Name
      bytes = $lenBytes
      mib   = [Math]::Round(($lenBytes / 1MB), 2)
    })
  }
}

$payload = [ordered]@{
  timestamp   = [DateTime]::UtcNow.ToString("o")
  environment = [ordered]@{
    os               = $osLabel
    arch             = $osArch
    cpuBrand         = $cpuBrand
    cpuCores         = $cpuCores
    totalRamBytes    = $totalRamBytes
    totalRamGiB      = $totalRamGiB
    nodeBinary       = $nodeBin
    nodeVersion      = $nodeVersion
    serverEntry      = $serverEntry
    serverSource     = $serverSource
    nodeFlags        = [object[]]@("--max-old-space-size=768")
    uvThreadpoolSize = $uvThreadpoolSize
  }
  benchmark   = [ordered]@{
    runsRequested     = $Runs
    runsCompleted     = $runResults.Count
    settleSeconds     = $SettleSeconds
    readinessEndpoint = $readinessEndpoint
    runs              = [object[]]$runResults.ToArray()
    summary           = [ordered]@{
      coldStartMs    = Get-MetricSummary -Values $coldStartVals
      idleRssMiB     = Get-MetricSummary -Values $idleRssVals
      idlePrivateMiB = Get-MetricSummary -Values $idlePrivateVals
      idleCpuPct     = Get-MetricSummary -Values $idleCpuVals
    }
  }
  liveApp     = [ordered]@{
    running     = ($null -ne $shellSnap -or $null -ne $backendNodeSnap)
    appPath     = $appInstallPath
    appDiskKiB  = $appDiskKiB
    appDiskMiB  = $appDiskMiB
    shell       = $shellSnap
    backendNode = $backendNodeSnap
    acpBridges  = [ordered]@{
      count       = $acpCount
      totalRssMiB = [Math]::Round(($acpTotalRssBytes / 1MB), 2)
    }
  }
  artifacts   = [ordered]@{
    installers = [object[]]$installerList.ToArray()
  }
}

# 6. Output JSON or Markdown summary.
if ($Json) {
  $jsonOut = ConvertTo-Json -InputObject $payload -Depth 8
  Write-Output $jsonOut
} else {
  $e = $payload.environment
  $s = $payload.benchmark.summary
  $live = $payload.liveApp
  $inst = $payload.artifacts.installers

  Write-Output "# Orbis Benchmark Report"
  Write-Output ""
  Write-Output "- Timestamp: $($payload.timestamp)"
  Write-Output "- OS: $($e.os) ($($e.arch))"
  Write-Output "- CPU: $($e.cpuBrand) ($($e.cpuCores) cores)"
  Write-Output "- RAM: $($e.totalRamGiB) GiB"
  Write-Output "- Node: $($e.nodeVersion) ($($e.nodeBinary))"
  Write-Output "- Server: $($e.serverEntry) [$($e.serverSource)]"
  Write-Output "- Flags/Env: $($e.nodeFlags -join ' ') UV_THREADPOOL_SIZE=$($e.uvThreadpoolSize)"
  Write-Output ""
  Write-Output "## Cold Start & Idle Footprint ($($payload.benchmark.runsCompleted) isolated runs, $($payload.benchmark.settleSeconds)s settle)"
  Write-Output ""
  Write-Output "| Metric | Min | Median | Max | IQR | Mean |"
  Write-Output "| --- | ---: | ---: | ---: | ---: | ---: |"
  Write-Output "| Cold Start (ms) | $($s.coldStartMs.min) | $($s.coldStartMs.median) | $($s.coldStartMs.max) | $($s.coldStartMs.iqr) | $($s.coldStartMs.mean) |"
  Write-Output "| Idle RSS (MiB) | $($s.idleRssMiB.min) | $($s.idleRssMiB.median) | $($s.idleRssMiB.max) | $($s.idleRssMiB.iqr) | $($s.idleRssMiB.mean) |"
  Write-Output "| Idle Private (MiB) | $($s.idlePrivateMiB.min) | $($s.idlePrivateMiB.median) | $($s.idlePrivateMiB.max) | $($s.idlePrivateMiB.iqr) | $($s.idlePrivateMiB.mean) |"
  Write-Output "| Idle CPU (%) | $($s.idleCpuPct.min) | $($s.idleCpuPct.median) | $($s.idleCpuPct.max) | $($s.idleCpuPct.iqr) | $($s.idleCpuPct.mean) |"
  Write-Output ""
  Write-Output "## Live Orbis Snapshot (read-only)"
  Write-Output ""
  Write-Output "- Running: $($live.running)"
  if ($null -ne $live.appDiskMiB) {
    Write-Output "- App Install Disk Size: $($live.appDiskMiB) MiB ($($live.appDiskKiB) KiB) [$($live.appPath)]"
  }
  if ($null -ne $live.shell) {
    Write-Output "- Tauri Shell (PID $($live.shell.pid)): $($live.shell.rssMiB) MiB RSS, $($live.shell.privateMiB) MiB Private, $($live.shell.cpuSeconds)s CPU"
  }
  if ($null -ne $live.backendNode) {
    Write-Output "- Backend Node (PID $($live.backendNode.pid)): $($live.backendNode.rssMiB) MiB RSS, $($live.backendNode.privateMiB) MiB Private, $($live.backendNode.cpuSeconds)s CPU"
  }
  if ($live.acpBridges.count -gt 0) {
    Write-Output "- ACP MCP Bridges ($($live.acpBridges.count)): $($live.acpBridges.totalRssMiB) MiB total RSS"
  }
  if ($inst.Count -gt 0) {
    Write-Output ""
    Write-Output "## Release Installer Artifacts"
    Write-Output ""
    foreach ($item in $inst) {
      Write-Output "- $($item.file): $($item.mib) MiB ($($item.bytes) bytes)"
    }
  }
}
