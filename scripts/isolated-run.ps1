# -Test runs a workspace's real-tier Vitest suite instead of Vox Agents; scripts/tests/real-tier.mjs starts it.
param([switch]$Inner, [switch]$Test)

$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Add-Type -Path (Join-Path $PSScriptRoot 'isolated-job.cs')
# The game cannot open paths over 259 characters. Its deepest files sit up to 151 characters below
# the run directory, in RL recordings such as
# Documents\My Games\Sid Meier's Civilization 5\VoxDeorumRL\<game>\baselines\campaign\player-63\turn-1500\campaign-123.bin.
$maxRunDirectory = 108
$userFolder = "Documents\My Games\Sid Meier's Civilization 5"
# Real-tier suites the test branch accepts, and the longest a Vitest run may take, including a first game data build.
$testSuites = @('bridge-service:http', 'mcp-server:http', 'mcp-server:stdio')
$testMinutes = 40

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
    Lock-Checkout (Join-Path $checks 'launch.lock')
    [IsolatedJob]::CreateRunDirectory($path)
    return $path
}

# Allow one isolated launch per checkout. The open handle is the lock, so the OS releases it if the owner dies.
function Lock-Checkout([string]$file) {
    try {
        $script:checkoutLock = [IO.File]::Open($file, 'OpenOrCreate', 'ReadWrite', 'None')
    } catch [IO.IOException] {
        throw "Another isolated launch is running in this checkout ($file is held). Wait for it to finish or use a separate checkout."
    }
}

# Remove only the transient files of this invocation, after its job is empty.
function Clear-Discovery {
    foreach ($name in @('endpoints.json', 'endpoints.tmp', 'bridge-service.url', 'mcp-server.url', 'vox-agents.url', 'stop', 'owner.json')) {
        $file = Join-Path $env:VD_ISOLATED_RUN_DIR $name
        if ([IO.File]::Exists($file)) { [IO.File]::Delete($file) }
    }
}

# The outer process owns the job handle and confirms all descendants have exited before releasing the checkout.
function Invoke-OwnedLauncher {
    try {
        return Invoke-OwnedJob
    } finally {
        if ($script:checkoutLock) { $script:checkoutLock.Dispose() }
    }
}

# Run the inner launcher in a fresh job and wait until every descendant has exited.
function Invoke-OwnedJob {
    $env:VD_ISOLATED_RUN_DIR = New-RunDirectory
    $env:VD_ISOLATED_JOB = "VD-check-$([Guid]::NewGuid().ToString('N'))"
    $job = [IsolatedJob]::new($env:VD_ISOLATED_JOB)
    $code = 1
    try {
        @{ pid = $PID; startTime = (Get-Process -Id $PID).StartTime.ToUniversalTime().ToString('o') } |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $env:VD_ISOLATED_RUN_DIR 'owner.json') -Encoding ASCII
        $exe = Join-Path $PSHOME 'powershell.exe'
        $mode = if ($Test) { ' -Test' } else { '' }
        $innerPid = $job.Start($exe, ('"{0}" -NoProfile -ExecutionPolicy Bypass -File "{1}" -Inner{2}' -f $exe, $PSCommandPath, $mode), $root)
        Write-Host "[INFO] Isolated launcher PID $PID, contained child $innerPid"
        while (!$job.Wait(250)) { }
        $code = $job.ExitCode()
    } finally {
        try {
            # A test run's descendants should be gone once its launcher returns; allow a moment to finish exiting.
            $deadline = [DateTime]::UtcNow.AddSeconds($(if ($Test) { 5 } else { 0 }))
            while ($job.ActiveProcesses() -gt 0 -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
            if ($job.ActiveProcesses() -gt 0) {
                Write-Host '[WARN] Forcing remaining isolated processes to stop.'
                # Tests that leave processes behind did not finish their teardown, whatever Vitest reported.
                if ($Test -and $code -eq 0) {
                    Write-Host '[ERROR] Real-tier processes were still running after the tests finished.'
                    $code = 1
                }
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

# Test all already started wrappers using their retained process handles. Vox Agents exits 0 after a completed batch.
function Assert-ServicesRunning {
    foreach ($service in $script:services) {
        if (!$service.Process.HasExited) { continue }
        if ($service.Name -eq 'vox-agents' -and $service.Process.ExitCode -eq 0) { continue }
        throw "$($service.Name) exited unexpectedly (code $($service.Process.ExitCode))"
    }
}

# Report whether Vox Agents has finished its batch and exited with code 0.
function Test-VoxAgentsCompleted {
    foreach ($service in $script:services) {
        if ($service.Name -eq 'vox-agents') {
            return $service.Process.HasExited -and $service.Process.ExitCode -eq 0
        }
    }
    return $false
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
# A service may still hold its URL file open for writing, so the poll loop retries sharing and lock violations.
function Read-ServiceUrl($service) {
    try {
        if (![IO.File]::Exists($service.File)) { return $null }
        $address = [IO.File]::ReadAllText($service.File).Trim()
    } catch {
        $base = $_.Exception.GetBaseException()
        if ($base -is [IO.FileNotFoundException]) { return $null }
        if ($base -is [IO.IOException] -and $base.HResult -in @(0x80070020, 0x80070021)) { return $null }
        throw
    }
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
    $null = $child.Handle # Keep the handle so the exit code stays readable.
    $service = @{ Name = $name; Process = $child; File = $file; Url = $null }
    $script:services += $service
    Write-Host "[INFO] Started $name (PID $($child.Id))"
    $deadline = [DateTime]::UtcNow.AddSeconds($seconds)
    while ([DateTime]::UtcNow -lt $deadline) {
        if (Test-Stop) { return $null }
        Assert-ServicesRunning
        if (Test-VoxAgentsCompleted) { return $null }
        $url = Read-ServiceUrl $service
        if ($url) { return $url }
        Start-Sleep -Milliseconds 200
    }
    throw "Timed out waiting for $name shutdown URL at $file"
}

# Request graceful shutdown in reverse order, only for a still-owned listener. Returns whether every service stopped.
function Stop-ServiceChildren {
    $dir = $env:VD_ISOLATED_RUN_DIR
    # Preserve the strategist's discovery lifecycle. Real-tier discovery stays until the job is empty.
    if (!$Test) { [IO.File]::Delete((Join-Path $dir 'endpoints.json')) }
    $stopped = $true
    for ($i = $script:services.Count - 1; $i -ge 0; $i--) {
        $service = $script:services[$i]
        if ($service.Process.HasExited) { continue }
        try {
            $url = $service.Url
            if (!$url) { $url = Read-ServiceUrl $service }
            if (!$url) { throw 'No shutdown URL' }
            if (!(Test-OwnedListener $url)) { throw 'Shutdown listener is no longer owned by this run' }
            Write-Host "[INFO] Stopping $($service.Name) at $url"
            # No proxy, redirects or unbounded requests.
            & curl.exe -q --noproxy '*' --max-time 5 --silent --show-error --fail -X POST $url.AbsoluteUri | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "Shutdown POST failed ($LASTEXITCODE)" }
            $seconds = if ($service.Name -eq 'vox-agents') { 120 } else { 30 }
            if (!$service.Process.WaitForExit($seconds * 1000)) { throw 'Shutdown timed out' }
        } catch {
            $stopped = $false
            Write-Host "[WARN] $($service.Name): $_; the outer job will stop remaining processes."
        }
    }
    return $stopped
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
        if (!$vox -or (Test-VoxAgentsCompleted)) { return 0 }
        Assert-ServicesRunning
        Publish-Endpoints @{
            bridge = $env:BRIDGE_SERVICE_URL
            mcp = $env:MCP_ENDPOINT
            gamepipe = $env:gamepipe_ID
            gameTcpPort = [int]$env:gamepipe_TCP_PORT
            pauseMutex = $env:VOX_DEORUM_PAUSE_MUTEX_NAME
            eventPipe = $env:EVENTPIPE_NAME
        }
        Write-Host "[INFO] Isolated endpoints published in $env:VD_ISOLATED_RUN_DIR. Press Q or create the stop file to stop."
        while (!(Test-Stop)) {
            Assert-ServicesRunning
            if (Test-VoxAgentsCompleted) {
                Write-Host '[INFO] Vox Agents finished its batch; stopping the remaining services.'
                return 0
            }
            Start-Sleep -Milliseconds 250
        }
        return 0
    } finally {
        [void](Stop-ServiceChildren)
    }
}

# Write the discovered endpoints atomically, so a reader never sees a partial file.
function Publish-Endpoints($endpoints) {
    $dir = $env:VD_ISOLATED_RUN_DIR
    $endpoints | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dir 'endpoints.tmp') -Encoding ASCII
    [IO.File]::Move((Join-Path $dir 'endpoints.tmp'), (Join-Path $dir 'endpoints.json'))
}

# Start the suite's private services, then run its Vitest real tier in the workspace and return Vitest's exit code.
# Vitest starts the game itself. Any service exit, cancellation or the deadline fails the run.
function Invoke-ContainedTest {
    if (![IsolatedJob]::Contains($env:VD_ISOLATED_JOB, $PID)) { throw 'Inner launcher is not contained in its job' }
    $suite = $env:VD_REAL_TEST_SUITE
    $transport = $env:VD_REAL_TEST_TRANSPORT
    if ($testSuites -notcontains "${suite}:$transport") { throw "Unknown real-tier suite $suite over $transport" }
    $script:services = @()
    $code = 1
    try {
        Initialize-Run
        $bridge = Start-ServiceChild 'bridge-service' 'start' $env:BRIDGE_SHUTDOWN_URL_FILE 60
        if (!$bridge) { throw 'The real-tier run was cancelled during startup' }
        $env:BRIDGE_SERVICE_URL = $bridge.GetLeftPart([UriPartial]::Authority)
        $env:BRIDGE_SERVICE_HOST = $bridge.Host
        $env:BRIDGE_SERVICE_PORT = [string]$bridge.Port
        $endpoints = [ordered]@{
            bridge = $env:BRIDGE_SERVICE_URL
            gamepipe = $env:gamepipe_ID
            gameTcpPort = [int]$env:gamepipe_TCP_PORT
            pauseMutex = $env:VOX_DEORUM_PAUSE_MUTEX_NAME
            eventPipe = $env:EVENTPIPE_NAME
        }
        # A stdio test file starts its own MCP Server, so only one ever holds the game connection.
        Remove-Item Env:MCP_ENDPOINT -ErrorAction SilentlyContinue
        if ($transport -eq 'http') {
            $mcp = Start-ServiceChild 'mcp-server' 'start' $env:MCP_SHUTDOWN_URL_FILE 60
            if (!$mcp) { throw 'The real-tier run was cancelled during startup' }
            $env:MCP_ENDPOINT = "$($mcp.GetLeftPart([UriPartial]::Authority))/mcp"
            $endpoints.mcp = $env:MCP_ENDPOINT
        }
        Assert-ServicesRunning
        Publish-Endpoints $endpoints
        $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
        $vitest = Start-Process -FilePath $node -ArgumentList ('"{0}" --vitest' -f (Join-Path $PSScriptRoot 'tests\real-tier.mjs')) `
            -WorkingDirectory (Join-Path $root $suite) -NoNewWindow -PassThru
        $null = $vitest.Handle # Keep the handle so the exit code stays readable.
        Write-Host "[INFO] Started Vitest for $suite over $transport (PID $($vitest.Id))"
        $deadline = [DateTime]::UtcNow.AddMinutes($testMinutes)
        while (!$vitest.WaitForExit(250)) {
            if (Test-Stop) { throw 'The real-tier run was cancelled' }
            Assert-ServicesRunning
            if ([DateTime]::UtcNow -gt $deadline) { throw "The real-tier tests did not finish within $testMinutes minutes" }
        }
        $vitest.WaitForExit()
        $code = $vitest.ExitCode
        if ($code -ne 0) { Write-Host "[ERROR] Vitest exited with code $code" }
        Assert-ServicesRunning
    } finally {
        if (!(Stop-ServiceChildren)) {
            Write-Host '[ERROR] A real-tier service did not stop cleanly.'
            $code = 1
        }
    }
    return $code
}

try {
    if ($Inner -and $Test) { exit (Invoke-ContainedTest) }
    if ($Inner) { exit (Invoke-ContainedLauncher) }
    exit (Invoke-OwnedLauncher)
} catch {
    Write-Host "[ERROR] Isolated run failed: $_"
    exit 1
}
