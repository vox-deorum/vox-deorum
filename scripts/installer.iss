; Vox Deorum Installer Script for Inno Setup
; This script bundles all necessary files including portable Node.js

#define MyAppVersion "0.15.0"

; build-installer.cmd supplies the version from the pinned Release DLL's version.txt.
#ifndef VoxPopuliVersion
  #error "Run packaging\build-installer.cmd to verify and supply the Vox Populi version."
#endif

#define MyAppName "Vox Deorum"
#define MyAppPublisher "John Chen"
#define MyAppURL "https://github.com/CIVITAS-John/vox-deorum"

[Setup]
; Application metadata
AppId={{E8C5A2B3-4D7F-4A89-9C2E-1B3F5D8A7E9C}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}/issues
AppUpdatesURL={#MyAppURL}/releases
DefaultDirName={autopf}\{#MyAppName}
DisableProgramGroupPage=yes
; Output settings
OutputDir=dist
OutputBaseFilename=VoxDeorum-{#MyAppVersion}
SetupIconFile=install\vox-deorum.ico
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; No admin rights required - install to user folder
PrivilegesRequired=lowest
; Minimum Windows version (Windows 10)
MinVersion=10.0
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayIcon={app}\scripts\install\vox-deorum.ico

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Messages]
BeveledLabel={#MyAppName} {#MyAppVersion} - LLM-Enhanced AI for Civilization V (VP {#VoxPopuliVersion})

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "launchvoxdeorum"; Description: "Launch Vox Deorum after installation"; GroupDescription: "General Options:"

[Files]
; Root-level package.json for centralized dependencies
Source: "..\package.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\package-lock.json"; DestDir: "{app}"; Flags: ignoreversion skipifsourcedoesntexist
Source: "..\version.json"; DestDir: "{app}"; Flags: ignoreversion

; Core application files (without node_modules)
Source: "..\bridge-service\*"; DestDir: "{app}\bridge-service"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: ".git,\src\*,node_modules\*,\data\*,\tests\*,\logs\*,docs\*,\telemetry\*"
Source: "..\mcp-server\*"; DestDir: "{app}\mcp-server"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: ".git,\src\*,node_modules\*,\data\*,\tests\*,\archive\*,\logs\*,docs\*,\telemetry\*"
Source: "..\mcp-server\docs\strategies\*"; DestDir: "{app}\mcp-server\docs\strategies"; Flags: ignoreversion recursesubdirs createallsubdirs
; The compiled reader and its default sample (dist-newspaper), and converter (vendor) stay at runtime.
; Reader source, its separate TypeScript config, and developer fixtures are excluded.
Source: "..\vox-agents\*"; DestDir: "{app}\vox-agents"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: ".git,\src\*,\ui\*,node_modules\*,\data\*,\tests\*,logs\*,docs\*,\telemetry\*,.env,\newspaper\*,tsconfig.newspaper.json"
; Runtime editorial configuration is packaged separately from reader sources and fixtures.
Source: "..\vox-agents\newspaper\constants.json"; DestDir: "{app}\vox-agents\newspaper"; Flags: ignoreversion
Source: "..\vox-agents\newspaper\civic-terms.json"; DestDir: "{app}\vox-agents\newspaper"; Flags: ignoreversion
Source: "..\vox-agents\newspaper\defaults.json"; DestDir: "{app}\vox-agents\newspaper"; Flags: ignoreversion
Source: "..\vox-agents\newspaper\pages.json"; DestDir: "{app}\vox-agents\newspaper"; Flags: ignoreversion
Source: "..\vox-agents\newspaper\root-templates.json"; DestDir: "{app}\vox-agents\newspaper"; Flags: ignoreversion
Source: "..\vox-agents\newspaper\mastheads\*.json"; DestDir: "{app}\vox-agents\newspaper\mastheads"; Flags: ignoreversion
Source: "..\vox-agents\newspaper\styles\*.json"; DestDir: "{app}\vox-agents\newspaper\styles"; Flags: ignoreversion
Source: "..\vox-agents\newspaper\designs\*.json"; DestDir: "{app}\vox-agents\newspaper\designs"; Flags: ignoreversion
Source: "..\vox-agents\newspaper\templates\*.json"; DestDir: "{app}\vox-agents\newspaper\templates"; Flags: ignoreversion
Source: "..\vox-agents\newspaper\triggers\*.json"; DestDir: "{app}\vox-agents\newspaper\triggers"; Flags: ignoreversion

; Civ5 mod files
Source: "..\civ5-mod\*"; DestDir: "{app}\civ5-mod"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\civ5-dll\(1) Community Patch\*"; DestDir: "{app}\civ5-dll\(1) Community Patch"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "CvGameCore_Expansion2.*,(1) Community Patch (v 149).modinfo"
Source: "..\civ5-dll\(2) Vox Populi\*"; DestDir: "{app}\civ5-dll\(2) Vox Populi"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\civ5-dll\(3a) VP - EUI Compatibility Files\*"; DestDir: "{app}\civ5-dll\(3a) VP - EUI Compatibility Files"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\civ5-dll\(5) Modpack Maker for VP\*"; DestDir: "{app}\civ5-dll\(5) Modpack Maker for VP"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "*.civ5proj,*.civ5sln,*.civ5suo"
Source: "..\civ5-dll\VPUI\*"; DestDir: "{app}\civ5-dll\VPUI"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\civ5-dll\UI_bc1\*"; DestDir: "{app}\civ5-dll\UI_bc1"; Flags: ignoreversion recursesubdirs createallsubdirs

; Pinned Release DLL and bundled Lua runtime, with symbols if present
Source: "release\CvGameCore_Expansion2.dll"; DestDir: "{app}\scripts\release"; Flags: ignoreversion
Source: "release\CvGameCore_Expansion2.pdb"; DestDir: "{app}\scripts\release"; Flags: ignoreversion skipifsourcedoesntexist
Source: "release\lua51_win32.dll"; DestDir: "{app}\scripts\release"; Flags: ignoreversion
Source: "release\lua51_win32.pdb"; DestDir: "{app}\scripts\release"; Flags: ignoreversion skipifsourcedoesntexist

; Keep the bundled DLL's version and tag without including cached builds.
Source: ".dll-cache\version.txt"; DestDir: "{app}\scripts\.dll-cache"; Flags: ignoreversion
Source: ".dll-cache\release-tag.txt"; DestDir: "{app}\scripts\.dll-cache"; Flags: ignoreversion

; Scripts and configuration (excluding installer files and local build caches)
Source: "*"; DestDir: "{app}\scripts"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "installer.iss,packaging\build-installer.cmd,post-install.cmd,\dist\*,\release\*,\debug\*,\.dll-cache,\.dll-cache\*"
Source: "..\release.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\README.md"; DestDir: "{app}"; Flags: ignoreversion

; Portable Node.js (required - downloaded by build-installer.cmd)
Source: "..\node\*"; DestDir: "{app}\node"; Flags: ignoreversion recursesubdirs createallsubdirs
; Node modules installed at root level with workspaces
Source: "..\node_modules\*"; DestDir: "{app}\node_modules"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "bridge-services\*,mcp-server\*,vox-agents\*"

; Default .env file for vox-agents
Source: "..\vox-agents\.env.default"; DestDir: "{app}\vox-agents"; Flags: ignoreversion

; Configuration files for game
Source: "configs\config.ini"; DestDir: "{app}\scripts\configs"; Flags: ignoreversion skipifsourcedoesntexist
Source: "configs\UserSettings.ini"; DestDir: "{app}\scripts\configs"; Flags: ignoreversion skipifsourcedoesntexist

[Dirs]
Name: "{app}\bridge-service"
Name: "{app}\mcp-server"
Name: "{app}\vox-agents"
Name: "{app}\scripts"
Name: "{app}\node"

[InstallDelete]
; Replace dependencies so obsolete nested packages cannot override bundled versions.
Type: filesandordirs; Name: "{app}\node_modules"
; Delete civ5-dll directory on reinstall to ensure clean installation
Type: filesandordirs; Name: "{app}\civ5-dll"

[Icons]
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\scripts\vox-deorum.cmd"; IconFilename: "{app}\scripts\install\vox-deorum.ico"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\scripts\vox-deorum.cmd"; IconFilename: "{app}\scripts\install\vox-deorum.ico"; Tasks: desktopicon

; [Registry] section removed - no PATH modification needed since we use portable Node.js

[Run]
; Launch Vox Deorum after installation if selected
Filename: "{app}\scripts\vox-deorum.cmd"; Description: "Launch Vox Deorum"; Flags: postinstall nowait skipifsilent; Tasks: launchvoxdeorum

[UninstallRun]
; Clean up mods on uninstall
Filename: "{app}\scripts\uninstall-mods.cmd"; Flags: runhidden; RunOnceId: "UninstallMods"

[Code]
const
  civ5SteamFolder = 'steamapps\common\Sid Meier''s Civilization V';

var
  InfoPage: TOutputMsgWizardPage;
  Civ5DirPage: TInputDirWizardPage;
  Civ5Path: String;
  ModsPath: String;

// Check that a directory contains the game executable required by Setup.
function IsCiv5Installation(Dir: String): Boolean;
begin
  Result := (Dir <> '') and FileExists(AddBackslash(Dir) + 'CivilizationV.exe');
end;

// Look for Civilization V in the additional library folders listed by Steam.
function FindCiv5InSteamLibraries(SteamDir: String): String;
var
  Lines: TArrayOfString;
  Line, LibraryDir, GameDir: String;
  I: Integer;
begin
  Result := '';
  if not LoadStringsFromFile(AddBackslash(SteamDir) + 'steamapps\libraryfolders.vdf', Lines) then
    Exit;

  for I := 0 to GetArrayLength(Lines) - 1 do
  begin
    Line := Trim(Lines[I]);
    if CompareText(Copy(Line, 1, 6), '"path"') = 0 then
    begin
      Line := Trim(Copy(Line, 7, Length(Line)));
      if (Length(Line) > 2) and (Line[1] = '"') and (Line[Length(Line)] = '"') then
      begin
        LibraryDir := Copy(Line, 2, Length(Line) - 2);
        StringChangeEx(LibraryDir, '\\', '\', True);
        StringChangeEx(LibraryDir, '/', '\', True);
        GameDir := AddBackslash(LibraryDir) + civ5SteamFolder;
        if IsCiv5Installation(GameDir) then
        begin
          Result := GameDir;
          Exit;
        end;
      end;
    end;
  end;
end;

// Find the last working game folder or search Steam roots and their listed libraries.
function FindCiv5Installation(ForUninstall: Boolean): String;
var
  SteamDirs: array[0..13] of String;
  SteamDir, GameDir, ManifestPath: String;
  I: Integer;
begin
  Result := '';
  if RegQueryStringValue(HKCU, 'Software\Firaxis\Civilization5', 'LastKnownPath', GameDir) then
  begin
    StringChangeEx(GameDir, '/', '\', True);
    if IsCiv5Installation(GameDir) then
    begin
      Result := RemoveBackslashUnlessRoot(GameDir);
      Exit;
    end;
  end;

  if RegQueryStringValue(HKCU, 'Software\Valve\Steam', 'SteamPath', GameDir) then
    SteamDirs[0] := GameDir;
  if RegQueryStringValue(HKLM32, 'Software\Valve\Steam', 'InstallPath', GameDir) then
    SteamDirs[1] := GameDir;
  SteamDirs[2] := ExpandConstant('{commonpf32}\Steam');
  SteamDirs[3] := 'C:\Program Files\Steam';
  SteamDirs[4] := ExpandConstant('{localappdata}\Steam');
  SteamDirs[5] := ExpandConstant('{userappdata}\Steam');
  SteamDirs[6] := 'C:\SteamLibrary';
  SteamDirs[7] := 'D:\SteamLibrary';
  SteamDirs[8] := 'E:\SteamLibrary';
  SteamDirs[9] := 'F:\SteamLibrary';
  SteamDirs[10] := 'G:\SteamLibrary';
  SteamDirs[11] := 'C:\Games\Steam';
  SteamDirs[12] := 'D:\Games\Steam';
  SteamDirs[13] := 'D:\Steam';

  for I := 0 to 13 do
  begin
    SteamDir := SteamDirs[I];
    if SteamDir <> '' then
    begin
      StringChangeEx(SteamDir, '/', '\', True);
      GameDir := AddBackslash(SteamDir) + civ5SteamFolder;
      if IsCiv5Installation(GameDir) then
      begin
        Result := GameDir;
        Exit;
      end;

      Result := FindCiv5InSteamLibraries(SteamDir);
      if Result <> '' then
        Exit;

      // The uninstaller can clean up leftover DLC after the game executable is gone.
      if ForUninstall and (ManifestPath = '') and DirExists(GameDir) and
         FileExists(AddBackslash(SteamDir) + 'steamapps\appmanifest_8930.acf') then
        ManifestPath := GameDir;
    end;
  end;
  Result := ManifestPath;
end;

// Set up the introduction and game folder selection.
procedure InitializeWizard;
var
  DetectedPath: String;
  ProjectInfo: String;
begin
  // Create information page about the project
  ProjectInfo := 'Vox Deorum brings modern AI capabilities to Civilization V, allowing you to ' +
                 'play alongside or against AI opponents powered by large language models (LLMs) ' +
                 'like GPT, Claude, and Gemini.' + #13#10#13#10 +

                 'WHAT IT DOES:' + #13#10 +
                 '• AI observes the game state in real-time' + #13#10 +
                 '• Makes strategic decisions using your chosen LLM' + #13#10 +
                 '• Directs in-game AI behaviors and diplomacy' + #13#10 +
                 '• Supports both interactive play and AI-only observation' + #13#10#13#10 +

                 'REQUIREMENTS:' + #13#10 +
                 '• Civilization V (Complete Edition recommended)' + #13#10 +
                 '• Vox Populi version {#VoxPopuliVersion} (Bundled)' + #13#10 +
                 '• API key from OpenRouter, OpenAI, or Google AI' + #13#10#13#10 +

                 'Built upon the Community Patch / Vox Populi.' + #13#10 +
                 '• LICENSE: GPL 3.0' + #13#10#13#10 +

                 'Vox Deorum is authored by John Chen (University of Arizona)' + #13#10 +
                 '• LICENSE: CC BY-NC-SA 4.0';

  InfoPage := CreateOutputMsgPage(wpWelcome,
    'About Vox Deorum',
    'LLM-Enhanced AI for Civilization V',
    ProjectInfo);

  // Try to auto-detect Civilization V installation
  DetectedPath := FindCiv5Installation(False);

  // Create the directory selection page with detection status
  if DetectedPath <> '' then
  begin
    Civ5DirPage := CreateInputDirPage(wpSelectTasks,
      'Select Civilization V Installation',
      'Where is Civilization V installed?',
      'Vox Deorum requires Civilization V to be installed. Please select the folder where ' +
      'Civilization V is installed. The installer will copy the required mods and DLLs to this location.' + #13#10#13#10 +
      'The installer has detected your Civilization V installation.',
      False, '');
  end
  else
  begin
    Civ5DirPage := CreateInputDirPage(wpSelectTasks,
      'Select Civilization V Installation',
      'Where is Civilization V installed?',
      'Vox Deorum requires Civilization V to be installed. Please select the folder where ' +
      'Civilization V is installed. The installer will copy the required mods and DLLs to this location.' + #13#10#13#10 +
      'The installer has NOT detected Civilization V. Please browse to the correct folder.',
      False, '');
  end;

  // Add the browse item with detected or default path
  Civ5DirPage.Add('Civilization V installation folder:');
  if DetectedPath <> '' then
  begin
    Civ5DirPage.Values[0] := DetectedPath;
  end
  else
  begin
    Civ5DirPage.Values[0] := 'C:\Program Files (x86)\Steam\steamapps\common\Sid Meier''s Civilization V';
  end;
end;

// Validate the game folder before leaving the selection page.
function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;

  if CurPageID = Civ5DirPage.ID then
  begin
    // Validate the selected Civilization V path
    Civ5Path := Trim(Civ5DirPage.Values[0]);

    // Path cannot be empty
    if Civ5Path = '' then
    begin
      SuppressibleMsgBox('Please select the Civilization V installation folder.' + #13#10#13#10 +
             'Vox Deorum requires Civilization V to function properly.',
             mbError, MB_OK, IDOK);
      Result := False;
      Exit;
    end;

    // Check if path exists
    if not DirExists(Civ5Path) then
    begin
      SuppressibleMsgBox('The selected folder does not exist:' + #13#10 +
             Civ5Path + #13#10#13#10 +
             'Please select a valid folder.',
             mbError, MB_OK, IDOK);
      Result := False;
      Exit;
    end;

    // Check for CivilizationV.exe
    if not IsCiv5Installation(Civ5Path) then
    begin
      SuppressibleMsgBox('CivilizationV.exe was not found in the selected folder.' + #13#10#13#10 +
             'This does not appear to be a valid Civilization V installation.' + #13#10 +
             'Please select the correct folder (usually in Steam\steamapps\common\).',
             mbError, MB_OK, IDOK);
      Result := False;
    end;
  end;
end;

// Keep the game folder selection and the other wizard pages visible.
function ShouldSkipPage(PageID: Integer): Boolean;
begin
  // Never skip any pages - Civ5 installation is required
  Result := False;
end;

// NeedsAddPath function removed - no longer modifying PATH

// Install game settings, mods and runtime files after extracting the bundle.
procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
  DocsPath: String;
  GameSettingsPath: String;
begin
  if CurStep = ssPostInstall then
  begin
    // Copy game configuration files
    DocsPath := ExpandConstant('{userdocs}');
    GameSettingsPath := DocsPath + '\My Games\Sid Meier''s Civilization 5';

    if DirExists(GameSettingsPath) then
    begin
      // Copy config.ini if not present
      if not FileExists(GameSettingsPath + '\config.ini') then
      begin
        if FileExists(ExpandConstant('{app}\scripts\configs\config.ini')) then
        begin
          CopyFile(ExpandConstant('{app}\scripts\configs\config.ini'),
                   GameSettingsPath + '\config.ini', False);
        end;
      end;

      // Copy UserSettings.ini if not present
      if not FileExists(GameSettingsPath + '\UserSettings.ini') then
      begin
        if FileExists(ExpandConstant('{app}\scripts\configs\UserSettings.ini')) then
        begin
          CopyFile(ExpandConstant('{app}\scripts\configs\UserSettings.ini'),
                   GameSettingsPath + '\UserSettings.ini', False);
        end;
      end;
    end;

    // Always install mods since we have a valid Civ5 path
    if (Civ5Path <> '') and DirExists(Civ5Path) then
    begin
      // Get Documents folder path for mods
      ModsPath := DocsPath + '\My Games\Sid Meier''s Civilization 5\MODS';

      // Create MODS directory if it doesn't exist
      if not DirExists(ModsPath) then
        CreateDir(ModsPath);

      // Remove old mod folders and any 5.2 modinfo left behind by folder removal.
      DelTree(ModsPath + '\(1) Community Patch', True, True, True);
      DeleteFile(ModsPath + '\(1) Community Patch\(1) Community Patch (v 149).modinfo');
      DelTree(ModsPath + '\(1b) Vox Deorum', True, True, True);
      DelTree(ModsPath + '\(5) Vox Deorum', True, True, True);
      DelTree(ModsPath + '\(2) Vox Populi', True, True, True);
      DelTree(ModsPath + '\(3a) VP - EUI Compatibility Files', True, True, True);
      DelTree(ModsPath + '\(5) Modpack Maker for VP', True, True, True);

      // Copy the Vox Populi mods and Vox Deorum together.
      Exec('xcopy', '/E /I /Y "' + ExpandConstant('{app}\civ5-dll\(1) Community Patch') + '" "' + ModsPath + '\(1) Community Patch"',
           '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
      Exec('xcopy', '/E /I /Y "' + ExpandConstant('{app}\civ5-mod') + '" "' + ModsPath + '\(5) Vox Deorum"',
           '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
      Exec('xcopy', '/E /I /Y "' + ExpandConstant('{app}\civ5-dll\(2) Vox Populi') + '" "' + ModsPath + '\(2) Vox Populi"',
           '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
      Exec('xcopy', '/E /I /Y "' + ExpandConstant('{app}\civ5-dll\(3a) VP - EUI Compatibility Files') + '" "' + ModsPath + '\(3a) VP - EUI Compatibility Files"',
           '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
      Exec('xcopy', '/E /I /Y "' + ExpandConstant('{app}\civ5-dll\(5) Modpack Maker for VP') + '" "' + ModsPath + '\(5) Modpack Maker for VP"',
           '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

      // Install the pinned DLL and its debug symbols if available.
      CopyFile(ExpandConstant('{app}\scripts\release\CvGameCore_Expansion2.dll'),
               ModsPath + '\(1) Community Patch\CvGameCore_Expansion2.dll', False);
      if FileExists(ExpandConstant('{app}\scripts\release\CvGameCore_Expansion2.pdb')) then
        CopyFile(ExpandConstant('{app}\scripts\release\CvGameCore_Expansion2.pdb'),
                 ModsPath + '\(1) Community Patch\CvGameCore_Expansion2.pdb', False);

      // Replace the UI mods in the game's DLC folder.
      DelTree(Civ5Path + '\Assets\DLC\VPUI', True, True, True);
      DelTree(Civ5Path + '\Assets\DLC\UI_bc1', True, True, True);
      Exec('xcopy', '/E /I /Y "' + ExpandConstant('{app}\civ5-dll\VPUI') + '" "' + Civ5Path + '\Assets\DLC\VPUI"',
           '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
      Exec('xcopy', '/E /I /Y "' + ExpandConstant('{app}\civ5-dll\UI_bc1') + '" "' + Civ5Path + '\Assets\DLC\UI_bc1"',
           '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

      // Delete cached localization database to force regeneration
      DeleteFile(GameSettingsPath + '\cache\Localization-Merged.db');

      // Always copy Lua DLL - it's required for Vox Deorum. Overwrite (FailIfExists = False)
      // because Civ V ships its own lua51_win32.dll, which would otherwise be kept.
      if FileExists(ExpandConstant('{app}\scripts\release\lua51_win32.dll')) then
      begin
        CopyFile(ExpandConstant('{app}\scripts\release\lua51_win32.dll'),
                 Civ5Path + '\lua51_win32.dll', False);
        // Also copy debug symbols if present
        if FileExists(ExpandConstant('{app}\scripts\release\lua51_win32.pdb')) then
          CopyFile(ExpandConstant('{app}\scripts\release\lua51_win32.pdb'),
                   Civ5Path + '\lua51_win32.pdb', False);
      end;
    end;
  end;
end;

// Offer to remove the game mods when uninstalling Vox Deorum.
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  DocsPath: String;
  ModsPath: String;
begin
  if CurUninstallStep = usUninstall then
  begin
    // Optionally remove mods
    if MsgBox('Do you want to remove Vox Deorum mods from Civilization V?', mbConfirmation, MB_YESNO) = IDYES then
    begin
      DocsPath := ExpandConstant('{userdocs}');
      ModsPath := DocsPath + '\My Games\Sid Meier''s Civilization 5\MODS';

      // Remove mod folders
      DelTree(ModsPath + '\(1) Community Patch', True, True, True);
      DelTree(ModsPath + '\(1b) Vox Deorum', True, True, True);
      DelTree(ModsPath + '\(5) Vox Deorum', True, True, True);
      DelTree(ModsPath + '\(2) Vox Populi', True, True, True);
      DelTree(ModsPath + '\(3a) VP - EUI Compatibility Files', True, True, True);
      DelTree(ModsPath + '\(5) Modpack Maker for VP', True, True, True);

      // Try to find Civ5 installation to remove UI mods
      Civ5Path := FindCiv5Installation(True);
      if (Civ5Path <> '') and DirExists(Civ5Path) then
      begin
        DelTree(Civ5Path + '\Assets\DLC\VPUI', True, True, True);
        DelTree(Civ5Path + '\Assets\DLC\UI_bc1', True, True, True);
      end;
    end;
  end;
end;
