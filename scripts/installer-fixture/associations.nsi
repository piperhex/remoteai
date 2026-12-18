Unicode true
!include "LogicLib.nsh"
RequestExecutionLevel user
Name "Association fixture"
OutFile "@output@"
SilentInstall silent
!define CSW_ASSOC_ROOT "@registry@"
!include "@associations@"
; Tauri includes installer hooks before it defines the executable name.
!define MAINBINARYNAME "csw"

!macro Check key name expected
  ClearErrors
  ReadRegStr $0 SHCTX "${CSW_ASSOC_ROOT}\${key}" "${name}"
  ${If} ${Errors}
  ${OrIf} $0 != '${expected}'
    SetErrorLevel ${__LINE__}
    Quit
  ${EndIf}
!macroend

!macro CheckFile ext progId
  !insertmacro Check "Classes\.${ext}\OpenWithProgids" "RemoteAI.${progId}" ""
  !insertmacro Check "Clients\StartMenuInternet\RemoteAI\Capabilities\FileAssociations" ".${ext}" "RemoteAI.${progId}"
  !insertmacro Check "Classes\RemoteAI.${progId}\shell\open\command" "" '"$INSTDIR\csw.exe" --open-file "%1"'
!macroend

Section
  SetShellVarContext current
  StrCpy $INSTDIR "@directory@\Remote AI"
  WriteRegStr SHCTX "${CSW_ASSOC_ROOT}\Classes\.md" "" "Other.Markdown"
  WriteRegStr SHCTX "${CSW_ASSOC_ROOT}\Classes\.md\OpenWithProgids" "Other.Markdown" ""
  WriteRegStr SHCTX "${CSW_ASSOC_ROOT}\Classes\https\shell\open\command" "" "Other.Browser"
  !insertmacro CswRegisterAssociations
  !insertmacro CheckFile md Markdown
  !insertmacro CheckFile rmind MindMap
  !insertmacro CheckFile xmind Xmind
  !insertmacro CheckFile xlsx Workbook
  !insertmacro CheckFile html HTML
  !insertmacro CheckFile htm HTML
  !insertmacro Check "Classes\RemoteAI.URL\shell\open\command" "" '"$INSTDIR\csw.exe" --open-url "%1"'
  !insertmacro Check "Classes\RemoteAI.URL" "URL Protocol" ""
  !insertmacro Check "RegisteredApplications" "Remote AI" "${CSW_ASSOC_ROOT}\Clients\StartMenuInternet\RemoteAI\Capabilities"
  !insertmacro Check "Clients\StartMenuInternet\RemoteAI\Capabilities\URLAssociations" "http" "RemoteAI.URL"
  !insertmacro Check "Clients\StartMenuInternet\RemoteAI\Capabilities\URLAssociations" "https" "RemoteAI.URL"
  !insertmacro Check "Classes\.md" "" "Other.Markdown"
  !insertmacro Check "Classes\https\shell\open\command" "" "Other.Browser"
  StrCpy $INSTDIR "@directory@\Old app"
  !insertmacro CswUnregisterAssociations
  StrCpy $INSTDIR "@directory@\Remote AI"
  !insertmacro CheckFile md Markdown
  !insertmacro CswUnregisterAssociations
  !insertmacro Check "Classes\.md" "" "Other.Markdown"
  !insertmacro Check "Classes\.md\OpenWithProgids" "Other.Markdown" ""
  !insertmacro Check "Classes\https\shell\open\command" "" "Other.Browser"
  ClearErrors
  ReadRegStr $0 SHCTX "${CSW_ASSOC_ROOT}\RegisteredApplications" "Remote AI"
  ${Unless} ${Errors}
    SetErrorLevel 2
    Quit
  ${EndUnless}
  ClearErrors
  ReadRegStr $0 SHCTX "${CSW_ASSOC_ROOT}\Classes\.md\OpenWithProgids" "RemoteAI.Markdown"
  ${Unless} ${Errors}
    SetErrorLevel 3
    Quit
  ${EndUnless}
SectionEnd
