# Vox Populi Lua fixes backlog

VP64 keeps nine fixes to Vox Populi's interface files as a list of text edits in `civ5-dll/64bit/tools/installer/vp_own_fixes.py`. Only its installer build applies them, so VD's packages lack them. The [merge review (D1)](merge-review-findings.md#d1-vp64s-own-lua-fixes-missing-from-vd) lists each fix and its effect. Not started.

1. **Fix the files in VP32.** Review each edit and propose it to Vox Populi, starting with the crash fix `eui-traits-query`, then `seat-unit-grid` and `seat-resource-icons`, then the three speed fixes. For example, VP32 #13467 already fixed the crash in one copy of `PopulateUniques.lua` but missed the one in `UI_bc1`.
2. **Decide on Highlight Building Bonuses separately.** VP64 turns it on by default because its crash affects only the 32-bit game, so those three edits do not suit VP32.
3. **Pull the result into VD** through the normal [upstream pull procedure](../../developers/civ5-dll/upstream-pulls.md).

How Lua runs on desktop VP64 is described in [Lua on desktop VP64](../../developers/civ5-dll/lua.md).
