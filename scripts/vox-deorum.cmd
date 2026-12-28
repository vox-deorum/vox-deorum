@echo off
setlocal DisableDelayedExpansion
if exist "%~dp0..\node\node.exe" set "PATH=%~dp0..\node;%PATH%"
where node.exe >nul 2>&1
if errorlevel 1 (
    echo Node.js not found. Install Node.js or repair Vox Deorum.
    echo No launch logs yet. Report: https://github.com/CIVITAS-John/vox-deorum/issues/new?template=bug_report.md^&title=Node.js+not+found
    if not defined CI if "%~1"=="" pause
    exit /b 1
)
node.exe "%~dp0..\vox-agents\bootstrap.mjs" %*
exit /b %errorlevel%
