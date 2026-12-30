@echo off
rem Builds native\build\printinfo.exe with Visual Studio's C compiler (the
rem Build Tools are enough). Run from anywhere: npm run native.
setlocal EnableDelayedExpansion
set "HERE=%~dp0"
set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
set "VS="
for /f "usebackq delims=" %%i in (`"!VSWHERE!" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VS=%%i"
if not defined VS (
  echo No Visual Studio C compiler found. Install the Build Tools with "Desktop development with C++".
  exit /b 1
)
rem vcvars64 looks for vswhere on the PATH itself and complains when it isn't; it still works.
call "!VS!\VC\Auxiliary\Build\vcvars64.bat" >nul 2>nul || exit /b 1
if not exist "%HERE%build" mkdir "%HERE%build"
cl /nologo /O2 /W3 /utf-8 /Fe"%HERE%build\printinfo.exe" /Fo"%HERE%build\\" "%HERE%printinfo.c" winspool.lib gdi32.lib || exit /b 1
del "%HERE%build\printinfo.obj" 2>nul
echo Built %HERE%build\printinfo.exe
