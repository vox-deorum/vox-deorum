-- Shared by the launch templates, which insert this file at KEEP_MODS_ACTIVE.
--
-- Civ V's main menu calls Modding.ActivateDLC() whenever it is shown, which turns every mod off.
-- While Vox Deorum's mod is on, the menu gets its own Modding table that skips that call. Civ V
-- builds a new main menu each time a game is left, so new menus get the same table before they show.
-- Turning the mods off in the Mods menu still works. Unticking a mod there and pressing Back leaves it
-- active until the main menu's call, so the mod must also still be ticked for the call to be skipped.
--
-- The skipped call would also have reloaded the DLL and with it cleared the last game's setup, such
-- as the civilizations a Vox Deorum setup picked. PreGame.Reset() clears it instead, as Civ V's own
-- scenario screens do. The main menu loads the player's saved settings right after.
--
-- Civ V ignores Next in the Mods menu while any mod is active, because its own main menu has always
-- turned them off by then. So the Mods menu gets its own Modding table too, which turns the mods off
-- before Next when the ticks changed. For example, ticking Squads and pressing Next turns it on.
--
-- The main menu loads no mod screens of its own, so this script also adds Vox Deorum's row to it.

-- Modding tables made here, so no screen is protected twice.
local menuApis = setmetatable({}, { __mode = "k" })
-- Main menus that already got Vox Deorum's row.
local menusWithRow = setmetatable({}, { __mode = "k" })
-- The metatable this script last put on Civ V's list of Lua contexts.
local contextWatcher

-- Whether a list of mods holds Vox Deorum's mod. Civ V names the ID differently in each list.
local function hasVoxDeorum(mods, idKey)
  for _, mod in ipairs(mods) do
    if string.lower(mod[idKey]) == "04c67ca5-d408-4b9e-be1b-bbc00e67fd8e" then return true end
  end
  return false
end

-- Whether Vox Deorum's mod is active now and still ticked in the Mods menu.
local function isVoxDeorumOn(api)
  return hasVoxDeorum(api.GetActivatedMods(), "ID")
    and hasVoxDeorum(api.GetEnabledModsByActivationOrder(), "ModID")
end

-- Load the row that opens the portal into one main menu, once. The screen comes with Vox Deorum's mod.
local function addPortalRow(env)
  if menusWithRow[env] then return end
  local ok, err = pcall(function() env.ContextPtr:LoadNewContext("VoxDeorumPortalMenu") end)
  menusWithRow[env] = ok or nil
  if not ok then print("[VDProxy] failed: portal row: " .. tostring(err)) end
end

-- Whether the mods ticked in the Mods menu differ from the active ones, in any order.
local function ticksChanged(api)
  local active, count = {}, 0
  for _, mod in ipairs(api.GetActivatedMods()) do
    active[string.lower(mod.ID) .. "/" .. tostring(mod.Version)] = true
    count = count + 1
  end
  for _, mod in ipairs(api.GetEnabledModsByActivationOrder()) do
    if not active[string.lower(mod.ModID) .. "/" .. tostring(mod.Version)] then return true end
    count = count - 1
  end
  return count ~= 0
end

-- The screens that get their own Modding table, and what each one replaces in it.
local screens = {}

-- The main menu skips turning the mods off while Vox Deorum's mod is on.
function screens.MainMenu(env, api, menuApi)
  function menuApi.ActivateDLC(...)
    local checked, isOn = pcall(isVoxDeorumOn, api)
    if select("#", ...) == 0 and checked and isOn then
      env.PreGame.Reset()
      print("[VDProxy] skipped MainMenu reset")
      addPortalRow(env)
      return
    end
    return api.ActivateDLC(...)
  end
end

-- Next in the Mods menu turns the active mods off first if the ticks changed, so Civ V applies them.
function screens.ModsBrowser(_, api, menuApi)
  function menuApi.ActivateEnabledMods(...)
    local checked, changed = pcall(ticksChanged, api)
    if checked and changed and #api.GetActivatedMods() > 0 then
      print("[VDProxy] applying changed mods")
      api.DeactivateMods()
    end
    return api.ActivateEnabledMods(...)
  end
end

-- Give one screen its own Modding table. Civ V's shared table stays as it is, so other screens
-- can still change the active mods. Returns false while the screen has no Modding table yet.
local function protectScreen(env)
  local api = env.Modding
  if not api then return false end
  if menuApis[api] then return true end
  local menuApi = setmetatable({}, { __index = api })
  screens[env.StateName](env, api, menuApi)
  menuApis[menuApi] = true
  rawset(env, "Modding", menuApi)
  print("[VDProxy] protected " .. env.StateName)
  return true
end

-- Set a new key the way the metatable that was there before would have.
local function forwardNewKey(inner, tab, key, value)
  local handler = inner and inner.__newindex
  if type(handler) == "function" then
    handler(tab, key, value)
  elseif handler then
    handler[key] = value
  else
    rawset(tab, key, value)
  end
end

-- Copy a metatable, replacing what happens when a new key is set.
local function withNewIndex(inner, onNewKey)
  local copy = {}
  for key, value in pairs(inner or {}) do copy[key] = value end
  copy.__newindex = onNewKey
  return copy
end

-- Protect a context as soon as Civ V has filled in enough of it, if it is one of the screens above.
-- The Community Patch listens to new contexts the same way and changes its listener along the way, so
-- every key goes to its listener first, and that listener is back in place once this one is done.
local function watchContext(env)
  -- True when there is nothing left to wait for. An error ends the watch, so the screen still loads.
  local function isDone(key)
    local name = rawget(env, "StateName")
    if not name then return key == "include" end
    if not screens[name] then return true end
    local ok, result = pcall(protectScreen, env)
    if not ok then print("[VDProxy] failed: " .. tostring(result)) end
    return not ok or result
  end
  if isDone() then return end

  local inner = getmetatable(env)
  local watcher
  -- Pass the key on, keep any metatable that did so, and stop or keep watching.
  local function onNewKey(tab, key, value)
    forwardNewKey(inner, tab, key, value)
    local current = getmetatable(tab)
    if current ~= watcher then
      inner = current
      watcher = withNewIndex(inner, onNewKey)
    end
    if isDone(key) then setmetatable(tab, inner) else setmetatable(tab, watcher) end
  end
  watcher = withNewIndex(inner, onNewKey)
  setmetatable(env, watcher)
end

-- Protect the current main menu and Mods menu and every later one. Runs after each mod activation,
-- because the Community Patch installs its own listener again whenever its DLL loads.
local function keepModsActive()
  local ok, err = pcall(function()
    local threads = debug.getregistry()._LOADED._G.Threads
    local menus = {}
    for _, env in pairs(threads) do
      if screens[env.StateName] and protectScreen(env) and env.StateName == "MainMenu" then table.insert(menus, env) end
    end
    -- A menu that is already open is not shown again, so it gets its row here. Loading the row adds
    -- a context to Threads, which must not happen while the loop above goes through it.
    for _, env in ipairs(menus) do
      if isVoxDeorumOn(env.Modding) then addPortalRow(env) end
    end
    local inner = getmetatable(threads)
    if inner and inner == contextWatcher then return end
    contextWatcher = withNewIndex(inner, function(tab, thread, env)
      forwardNewKey(inner, tab, thread, env)
      if type(env) == "table" then
        local watched, problem = pcall(watchContext, env)
        if not watched then print("[VDProxy] failed: " .. tostring(problem)) end
      end
    end)
    setmetatable(threads, contextWatcher)
    print("[VDProxy] watching for new menus")
  end)
  if not ok then print("[VDProxy] failed: " .. tostring(err)) end
end
