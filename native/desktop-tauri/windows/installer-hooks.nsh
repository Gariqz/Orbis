; Stop only processes running from $INSTDIR before NSIS overwrites or deletes files.
!macro ORBIS_STOP_INSTDIR_PROCESSES
  Push $0
  System::Call 'kernel32::SetEnvironmentVariable(t "ORBIS_INSTALL_DIR", t "$INSTDIR")'
  nsExec::ExecToLog /TIMEOUT=15000 `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command "try { if ([string]::IsNullOrWhiteSpace($$env:ORBIS_INSTALL_DIR)) { exit 0 }; $$dir = [IO.Path]::GetFullPath($$env:ORBIS_INSTALL_DIR).TrimEnd('\') + '\'; $$procs = @(Get-CimInstance -ClassName Win32_Process | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$dir, [StringComparison]::OrdinalIgnoreCase) -and ([IO.Path]::GetFileName($$_.ExecutablePath).ToLowerInvariant() -in @('t3-code-tauri.exe','orbis.exe','node.exe','t3-resource-monitor.exe','openconsole.exe')) }); if ($$procs.Count -gt 0) { $$procs | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep -Milliseconds 800 } } catch { exit 0 }"`
  Pop $0
  System::Call 'kernel32::SetEnvironmentVariable(t "ORBIS_INSTALL_DIR", p 0)'
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro ORBIS_STOP_INSTDIR_PROCESSES
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro ORBIS_STOP_INSTDIR_PROCESSES
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\orbis" "" "URL:Orbis Protocol"
  WriteRegStr HKCU "Software\Classes\orbis" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\orbis\DefaultIcon" "" "$INSTDIR\t3-code-tauri.exe,0"
  WriteRegStr HKCU "Software\Classes\orbis\shell\open\command" "" '"$INSTDIR\t3-code-tauri.exe" "%1"'

  WriteRegStr HKCU "Software\Classes\t3code" "" "URL:T3 Code Protocol"
  WriteRegStr HKCU "Software\Classes\t3code" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\t3code\DefaultIcon" "" "$INSTDIR\t3-code-tauri.exe,0"
  WriteRegStr HKCU "Software\Classes\t3code\shell\open\command" "" '"$INSTDIR\t3-code-tauri.exe" "%1"'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\orbis"
  DeleteRegKey HKCU "Software\Classes\t3code"
!macroend
