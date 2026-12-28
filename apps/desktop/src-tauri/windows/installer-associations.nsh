; Register choices only. The shell owns default selection, including UserChoice.
!define /ifndef CSW_ASSOC_ROOT "Software"
!define CSW_CLASSES "${CSW_ASSOC_ROOT}\Classes"
!define CSW_CLIENT "${CSW_ASSOC_ROOT}\Clients\StartMenuInternet\RemoteAI"
!define CSW_CAP "${CSW_CLIENT}\Capabilities"
!define CSW_REGISTERED "${CSW_ASSOC_ROOT}\RegisteredApplications"

!macro CswProgId id title verb
  WriteRegStr SHCTX "${CSW_CLASSES}\RemoteAI.${id}" "" "${title}"
  WriteRegStr SHCTX "${CSW_CLASSES}\RemoteAI.${id}\DefaultIcon" "" "${CSW_EXE},0"
  WriteRegStr SHCTX "${CSW_CLASSES}\RemoteAI.${id}\shell\open\command" "" '${CSW_EXE} --open-${verb} "%1"'
!macroend

!macro CswOfferFile ext id
  WriteRegStr SHCTX "${CSW_CLASSES}\.${ext}\OpenWithProgids" "RemoteAI.${id}" ""
  WriteRegStr SHCTX "${CSW_CAP}\FileAssociations" ".${ext}" "RemoteAI.${id}"
!macroend

!macro CswRegisterAssociations
  !define CSW_EXE '$\"$INSTDIR\${MAINBINARYNAME}.exe$\"'
  !insertmacro CswProgId Markdown "Markdown" file
  !insertmacro CswProgId MindMap "Remote AI (.rmind)" file
  !insertmacro CswProgId Xmind "Xmind" file
  !insertmacro CswProgId Workbook "Excel (.xlsx)" file
  !insertmacro CswProgId HTML "HTML" file
  !insertmacro CswProgId PDF "PDF" file
  !insertmacro CswProgId URL "URL:Remote AI" url
  WriteRegStr SHCTX "${CSW_CLASSES}\RemoteAI.URL" "URL Protocol" ""
  !insertmacro CswOfferFile md Markdown
  !insertmacro CswOfferFile rmind MindMap
  !insertmacro CswOfferFile xmind Xmind
  !insertmacro CswOfferFile xlsx Workbook
  !insertmacro CswOfferFile htm HTML
  !insertmacro CswOfferFile html HTML
  !insertmacro CswOfferFile pdf PDF
  WriteRegStr SHCTX "${CSW_CLIENT}" "" "Remote AI"
  WriteRegStr SHCTX "${CSW_CLIENT}\DefaultIcon" "" "${CSW_EXE},0"
  WriteRegStr SHCTX "${CSW_CLIENT}\shell\open\command" "" "${CSW_EXE}"
  WriteRegStr SHCTX "${CSW_CAP}" "ApplicationName" "Remote AI"
  WriteRegStr SHCTX "${CSW_CAP}" "ApplicationDescription" "Remote AI"
  WriteRegStr SHCTX "${CSW_CAP}" "ApplicationIcon" "${CSW_EXE},0"
  WriteRegStr SHCTX "${CSW_CAP}\Startmenu" "StartMenuInternet" "RemoteAI"
  WriteRegStr SHCTX "${CSW_CAP}\URLAssociations" "http" "RemoteAI.URL"
  WriteRegStr SHCTX "${CSW_CAP}\URLAssociations" "https" "RemoteAI.URL"
  WriteRegStr SHCTX "${CSW_REGISTERED}" "Remote AI" "${CSW_CAP}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  !undef CSW_EXE
!macroend

!macro CswRemoveFile ext id
  DeleteRegValue SHCTX "${CSW_CLASSES}\.${ext}\OpenWithProgids" "RemoteAI.${id}"
  DeleteRegKey /ifempty SHCTX "${CSW_CLASSES}\.${ext}\OpenWithProgids"
  DeleteRegKey /ifempty SHCTX "${CSW_CLASSES}\.${ext}"
!macroend

!macro CswUnregisterAssociations
  ; An older uninstaller must not remove a newer installation in a different directory.
  Push $0
  ReadRegStr $0 SHCTX "${CSW_CLIENT}\shell\open\command" ""
  ${If} $0 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\"'
    DeleteRegValue SHCTX "${CSW_REGISTERED}" "Remote AI"
    DeleteRegKey SHCTX "${CSW_CLIENT}"
    !insertmacro CswRemoveFile md Markdown
    !insertmacro CswRemoveFile rmind MindMap
    !insertmacro CswRemoveFile xmind Xmind
    !insertmacro CswRemoveFile xlsx Workbook
    !insertmacro CswRemoveFile htm HTML
    !insertmacro CswRemoveFile html HTML
    !insertmacro CswRemoveFile pdf PDF
    DeleteRegKey SHCTX "${CSW_CLASSES}\RemoteAI.Markdown"
    DeleteRegKey SHCTX "${CSW_CLASSES}\RemoteAI.MindMap"
    DeleteRegKey SHCTX "${CSW_CLASSES}\RemoteAI.Xmind"
    DeleteRegKey SHCTX "${CSW_CLASSES}\RemoteAI.Workbook"
    DeleteRegKey SHCTX "${CSW_CLASSES}\RemoteAI.HTML"
    DeleteRegKey SHCTX "${CSW_CLASSES}\RemoteAI.PDF"
    DeleteRegKey SHCTX "${CSW_CLASSES}\RemoteAI.URL"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ${EndIf}
  Pop $0
!macroend
