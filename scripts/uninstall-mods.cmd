@echo off
setlocal EnableDelayedExpansion

:: Vox Deorum Mod Uninstaller
:: Removes installed mods from Civilization V

:: Get Documents folder
for /f "usebackq tokens=*" %%i in (`powershell -Command "[Environment]::GetFolderPath('MyDocuments')"`) do set "DOCUMENTS=%%i"
set "MODS_DIR=%DOCUMENTS%\My Games\Sid Meier's Civilization 5\MODS"

:: Remove mod folders if they exist
:: Remove the old modinfo even if other files prevent removing the folder.
if exist "%MODS_DIR%\(1) Community Patch\(1) Community Patch (v 149).modinfo" del /Q "%MODS_DIR%\(1) Community Patch\(1) Community Patch (v 149).modinfo"
for %%M in ("(1) Community Patch" "(1b) Vox Deorum" "(5) Vox Deorum" "(2) Vox Populi" "(3a) VP - EUI Compatibility Files" "(5) Modpack Maker for VP") do rmdir /S /Q "%MODS_DIR%\%%~M" 2>nul

:: Try to remove UI mods from common Civ5 locations
set "LOCATIONS[0]=%ProgramFiles(x86)%\Steam\steamapps\common\Sid Meier's Civilization V"
set "LOCATIONS[1]=C:\SteamLibrary\steamapps\common\Sid Meier's Civilization V"
set "LOCATIONS[2]=D:\SteamLibrary\steamapps\common\Sid Meier's Civilization V"
set "LOCATIONS[3]=E:\SteamLibrary\steamapps\common\Sid Meier's Civilization V"
set "LOCATIONS[4]=F:\SteamLibrary\steamapps\common\Sid Meier's Civilization V"

for /L %%i in (0,1,4) do (
    rmdir /S /Q "!LOCATIONS[%%i]!\Assets\DLC\VPUI" 2>nul
    rmdir /S /Q "!LOCATIONS[%%i]!\Assets\DLC\UI_bc1" 2>nul
)

exit /b 0
