-- Asks the player to confirm quitting to the desktop, in the main menu and in a game.
-- Vox Deorum: Civ V's own file with one added call in OnYes, because Civ V has no event
-- for a confirmed quit. Lua/VoxDeorumLeaveGame.lua listens for it during a game.
-------------------------------------------------
-- Main Menu
-------------------------------------------------

-------------------------------------------------
-- Exit Button Handler
-------------------------------------------------
function OnExitGame()
    --UIManager:QueuePopup( ContextPtr, PopupPriority.eUtmost );
	UIManager:PushModal( ContextPtr );
end
Events.UserRequestClose.Add( OnExitGame );

----------------------------------------------------------------        
----------------------------------------------------------------
function OnYes( )
	--UIManager:DequeuePopup( ContextPtr );
	UIManager:PopModal( ContextPtr );
	-- Vox Deorum: Report the confirmed quit. The pcall lets the game quit even if a listener fails.
	pcall(LuaEvents.VoxDeorumQuitGame);
	UI.ExitGame();
end
Controls.Yes:RegisterCallback( Mouse.eLClick, OnYes );


----------------------------------------------------------------        
----------------------------------------------------------------
function OnNo( )
	UIManager:PopModal( ContextPtr );
end
Controls.No:RegisterCallback( Mouse.eLClick, OnNo );

----------------------------------------------------------------  
----------------------------------------------------------------        
function OnShowHide( isHide, isInit )
	
	if(not isHide) then
	
		-- Update key depending on whether or not we're in a game.
		local inGame = ContextPtr:LookUpControl("/InGame");
		local bIsInGame = (inGame ~= nil);
		
		Controls.Message:LocalizeAndSetText(bIsInGame and "TXT_KEY_MENU_RETURN_EXIT_WARN" or "TXT_KEY_MENU_EXIT_WARN" );
	end	
end
ContextPtr:SetShowHideHandler( OnShowHide );


----------------------------------------------------------------        
----------------------------------------------------------------        
function InputHandler( uiMsg, wParam, lParam )
    if uiMsg == KeyEvents.KeyDown then
        if wParam == Keys.VK_ESCAPE then
            OnNo()
        end
    end
    return true;
end
ContextPtr:SetInputHandler( InputHandler );
