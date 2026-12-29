Unicode true
!define APP "Rocket Chat NSH"
!define EXE "${APP}.exe"
!define REMOVE "Software\Microsoft\Windows\CurrentVersion\Uninstall\io.github.ywenhao.rocketchatnsh"
!define MULTIUSER_EXECUTIONLEVEL Highest
!define MULTIUSER_MUI
!define MULTIUSER_INSTALLMODE_COMMANDLINE
!define MULTIUSER_INSTALLMODE_DEFAULT_CURRENTUSER
!define MULTIUSER_INSTALLMODE_INSTDIR "${APP}"
!define MULTIUSER_INSTALLMODE_INSTDIR_REGISTRY_KEY "${REMOVE}"
!define MULTIUSER_INSTALLMODE_INSTDIR_REGISTRY_VALUENAME InstallLocation
!define MULTIUSER_USE_PROGRAMFILES64
!include "MUI2.nsh"
!include "MultiUser.nsh"
!include "x64.nsh"

Name "${APP}"
OutFile "${OUTPUT}"
Icon "${PAYLOAD}/nsh/icon.ico"
UninstallIcon "${PAYLOAD}/nsh/icon.ico"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${APP}"
VIAddVersionKey "FileDescription" "${APP} Installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Rocket Chat NSH contributors"
SetCompressor /SOLID lzma
!ifdef SIGN_COMMAND
  !uninstfinalize '${SIGN_COMMAND} "%1"' = 0
!endif

!insertmacro MULTIUSER_PAGE_INSTALLMODE
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "This installer requires 64-bit Windows." /SD IDOK
    Abort
  ${EndIf}
  SetRegView 64
  StrCpy $9 "$INSTDIR"
  !insertmacro MULTIUSER_INIT
  ${If} $9 != ""
    StrCpy $INSTDIR "$9"
  ${EndIf}
FunctionEnd

Function un.onInit
  SetRegView 64
  !insertmacro MULTIUSER_UNINIT
FunctionEnd

Section "Install"
  SetOutPath "$INSTDIR\app"
  File /r "${PAYLOAD}/*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortCut "$SMPROGRAMS\${APP}.lnk" "$INSTDIR\app\${EXE}"
  CreateShortCut "$DESKTOP\${APP}.lnk" "$INSTDIR\app\${EXE}"
  WriteRegStr SHCTX "${REMOVE}" "DisplayName" "${APP}"
  WriteRegStr SHCTX "${REMOVE}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${REMOVE}" "InstallLocation" "$INSTDIR"
  WriteRegStr SHCTX "${REMOVE}" "DisplayIcon" "$INSTDIR\app\${EXE}"
  WriteRegStr SHCTX "${REMOVE}" "UninstallString" '"$INSTDIR\Uninstall.exe" /$MultiUser.InstallMode'
  WriteRegStr SHCTX "${REMOVE}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /$MultiUser.InstallMode /S'
  WriteRegDWORD SHCTX "${REMOVE}" "NoModify" 1
  WriteRegDWORD SHCTX "${REMOVE}" "NoRepair" 1
  ReadRegStr $0 SHCTX "Software\Classes\rocketchat\shell\open\command" ""
  ${If} $0 == ""
    WriteRegStr SHCTX "Software\Classes\rocketchat" "" "URL:Rocket Chat NSH"
    WriteRegStr SHCTX "Software\Classes\rocketchat" "URL Protocol" ""
    WriteRegStr SHCTX "Software\Classes\rocketchat\shell\open\command" "" '"$INSTDIR\app\${EXE}" "%1"'
  ${EndIf}
SectionEnd

Section "Uninstall"
  ReadRegStr $0 SHCTX "Software\Classes\rocketchat\shell\open\command" ""
  ${If} $0 == '"$INSTDIR\app\${EXE}" "%1"'
    DeleteRegKey SHCTX "Software\Classes\rocketchat"
  ${EndIf}
  DeleteRegKey SHCTX "${REMOVE}"
  Delete "$SMPROGRAMS\${APP}.lnk"
  Delete "$DESKTOP\${APP}.lnk"
  ; Only delete files that belong to this product, including in custom directories.
  Delete "$INSTDIR\app\${EXE}"
  Delete "$INSTDIR\app\nsh\assets\assets\icon.png"
  Delete "$INSTDIR\app\nsh\assets\rc-native.exe"
  Delete "$INSTDIR\app\nsh\assets\nsh-updater.json"
  Delete "$INSTDIR\app\nsh\app.json"
  Delete "$INSTDIR\app\nsh\bundle.nshc"
  Delete "$INSTDIR\app\nsh\capabilities.json"
  Delete "$INSTDIR\app\nsh\icon.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR\app\nsh\assets\assets"
  RMDir "$INSTDIR\app\nsh\assets"
  RMDir "$INSTDIR\app\nsh"
  RMDir "$INSTDIR\app"
  RMDir "$INSTDIR"
SectionEnd
