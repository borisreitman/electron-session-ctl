@echo off
rem Global wrapper for electron-session-ctl on Windows: run it from any directory.
rem
rem Install:  copy doc\electron-session-ctl.cmd "%LOCALAPPDATA%\Microsoft\WindowsApps\"
rem Then set ELECTRON_SESSION_CTL_ROOT, or the line below, if your copy is somewhere else.
setlocal
if not defined ELECTRON_SESSION_CTL_ROOT set "ELECTRON_SESSION_CTL_ROOT=%USERPROFILE%\Downloads\electron-session-ctl"
if not exist "%ELECTRON_SESSION_CTL_ROOT%\cli\cli.js" (
    echo electron-session-ctl: repository not found at %ELECTRON_SESSION_CTL_ROOT% 1>&2
    exit /b 1
)
node "%ELECTRON_SESSION_CTL_ROOT%\cli\cli.js" %*
