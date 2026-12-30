@echo off
setlocal EnableDelayedExpansion

:: Source setup uses the same live deployment as local development.
set "SCRIPT_DIR=%~dp0"
set "PROJECT_ROOT=%~dp0.."
set "TEMP_DIR=%TEMP%\VoxDeorumInstall"
set "PATH=%PROJECT_ROOT%\node;%PATH%"
set "CONFIG="
if /i "%~1"=="--debug" (
    set "CONFIG=--debug"
) else if not "%~1"=="" goto :usage
if not "%~2"=="" goto :usage

echo Deploying Vox Deorum to an existing VP64 installation...
python -B "%SCRIPT_DIR%packaging\prepare-vp64.py" --deploy %CONFIG%
if errorlevel 1 exit /b 1
if not exist "%TEMP_DIR%" mkdir "%TEMP_DIR%"

:: Install Node.js dependencies
echo.
echo Installing Node.js dependencies...
echo   Project root: !PROJECT_ROOT!

:: Check if Node.js is installed
where node >nul 2>&1
if !errorlevel! neq 0 goto :node_missing
:: Node.js found, check version
for /f "tokens=*" %%v in ('node --version 2^>nul') do set "NODE_VERSION=%%v"
echo   [OK] Node.js found ^(!NODE_VERSION!^)
goto :node_ready

:node_missing
call :install_node
if errorlevel 1 exit /b 1

:node_ready

:: Final check before installing dependencies
where node >nul 2>&1
if !errorlevel! equ 0 (
    :: Install dependencies using workspaces from root package.json
    if exist "!PROJECT_ROOT!\package.json" (
        echo   Installing all dependencies via npm workspaces...
        pushd "!PROJECT_ROOT!"
        call npm install
        if !errorlevel! equ 0 (
            echo   [OK] All dependencies installed via workspaces

            :: Pre-build mcp-server to ensure it's ready to use
            echo   Building MCP server...
            pushd "!PROJECT_ROOT!\mcp-server"
            call npm run build
            if !errorlevel! equ 0 (
                echo   [OK] MCP server built successfully
            ) else (
                echo   [ERROR] Failed to build MCP server
                popd
                popd
                exit /b 1
            )
            popd
        ) else (
            echo   [ERROR] Failed to install dependencies
            popd
            exit /b 1
        )
        popd

        if exist "!PROJECT_ROOT!\vox-agents\ui\package.json" (
            echo   Installing portal dependencies...
            pushd "!PROJECT_ROOT!\vox-agents\ui"
            call npm install
            if errorlevel 1 exit /b 1
            popd
        )

        :: Setup .env file if it doesn't exist
        if exist "!PROJECT_ROOT!\vox-agents\.env.default" (
            if not exist "!PROJECT_ROOT!\vox-agents\.env" (
                echo.
                echo   Setting up environment configuration...
                echo.
                copy /Y "!PROJECT_ROOT!\vox-agents\.env.default" "!PROJECT_ROOT!\vox-agents\.env" >nul 2>&1
            ) else (
                echo   [OK] .env file already exists
            )
        )
    )
)

echo Run scripts\vox-deorum.cmd to start Vox Deorum.
exit /b 0

:usage
echo Usage: install.cmd [--debug]
exit /b 1

:: Installs Node.js when it is missing and reports whether it became available.
:install_node
echo   Node.js not found. Installing Node.js 22.23.3...

:: Check for admin rights
net session >nul 2>&1
if !errorlevel! equ 0 (
    set "HAS_ADMIN=1"
    echo   Administrator rights detected. Attempting MSI installation...
) else (
    set "HAS_ADMIN=0"
    echo   No administrator rights. Using portable installation...
    call :install_portable_node
    goto :check_node_installed
)

:: Download and install Node.js MSI installer (only if admin)
if "!HAS_ADMIN!"=="1" (
    echo   Downloading Node.js 22.23.3 installer...
    set "NODE_INSTALLER=%TEMP_DIR%\node-v22.23.3-x64.msi"
    curl -L -o "!NODE_INSTALLER!" "https://nodejs.org/dist/v22.23.3/node-v22.23.3-x64.msi" >nul 2>&1
    if not exist "!NODE_INSTALLER!" (
        echo   curl failed, trying PowerShell...
        powershell -Command "try { Invoke-WebRequest -Uri 'https://nodejs.org/dist/v22.23.3/node-v22.23.3-x64.msi' -OutFile '!NODE_INSTALLER!' } catch { exit 1 }"
    )

    if exist "!NODE_INSTALLER!" (
        echo   Installing Node.js 22.23.3...
        msiexec /i "!NODE_INSTALLER!" /qn /norestart
        if !errorlevel! equ 0 (
            echo   [OK] Node.js 22.23.3 installed successfully
            :: Add Node.js to PATH for current session
            set "PATH=%ProgramFiles%\nodejs;!PATH!"
            :: Also try the default install location
            if exist "%ProgramFiles%\nodejs\node.exe" (
                set "NODE_DIR=%ProgramFiles%\nodejs"
            ) else if exist "%ProgramFiles(x86)%\nodejs\node.exe" (
                set "NODE_DIR=%ProgramFiles(x86)%\nodejs"
            ) else if exist "%LocalAppData%\Programs\nodejs\node.exe" (
                set "NODE_DIR=%LocalAppData%\Programs\nodejs"
            )
            if defined NODE_DIR (
                set "PATH=!NODE_DIR!;!PATH!"
                echo   Added Node.js to PATH: !NODE_DIR!
            )

            :: Refresh environment variables
            if exist "%SCRIPT_DIR%\install\refreshenv.cmd" (
                call "%SCRIPT_DIR%\install\refreshenv.cmd" >nul 2>&1
            ) else if exist "%ProgramData%\chocolatey\bin\refreshenv.cmd" (
                call "%ProgramData%\chocolatey\bin\refreshenv.cmd" >nul 2>&1
            ) else (
                :: Try to refresh PATH from registry if refreshenv.cmd not available
                for /f "tokens=2*" %%A in ('reg query "HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment" /v Path 2^>nul') do set "SYSTEM_PATH=%%B"
                for /f "tokens=2*" %%A in ('reg query "HKCU\Environment" /v Path 2^>nul') do set "USER_PATH=%%B"
                if defined SYSTEM_PATH if defined USER_PATH (
                    set "PATH=!SYSTEM_PATH!;!USER_PATH!"
                )
            )
        ) else (
            echo   [WARN] Failed to install Node.js via MSI installer
            echo   Attempting portable Node.js installation...
            call :install_portable_node
        )
    ) else (
        echo   [WARN] Failed to download Node.js installer
        echo   Attempting portable Node.js installation...
        call :install_portable_node
    )
)

:check_node_installed
:: Re-check if Node.js is now available
where node >nul 2>&1
if !errorlevel! neq 0 (
    echo   [ERROR] Node.js still not found.
    exit /b 1
) else (
    echo   [OK] Node.js is now available
)
exit /b

:: Installs a portable Node.js copy into the project node/ folder.
:install_portable_node
echo   Installing portable Node.js to local node/ folder...
set "PORTABLE_NODE_DIR=!PROJECT_ROOT!\node"
set "NODE_ZIP=%TEMP_DIR%\node-v22.23.3-win-x64.zip"

:: Download portable Node.js
echo   Downloading portable Node.js 22.23.3...
curl -L -o "!NODE_ZIP!" "https://nodejs.org/dist/v22.23.3/node-v22.23.3-win-x64.zip" >nul 2>&1
if not exist "!NODE_ZIP!" (
    echo   curl failed, trying PowerShell...
    powershell -Command "try { Invoke-WebRequest -Uri 'https://nodejs.org/dist/v22.23.3/node-v22.23.3-win-x64.zip' -OutFile '!NODE_ZIP!' } catch { exit 1 }"
)

if exist "!NODE_ZIP!" (
    echo   Extracting portable Node.js...
    :: Create node directory if it doesn't exist
    if not exist "!PORTABLE_NODE_DIR!" mkdir "!PORTABLE_NODE_DIR!"

    :: Extract the zip file
    powershell -Command "Expand-Archive -Path '!NODE_ZIP!' -DestinationPath '!TEMP_DIR!\node-extract' -Force"

    :: Move files from extracted folder to node/ directory
    if exist "!TEMP_DIR!\node-extract\node-v22.23.3-win-x64" (
        xcopy /E /I /Y "!TEMP_DIR!\node-extract\node-v22.23.3-win-x64\*" "!PORTABLE_NODE_DIR!" >nul 2>&1
        echo   [OK] Portable Node.js extracted to: !PORTABLE_NODE_DIR!

        :: Add to PATH for current session
        set "PATH=!PORTABLE_NODE_DIR!;!PATH!"
        echo   Added portable Node.js to PATH

        :: Clean up extraction folder
        if exist "!TEMP_DIR!\node-extract" rmdir /S /Q "!TEMP_DIR!\node-extract" >nul 2>&1
    ) else (
        echo   [ERROR] Failed to extract portable Node.js
    )
) else (
    echo   [ERROR] Failed to download portable Node.js
    echo   Please install Node.js manually from https://nodejs.org/
)
exit /b
