param([string]$ConfigPath, [ValidateSet('Preflight', 'Prepare', 'Discard', 'Launch', 'Activate')][string]$Mode = 'Activate')
$ErrorActionPreference = 'Stop'

# The updater runs the launcher's executable itself, so any line it cannot reproduce must fail before the swap.
function Read-LocalUpdateLauncher($path) {
  $variables = @{}
  foreach ($line in Get-Content -LiteralPath $path) {
    $trimmed = $line.Trim()
    if ($trimmed -eq '' -or $trimmed -eq '@echo off' -or $trimmed -eq 'setlocal' -or $trimmed -eq 'start "" "%~dp0Weavewing.exe" %*') { continue }
    if ($trimmed -match '^set "([A-Za-z_][A-Za-z0-9_]*)=([^"%]*)"$') { $variables[$Matches[1]] = $Matches[2]; continue }
    throw "Unsupported launcher line in ${path}: $trimmed"
  }
  return $variables
}

# Each direction runs in turn, so it gets half the time left. The bound is a double because Windows PowerShell
# resolves [Math]::Min(10, 0.07) to the integer overload and returns 0.
function Get-LocalUpdateLinkBudget([double]$Remaining, [bool]$Authenticate) {
  if ($Authenticate) { return $Remaining / 2 }
  return [Math]::Min(10.0, $Remaining / 2)
}

function Test-LocalUpdateLinksPassed($result) {
  return @($result.wslToWindows, $result.windowsToWsl | Where-Object { $_.status -notin @('passed', 'not-linked') }).Count -eq 0
}

function Wait-LocalUpdateLinks([double]$Seconds, [scriptblock]$Read, [scriptblock]$Now = { [DateTime]::UtcNow }, [scriptblock]$Delay = { param($seconds) Start-Sleep -Milliseconds ($seconds * 1000) }) {
  $deadline = (& $Now).AddSeconds($Seconds)
  $last = @{ status = 'warning'; error = 'Link deadline expired before probing' }
  while ((& $Now) -lt $deadline) {
    try {
      $last = & $Read ($deadline - (& $Now)).TotalSeconds $false
      $last.status = $(if (Test-LocalUpdateLinksPassed $last) { 'passed' } else { 'warning' })
      if ($last.status -eq 'passed') {
        $remaining = ($deadline - (& $Now)).TotalSeconds
        if ($remaining -le 0) { return @{ status = 'warning'; error = 'Link deadline expired before authenticated checks'; descriptors = $last } }
        try {
          $last = & $Read $remaining $true
          $last.status = $(if (Test-LocalUpdateLinksPassed $last) { 'passed' } else { 'warning' })
        } catch { $last = @{ status = 'warning'; error = $_.Exception.Message } }
        return $last
      }
    } catch { $last = @{ status = 'warning'; error = $_.Exception.Message } }
    # A retry waits 2s and then needs about 2s for wsl.exe and Electron to launch, so one that would start with
    # less keeps the last real answer instead of timing out on a sliver of the deadline.
    if (($deadline - (& $Now)).TotalSeconds -lt 4) { return $last }
    & $Delay 2
  }
  return $last
}

# Hash Windows payloads on Windows; bulk reads through DrvFS can fail with ENOMEM in WSL.
function Get-LocalUpdateTreeManifest($directory) {
  $root = (Get-Item -LiteralPath $directory -Force).FullName.TrimEnd('\')
  $entries = @(Get-Item -LiteralPath $root -Force) + @(Get-ChildItem -LiteralPath $root -Recurse -Force)
  if ($entries | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }) { throw 'Staged payload contains links.' }
  $files = [ordered]@{}
  foreach ($file in ($entries | Where-Object { -not $_.PSIsContainer } | Sort-Object FullName)) {
    $relative = $file.FullName.Substring($root.Length).TrimStart('\').Replace('\', '/')
    $files[$relative] = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  }
  return ($files | ConvertTo-Json -Compress)
}

function Get-LocalUpdateInstalledManifest($install) {
  $files = [ordered]@{}
  foreach ($directory in @($install, (Join-Path $install 'resources'))) {
    if ((Get-Item -LiteralPath $directory -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Installed baseline contains links.' }
  }
  foreach ($name in @('.weavewing-local-update.json', 'Weavewing.exe', 'resources/app.asar', 'resources/wsl-runtime.tar.gz', 'Start Weavewing.cmd')) {
    $file = Join-Path $install $name
    if ((Test-Path -LiteralPath $file) -and ((Get-Item -LiteralPath $file -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Installed baseline contains links.' }
    $files[$name] = $(if (Test-Path -LiteralPath $file -PathType Leaf) { (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() } else { $null })
  }
  return ($files | ConvertTo-Json -Compress)
}

function Set-LocalUpdateClaimOwner($root, $process) {
  $claim = Join-Path $root '.activation-claimed'
  if (Test-Path -LiteralPath $claim) {
    @{ platform = 'win32'; pid = $process.Id; startTime = $process.StartTime.ToUniversalTime().Ticks.ToString() } | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $claim 'owner.json')
  }
}

function Assert-LocalUpdateTreeManifest($directory, $manifest) {
  if ((Get-LocalUpdateTreeManifest $directory) -cne (Get-Content -LiteralPath $manifest -Raw).Trim()) { throw 'Staged payload changed; prepare again.' }
}

function Invoke-LocalUpdateSwap($install, $payload, $rollback, [scriptblock]$Start, [scriptblock]$Healthy, [scriptblock]$Close) {
  Move-Item -LiteralPath $install -Destination (Join-Path $rollback 'app')
  try {
    Move-Item -LiteralPath $payload -Destination $install
    & $Start
    if (-not (& $Healthy)) { throw 'New runtime did not become healthy before its deadline.' }
  } catch {
    $failure = $_
    if (Test-Path -LiteralPath $install) {
      & $Close
      Move-Item -LiteralPath $install -Destination $payload
    }
    Move-Item -LiteralPath (Join-Path $rollback 'app') -Destination $install
    throw "Activation failed; previous application restored. $failure"
  }
}

# Every Windows state copy in the rollback directory. Source is empty when the copy does not name its database.
function Get-LocalUpdateWindowsCopies($rollback) {
  foreach ($entry in @(Get-ChildItem -LiteralPath $rollback -Directory -Force)) {
    if ($entry.Name -like 'backup-windows*') { $path = $entry.FullName }
    elseif ($entry.Name -like 'interrupted-state-*') { $path = Join-Path $entry.FullName 'backup-windows' }
    else { continue }
    if (-not (Test-Path -LiteralPath $path)) { continue }
    $source = try { [string](Get-Content -LiteralPath (Join-Path $path 'backup-source.json') -Raw -ErrorAction Stop | ConvertFrom-Json).database } catch { '' }
    $database = Get-Item -LiteralPath (Join-Path $path 'statev2.sqlite') -ErrorAction SilentlyContinue
    [pscustomobject]@{ root = $entry.FullName; path = $path; source = $source; createdAt = $(if ($database) { $database.LastWriteTimeUtc }) }
  }
}

# Empties the rollback slot and returns the copies it keeps: those of another or unknown database, and a database
# copy under a day old that the new state copy does not replace.
function Clear-LocalUpdateRollback($rollback, $replacement) {
  $source = [string]$replacement.source
  $keep = @(Get-LocalUpdateWindowsCopies $rollback | Where-Object {
      -not $_.source -or $_.source -ne $source -or
      ($_.createdAt -and -not $replacement.databaseBackup.ran -and $_.createdAt -gt [DateTime]::UtcNow.AddDays(-1))
    })
  foreach ($entry in @(Get-ChildItem -LiteralPath $rollback -Force)) {
    if ($entry.FullName -notin $keep.root) { Remove-Item -LiteralPath $entry.FullName -Recurse -Force -ErrorAction Stop }
  }
  foreach ($copy in $keep) {
    if ((Split-Path $copy.root -Leaf) -eq 'backup-windows') {
      $moved = Join-Path $rollback ('backup-windows-' + [guid]::NewGuid().ToString())
      Move-Item -LiteralPath $copy.root -Destination $moved
      $copy.root = $moved
      $copy.path = $moved
    }
    $copy
  }
}

function Remove-LocalUpdateWindowsCopies($rollback, $source) {
  if (-not $source) { throw 'The Windows backup does not name its database.' }
  foreach ($copy in @(Get-LocalUpdateWindowsCopies $rollback | Where-Object { $_.source -eq $source })) {
    Remove-Item -LiteralPath $copy.root -Recurse -Force -ErrorAction Stop
  }
}

# Only timeouts are worth retrying; any other failure repeats identically, so callers stop at once.
# WSL keeps a distribution's disk in one growing file, often on another drive than the app.
function Get-LocalUpdateWindowsDisk($distro, $install, [scriptblock]$Distributions = { Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss' | Get-ItemProperty }, [scriptblock]$FreeBytes = { param($drive) [IO.DriveInfo]::new($drive).AvailableFreeSpace }) {
  try {
    $found = @(& $Distributions | Where-Object { $_.DistributionName -eq $distro })
    if ($found.Count -eq 1 -and $found[0].BasePath -match '^(?:\\\\\?\\)?([A-Za-z]:)\\') {
      $drive = $Matches[1].ToUpperInvariant()
      return @{ drive = $drive; freeBytes = [long](& $FreeBytes $drive); holdsLinux = $true }
    }
  } catch { }
  try {
    $drive = (Split-Path $install -Qualifier).ToUpperInvariant()
    return @{ drive = $drive; freeBytes = [long](& $FreeBytes $drive); holdsLinux = $false }
  } catch { return $null }
}

function New-LocalUpdateError([string]$Message, [switch]$Transient, $ExitCode = $null) {
  $exception = [Exception]::new($Message)
  $exception.Data['Transient'] = [bool]$Transient
  $exception.Data['ExitCode'] = $ExitCode
  return $exception
}

function Test-LocalUpdateTransient($exception) { return [bool]$exception.Data['Transient'] }
# wsl.exe reports service failures on stdout in UTF-16; an empty file reads back as no value at all.
function Get-LocalUpdateHelperFailure($stdout, $stderr) {
  return ((@($stderr, $stdout) | ForEach-Object { Get-Content -LiteralPath $_ -Raw -ErrorAction SilentlyContinue }) -join "`n") -replace "`0", ''
}

# A fragmented WSL kernel fails some hvsock channel setups, so wsl.exe launches hang 30s each for minutes
# (over 3 minutes observed) while a few pass. Only a distro that answers no probe in the whole window counts as hung.
function Invoke-LocalUpdateWsl($distro, [string[]]$arguments, $label, [double]$seconds, [scriptblock]$Invoke, [scriptblock]$Delay = { param($seconds, $failure) Start-Sleep -Seconds $seconds }, [double]$ResponsiveSeconds = 300, [scriptblock]$Now = { [DateTime]::UtcNow }) {
  $deadline = (& $Now).AddSeconds($ResponsiveSeconds)
  $attempts = 0
  $wait = 1
  while ($true) {
    $attempts++
    try { & $Invoke 'wsl.exe' @('-d', $distro, '--exec', '/bin/true') 'wsl-responsive' 3 | Out-Null; break }
    catch {
      # wsl.exe exits non-zero for transient service errors too; only a missing distro or binary is certain to repeat.
      $exited = $null -ne $_.Exception.Data['ExitCode']
      if (-not (Test-LocalUpdateTransient $_.Exception) -and (-not $exited -or $_.Exception.Message -match 'WSL_E_DISTRO_NOT_FOUND|execvpe')) { throw (New-LocalUpdateError "WSL distribution '$distro' cannot run commands; refusing runtime operations. $($_.Exception.Message)") }
      $remaining = ($deadline - (& $Now)).TotalSeconds
      if ($remaining -le 0) { throw (New-LocalUpdateError "WSL distribution '$distro' is unresponsive; refusing runtime operations. No probe answered in $attempts attempts over ${ResponsiveSeconds}s. Last: $($_.Exception.Message)") }
      & $Delay ([Math]::Min($wait, $remaining)) $_.Exception.Message
      $wait = [Math]::Min(10, $wait * 2)
    }
  }
  for ($operationAttempt = 1; $operationAttempt -le 3; $operationAttempt++) {
    $budget = $seconds
    if ($label -eq 'health') {
      $remaining = ($deadline - (& $Now)).TotalSeconds
      if ($remaining -le 0) { throw (New-LocalUpdateError "$label exhausted its WSL deadline." -Transient) }
      $budget = [Math]::Min($seconds, $remaining)
    }
    try { return & $Invoke 'wsl.exe' $arguments $label $budget }
    catch {
      if ($label -ne 'health' -or -not (Test-LocalUpdateTransient $_.Exception) -or $operationAttempt -eq 3) { throw }
      $remaining = ($deadline - (& $Now)).TotalSeconds
      if ($remaining -le 0) { throw }
      & $Delay ([Math]::Min(1, $remaining)) $_.Exception.Message
    }
  }
}

# The old server must exit before its app moves. Once it answers "running", it gets 60s; every call, including
# each probe window, shares $Seconds so the closed desktop's downtime stays bounded.
function Wait-LocalUpdateStopped([scriptblock]$Probe, [double]$Seconds = 300, [scriptblock]$Now = { [DateTime]::UtcNow }, [scriptblock]$Delay = { param($seconds) Start-Sleep -Milliseconds ($seconds * 1000) }) {
  $started = & $Now
  $running = $null
  $wait = 0.5
  $last = 'no answer'
  while ($true) {
    $left = $Seconds - ((& $Now) - $started).TotalSeconds
    if ($left -le 0) { throw "Could not confirm the WSL server exited within ${Seconds}s; refusing to move its application. Last: $last" }
    $answer = $null
    try { $answer = & $Probe $left }
    catch {
      if (-not (Test-LocalUpdateTransient $_.Exception)) { throw }
      $last = $_.Exception.Message
    }
    if ($answer) {
      if ($answer.stopped) { return }
      if (-not $running) { $running = & $Now }
      if (((& $Now) - $running).TotalSeconds -ge 60) { throw 'WSL server still running 60s after the desktop closed; refusing to move its application.' }
      $last = 'still running'
      & $Delay 0.5
    } else {
      & $Delay $wait
      $wait = [Math]::Min(5, $wait * 2)
    }
  }
}

function Invoke-LocalRuntimeUpdate($resources, $archive, $digest, $rollback, [scriptblock]$Stop, [scriptblock]$Healthy, [scriptblock]$Recover, $clientSource) {
  $names = @('wsl-runtime.tar.gz', 'wsl-runtime.tar.gz.sha256')
  New-Item -ItemType Directory -Path $rollback -ErrorAction Stop | Out-Null
  foreach ($name in $names) { Copy-Item -LiteralPath (Join-Path $resources $name) -Destination (Join-Path $rollback $name) }
  # Client moves stay inside resources so each is a same-volume rename; the rollback directory may be elsewhere.
  $client = Join-Path $resources 'client'
  $suffix = [guid]::NewGuid().ToString()
  $clientNext = Join-Path $resources "client-$suffix.next"
  $clientPrevious = Join-Path $resources "client-$suffix.previous"
  $clientMoved = $false
  $stopping = $false
  try {
    if ($clientSource) {
      if (-not (Test-Path -LiteralPath (Join-Path $clientSource 'index.html'))) { throw 'Candidate client is missing index.html.' }
      # Keep the old hashed chunks: an open page lazy-loads them until the user reloads.
      Copy-Item -LiteralPath $client -Destination $clientNext -Recurse
      Copy-Item -Path (Join-Path $clientSource '*') -Destination $clientNext -Recurse -Force
    }
    Copy-Item -LiteralPath $archive -Destination (Join-Path $resources 'wsl-runtime.tar.gz.next')
    Set-Content -LiteralPath (Join-Path $resources 'wsl-runtime.tar.gz.sha256.next') -Value $digest -Encoding ascii
    foreach ($name in $names) { Move-Item -LiteralPath (Join-Path $resources ($name + '.next')) -Destination (Join-Path $resources $name) -Force }
    if ($clientSource) {
      Move-Item -LiteralPath $client -Destination $clientPrevious
      $clientMoved = $true
      Move-Item -LiteralPath $clientNext -Destination $client
    }
    $stopping = $true
    & $Stop
    if (-not (& $Healthy)) { throw 'New WSL runtime did not become healthy before its deadline.' }
  } catch {
    $failure = $_
    foreach ($name in $names) { Copy-Item -LiteralPath (Join-Path $rollback $name) -Destination (Join-Path $resources $name) -Force }
    if ($clientMoved) {
      if (Test-Path -LiteralPath $client) { Move-Item -LiteralPath $client -Destination (Join-Path $resources "client-$suffix.failed") }
      Move-Item -LiteralPath $clientPrevious -Destination $client
      $clientMoved = $false
      Remove-Item -LiteralPath (Join-Path $resources "client-$suffix.failed") -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($stopping) { & $Recover }
    throw "Runtime activation failed; previous archive selection restored. $failure"
  } finally {
    foreach ($name in $names) { Remove-Item -LiteralPath (Join-Path $resources ($name + '.next')) -Force -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $clientNext -Recurse -Force -ErrorAction SilentlyContinue
    # The overlay holds every old file, so dropping the previous copy cannot break an open page.
    if ($clientMoved) { Remove-Item -LiteralPath $clientPrevious -Recurse -Force -ErrorAction SilentlyContinue }
  }
}

function Invoke-LocalDesktopUpdate($ConfigPath, $Mode) {
  $root = Split-Path $ConfigPath
  $receipt = Join-Path $root 'receipt.json'
  $log = Join-Path $root 'activation.log'
  $helperReceipts = Join-Path $root 'helpers'
  $modeStarted = [DateTime]::UtcNow
  $details = @{ status = $Mode }
  $desktop = @{ process = $null; launch = $null; closeStarted = $null; closedAt = $null; candidateStarted = $false }
  function Save-UpdateStatus($status) {
    $details.status = $status
    $details.at = [DateTime]::UtcNow.ToString('o')
    $details.durationMilliseconds = ([DateTime]::UtcNow - $modeStarted).TotalMilliseconds
    if ($desktop.closeStarted -and $null -eq $details.desktopDowntimeMilliseconds) {
      $details.desktopDowntimeSoFarMilliseconds = ([DateTime]::UtcNow - $desktop.closeStarted).TotalMilliseconds
    }
    # Retries spawn many helpers; helpers/ keeps every record, the receipt only the latest.
    $all = @(Get-ChildItem -LiteralPath $helperReceipts -Filter '*.json' -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc)
    $details.helperCount = $all.Count
    $details.helpers = @($all | Select-Object -Last 50 | ForEach-Object { try { Get-Content -LiteralPath $_.FullName -Raw | ConvertFrom-Json } catch {} })
    $details | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $receipt
    $line = @{}
    foreach ($key in $details.Keys) { if ($key -notin @('helpers', 'timings')) { $line[$key] = $details[$key] } }
    Add-Content -LiteralPath $log -Value ($line | ConvertTo-Json -Depth 10 -Compress)
  }
  # A status write over the WSL share can fail during the same trouble; it must not skip a relaunch.
  function Save-UpdateRecovering {
    try { Save-UpdateStatus 'recovering' } catch { $details.statusError = $_.Exception.Message }
  }
  function Record-UpdateHelper($processId, $role) {
    @{ pid = $processId; platform = 'win32'; role = $role; at = [DateTime]::UtcNow.ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $helperReceipts ("win32-$processId.json"))
  }
  try {
    $config = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
    $install = $config.install.TrimEnd('\')
    $candidate = $(if ($config.candidate) { $config.candidate } else { Join-Path (Split-Path $install) ('.' + (Split-Path $install -Leaf) + '-candidate') })
    $payload = Join-Path $candidate 'payload'
    $rollback = Join-Path (Split-Path $install) ('.' + (Split-Path $install -Leaf) + '-local-update-rollback')
    $marker = Join-Path $rollback '.weavewing-update-owner'
    $worker = Join-Path $root 'worker.mjs'
    $empty = Join-Path $root 'empty-stdin'
    New-Item -ItemType Directory -Path $helperReceipts -Force | Out-Null
    $details = @{ timings = @(); updatePath = $config.updatePath; shellCommit = $config.shellCommit; clientCommit = $config.clientCommit; previousDigest = $config.previousDigest; environmentId = $config.environmentId; status = $Mode; timeToCloseDesktopMilliseconds = $null; desktopCloseMilliseconds = 0; desktopDowntimeMilliseconds = $(if ($config.updatePath -eq 'wsl-only') { 0 } else { $null }); helperReceipts = $helperReceipts; commit = $config.commit; digest = $config.digest; install = $install; rollback = $rollback }
    Record-UpdateHelper $PID "powershell:$Mode"
    function Quote-UpdateArgument([string]$value) {
      if ($value.Contains('"') -or $value.Contains("`r") -or $value.Contains("`n")) { throw 'Arguments must not contain quotes or newlines.' }
      if ($value -notmatch '\s') { return $value }
      return '"' + $value + '"'
    }
    function Invoke-UpdateProcess($executable, [string[]]$arguments, $label, [double]$seconds = 60) {
      $started = [DateTime]::UtcNow
      $stdout = Join-Path $root ($label + '.stdout')
      $stderr = Join-Path $root ($label + '.stderr')
      # Detached wsl.exe waits forever on inherited stdin after its parent exits.
      $process = Start-Process -FilePath $executable -ArgumentList ($arguments | ForEach-Object { Quote-UpdateArgument $_ }) -RedirectStandardInput $empty -RedirectStandardOutput $stdout -RedirectStandardError $stderr -NoNewWindow -PassThru
      $null = $process.Handle
      Record-UpdateHelper $process.Id $label
      if (-not $process.WaitForExit([Math]::Max(1, $seconds * 1000))) { $process.Kill(); throw (New-LocalUpdateError "$label exceeded ${seconds}s; captured helper stopped. Inspect $stdout and $stderr." -Transient) }
      if ($process.ExitCode -ne 0) {
        $text = Get-LocalUpdateHelperFailure $stdout $stderr
        throw (New-LocalUpdateError "$label failed ($($process.ExitCode)). $text" -Transient:($text -match 'WSAETIMEDOUT') -ExitCode $process.ExitCode)
      }
      $details.timings += @{ operation = $label; milliseconds = ([DateTime]::UtcNow - $started).TotalMilliseconds }
      Add-Content -LiteralPath $log -Value (@{ operation = $label; milliseconds = ([DateTime]::UtcNow - $started).TotalMilliseconds; at = [DateTime]::UtcNow.ToString('o') } | ConvertTo-Json -Compress)
      return (Get-Content -LiteralPath $stdout -Raw | ConvertFrom-Json)
    }
    function Probe-Update($operation, [string[]]$extra = @(), [double]$seconds = 30, [double]$responsiveSeconds = 300) {
      if ($operation -eq 'health') { $responsiveSeconds = [Math]::Min(90.0, $responsiveSeconds) }
      return Invoke-LocalUpdateWsl $config.distro (@('-d', $config.distro, '--exec', $config.node, ($config.output + '/worker.mjs'), '--worker', $operation, ($config.output + '/config.json')) + $extra) $operation $seconds {
        param($executable, $arguments, $label, $remaining)
        Invoke-UpdateProcess $executable $arguments $label $remaining
      } {
        param($seconds, $failure)
        Add-Content -LiteralPath $log -Value (@{ operation = 'wsl-responsive-retry'; target = $operation; delaySeconds = $seconds; error = $failure; at = [DateTime]::UtcNow.ToString('o') } | ConvertTo-Json -Compress)
        Start-Sleep -Seconds $seconds
      } $responsiveSeconds
    }

    # A healthy desktop points the WSL weavewing command at its runtime; one older than that cannot
    # point it back after a rollback, so the update restores the copy it saved before stopping.
    # SSH launches into the WSL home run its weavewing command, so an activation is complete only
    # once that command runs the new runtime; the worker publishes it once more before giving up.
    function Confirm-UpdateCommand {
      try { $details.command = Probe-Update 'verify-command' } catch { $details.command = @{ matches = $false; error = $_.Exception.Message } }
      if (-not $details.command.matches) { $details.warning = "$($details.warning) Activation incomplete: the WSL weavewing command does not run the new runtime, so SSH connections to this computer may download their own server. See command in the receipt.".Trim() }
      return [bool]$details.command.matches
    }

    function Restore-UpdateCommand {
      try { $details.commandRestore = Probe-Update 'restore-command' } catch { $details.commandRestoreError = $_.Exception.Message }
    }

    function Windows-UpdateWorker($operation, [string[]]$extra = @(), [double]$seconds = 30) {
      $previous = $env:ELECTRON_RUN_AS_NODE
      $env:ELECTRON_RUN_AS_NODE = '1'
      try { return Invoke-UpdateProcess (Join-Path $install 'Weavewing.exe') (@($worker, '--worker', $operation, $ConfigPath) + $extra) $operation $seconds }
      finally { $env:ELECTRON_RUN_AS_NODE = $previous }
    }
    function Get-UpdateProcesses {
      Get-Process | Where-Object { $_.Path -and $_.Path.Equals((Join-Path $install 'Weavewing.exe'), [StringComparison]::OrdinalIgnoreCase) }
    }
    function Close-UpdateDesktop {
      $all = @(Get-UpdateProcesses)
      if ($all.Count -eq 0) { return }
      $main = @($all | Where-Object { $_.MainWindowHandle -ne 0 })
      if ($main.Count -ne 1) { throw "Expected one main window at $install, found $($main.Count). Close it manually; no process was force-killed." }
      $closeStarted = [DateTime]::UtcNow
      if (-not $main[0].CloseMainWindow()) { throw 'Desktop refused graceful close.' }
      if (-not $desktop.closeStarted) { $desktop.closeStarted = $closeStarted }
      $details.closeRequested = $true
      $closeSeconds = $(if ($null -ne $config.closeSeconds) { [double]$config.closeSeconds } else { 90 })
      if (-not (Wait-UpdateDesktopExit $closeSeconds)) { throw "Desktop did not close in ${closeSeconds}s; no process was force-killed." }
      if (-not $desktop.closedAt) {
        $desktop.closedAt = [DateTime]::UtcNow
        $details.desktopCloseMilliseconds = ($desktop.closedAt - $closeStarted).TotalMilliseconds
        $details.timeToCloseDesktopMilliseconds = ($desktop.closedAt - $modeStarted).TotalMilliseconds
      }
    }
    function Wait-UpdateDesktopExit([double]$seconds) {
      $deadline = [DateTime]::UtcNow.AddSeconds($seconds)
      while (@(Get-UpdateProcesses).Count -gt 0) {
        if ([DateTime]::UtcNow -ge $deadline) { return $false }
        Update-UpdateMarker
        Start-Sleep -Seconds 1
      }
      return $true
    }
    # Once a full update publishes the marker, every close and stop wait ends in a relaunch, so SSH launches keep
    # waiting for that replacement until it can own the home. A failed refresh is logged rather than aborting a
    # handoff already under way. Timestamps are taken before the write so the 20-second refresh stays conservative.
    function Update-UpdateMarker([switch]$Force) {
      if ($null -eq $desktop.markerAt) { return }
      if (-not $Force -and ([DateTime]::UtcNow - $desktop.markerAt).TotalSeconds -lt 20) { return }
      $at = [DateTime]::UtcNow
      try {
        $null = Probe-Update 'mark-update' @() 5 20
        $desktop.markerAt = $at
      } catch {
        $details.markerError = $_.Exception.Message
        # A log write over the WSL share can fail during the same trouble; it must not skip a relaunch.
        try { Add-Content -LiteralPath $log -Value (@{ operation = 'mark-update'; error = $details.markerError; at = [DateTime]::UtcNow.ToString('o') } | ConvertTo-Json -Compress) } catch {}
      }
    }
    function Read-UpdateTail($path) {
      $text = Get-Content -LiteralPath $path -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
      if (-not $text) { return '' }
      return $text.Substring([Math]::Max(0, $text.Length - 4000))
    }
    function Start-UpdateDesktop {
      Update-UpdateMarker -Force
      # The launcher's `start` drops redirected handles, so run its executable with its variables to keep the exit code and output.
      $variables = Read-LocalUpdateLauncher (Join-Path $install 'Start Weavewing.cmd')
      # Windows-local and reused per install: the app writes here for its lifetime, and the next launch truncates it.
      $output = Join-Path ([IO.Path]::GetTempPath()) ('weavewing-desktop-' + (Split-Path $install -Leaf))
      # The inherited stdin would be this run's file on the WSL share. A lingering reader must not block a relaunch.
      if (-not (Test-Path -LiteralPath ($output + '.stdin'))) { New-Item -ItemType File -Path ($output + '.stdin') | Out-Null }
      $previous = @{}
      foreach ($name in $variables.Keys) { $previous[$name] = [Environment]::GetEnvironmentVariable($name); [Environment]::SetEnvironmentVariable($name, $variables[$name]) }
      try {
        $process = Start-Process -FilePath (Join-Path $install 'Weavewing.exe') -WorkingDirectory $install -RedirectStandardInput ($output + '.stdin') -RedirectStandardOutput ($output + '.stdout') -RedirectStandardError ($output + '.stderr') -PassThru
      } finally {
        foreach ($name in $previous.Keys) { [Environment]::SetEnvironmentVariable($name, $previous[$name]) }
      }
      $null = $process.Handle
      $desktop.process = $process
      $desktop.launch = @{ pid = $process.Id; stdout = ($output + '.stdout'); stderr = ($output + '.stderr'); at = [DateTime]::UtcNow.ToString('o') }
      $details.desktopLaunches = @($details.desktopLaunches | Where-Object { $_ }) + @($desktop.launch)
      Record-UpdateHelper $process.Id 'desktop'
    }
    function Test-UpdateDesktopExited {
      if (-not $desktop.process -or -not $desktop.process.HasExited) { return $false }
      $desktop.launch.exitCode = $desktop.process.ExitCode
      $desktop.launch.exitedAt = [DateTime]::UtcNow.ToString('o')
      # The next launch truncates these files.
      $desktop.launch.stdoutTail = Read-UpdateTail $desktop.launch.stdout
      $desktop.launch.stderrTail = Read-UpdateTail $desktop.launch.stderr
      $desktop.process = $null
      # Exit 0 beside a live main window is a single-instance hand-off; health decides.
      if ($desktop.launch.exitCode -eq 0 -and @(Get-UpdateProcesses | Where-Object { $_.MainWindowHandle -ne 0 }).Count -gt 0) { $desktop.launch.handedOff = $true; return $false }
      return $true
    }
    function Wait-UpdateHealthy($digest) {
      $deadline = [DateTime]::UtcNow.AddSeconds($config.healthSeconds)
      do {
        $remaining = ($deadline - [DateTime]::UtcNow).TotalSeconds
        if ($remaining -le 0) { break }
        if (Test-UpdateDesktopExited) { return $false }
        try {
          $health = Probe-Update 'health' @($digest) ([Math]::Min(5.0, $remaining)) $remaining
          $details.lastHealth = $health
          if ($health.healthy) {
            $details.health = $health
            if ($desktop.closeStarted) { $details.desktopDowntimeMilliseconds = ([DateTime]::UtcNow - $desktop.closeStarted).TotalMilliseconds }
            return $true
          }
        } catch { $details.lastHealth = @{ healthy = $false; error = $_.Exception.Message } }
        $remaining = ($deadline - [DateTime]::UtcNow).TotalSeconds
        if ($remaining -gt 0) { Start-Sleep -Milliseconds ([Math]::Min(500, $remaining * 1000)) }
      } while ([DateTime]::UtcNow -lt $deadline)
      return $false
    }
    # The WSL runtime can be healthy while the Windows server never starts, so the Windows copy needs its own proof.
    function Wait-UpdateWindowsStarted([double]$seconds) {
      $deadline = [DateTime]::UtcNow.AddSeconds($seconds)
      do {
        try {
          $seen = Windows-UpdateWorker 'verify-windows' @() 15
          $details.windowsHealth = $seen
          if ($seen.healthy -and $seen.source -and $seen.source -eq $details.windowsBackup.source -and @(Get-UpdateProcesses | Where-Object { $_.Id -eq $seen.pid }).Count -eq 1) { return $true }
        } catch { $details.windowsHealth = @{ healthy = $false; error = $_.Exception.Message } }
        Start-Sleep -Seconds 1
      } while ([DateTime]::UtcNow -lt $deadline)
      return $false
    }
    function Add-UpdateKeptBackup($path, $why) {
      if ($path) { $details.keptBackups = @($details.keptBackups | Where-Object { $_ }) + @(@{ path = [string]$path; reason = [string]$why }) }
    }
    # Empty only when the previous app is healthy and the new version provably never opened a database.
    function Get-UpdateKeepReason {
      if ($desktop.candidateStarted) { return 'the new version may have opened the database' }
      $unhealthy = 'the previous app was not confirmed healthy after the failure'
      if ($closed) { return $(if ($details.installed -eq 'previous' -and $details.rollbackHealthy) { '' } else { $unhealthy }) }
      $current = try { Probe-Update 'health' @($oldDigest) } catch { $null }
      if (-not $current.healthy) { return $unhealthy }
      # The same process held the home's ownership lock throughout, so no other version could open its database.
      if ($config.updatePath -eq 'wsl-only' -and -not ($old.start -and $current.pid -eq $old.pid -and $current.start -eq $old.start)) { return 'the runtime was restarted, so the new version may have opened the database' }
      return ''
    }
    function Wait-UpdateStopped($processId) {
      Wait-LocalUpdateStopped { param($left) Update-UpdateMarker; Probe-Update 'stopped' @([string]$processId) ([Math]::Min(5.0, $left)) $left }
    }
    function Assert-UpdateRollback {
      if (Test-Path -LiteralPath $rollback) {
        if (-not (Test-Path -LiteralPath $marker) -or (Get-Content -LiteralPath $marker -Raw).Trim() -ne $install) { throw "Unowned rollback directory: $rollback" }
        if (@(@(Get-Item -LiteralPath $rollback) + @(Get-ChildItem -LiteralPath $rollback -Recurse -Force) | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count) { throw 'Rollback contains links; inspect it manually.' }
        if (Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($rollback + '\', [StringComparison]::OrdinalIgnoreCase) }) { throw 'Rollback has a running executable.' }
      }
    }
    function Assert-UpdatePayload {
      if (-not (Test-Path -LiteralPath (Join-Path $candidate '.weavewing-stage-owner')) -or (Get-Content -LiteralPath (Join-Path $candidate '.weavewing-stage-owner') -Raw).Trim() -ne $install) { throw 'Candidate is unowned.' }
      if ($Mode -eq 'Prepare') {
        if ((Get-FileHash -LiteralPath (Join-Path $payload 'Weavewing.exe') -Algorithm SHA256).Hash.ToLowerInvariant() -ne $config.exeHash) { throw 'Staged executable changed.' }
        if ((Get-FileHash -LiteralPath (Join-Path $payload 'resources/wsl-runtime.tar.gz') -Algorithm SHA256).Hash.ToLowerInvariant() -ne $config.digest) { throw 'Staged runtime digest changed.' }
      }
      if (-not (Test-Path -LiteralPath (Join-Path $payload 'Start Weavewing.cmd'))) { throw 'Staged launcher missing.' }
      if ($config.candidate -and $Mode -ne 'Prepare') { Assert-LocalUpdateTreeManifest $payload (Join-Path $root 'staged-digests.json') }
    }
    # The detached Activate run receives this file as its own stdin, so it cannot be rewritten then.
    if (-not (Test-Path -LiteralPath $empty)) { Set-Content -LiteralPath $empty -Value '' -NoNewline }
    . (Join-Path $root 'stage-windows-desktop.ps1')
    if ($Mode -eq 'Preflight') {
      if ($config.updatePath -ne 'wsl-only') { Stage-WindowsDesktop $install $install -CheckOnly -CandidateDirectory $candidate }
      $installedManifest = Get-LocalUpdateInstalledManifest $install
      $baseline = $installedManifest | ConvertFrom-Json
      $installedManifest | Set-Content -LiteralPath (Join-Path $root 'installed-digests.json') -Encoding UTF8
      if ($config.updatePath -eq 'wsl-only' -and $config.shellHash -and $baseline.'resources/app.asar' -ne $config.shellHash) { throw 'Installed shell no longer matches its receipt; use --full.' }
      if ($config.updatePath -eq 'wsl-only' -and $config.exeHash -and $baseline.'Weavewing.exe' -ne $config.exeHash) { throw 'Installed shell no longer matches its receipt; use --full.' }
      if (-not (Test-Path -LiteralPath (Join-Path $install 'Start Weavewing.cmd'))) { throw 'Install must have Start Weavewing.cmd.' }
      Read-LocalUpdateLauncher (Join-Path $install 'Start Weavewing.cmd') | Out-Null
      Assert-UpdateRollback
      if ($config.updatePath -ne 'wsl-only' -and (Test-Path -LiteralPath $config.backupRootWindows)) { throw "Interrupted state backup: inspect $($config.backupRootWindows) before updating." }
      Save-UpdateStatus 'preflight-passed'
      return
    }
    if ($Mode -eq 'Prepare') {
      if ($config.updatePath -eq 'wsl-only') { Save-UpdateStatus 'staged-and-verified'; return }
      Stage-WindowsDesktop $config.source $install -CandidateDirectory $candidate | Out-Null
      foreach ($name in @('Start Weavewing.cmd', 'Start Scratchboard.cmd', 'Create Weavewing shortcut.ps1', 'Weavewing.ico')) {
        $file = Join-Path $install $name
        if (Test-Path -LiteralPath $file) { Copy-Item -LiteralPath $file -Destination (Join-Path $payload $name) -Force }
      }
      Assert-UpdatePayload
      # LMDB cannot open its databases through a WSL UNC path.
      $native = Join-Path ([IO.Path]::GetTempPath()) ('weavewing-native-' + [guid]::NewGuid().ToString())
      New-Item -ItemType Directory -Path $native | Out-Null
      $env:ELECTRON_RUN_AS_NODE = '1'
      $env:NODE_PATH = ''
      Remove-Item Env:NODE_OPTIONS, Env:ELECTRON_NO_ASAR -ErrorAction SilentlyContinue
      try { $details.native = Invoke-UpdateProcess (Join-Path $payload 'Weavewing.exe') @('--no-global-search-paths', $worker, '--worker', 'native', $ConfigPath, $payload, $native) 'native' } finally {
        Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $native -Recurse -Force -ErrorAction SilentlyContinue
      }
      Get-LocalUpdateTreeManifest $payload | Set-Content -LiteralPath (Join-Path $root 'staged-digests.json') -Encoding UTF8
      Save-UpdateStatus 'staged-and-verified'
      return
    }
    if ($Mode -eq 'Discard') {
      if ($config.candidate -notmatch '-prepared-[0-9a-f]{16}$' -or (Split-Path $candidate) -ne (Split-Path $install)) { throw 'Not a prepared candidate slot.' }
      if (Test-Path -LiteralPath $candidate) {
        if ((Get-Content -LiteralPath (Join-Path $candidate '.weavewing-stage-owner') -Raw).Trim() -ne $install) { throw 'Candidate is unowned.' }
        if (@(@(Get-Item -LiteralPath $candidate) + @(Get-ChildItem -LiteralPath $candidate -Recurse -Force) | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count) { throw 'Candidate contains links.' }
        if (Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($candidate + '\', [StringComparison]::OrdinalIgnoreCase) }) { throw 'Candidate is running.' }
        Remove-Item -LiteralPath $candidate -Recurse -Force
      }
      return
    }
    if ($Mode -eq 'Launch') {
      Save-UpdateStatus 'detached'
      $process = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', (Quote-UpdateArgument $PSCommandPath), '-ConfigPath', (Quote-UpdateArgument $ConfigPath), '-Mode', 'Activate') -RedirectStandardInput $empty -RedirectStandardOutput (Join-Path $root 'detached.stdout') -RedirectStandardError (Join-Path $root 'detached.stderr') -WindowStyle Hidden -PassThru
      Record-UpdateHelper $process.Id 'detached-activation'
      Set-LocalUpdateClaimOwner $root $process
      @{ pid = $process.Id; receipt = $receipt } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'detached.json')
      return
    }
    $mutex = [Threading.Mutex]::new($false, 'Local\WeavewingLocalDesktopUpdate')
    if (-not $mutex.WaitOne(0)) { $mutex.Dispose(); throw 'Another local update is active.' }
    Set-LocalUpdateClaimOwner $root (Microsoft.PowerShell.Management\Get-Process -Id $PID)
    $closed = $false
    $swapStarted = $false
    $stateCreated = $false
    $oldDigest = ''
    $old = $null
    try {
      if (Test-Path -LiteralPath (Join-Path $root 'prepared.json')) {
        $details.prepared = Probe-Update 'validate-prepared' @() 120
      } else { throw 'Prepared manifest missing; prepare again.' }
      $installedManifest = Get-LocalUpdateInstalledManifest $install
      if ($installedManifest -cne (Get-Content -LiteralPath (Join-Path $root 'installed-digests.json') -Raw).Trim()) { throw 'Installed content changed; prepare again.' }
      $baseline = $installedManifest | ConvertFrom-Json
      $stateFile = Join-Path $root 'activation-state.json'
      $activationState = @{ windowsBackupRoot = $config.backupRootWindows; wslBackupRoot = $config.wslBackupRoot + '-' + [guid]::NewGuid().ToString(); windowsDisk = (Get-LocalUpdateWindowsDisk $config.distro $install) }
      $activationState | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $stateFile
      if (Test-Path -LiteralPath (Join-Path $root 'notify-thread')) { $config | Add-Member -NotePropertyName notifyThread -NotePropertyValue (Get-Content -LiteralPath (Join-Path $root 'notify-thread') -Raw).Trim() -Force }
      if ($config.updatePath -eq 'wsl-only') {
        $resources = Join-Path $install 'resources'
        $oldDigest = $baseline.'resources/wsl-runtime.tar.gz'
        $details.previousDigest = $oldDigest
        $old = Probe-Update 'health' @($oldDigest)
        if (-not $old.healthy) { throw 'Installed runtime is unhealthy; refusing restart.' }
        $details.runtimeInstall = Probe-Update 'install-runtime'
        $details.commandSnapshot = Probe-Update 'snapshot-command'
        Save-UpdateStatus 'backing-up'
        $details.wslBackup = Probe-Update 'backup' @() 300
        if ($details.wslBackup.databaseBackup.warning) { $details.warning = "Warning: $($details.wslBackup.databaseBackup.warning)" }
        if (@(Get-UpdateProcesses | Where-Object { $_.MainWindowHandle -ne 0 }).Count -ne 1) { throw 'Runtime-only updates require a running desktop supervisor; start the desktop first.' }
        $runtimeRollback = Join-Path $root 'runtime-rollback'
        Save-UpdateStatus 'activating-runtime'
        Invoke-LocalRuntimeUpdate $resources $config.archive $config.digest $runtimeRollback {
          if (@(Get-UpdateProcesses | Where-Object { $_.MainWindowHandle -ne 0 }).Count -ne 1) { throw 'Desktop exited before runtime restart.' }
          $details.runtimeStop = Probe-Update 'stop-runtime' @($oldDigest)
        } { Wait-UpdateHealthy $config.digest } {
          Save-UpdateRecovering
          # The supervisor may already have restarted either selection.
          try { Probe-Update 'stop-runtime' @($config.digest) | Out-Null } catch { Add-Content -LiteralPath $log -Value $_ }
          Restore-UpdateCommand
          $details.rollbackHealthy = Wait-UpdateHealthy $oldDigest
          if (-not $details.rollbackHealthy) {
            try { Close-UpdateDesktop } catch {
              $details.closeError = $_.Exception.Message
              # A close that timed out may still finish; start only if nothing remains.
              if ($details.closeRequested) { Wait-UpdateDesktopExit 90 | Out-Null }
            }
            if (@(Get-UpdateProcesses).Count -eq 0) { Start-UpdateDesktop }
            $details.rollbackHealthy = Wait-UpdateHealthy $oldDigest
            if (-not $details.rollbackHealthy) { throw 'Previous runtime remains unhealthy after relaunching desktop.' }
          }
        } $config.clientSource
        if ($config.clientSource) { $details.reloadPending = $true; $details.reloadHint = 'UI updated - press Ctrl+Shift+R in Weavewing to load it.' }
        @{ shellCommit = $config.shellCommit; clientCommit = $config.clientCommit; clientAssetsDirectory = $config.clientAssetsDirectory; commit = $config.commit; digest = $config.digest; previousDigest = $oldDigest; databaseBackup = $details.wslBackup.databaseBackup; exeHash = $config.exeHash; shellHash = $config.shellHash } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $install '.weavewing-local-update.json')
        Save-UpdateStatus $(if (Confirm-UpdateCommand) { 'verified' } else { 'incomplete' })
        return
      }
      Assert-UpdateRollback
      if (Test-Path -LiteralPath $config.backupRootWindows) { throw "Interrupted state backup: inspect $($config.backupRootWindows) before updating." }
      New-Item -ItemType Directory -Path $config.backupRootWindows | Out-Null
      $stateCreated = $true
      Set-Content -LiteralPath (Join-Path $config.backupRootWindows '.weavewing-update-owner') -Value $install
      try {
        $config | Add-Member -NotePropertyName linkBaseline -NotePropertyValue @{
          wsl = (Probe-Update 'capture-links')
          windows = (Windows-UpdateWorker 'capture-links-windows')
        } -Force
        $activationState.linkBaseline = $config.linkBaseline
        $activationState | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $stateFile
      } catch { $details.links = @{ status = 'warning'; error = "Could not capture existing peer links: $($_.Exception.Message)" } }
      $oldDigest = $baseline.'resources/wsl-runtime.tar.gz'
      $old = Probe-Update 'health' @($oldDigest)
      if (-not $old.healthy) { throw 'Installed runtime became unhealthy before activation.' }
      $details.runtimeInstall = Probe-Update 'install-runtime'
      $details.commandSnapshot = Probe-Update 'snapshot-command'
      Save-UpdateStatus 'backing-up'
      $details.wslBackup = Probe-Update 'backup' @() 300
      if ($details.wslBackup.databaseBackup.warning) { $details.warning = "Warning: $($details.wslBackup.databaseBackup.warning)" }
      $env:ELECTRON_RUN_AS_NODE = '1'
      try { $details.windowsBackup = Invoke-UpdateProcess (Join-Path $install 'Weavewing.exe') @($worker, '--worker', 'backup-windows', $ConfigPath) 'backup-windows' 300 } finally { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
      Assert-UpdatePayload
      # The marker lives 60 seconds; the close, stop wait and relaunch refresh it until the replacement starts.
      $markerAt = [DateTime]::UtcNow
      $null = Probe-Update 'mark-update'
      $desktop.markerAt = $markerAt
      $closed = $true
      Save-UpdateStatus 'closing-desktop'
      Close-UpdateDesktop
      Save-UpdateStatus 'waiting-previous-runtime'
      Wait-UpdateStopped $old.pid
      if (Test-Path -LiteralPath $rollback) {
        foreach ($copy in @(Clear-LocalUpdateRollback $rollback $details.windowsBackup)) {
          Add-UpdateKeptBackup $copy.path $(if (-not $copy.source) { 'it does not say which database it came from; check and remove it by hand' } elseif ($copy.source -ne $details.windowsBackup.source) { "it belongs to another database: $($copy.source)" } else { 'an earlier update left it less than a day ago and this update made no new copy' })
        }
      }
      New-Item -ItemType Directory -Path $rollback -Force | Out-Null
      Set-Content -LiteralPath $marker -Value $install
      Move-Item -LiteralPath (Join-Path $config.backupRootWindows 'backup-windows') -Destination (Join-Path $rollback 'backup-windows')
      $details.windowsBackup.path = Join-Path $rollback 'backup-windows'
      Remove-Item -LiteralPath $config.backupRootWindows -Recurse -Force
      Save-UpdateStatus 'activating'
      $swapStarted = $true
      Invoke-LocalUpdateSwap $install $payload $rollback { $desktop.candidateStarted = $true; Start-UpdateDesktop; Save-UpdateStatus 'waiting-new-runtime' } {
        if (Wait-UpdateHealthy $config.digest) { return $true }
        if ($null -ne $desktop.launch.exitCode -and -not $desktop.launch.handedOff) { throw "New desktop exited with code $($desktop.launch.exitCode) before its runtime became healthy; see desktopLaunches in the receipt." }
        return $false
      } {
        Save-UpdateRecovering
        $current = try { Probe-Update 'health' @($config.digest) } catch { @{ } }
        Close-UpdateDesktop
        if ($current.pid) {
          Wait-UpdateStopped $current.pid
        }
      }
      # Link availability can lag app startup; it must not roll back a healthy app.
      if ($config.linkBaseline) {
        $details.links = Wait-LocalUpdateLinks ([Math]::Min(20.0, $config.healthSeconds)) {
          param($remaining, $authenticate)
          $budget = Get-LocalUpdateLinkBudget $remaining $authenticate
          $arguments = @($budget.ToString([Globalization.CultureInfo]::InvariantCulture), $(if ($authenticate) { 'authenticate' } else { 'descriptor-only' }))
          $wsl = try { Probe-Update 'check-links' $arguments $budget } catch { @{ status = 'warning'; error = $_.Exception.Message } }
          $windows = try { Windows-UpdateWorker 'check-links-windows' $arguments $budget } catch { @{ status = 'warning'; error = $_.Exception.Message } }
          @{ wslToWindows = $wsl; windowsToWsl = $windows }
        }
      }
      if ($details.links.status -ne 'passed') { $details.warning = "$($details.warning) Warning: linked-environment check did not pass. Inspect links in the receipt. The healthy app was kept running.".Trim() }
      @{ shellCommit = $config.shellCommit; clientCommit = $config.clientCommit; clientAssetsDirectory = $config.clientAssetsDirectory; commit = $config.commit; digest = $config.digest; previousDigest = $oldDigest; databaseBackup = $details.wslBackup.databaseBackup; exeHash = $config.exeHash; shellHash = $config.shellHash } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $install '.weavewing-local-update.json')
      Save-UpdateStatus $(if (Confirm-UpdateCommand) { 'verified' } else { 'incomplete' })
    } catch {
      $details.error = $_.Exception.Message
      if ($closed) {
        Save-UpdateRecovering
        try {
          # A swap rollback can stop after any of its moves. Once nothing runs from the install, put the previous
          # app back, or failing that the candidate, so something is installed to relaunch.
          if ($swapStarted -and (Test-Path -LiteralPath (Join-Path $rollback 'app'))) {
            if ($details.closeRequested) { Wait-UpdateDesktopExit 90 | Out-Null }
            if (@(Get-UpdateProcesses).Count -eq 0) {
              try {
                if (Test-Path -LiteralPath $install) { Move-Item -LiteralPath $install -Destination $payload }
                Move-Item -LiteralPath (Join-Path $rollback 'app') -Destination $install
              } catch { $details.restoreError = $_.Exception.Message }
            }
          }
          if ($swapStarted -and -not (Test-Path -LiteralPath $install) -and (Test-Path -LiteralPath $payload)) {
            try { Move-Item -LiteralPath $payload -Destination $install } catch { $details.restoreError = "$($details.restoreError) Candidate put-back failed: $($_.Exception.Message)".Trim() }
          }
        } catch { $details.restoreError = $_.Exception.Message }
        $details.installed = 'none'
        try {
          if (Test-Path -LiteralPath $install) {
            $installedDigest = (Get-FileHash -LiteralPath (Join-Path $install 'resources/wsl-runtime.tar.gz') -Algorithm SHA256).Hash.ToLowerInvariant()
            $details.installed = $(if ($installedDigest -eq $config.digest) { 'candidate' } else { 'previous' })
          }
          if ($details.installed -eq 'none') { throw "Nothing is installed at $install; the previous app is in $(Join-Path $rollback 'app') and the candidate in $payload." }
          # A close that timed out may still finish; deciding on the first look would leave no desktop.
          if ($details.closeRequested) { Wait-UpdateDesktopExit 90 | Out-Null }
          if ($details.installed -eq 'previous') { Restore-UpdateCommand }
          if (@(Get-UpdateProcesses).Count -eq 0) { Start-UpdateDesktop }
          $details.rollbackHealthy = Wait-UpdateHealthy $(if ($details.installed -eq 'candidate') { $config.digest } else { $oldDigest })
        } catch { $details.recoveryError = $_.Exception.Message }
      }
      Save-UpdateStatus 'failed'
      throw
    } finally {
      $keepReason = ''
      if ($details.status -eq 'incomplete') { $keepReason = 'the update did not finish completely' }
      elseif ($details.status -ne 'verified' -and ($details.wslBackup -or $details.windowsBackup)) { $keepReason = Get-UpdateKeepReason }
      if ($stateCreated -and (Test-Path -LiteralPath $config.backupRootWindows)) {
        try {
          if ($closed -and $keepReason) {
            Assert-UpdateRollback
            New-Item -ItemType Directory -Path $rollback -Force | Out-Null
            Set-Content -LiteralPath $marker -Value $install
            $retained = Join-Path $rollback ('interrupted-state-' + [guid]::NewGuid().ToString())
            Move-Item -LiteralPath $config.backupRootWindows -Destination $retained
            $details.retainedState = $retained
            if ($details.windowsBackup.path -and -not (Test-Path -LiteralPath $details.windowsBackup.path)) { $details.windowsBackup.path = Join-Path $retained 'backup-windows' }
            Save-UpdateStatus $details.status
          } else { Remove-Item -LiteralPath $config.backupRootWindows -Recurse -Force }
        } catch { $details.backupRecoveryError = $_.Exception.Message; Save-UpdateStatus $details.status }
      }
      # Cleanup happens after the final receipt. A cleanup failure cannot undo a healthy install.
      if ($keepReason) {
        Add-UpdateKeptBackup $details.wslBackup.path $keepReason
        Add-UpdateKeptBackup $details.windowsBackup.path $keepReason
      } else {
        $verified = $details.status -eq 'verified'
        if ($details.wslBackup) {
          try {
            $details.backupCleanup = $(if ($verified) { Probe-Update 'retire-backups' } else { Probe-Update 'retire-backups' @('this-update') })
            if ($details.wslBackup.databaseBackup -and ($verified -or $details.wslBackup.databaseBackup.ran)) {
              $details.wslBackup.databaseBackup.summary = $(if ($verified) { 'The update was verified and the Linux backup was removed.' } else { 'The new version never opened the database, so the Linux backup was removed.' })
            }
          } catch { Add-UpdateKeptBackup $details.wslBackup.path "its cleanup failed: $($_.Exception.Message)" }
        }
        if ($details.windowsBackup) {
          try {
            if ($verified) {
              # A database copy exists only for a migration, which can outlast the usual start.
              $seconds = $(if ($details.windowsBackup.databaseBackup.ran) { [double]$config.healthSeconds } else { [Math]::Min(20.0, $config.healthSeconds) })
              if (Wait-UpdateWindowsStarted $seconds) {
                Assert-UpdateRollback
                Remove-LocalUpdateWindowsCopies $rollback $details.windowsBackup.source
                $details.keptBackups = @($details.keptBackups | Where-Object { $_ -and (-not $_.path.StartsWith($rollback) -or (Test-Path -LiteralPath $_.path)) })
              } else { Add-UpdateKeptBackup $details.windowsBackup.path 'the Windows server was not confirmed running on its own database' }
            } elseif (Test-Path -LiteralPath $details.windowsBackup.path) {
              Remove-Item -LiteralPath $details.windowsBackup.path -Recurse -Force -ErrorAction Stop
            }
            $details.windowsBackup | Add-Member -NotePropertyName retired -NotePropertyValue (-not (Test-Path -LiteralPath $details.windowsBackup.path)) -Force
          } catch { Add-UpdateKeptBackup $details.windowsBackup.path "its cleanup failed: $($_.Exception.Message)" }
        }
      }
      if ($details.wslBackup -or $details.windowsBackup) {
        try { Save-UpdateStatus $details.status } catch { Add-Content -LiteralPath $log -Value $_ -ErrorAction SilentlyContinue }
      }
      if ($config.notifyThread) {
        # Quote-UpdateArgument refuses double quotes and newlines.
        function Format-UpdateNotice($text) {
          $flat = ([string]$text -replace '\s+', ' ') -replace '"', "'"
          return $flat.Substring(0, [Math]::Min(300, $flat.Length))
        }
        $reason = ''
        if ($details.error) { $reason += ' Error: ' + (Format-UpdateNotice $details.error) }
        if ($details.installed) { $reason += " Installed app: $($details.installed)." }
        if ($null -ne $details.rollbackHealthy) { $reason += " Relaunched app healthy: $($details.rollbackHealthy)." }
        foreach ($kept in @($details.keptBackups | Where-Object { $_ })) { $reason += " Backup kept: $(Format-UpdateNotice $kept.path) because $(Format-UpdateNotice $kept.reason)." }
        if ($details.recoveryError) { $reason += ' Recovery error: ' + (Format-UpdateNotice $details.recoveryError) }
        try {
          Probe-Update 'notify' @($(if ($details.status -in @('verified', 'incomplete') -or $details.installed -eq 'candidate') { $config.digest } else { $oldDigest }), "Automated local update result: $($details.status). Commit $($config.commit).$reason Receipt: $($config.output)/receipt.json. $($details.warning) $($details.reloadHint)") | Out-Null
          $details.notification = @{ sent = $true }
        } catch {
          $details.notification = @{ sent = $false; error = $_.Exception.Message }
          Add-Content -LiteralPath $log -Value "Notification failed: $_" -ErrorAction SilentlyContinue
        }
        try { Save-UpdateStatus $details.status } catch { $details.statusError = $_.Exception.Message }
      }
      $mutex.ReleaseMutex()
      $mutex.Dispose()
    }
  } catch {
    $details.error = $_.Exception.Message
    Save-UpdateStatus 'failed'
    throw
  } finally {
    if ($Mode -eq 'Activate') { Remove-Item -LiteralPath (Join-Path $root '.activation-claimed') -Recurse -Force -ErrorAction SilentlyContinue }
  }
}

if ($MyInvocation.InvocationName -ne '.') { Invoke-LocalDesktopUpdate $ConfigPath $Mode }
