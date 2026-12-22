@echo off
:: Write the previous command's exit code to VOX_SERVICE_EXIT_FILE.
> "%VOX_SERVICE_EXIT_FILE%" echo %errorlevel%
