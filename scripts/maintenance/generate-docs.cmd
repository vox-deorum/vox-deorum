@echo off
REM Generate TypeDoc documentation for all TypeScript modules

for %%W in (bridge-service mcp-server vox-agents) do (
    echo Generating documentation for %%W...
    cd /d "%~dp0\..\..\%%W"
    call npm run docs
    if errorlevel 1 (
        echo Failed to generate %%W docs
        exit /b
    )
    echo.
)

echo Documentation generation complete!
cd /d "%~dp0\..\.."
