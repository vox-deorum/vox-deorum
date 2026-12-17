; Vox Deorum Installer Script for Inno Setup
; This script bundles all necessary files including portable Node.js

#define MyAppVersion "0.15.0"

#define Bundle "..\temp\installer-vp64"
#include "..\temp\installer-vp64\version.iss"
#define CivHome "{userdocs}\My Games\Sid Meier's Civilization 5"
#define CP CivHome + "\MODS\(1) Community Patch"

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

; Use VP64's own installer to register the proxy, original VP fallback and game settings.
Source: "{#Bundle}\patch\*"; DestDir: "{tmp}\patch"; Flags: ignoreversion recursesubdirs deleteafterinstall
Source: "{#Bundle}\CvGameCore_Expansion2.dll"; DestDir: "{#CP}"; Flags: ignoreversion
Source: "{#Bundle}\MODS\*"; DestDir: "{#CivHome}\MODS"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#Bundle}\Text\*"; DestDir: "{#CivHome}\Text"; Flags: ignoreversion
Source: "{#Bundle}\game\Assets\DLC\*"; DestDir: "{code:SelectedGameDir}\Assets\DLC"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "Expansion2.Civ5Pkg"
Source: "{#Bundle}\game\Assets\DLC\Expansion2\Expansion2.Civ5Pkg"; DestDir: "{code:SelectedGameDir}\Assets\DLC\Expansion2"; Flags: ignoreversion uninsneveruninstall
Source: "..\civ5-dll\Expansion2_Base.Civ5Pkg"; DestDir: "{app}\scripts\install"; Flags: ignoreversion
Source: "configs\config.ini"; DestDir: "{#CivHome}"; Flags: onlyifdoesntexist uninsneveruninstall
Source: "configs\UserSettings.ini"; DestDir: "{#CivHome}"; Flags: onlyifdoesntexist uninsneveruninstall

Source: "{#Bundle}\metadata\*.txt"; DestDir: "{app}\scripts\.dll-cache"; Flags: ignoreversion

; Scripts and configuration (excluding installer files and local build caches)
Source: "*"; DestDir: "{app}\scripts"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "installer.iss,\packaging\*,\setup\*,\tests\*,\upstream\*,\dist\*,\release\*,\debug\*,\.dll-cache,\.dll-cache\*"
Source: "..\release.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\README.md"; DestDir: "{app}"; Flags: ignoreversion

; Portable Node.js (required - downloaded by build-installer.cmd)
Source: "..\node\*"; DestDir: "{app}\node"; Flags: ignoreversion recursesubdirs createallsubdirs
; Node modules installed at root level with workspaces
Source: "..\node_modules\*"; DestDir: "{app}\node_modules"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "bridge-service\*,mcp-server\*,vox-agents\*"

; Default .env file for vox-agents
Source: "..\vox-agents\.env.default"; DestDir: "{app}\vox-agents"; Flags: ignoreversion

[InstallDelete]
; Replace dependencies so obsolete nested packages cannot override bundled versions.
Type: filesandordirs; Name: "{app}\node_modules"
; Delete civ5-dll directory on reinstall to ensure clean installation
Type: filesandordirs; Name: "{app}\civ5-dll"

Type: filesandordirs; Name: "{app}\civ5-mod"
Type: filesandordirs; Name: "{app}\scripts\release"
; PrepareToInstall has already removed any previous VP64 patch.
Type: filesandordirs; Name: "{#CP}"
Type: filesandordirs; Name: "{#CivHome}\MODS\(1b) Vox Deorum"
Type: filesandordirs; Name: "{#CivHome}\MODS\(5) Vox Deorum"
Type: filesandordirs; Name: "{#CivHome}\MODS\(2) Vox Populi"
Type: filesandordirs; Name: "{#CivHome}\MODS\(3a) VP - EUI Compatibility Files"
Type: filesandordirs; Name: "{#CivHome}\MODS\(4a) Squads for VP"
Type: filesandordirs; Name: "{#CivHome}\MODS\(5) Modpack Maker for VP"
Type: filesandordirs; Name: "{code:SelectedGameDir}\Assets\DLC\VPUI"
Type: filesandordirs; Name: "{code:SelectedGameDir}\Assets\DLC\UI_bc1"
Type: files; Name: "{#CivHome}\cache\Localization-Merged.db"

[Registry]
Root: HKCU; Subkey: "Software\Vox Deorum"; ValueType: string; ValueName: "GameDir"; ValueData: "{code:SelectedGameDir}"; Flags: uninsdeletevalue uninsdeletekeyifempty

[Icons]
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\scripts\vox-deorum.cmd"; IconFilename: "{app}\scripts\install\vox-deorum.ico"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\scripts\vox-deorum.cmd"; IconFilename: "{app}\scripts\install\vox-deorum.ico"; Tasks: desktopicon

[Run]
; Launch Vox Deorum after installation if selected
Filename: "{app}\scripts\vox-deorum.cmd"; Description: "Launch Vox Deorum"; Flags: postinstall nowait skipifsilent; Tasks: launchvoxdeorum; Check: PatchInstalled

[Code]
#include "..\civ5-dll\64bit\tools\installer\install.iss"

const
  civ5SteamFolder = 'steamapps\common\Sid Meier''s Civilization V';

var
  InfoPage: TOutputMsgWizardPage;
  Civ5DirPage: TInputDirWizardPage;
  KeepOff, Installed: Boolean;
  InstallError: String;

// Resolve the game folders from the same constants used by [Files].
function UserFolder: String;
begin
  Result := ExpandConstant('{#StringChange(CivHome, "'", "''")}');
end;

// Locate the mod that holds both the proxy and the fallback.
function PatchFolder: String;
begin
  Result := UserFolder + '\MODS\(1) Community Patch';
end;

// Resolve the selected Steam library for both normal and silent installs.
function SelectedGameDir(Param: String): String;
begin
  Result := RemoveBackslashUnlessRoot(Trim(Civ5DirPage.Values[0]));
end;

// Check that a directory contains the game executable required by Setup.
function IsCiv5Installation(Dir: String): Boolean;
begin
  Result := (Dir <> '') and FileExists(AddBackslash(Dir) + 'CivilizationV.exe') and
    DirExists(AddBackslash(Dir) + 'Assets\DLC\Expansion2\Sounds\XML');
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
function FindCiv5Installation: String;
var
  SteamDirs: array[0..13] of String;
  SteamDir, GameDir: String;
  I: Integer;
begin
  Result := '';
  if RegQueryStringValue(HKCU, 'Software\Vox Deorum', 'GameDir', GameDir) and
     IsCiv5Installation(GameDir) then
  begin
    Result := RemoveBackslashUnlessRoot(GameDir);
    Exit;
  end;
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

    end;
  end;
end;

// Set up the introduction and game folder selection.
procedure InitializeWizard;
var
  DetectedPath: String;
  DetectionNote: String;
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
                 '• Civilization V with both expansions (close it before installing)' + #13#10 +
                 '• Vox Populi {#VoxPopuliVersion} with VP64 {#VP64Version} and EUI (bundled)' + #13#10 +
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
  DetectedPath := FindCiv5Installation;

  // Choose the detection note and the initial value for the page.
  if DetectedPath <> '' then
    DetectionNote := 'The installer has detected your Civilization V installation.'
  else
  begin
    DetectionNote := 'The installer has NOT detected Civilization V. Please browse to the correct folder.';
    DetectedPath := 'C:\Program Files (x86)\Steam\steamapps\common\Sid Meier''s Civilization V';
  end;

  // Create the directory selection page with detection status
  Civ5DirPage := CreateInputDirPage(wpSelectTasks,
    'Select Civilization V Installation',
    'Where is Civilization V installed?',
    'Vox Deorum requires Civilization V to be installed. Please select the folder where ' +
    'Civilization V is installed. The installer will copy the required mods and DLLs to this location.' + #13#10#13#10 +
    DetectionNote,
    False, '');

  // Add the browse item with the detected or default path
  Civ5DirPage.Add('Civilization V installation folder:');
  Civ5DirPage.Values[0] := DetectedPath;
end;

// Read the DX11 executable using VP64 patch64.iss's build checks.
function Le32(const S: AnsiString; I: Integer): Cardinal;
var
  B0, B1, B2, B3: Cardinal;
begin
  B0 := Ord(S[I]); B1 := Ord(S[I + 1]); B2 := Ord(S[I + 2]); B3 := Ord(S[I + 3]);
  Result := B0 or (B1 shl 8) or (B2 shl 16) or (B3 shl 24);
end;

// Read the timestamp and image size from a 32-bit PE header.
function ExeHeader(const Path: String; var Stamp, SizeOfImage: Cardinal): Boolean;
var
  H: AnsiString;
  E: Integer;
begin
  Result := False;
  Stamp := 0;
  SizeOfImage := 0;
  if not LoadStringFromFile(Path, H) then
    Exit;
  if Length(H) < $40 then
    Exit;
  if (H[1] <> 'M') or (H[2] <> 'Z') then
    Exit;
  if Le32(H, $3C + 1) > 4096 then
    Exit;
  E := Le32(H, $3C + 1);
  { PE signature (4) + IMAGE_FILE_HEADER (20) + IMAGE_OPTIONAL_HEADER32 up to SizeOfImage (56 + 4) }
  if (E < $40) or (E + 84 > Length(H)) then
    Exit;
  if (H[E + 1] <> 'P') or (H[E + 2] <> 'E') or (Ord(H[E + 3]) <> 0) or (Ord(H[E + 4]) <> 0) then
    Exit;
  if (Ord(H[E + 25]) <> $0B) or (Ord(H[E + 26]) <> $01) then
    Exit;
  Stamp := Le32(H, E + 8 + 1);
  SizeOfImage := Le32(H, E + 24 + 56 + 1);
  Result := True;
end;

{ The Steam build of a DX11 EXE by stamp and SizeOfImage together, or '' when it is not one the patch knows. The list
  is exebuild/include/vp_exe_build.h's VPEXE_KNOWN_BUILDS (and tools/exebuild/builds.py); keep the three equal. }
function KnownExeBuild(Stamp, SizeOfImage: Cardinal): String;
begin
  Result := '';
  if (Stamp = $546CD0A8) and (SizeOfImage = $06519000) then
    Result := '4390913'
  else if (Stamp = $6AF3837D) and (SizeOfImage = $063A2000) then
    Result := '26577625';
end;

{ A known build the product may run the 64-bit path on: vp_exe_build.h VpExeBuildProductReady (and
  tools/exebuild/builds.py PRODUCT_READY); the lead of epic 0590 flips a build there and here together. }
function ProductReadyExeBuild(const Build: String): Boolean;
begin
  Result := (Build = '4390913') or (Build = '26577625');
end;

// Avoid replacing game files that Civ V or its live VP64 server is using.
function RunningGame: Boolean;
var
  Locator, Service, Processes, Item: Variant;
  Name, Path: String;
  I: Integer;
begin
  Result := True;
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Service := Locator.ConnectServer('.', 'root\CIMV2');
    Processes := Service.ExecQuery('SELECT Name, ExecutablePath FROM Win32_Process WHERE Name = ''CivilizationV.exe'' OR Name = ''CivilizationV_DX11.exe'' OR Name = ''CivilizationV_Tablet.exe'' OR Name = ''VP64Server.exe'' OR Name = ''server.exe''');
    for I := 0 to Processes.Count - 1 do
    begin
      Item := Processes.ItemIndex(I);
      Name := Item.Name;
      if Pos('civilizationv', Lowercase(Name)) = 1 then Exit;
      if not VarIsNull(Item.ExecutablePath) then
      begin
        Path := Item.ExecutablePath;
        if Pos('\vp64\', Lowercase(Path)) > 0 then Exit;
      end;
    end;
  except
    Log('Could not check running processes: ' + GetExceptionMessage);
  end;
  Result := False;
end;

// The VS 2022 x64 Release build uses the v14.44 runtime.
function HasRuntime: Boolean;
var
  Key: String;
  Enabled, Major, Minor: Cardinal;
begin
  Key := 'SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64';
  Result := RegQueryDWordValue(HKLM64, Key, 'Installed', Enabled) and (Enabled = 1) and
    RegQueryDWordValue(HKLM64, Key, 'Major', Major) and
    RegQueryDWordValue(HKLM64, Key, 'Minor', Minor) and
    ((Major > 14) or ((Major = 14) and (Minor >= 44)));
end;

// VP64 keeps the record and backups if a replaced file has since changed.
function ChangedReplacement(const Entries: TP64Entries): String;
var
  I: Integer;
  Digest: String;
begin
  Result := '';
  for I := 0 to GetArrayLength(Entries) - 1 do
    if (Entries[I].Kind = 'replaced') and FileExists(Entries[I].Path) then
    begin
      Digest := P64Sha(Entries[I].Path);
      if (Digest <> Entries[I].H1) and (Digest <> Entries[I].H2) then
      begin
        Result := 'Restore the changed file before updating VP64: ' + Entries[I].Path;
        Exit;
      end;
    end;
end;

// Check prerequisites before [InstallDelete] runs, including in silent mode.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  GameDir, Reason: String;
  Stamp, Size: Cardinal;
  Head: TP64Head;
  Entries: TP64Entries;
begin
  Result := '';
  GameDir := SelectedGameDir('');
  if not IsCiv5Installation(GameDir) then
    Result := 'Select the Civilization V folder containing CivilizationV.exe and Brave New World.'
  else if RunningGame then
    Result := 'Close Civilization V and its VP64 server before installing.'
  else if not ExeHeader(AddBackslash(GameDir) + 'CivilizationV_DX11.exe', Stamp, Size) or
          not ProductReadyExeBuild(KnownExeBuild(Stamp, Size)) then
    Result := 'VP64 requires a supported Steam DirectX 11 build of Civilization V.'
  else if not HasRuntime then
    Result := 'Install the Microsoft Visual C++ x64 runtime 14.44 or newer: https://aka.ms/vs/17/release/vc_redist.x64.exe'
  else if FileExists(UserFolder + '\config.ini') then
    Result := P64ConfigIniProblem(UserFolder);
  if Result <> '' then Exit;

  if P64RecordExists(UserFolder) then
  begin
    if not P64ReadRecord(UserFolder, Head, Entries, Reason) or not Head.Complete then
      Result := 'Repair or remove the incomplete VP64 installation first. ' + Reason
    else if (CompareText(Head.CpDir, PatchFolder) <> 0) or (Head.Variant <> 'std') then
      Result := 'Remove the existing VP64 modpack or 43-civ patch before installing Vox Deorum.'
    else if not P64RecordLive(Head, Entries) then
      Result := 'Remove the stale VP64 installation record with the VP64 installer first.'
    else
      Result := ChangedReplacement(Entries);
    if Result <> '' then Exit;
  end;

  if (P64KeptDll(PatchFolder) = '') and
     (FileExists(PatchFolder + '\' + P64KeptName) or FileExists(PatchFolder + '\' + P64IniName)) then
  begin
    Result := 'Repair or remove the incomplete VP64 patch before installing Vox Deorum.';
    Exit;
  end;

  // Split VP64's update around [Files]. Its removal restores the OLD stock DLL;
  // our bundle supplies the new one. Carry options and mode across that boundary.
  if P64RecordExists(UserFolder) or (P64KeptDll(PatchFolder) <> '') then
  begin
    KeepOff := P64IniMode(PatchFolder + '\' + P64IniName) = 'off';
    P64ForUpdate := True;
    if not P64RemoveAt(UserFolder, PatchFolder, False, Reason) or
       P64RecordExists(UserFolder) then
    begin
      P64ForUpdate := False;
      Result := 'Could not remove the previous VP64 patch: ' + Reason;
    end;
  end;
end;

// Suppress the launch action when VP64 setup failed.
function PatchInstalled: Boolean;
begin
  Result := Installed;
end;

// Inno ignores exceptions from ssPostInstall when deciding its exit status.
function GetCustomSetupExitCode: Integer;
begin
  Result := 0;
  if not Installed then Result := 20;
end;

// Finish the patch after installing the matching stock DLL and assets.
procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep <> ssPostInstall then Exit;
  try
    Installed := P64InstallCore(UserFolder, PatchFolder,
      ExpandConstant('{tmp}\patch'), 'std', 'i3', '{#VP64Version}', KeepOff, InstallError);
  except
    InstallError := GetExceptionMessage;
  end;
  if not Installed then
  begin
    Log('VP64 installation failed: ' + InstallError);
    SuppressibleMsgBox('VP64 installation failed: ' + InstallError, mbCriticalError, MB_OK, IDOK);
  end;
end;

// Show the actual outcome instead of the standard success page.
procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = wpFinished) and not Installed then
  begin
    WizardForm.FinishedHeadingLabel.Caption := 'VP64 installation failed';
    WizardForm.FinishedLabel.Caption := InstallError;
  end;
end;

// Refuse removal before Inno starts deleting files in use.
function InitializeUninstall: Boolean;
begin
  Result := not RunningGame;
  if not Result then
    SuppressibleMsgBox('Close Civilization V and its VP64 server before uninstalling.', mbError, MB_OK, IDOK);
end;

// Restore VP64 settings before Inno removes the mod files.
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Reason, Folder, PackagePath: String;
begin
  if CurUninstallStep = usUninstall then
  begin
    if ((P64KeptDll(PatchFolder) <> '') or P64RecordExists(UserFolder)) and
       not P64RemoveAt(UserFolder,
        PatchFolder, False, Reason) then
      RaiseException('VP64 removal failed: ' + Reason);
    if RegQueryStringValue(HKCU, 'Software\Vox Deorum', 'GameDir', Folder) then
    begin
      PackagePath := Folder + '\Assets\DLC\Expansion2\Expansion2.Civ5Pkg';
      if FileExists(PackagePath) and (CompareText(GetSHA256OfFile(PackagePath), '{#GetSHA256OfFile(Bundle + "\game\Assets\DLC\Expansion2\Expansion2.Civ5Pkg")}') = 0) then
        FileCopy(ExpandConstant('{app}\scripts\install\Expansion2_Base.Civ5Pkg'), PackagePath, False);
    end;
  end;
end;
