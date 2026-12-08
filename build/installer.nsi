; Установщик Electron Browser (NSIS 3, Unicode)
; Сборка:  makensis -DVERSION=1.0.0 -DSRC=dist/win-unpacked -DOUT=dist/Nova-Setup.exe build/installer.nsi
Unicode true
SetCompressor /SOLID lzma
SetCompressorDictSize 64
ManifestDPIAware true
RequestExecutionLevel user

!ifndef VERSION
  !define VERSION "1.0.0"
!endif
!ifndef SRC
  !define SRC "..\dist\win-unpacked"
!endif
!ifndef OUT
  !define OUT "..\dist\Electron-Setup-${VERSION}.exe"
!endif

!define APPNAME "Electron"
!define COMPANY "Electron"
!define EXE "Electron.exe"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ElectronBrowser"

Name "${APPNAME} ${VERSION}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\Electron"
InstallDirRegKey HKCU "Software\ElectronBrowser" "InstallDir"
BrandingText "Electron Browser ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1049 "ProductName" "Electron Browser"
VIAddVersionKey /LANG=1049 "FileDescription" "Установщик Electron Browser"
VIAddVersionKey /LANG=1049 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1049 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1049 "CompanyName" "${COMPANY}"
VIAddVersionKey /LANG=1049 "LegalCopyright" "© Electron"

!include "MUI2.nsh"
!include "FileFunc.nsh"

!define MUI_ICON "electron.ico"
!define MUI_UNICON "electron.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Установка Electron Browser"
!define MUI_WELCOMEPAGE_TEXT "Electron — быстрый браузер на Chromium со встроенным VPN, блокировкой рекламы, защитой от опасных сайтов и скачиванием видео.$\r$\n$\r$\nМастер установит Electron ${VERSION} на этот компьютер. Права администратора не нужны.$\r$\n$\r$\nНажмите «Далее», чтобы продолжить."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Запустить Electron"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "Russian"

Section "Electron Browser" SecMain
  SectionIn RO
  ; закрыть запущенный Nova, иначе файлы заняты
  nsExec::Exec 'taskkill /F /IM ${EXE}'
  nsExec::Exec 'taskkill /F /IM xray.exe'
  nsExec::Exec 'taskkill /F /IM yt-dlp.exe'
  Sleep 500

  SetOutPath "$INSTDIR"
  RMDir /r "$INSTDIR\resources"
  File /r "${SRC}\*.*"
  File "electron.ico"

  WriteUninstaller "$INSTDIR\Uninstall Electron.exe"

  CreateDirectory "$SMPROGRAMS\Electron"
  CreateShortcut "$SMPROGRAMS\Electron\Electron.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\electron.ico" 0
  CreateShortcut "$SMPROGRAMS\Electron\Удалить Electron.lnk" "$INSTDIR\Uninstall Electron.exe" "" "$INSTDIR\electron.ico" 0

  WriteRegStr HKCU "Software\ElectronBrowser" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "Electron Browser"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${COMPANY}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\electron.ico"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall Electron.exe"'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" $0
SectionEnd

Section "Ярлык на рабочем столе" SecDesktop
  CreateShortcut "$DESKTOP\Electron.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\electron.ico" 0
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecMain} "Сам браузер Electron со встроенным VPN."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecDesktop} "Значок Electron на рабочем столе."
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Section "Uninstall"
  nsExec::Exec 'taskkill /F /IM ${EXE}'
  nsExec::Exec 'taskkill /F /IM xray.exe'
  nsExec::Exec 'taskkill /F /IM yt-dlp.exe'
  Sleep 500
  Delete "$DESKTOP\Electron.lnk"
  RMDir /r "$SMPROGRAMS\Electron"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "Software\ElectronBrowser"
  ; закладки, история и ключи VPN (AppData\Roaming\Nova) остаются — на случай переустановки
SectionEnd
