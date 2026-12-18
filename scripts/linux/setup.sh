#!/usr/bin/env bash
# One-time setup for the exported Vox Deorum Linux folder. Run it online from anywhere:
#   bash setup.sh
# It installs the services' production dependencies, prepares the folder's own Wine
# prefix with the Microsoft C++ runtime, and checks the folder. Launches install nothing.
set -euo pipefail

ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
cd "$ROOT"

say() { printf '[setup] %s\n' "$*"; }
fail() { printf '[setup] ERROR: %s\n' "$*" >&2; exit 1; }

VC_URL="https://aka.ms/vs/17/release/vc_redist.x64.exe"
APT_FIX="sudo dpkg --add-architecture i386 && sudo apt update && sudo apt install -y curl wine wine64 wine32:i386"
VC_DLLS="concrt140 msvcp140 msvcp140_1 msvcp140_2 msvcp140_atomic_wait msvcp140_codecvt_ids vcomp140 vcruntime140 vcruntime140_1"

say "1/5 Checking system prerequisites"
[ "$(uname -m)" = "x86_64" ] || fail "This folder needs x86-64 Linux. Found $(uname -m)."
command -v node >/dev/null 2>&1 || fail "Node.js not found. Install Node.js 22.23.3 or newer (see the walkthrough)."
node -e 'const [a,b,c]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&(b>23||(b===23&&c>=3)))?0:1)' \
  || fail "Node.js $(node -v) is too old. Install 22.23.3 or newer."
command -v npm >/dev/null 2>&1 || fail "npm not found. Install it with Node.js."
for tool in wine wineserver winepath curl; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool not found. Install it with: $APT_FIX"
done
say "Node $(node -v), $(wine --version)"

say "2/5 Installing production dependencies"
npm ci --omit=dev --no-audit --no-fund
chmod +x setup.sh scripts/vox-deorum.sh

say "3/5 Preparing the Wine prefix in $ROOT/.wine"
export WINEPREFIX="$ROOT/.wine" WINEARCH=win64 WINEDEBUG=-all WINEDLLOVERRIDES="mscoree,mshtml="
unset DISPLAY WAYLAND_DISPLAY
wine wineboot --init >/dev/null 2>&1 || true
wineserver -w || fail "wineserver did not stop after creating the prefix."
[ -d "$WINEPREFIX/drive_c/windows/syswow64" ] || [ -f "$WINEPREFIX/drive_c/windows/system32/kernel32.dll" ] \
  || fail "Wine did not create a prefix. Check that 64-bit Wine works: wine64 --version"
[ -d "$WINEPREFIX/drive_c/windows/syswow64" ] \
  || fail "$WINEPREFIX has no 32-bit side: it is not a 64-bit prefix, or Wine lacks its 32-bit loader. Run: $APT_FIX; then rm -rf \"$WINEPREFIX\" and run setup again."
# Microsoft's x64 runtime installer is a 32-bit program, so Wine needs its 32-bit loader too.
node vox-agents/dist/portable/validate.js --wine32 || exit 1
wineserver -w || fail "wineserver did not stop after the 32-bit check."

say "4/5 Installing the Microsoft Visual C++ runtime (x64)"
# The x64 redistributable registers itself in both registry views, depending on the Wine version.
vc_version() {
  for key in 'HKLM\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64' \
             'HKLM\SOFTWARE\WOW6432Node\Microsoft\VisualStudio\14.0\VC\Runtimes\x64'; do
    wine reg query "$key" /v Version 2>/dev/null | tr -d '\r' | sed -n 's/.*REG_SZ[[:space:]]*v\{0,1\}\([0-9.]*\).*/\1/p' | head -n 1 || true
  done | sort -V | tail -n 1
}
version_ok() { node -e 'const v=(process.argv[1]||"0").split(".").map(Number);process.exit(v[0]>14||(v[0]===14&&v[1]>=44)?0:1)' "$1"; }
if ! version_ok "$(vc_version)"; then
  mkdir -p temp
  curl -fsSL --retry 2 -o temp/vc_redist.x64.exe "$VC_URL" || fail "Cannot download $VC_URL"
  set +e
  wine temp/vc_redist.x64.exe /install /quiet /norestart >/dev/null 2>&1
  code=$?
  set -e
  wineserver -w || fail "wineserver did not stop after the runtime installer."
  # 0 is success. 102 and 194 are 1638 (a newer runtime is installed) and 3010 (restart needed), truncated to 8 bits.
  case "$code" in
    0|102|194) ;;
    *) fail "The C++ runtime installer failed with exit code $code. Check that 32-bit Wine works ($APT_FIX), then delete .wine and run setup again." ;;
  esac
  rm -f temp/vc_redist.x64.exe
fi
installed="$(vc_version)"
version_ok "$installed" || fail "The C++ runtime is missing or older than 14.44 (found '${installed:-none}')."
# Use Microsoft's runtime instead of Wine's partial built-in copies, as winetricks vcrun2022 does.
for dll in $VC_DLLS; do
  wine reg add 'HKCU\Software\Wine\DllOverrides' /v "$dll" /d native,builtin /f >/dev/null 2>&1 \
    || fail "Cannot set the Wine DLL override for $dll."
done
wineserver -w || fail "wineserver did not stop after setting DLL overrides."
say "C++ runtime $installed"

say "5/5 Checking the folder"
converted="$(winepath -w "$ROOT/game" 2>/dev/null)" || fail "winepath failed in $WINEPREFIX."
case "$converted" in
  [A-Za-z]:\\*) ;;
  *) fail "winepath could not convert $ROOT/game (got '$converted')." ;;
esac
node vox-agents/dist/portable/validate.js --runtime

say "Setup finished. Start two built-in AI games with:"
say "  $ROOT/scripts/vox-deorum.sh strategist --config self-play.json --headless --repetition 2"
