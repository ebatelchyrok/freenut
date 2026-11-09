!macro NSIS_HOOK_PREINSTALL
  IfFileExists "$INSTDIR\freenut-proxy.exe" 0 freenut_proxy_preinstall_done

  DetailPrint "Stopping FreeNut proxy workers before replacing application files"
  nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /F /T /IM "freenut-proxy.exe"'
  Pop $0
  Pop $1
  Sleep 1000
  Delete "$INSTDIR\freenut-proxy.exe"

  freenut_proxy_preinstall_done:
!macroend
