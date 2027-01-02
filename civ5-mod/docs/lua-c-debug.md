# Debugging the Lua stack in a Windows debugger

For developers inspecting Lua frames while the 32-bit game is stopped in native code, for example at a breakpoint in a gamecore Lua binding. For the mod's own Lua traffic, see [Lua hooks](../../docs/developers/civ5-mod/lua-hooks.md).

**Symbols.** The game's own `lua51_Win32.dll` (Lua 5.1.4) comes without symbols. Back it up, then copy the Lua 5.1.5 `lua51_Win32.dll` and `lua51_Win32.pdb` from [`scripts/release/`](../../scripts/release/) into the game folder. [`scripts/debug/`](../../scripts/debug/) holds a debug-runtime pair that needs `MSVCR90D.dll`. Take both files from the same folder.

**Frame.** `L` is the running thread's `lua_State*`. Take it from a gamecore binding such as `CvLuaPlayer::lGetName`. `lua.h` leaves the type opaque to the gamecore, so if `L` will not expand there, select the nearest `lua51_Win32.dll` stack frame that has it. `L->ci` is the running function and `L->ci[-1]` its caller. At a breakpoint in a binding called from Lua, the caller is the Lua function you want, so the expressions below use it.

1. **Depth:** `L->ci - L->base_ci`. Frames run from `L->ci[0]` down to `L->ci[1 - depth]`. Tail calls leave no frame, so a Lua traceback can show more levels.
2. **Frame kind:** `L->ci[-1].func->value.gc->cl.c.isC`. `0` is a Lua function. `1` is a C function, which `L->ci[-1].func->value.gc->cl.c.f` names. The next two steps apply only to Lua functions.
3. **Definition range:** `L->ci[-1].func->value.gc->cl.l.p->linedefined` and `L->ci[-1].func->value.gc->cl.l.p->lastlinedefined`. Both are `0` for a file's main chunk.
4. **Instruction line:** `L->ci[-1].func->value.gc->cl.l.p->lineinfo[L->ci[-1].savedpc - L->ci[-1].func->value.gc->cl.l.p->code - 1]`. `savedpc` points to the next instruction, hence the `- 1`. For a running Lua frame (`L->ci[0]`), use `L->savedpc`, because that frame's own `savedpc` is stale.
