@echo off
rem Makes the programs for all systems in the Lync folder. Needs Node and Lune.
rem The one for Macs with Apple chips does not start when it was made here, because only a Mac can sign it.
cd /d "%~dp0"

lune run Compile_Plugin.lua || (pause & exit /b 1)

cd Lync

call npm ci || (pause & exit /b 1)

call npx --yes pkg@5.8.1 package.json --no-bytecode --public-packages "*" --public || (pause & exit /b 1)

echo Build complete
pause
