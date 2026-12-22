@echo off
setlocal DisableDelayedExpansion
if exist "%~dp0..\node\node.exe" set "PATH=%~dp0..\node;%PATH%"
where node.exe >nul 2>&1
if errorlevel 1 (
    echo Node.js not found. Install Node.js or repair Vox Deorum.
    if not defined CI if not defined VD_ISOLATED_RUN_DIR if "%`1"=="" pause
    exit /b 1
)
if defined VD_ISOLATED_RUN_DIR goto isolated
node.exe "%~dp0..\vox-agents\bootstrap.mjs" %*
exit /b %errorlevel%

:isolated
setlocal enabledelayedexpansion

:: Read the launcher-only option without forwarding it to Vox Agents.
set "CHILD_CMD_SWITCH=/c"
set "KEEP_OPEN="
set "BUILD_FLAGS="
set "VOX_MODE="
set "ADDITIONAL_ARGS="
set "HEADLESS="
set "WAIT_GAME="
set "LOAD_GAME="
for %%a in (%*) do (
    if /i "%%~a"=="--keep-open" (
        set "KEEP_OPEN=1"
        set "CHILD_CMD_SWITCH=/k"
    ) else if /i "%%~a"=="--rebuild" (
        set "BUILD_FLAGS=!BUILD_FLAGS! --rebuild"
    ) else if /i "%%~a"=="--no-build" (
        set "BUILD_FLAGS=!BUILD_FLAGS! --no-build"
    ) else if not defined VOX_MODE (
        set "VOX_MODE=%%~a"
    ) else (
        if /i "%%~a"=="--headless" set "HEADLESS=1"
        if /i "%%~a"=="--wait" set "WAIT_GAME=1"
        if /i "%%~a"=="-w" set "WAIT_GAME=1"
        if /i "%%~a"=="--load" set "LOAD_GAME=1"
        if /i "%%~a"=="-l" set "LOAD_GAME=1"
        set "ADDITIONAL_ARGS=!ADDITIONAL_ARGS! %%a"
    )
)
if not defined VOX_MODE set "VOX_MODE=webui"
set "CHILD_COMMAND_SUFFIX= & call ..\scripts\record-service-exit.cmd"

if defined VD_ISOLATED_RUN_DIR (
    if /i not "%VOX_MODE%"=="strategist" (
        echo [ERROR] VD_ISOLATED_RUN_DIR requires the strategist mode.
        goto :isolated_invalid
    )
    if not defined HEADLESS (
        echo [ERROR] VD_ISOLATED_RUN_DIR requires --headless.
        goto :isolated_invalid
    )
    if defined KEEP_OPEN (
        echo [ERROR] VD_ISOLATED_RUN_DIR cannot be used with --keep-open.
        goto :isolated_invalid
    )
    if defined WAIT_GAME (
        echo [ERROR] VD_ISOLATED_RUN_DIR cannot be used with --wait.
        goto :isolated_invalid
    )
    rem A fresh run has no saves, so --load needs the one save the launcher copies in before startup.
    if defined LOAD_GAME if not defined VD_ISOLATED_LOAD_SAVE (
        echo [ERROR] An isolated --load needs VD_ISOLATED_LOAD_SAVE, the .Civ5Save file to copy into the run's private saves.
        goto :isolated_invalid
    )
    if defined VD_ISOLATED_LOAD_SAVE if not defined LOAD_GAME (
        echo [ERROR] VD_ISOLATED_LOAD_SAVE is only used with --load.
        goto :isolated_invalid
    )
)

:: Headless games each get a game data snapshot under temp\runs; MCP reads the connected game's own.
if defined HEADLESS for %%i in ("%~dp0..\temp\runs") do set "DB_GAME_DATA_PATH=%%~fi"

:: Prepare once before starting any of the three externally supervised commands.
if "%VOX_MODE:~0,2%"=="--" set "VOX_MODE=%VOX_MODE:~2%"
node "%~dp0..\vox-agents\bootstrap.mjs" --prepare-only "%VOX_MODE%" %BUILD_FLAGS%
if errorlevel 1 exit /b 1
if "%VOX_MODE%"=="webui" set "VOX_MODE=start"
set "VOX_MODE=%VOX_MODE%:dist"
set "BRIDGE_COMMAND=start:dist"
set "MCP_COMMAND=start:dist"

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0isolated-run.ps1"
exit /b %errorlevel%

:isolated_invalid
exit /b 1
