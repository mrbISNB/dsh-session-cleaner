@echo off
setlocal
cd /d "%~dp0"
set "PS1=%~dp0DSH-Session-Manager.ps1"
if not exist "%PS1%" (
  echo ?????? DSH-Session-Manager.ps1??????????????
  pause
  exit /b 1
)
set "PWSH="
if exist "%ProgramFiles%\PowerShell\7\pwsh.exe" set "PWSH=%ProgramFiles%\PowerShell\7\pwsh.exe"
if exist "%LOCALAPPDATA%\Microsoft\PowerShell\7\pwsh.exe" set "PWSH=%LOCALAPPDATA%\Microsoft\PowerShell\7\pwsh.exe"
if defined PWSH goto usepwsh
start "" powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "%PS1%"
exit /b
:usepwsh
start "" "%PWSH%" -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "%PS1%"
exit /b