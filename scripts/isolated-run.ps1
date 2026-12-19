param([switch]$Inner)

$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Add-Type -Path (Join-Path $PSScriptRoot 'isolated-job.cs')
# The game cannot open paths over 259 characters. Its deepest files sit up to 151 characters below
# the run directory, in RL recordings such as
# Documents\My Games\Sid Meier's Civilization 5\VoxDeorumRL\<game>\baselines\campaign\player-63\turn-1500\campaign-123.bin.
$maxRunDirectory = 108
$userFolder = "Documents\My Games\Sid Meier's Civilization 5"

# Check the save an isolated --load copies into the private saves, so a bad one is refused before the run exists.
function Get-LoadSave([string]$runDir) {
    $requested = $env:VD_ISOLATED_LOAD_SAVE
    if (!$requested) { return $null }
    if ($requested -notmatch '^[A-Za-z]:[\\/]') { throw 'VD_ISOLATED_LOAD_SAVE must be an absolute local path' }
    $save = [IO.FileInfo]::new([IO.Path]::GetFullPath($requested))
    # Vox Agents never loads an empty file or a victory copy, so the run would fail after startup.
    if (!$save.Exists -or $save.Length -eq 0 -or $save.Name -notmatch '\.Civ5Save$' -or $save.Name -match '-Victory\.Civ5Save$') {
        throw "VD_ISOLATED_LOAD_SAVE must name a nonempty .Civ5Save file that is not a victory copy: $requested"
    }
    $target = Join-Path $runDir "$userFolder\ModdedSaves\single\$($save.Name)"
    if ($target.Length -gt 259) {
        throw "The private copy of $($save.Name) would be $($target.Length) characters, over the game's 259. Rename the save or shorten VD_ISOLATED_RUN_DIR."
    }
    return $save.FullName
}

# Confirm an absolute, fresh directory inside this checkout. Reject junctions along the private path.
function New-RunDirectory {
    $requested = $env:VD_ISOLATED_RUN_DIR
    if ($requested -notmatch '^[A-Za-z]:[\\/]') { throw 'VD_ISOLATED_RUN_DIR must be an absolute local path' }
    $path = [IO.Path]::GetFullPath($requested).TrimEnd('\')
    $checks = Join-Path $root 'temp\checks'
    if (!$path.StartsWith("$checks\", [StringComparison]::OrdinalIgnoreCase)) {
        throw "VD_ISOLATED_RUN_DIR must be under $checks"
    }
    if ($path.Length -gt $maxRunDirectory) {
        throw ("VD_ISOLATED_RUN_DIR is $($path.Length) characters; use at most $maxRunDirectory so the game's " +
            "saves and recordings stay within the Windows path limit. Choose a shorter name under $checks.")
    }
    $env:VD_ISOLATED_LOAD_SAVE = Get-LoadSave $path
    $parent = Split-Path -Parent $path
    $cursor = Join-Path $root 'temp'
    foreach ($part in @('checks') + @($parent.Substring($checks.Length).Split('\') | Where-Object { $_ })) {
        [IO.Directory]::CreateDirectory($cursor) | Out-Null
        if (([IO.File]::GetAttributes($cursor) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "Private run path cannot traverse a reparse point: $cursor"
        }
        $cursor = Join-Path $cursor $part
    }
    [IO.Directory]::CreateDirectory($cursor) | Out-Null
    if (([IO.File]::GetAttributes($cursor) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw "Private run path cannot traverse a reparse point: $cursor"
    }
    [IsolatedJob]::CreateRunDirectory($path)
    return $path
}

# Remove only the transient files of this invocation, after its job is empty.
function Clear-Discovery {
    foreach ($name in @('endpoints.json', 'endpoints.tmp', 'bridge-service.url', 'mcp-server.url', 'vox-agents.url', 'stop', 'owner.json')) {
        $file = Join-Path $env:VD_ISOLATED_RUN_DIR $name
        if ([IO.File]::Exists($file)) { [IO.File]::Delete($file) }
    }
}

# The outer process owns the job handle and confirms all descendants have exited.
function Invoke-OwnedLauncher {
    $env:VD_ISOLATED_RUN_DIR = New-RunDirectory
    $env:VD_ISOLATED_JOB = "VD-check-$([Guid]::NewGuid().ToString('N'))"
    $job = [IsolatedJob]::new($env:VD_ISOLATED_JOB)
    $code = 1
    try {
        @{ pid = $PID; startTime = (Get-Process -Id $PID).StartTime.ToUniversalTime().ToString('o') } |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $env:VD_ISOLATED_RUN_DIR 'owner.json') -Encoding ASCII
        $exe = Join-Path $PSHOME 'powershell.exe'
        $innerPid = $job.Start($exe, ('"{0}" -NoProfile -ExecutionPolicy Bypass -File "{1}" -Inner' -f $exe, $PSCommandPath), $root)
        Write-Host "[INFO] Isolated launcher PID $PID, contained child $innerPid"
        while (!$job.Wait(250)) { }
        $code = $job.ExitCode()
    } finally {
        try {
            if ($job.ActiveProcesses() -gt 0) {
                Write-Host '[WARN] Forcing remaining isolated processes to stop.'
                $job.Terminate()
                $deadline = [DateTime]::UtcNow.AddSeconds(10)
                while ($job.ActiveProcesses() -gt 0 -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
            }
            if ($job.ActiveProcesses() -ne 0) { throw 'Could not confirm isolated job teardown' }
            Clear-Discovery
        } finally {
            $job.Dispose()
        }
    }
    return $code
}

# Write a fresh set of connections and private writable paths into the inner environment.
function Initialize-Run {
    $dir = $env:VD_ISOLATED_RUN_DIR
    $id = "vd-$([Guid]::NewGuid().ToString('N'))"
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    try { $port = $listener.LocalEndpoint.Port } finally { $listener.Stop() }
    $env:gamepipe_ID = $id
    $env:gamepipe_TCP_PORT = [string]$port
    $env:VOX_DEORUM_PAUSE_MUTEX_NAME = "TurnByTurn_$id"
    $env:EVENTPIPE_NAME = "events_$id"
    $env:EVENTPIPE_ENABLED = 'true'
    $env:HOST = '127.0.0.1'
    $env:PORT = '0'
    $env:MCP_HOST = '127.0.0.1'
    $env:MCP_PORT = '0'
    $env:MCP_TRANSPORT = 'http'
    $env:WEBUI_PORT = '0'
    $env:CONFIGS_DIR = Join-Path $root 'vox-agents\configs'
    $env:TELEMETRY_DIR = Join-Path $root 'vox-agents\telemetry'
    Remove-Item Env:VD_AUTOPLAY_DIR -ErrorAction SilentlyContinue
    $env:DB_DOCUMENTS_PATH = Join-Path $dir 'Documents'
    $userDir = Join-Path $dir $userFolder
    $env:VOX_RL_CAPTURE_ROOT = Join-Path $userDir 'VoxDeorumRL'
    $env:DB_GAME_DATA_PATH = Join-Path $root 'temp\runs'
    $env:TEMP = Join-Path $dir 'tmp'
    $env:TMP = $env:TEMP
    $saves = Join-Path $userDir 'ModdedSaves\single'
    foreach ($folder in @($env:TEMP, $env:VOX_RL_CAPTURE_ROOT, (Join-Path $saves 'auto'))) {
        [IO.Directory]::CreateDirectory($folder) | Out-Null
    }
    # The save is in place before any service starts, so --load can only select this copy.
    if ($env:VD_ISOLATED_LOAD_SAVE) {
        $copy = Join-Path $saves ([IO.Path]::GetFileName($env:VD_ISOLATED_LOAD_SAVE))
        [IO.File]::Copy($env:VD_ISOLATED_LOAD_SAVE, $copy, $false)
        Write-Host "[INFO] Copied $env:VD_ISOLATED_LOAD_SAVE to $copy for --load"
    }
    $env:BRIDGE_SHUTDOWN_URL_FILE = Join-Path $dir 'bridge-service.url'
    $env:MCP_SHUTDOWN_URL_FILE = Join-Path $dir 'mcp-server.url'
    $env:VOX_SHUTDOWN_URL_FILE = Join-Path $dir 'vox-agents.url'
}

# Stop during startup or play on an unattended stop marker or interactive Q.
function Test-Stop {
    if ([IO.File]::Exists((Join-Path $env:VD_ISOLATED_RUN_DIR 'stop'))) { return $true }
    try {
        if ([Console]::KeyAvailable -and [Console]::ReadKey($true).Key -eq 'Q') { return $true }
    } catch { } # No console input in unattended checks.
    return $false
}

# Test all already started wrappers using their retained process handles.
function Assert-ServicesRunning {
    foreach ($service in $script:services) {
        if ($service.Process.HasExited) { throw "$($service.Name) exited unexpectedly (code $($service.Process.ExitCode))" }
    }
}

# Check the exact loopback listener's owner against this job before using its URL.
function Test-OwnedListener([Uri]$url) {
    $found = $false
    foreach ($line in (netstat.exe -ano -p tcp)) {
        if ($line -match "^\s*TCP\s+127\.0\.0\.1:$($url.Port)\s+\S+\s+LISTENING\s+(\d+)\s*$") {
            if (![IsolatedJob]::Contains($env:VD_ISOLATED_JOB, [int]$Matches[1])) { return $false }
            $found = $true
        }
    }
    return $found
}

# Read the service's complete shutdown URL, rejecting non-loopback addresses and foreign listeners.
function Read-ServiceUrl($service) {
    if (![IO.File]::Exists($service.File)) { return $null }
    $address = [IO.File]::ReadAllText($service.File).Trim()
    if (!$address) { return $null }
    if ($address -notmatch '^http://127\.0\.0\.1:[1-9][0-9]{0,4}/shutdown$') {
        throw "Invalid shutdown URL for $($service.Name): $address"
    }
    $url = [Uri]$address
    if ($url.Port -le 0 -or !(Test-OwnedListener $url)) {
        throw "$($service.Name) shutdown URL has no listener owned by this run: $address"
    }
    $service.Url = $url
    return $url
}

# Start a workspace using the script and arguments resolved by vox-deorum.cmd.
function Start-ServiceChild($name, $command, $file, $seconds) {
    if (Test-Stop) { return $null }
    Assert-ServicesRunning
    $dir = $env:VD_ISOLATED_RUN_DIR
    $child = Start-Process -FilePath $env:ComSpec -ArgumentList "/d /c npm run $command" -WorkingDirectory (Join-Path $root $name) `
        -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $dir "$name.out.log") -RedirectStandardError (Join-Path $dir "$name.err.log")
    $service = @{ Name = $name; Process = $child; File = $file; Url = $null }
    $script:services += $service
    Write-Host "[INFO] Started $name (PID $($child.Id))"
    $deadline = [DateTime]::UtcNow.AddSeconds($seconds)
    while ([DateTime]::UtcNow -lt $deadline) {
        if (Test-Stop) { return $null }
        Assert-ServicesRunning
        $url = Read-ServiceUrl $service
        if ($url) { return $url }
        Start-Sleep -Milliseconds 200
    }
    throw "Timed out waiting for $name shutdown URL at $file"
}

# Request graceful shutdown in reverse order, only for a still-owned listener.
function Stop-ServiceChildren {
    $dir = $env:VD_ISOLATED_RUN_DIR
    [IO.File]::Delete((Join-Path $dir 'endpoints.json'))
    for ($i = $script:services.Count - 1; $i -ge 0; $i--) {
        $service = $script:services[$i]
        if ($service.Process.HasExited) { continue }
        try {
            $url = $service.Url
            if (!$url) { $url = Read-ServiceUrl $service }
            if (!$url) { continue }
            if (!(Test-OwnedListener $url)) { throw 'Shutdown listener is no longer owned by this run' }
            Write-Host "[INFO] Stopping $($service.Name) at $url"
            # No proxy, redirects or unbounded requests.
            & curl.exe -q --noproxy '*' --max-time 5 --silent --show-error --fail -X POST $url.AbsoluteUri | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "Shutdown POST failed ($LASTEXITCODE)" }
            $seconds = if ($service.Name -eq 'vox-agents') { 120 } else { 30 }
            if (!$service.Process.WaitForExit($seconds * 1000)) { throw 'Shutdown timed out' }
        } catch {
            Write-Host "[WARN] $($service.Name): $_; the outer job will stop remaining processes."
        }
    }
}

# Sequentially discover the actual upstream URLs before starting dependent services.
function Invoke-ContainedLauncher {
    if (![IsolatedJob]::Contains($env:VD_ISOLATED_JOB, $PID)) { throw 'Inner launcher is not contained in its job' }
    $script:services = @()
    try {
        Initialize-Run
        $bridge = Start-ServiceChild 'bridge-service' $env:BRIDGE_COMMAND $env:BRIDGE_SHUTDOWN_URL_FILE 60
        if (!$bridge) { return 0 }
        $env:BRIDGE_SERVICE_URL = $bridge.GetLeftPart([UriPartial]::Authority)
        $env:BRIDGE_SERVICE_HOST = $bridge.Host
        $env:BRIDGE_SERVICE_PORT = [string]$bridge.Port
        $mcp = Start-ServiceChild 'mcp-server' $env:MCP_COMMAND $env:MCP_SHUTDOWN_URL_FILE 60
        if (!$mcp) { return 0 }
        $env:MCP_ENDPOINT = "$($mcp.GetLeftPart([UriPartial]::Authority))/mcp"
        $command = $env:VOX_MODE
        if ($env:ADDITIONAL_ARGS) { $command += " -- $env:ADDITIONAL_ARGS" }
        $vox = Start-ServiceChild 'vox-agents' $command $env:VOX_SHUTDOWN_URL_FILE 90
        if (!$vox) { return 0 }
        Assert-ServicesRunning
        $dir = $env:VD_ISOLATED_RUN_DIR
        @{
            bridge = $env:BRIDGE_SERVICE_URL
            mcp = $env:MCP_ENDPOINT
            gamepipe = $env:gamepipe_ID
            gameTcpPort = [int]$env:gamepipe_TCP_PORT
            pauseMutex = $env:VOX_DEORUM_PAUSE_MUTEX_NAME
            eventPipe = $env:EVENTPIPE_NAME
        } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dir 'endpoints.tmp') -Encoding ASCII
        [IO.File]::Move((Join-Path $dir 'endpoints.tmp'), (Join-Path $dir 'endpoints.json'))
        Write-Host "[INFO] Isolated endpoints published in $dir. Press Q or create the stop file to stop."
        while (!(Test-Stop)) {
            Assert-ServicesRunning
            Start-Sleep -Milliseconds 250
        }
        return 0
    } finally {
        Stop-ServiceChildren
    }
}

try {
    if ($Inner) { exit (Invoke-ContainedLauncher) }
    exit (Invoke-OwnedLauncher)
} catch {
    Write-Host "[ERROR] Isolated run failed: $_"
    exit 1
}
