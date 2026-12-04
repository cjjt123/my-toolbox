@echo off
rem Builds My Toolbox's in-game caption add-on with Visual Studio's C++ tools (x64).
rem Output: vendor\ingame\mytoolbox_overlay.dll, inject.exe, and cctest.exe (the self test's stand-in game).
setlocal
set "VS=%ProgramFiles%\Microsoft Visual Studio\2022\Community"
call "%VS%\VC\Auxiliary\Build\vcvars64.bat" >nul || exit /b 1
cd /d "%~dp0"
if not exist "..\..\vendor\ingame" mkdir "..\..\vendor\ingame"
set OUT=..\..\vendor\ingame
cl /nologo /O2 /MT /EHsc /LD overlay.cpp /Fe:%OUT%\mytoolbox_overlay.dll /Fo:%TEMP%\ /link user32.lib || exit /b 1
cl /nologo /O2 /MT /EHsc inject.cpp /Fe:%OUT%\inject.exe /Fo:%TEMP%\ || exit /b 1
cl /nologo /O2 /MT /EHsc cctest.cpp /Fe:%OUT%\cctest.exe /Fo:%TEMP%\ || exit /b 1
del %OUT%\*.exp %OUT%\*.lib 2>nul
echo built
