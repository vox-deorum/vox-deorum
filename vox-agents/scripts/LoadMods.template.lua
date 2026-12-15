local modActivating = -1
local modActivated = -1

print("LoadMods automation started!")

-- Access FrontEnd thread environment for direct API calls
local function getFrontEndEnv()
  local G = debug.getregistry()._LOADED._G
  for k, v in pairs(G.Threads) do
    if v.StateName == "FrontEnd" then
      return v
    end
  end
end

-- Activate required mods via direct Modding API access
local function activateMods()
  local env = getFrontEndEnv()
  if not env then
    print("ERROR: FrontEnd environment not found!")
    return
  end

  local Modding = env.Modding
  local requiredMods = {{REQUIRED_MODS}}

  for modId, modName in pairs(requiredMods) do
    local modVersion = Modding.GetLatestInstalledModVersion(modId)
    if modVersion and modVersion ~= -1 then
      Modding.EnableMod(modId, modVersion)
      print("Enabled: " .. modName .. " (" .. modId .. ", " .. modVersion .. ")")
    else
      print("WARNING: " .. modName .. " not found!")
    end
  end

  -- Civ5 persists the enabled-mods set across launches, so a mod enabled by a
  -- previous session stays on until explicitly disabled. Only force-disable the
  -- mods listed here (ours) -- the player's other modmods are left alone.
  local disabledMods = {{DISABLED_MODS}}
  for modId, modName in pairs(disabledMods) do
    local modVersion = Modding.GetLatestInstalledModVersion(modId)
    if modVersion and modVersion ~= -1 then
      Modding.DisableMod(modId, modVersion)
      print("Disabled: " .. modName .. " (" .. modId .. ", " .. modVersion .. ")")
    end
  end

  print("Activating enabled mods...")
  Modding.ActivateEnabledMods()
end

function onEndFrame()
  if modActivating > 0 and os.time() > modActivating + 2 then
    print("Trying to activate the mods...");
    activateMods();
    modActivating = 0;
    Automation.SetEventFunction("EndFrame", nil);
  end
end

Events.AfterModsActivate.Add(function()
  if (modActivating == -1) then
    print("Vanilla game activated!");
    modActivating = os.time();
    Automation.SetEventFunction("EndFrame", onEndFrame);
    return
  elseif (modActivated == -1) then
    print("Custom mods activated!");
    modActivated = os.time();
    -- Shadow Modding only in MainMenu. Leave Civ's shared read-only API intact.
    local ok, err = pcall(function()
      for _, env in pairs(debug.getregistry()._LOADED._G.Threads) do
        if env.StateName == "MainMenu" then
          local api = env.Modding
          local original = api.ActivateDLC
          local function vdActive()
            for _, mod in ipairs(api.GetActivatedMods()) do
              if string.lower(mod.ID) == "04c67ca5-d408-4b9e-be1b-bbc00e67fd8e" then return true end
            end
            return false
          end
          local proxy = setmetatable({}, {__index = api})
          function proxy.ActivateDLC(...)
            local caller = debug.getinfo and debug.getinfo(2, "S")
            if select("#", ...) == 0 and caller and caller.source:lower():match("mainmenu%.lua$") then
              local checked, active = pcall(vdActive)
              if checked and active then
                print("[VDProxy] skipped MainMenu reset")
                return
              end
            end
            return original(...)
          end
          env.Modding = proxy
          print("[VDProxy] armed for repeated MainMenu returns")
          return
        end
      end
      print("[VDProxy] MainMenu not found")
    end)
    if not ok then print("[VDProxy] failed: " .. tostring(err)) end

  end
end)
