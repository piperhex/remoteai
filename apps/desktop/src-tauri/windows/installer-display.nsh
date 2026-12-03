!include "${__FILEDIR__}\display-copy.nsh"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW CswDisplayChoice
!define MUI_CUSTOMFUNCTION_GUIINIT CswDisplayChild
!define CSW_DISPLAY_CHILD "/REMOTEAI-DISPLAY-DRIVER-ONLY"
!define CSW_DISPLAY_HELPER "${__FILEDIR__}\..\resources\remote-desktop\runtime\desktop-privacy.exe"
!insertmacro MUI_DEFAULT MUI_BGCOLOR "FFFFFF"
!insertmacro MUI_DEFAULT MUI_TEXTCOLOR "000000"

Var CswDisplaySelected
Var CswDisplayCheckbox
Var CswDisplayResult

Function CswDisplayChoice
  ${IfNot} ${IsNativeAMD64}
    Return
  ${EndIf}
  ${If} $CswDisplaySelected == ""
    StrCpy $CswDisplaySelected ${BST_CHECKED}
  ${EndIf}
  ${NSD_CreateCheckBox} 120u 142u 195u 14u "${CswDisplayLabel}"
  Pop $CswDisplayCheckbox
  ; Shorten MUI's 130-unit welcome text control to leave a separate area for this option.
  System::Call 'user32::GetParent(p $CswDisplayCheckbox) p.r1'
  FindWindow $2 "Static" "$(MUI_TEXT_WELCOME_INFO_TEXT)" $1
  System::Call '*(i, i, i, i) p.r3'
  System::Call 'user32::GetClientRect(p r2, p r3)'
  System::Call '*$3(i, i, i.r4, i.r5)'
  System::Free $3
  System::Call 'kernel32::MulDiv(i r5, i 92, i 130) i.r5'
  ; SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE keeps MUI's original placement.
  System::Call 'user32::SetWindowPos(p r2, p 0, i 0, i 0, i r4, i r5, i 0x16)'
  SetCtlColors $CswDisplayCheckbox "${MUI_TEXTCOLOR}" "${MUI_BGCOLOR}"
  ${NSD_SetState} $CswDisplayCheckbox $CswDisplaySelected
  ${NSD_OnClick} $CswDisplayCheckbox CswDisplayClicked
  ${NSD_CreateLabel} 131u 158u 183u 25u "${CswDisplayHint}"
  Pop $0
  SetCtlColors $0 "${MUI_TEXTCOLOR}" "${MUI_BGCOLOR}"
FunctionEnd

Function CswDisplayClicked
  Pop $CswDisplayCheckbox
  ${NSD_GetState} $CswDisplayCheckbox $CswDisplaySelected
FunctionEnd

; Elevated execution uses only the package payload in an administrator-owned path.
; Never run a helper from the per-user installation directory with elevated rights.
Function CswProvisionDisplay
  Push $OUTDIR
  SetOutPath "$PROGRAMFILES64"
  StrCpy $CswDisplayResult 1
  ClearErrors
  GetTempFileName $0 "$PROGRAMFILES64"
  IfErrors done
  ClearErrors
  File "/oname=$0" "${CSW_DISPLAY_HELPER}"
  IfErrors cleanup
  ExecWait '"$0" --provision-driver-interactive' $CswDisplayResult
  cleanup:
  Delete "$0"
  done:
  Pop $0
  SetOutPath "$0"
FunctionEnd

Function CswDisplayChild
  ${GetParameters} $0
  ${If} $0 == "${CSW_DISPLAY_CHILD}"
    StrCpy $CswDisplayResult 1
    ${If} ${IsNativeAMD64}
      Call CswProvisionDisplay
    ${EndIf}
    SetErrorLevel $CswDisplayResult
    Quit
  ${EndIf}
FunctionEnd

Function CswInstallDisplay
  ${If} $CswDisplaySelected != ${BST_CHECKED}
    Return
  ${EndIf}
  UserInfo::GetAccountType
  Pop $0
  ${If} $0 == "Admin"
    Call CswProvisionDisplay
  ${Else}
    ; The non-elevated probe avoids a UAC prompt when our device is already installed.
    StrCpy $CswDisplayResult 1
    ExecWait '"$INSTDIR\resources\remote-desktop\runtime\desktop-privacy.exe" --driver-status' $CswDisplayResult
    ${If} $CswDisplayResult = 2
      Push $OUTDIR
      SetOutPath "$PROGRAMFILES64"
      ClearErrors
      ExecShellWait "runas" "$EXEPATH" "${CSW_DISPLAY_CHILD}" SW_HIDE
      ${If} ${Errors}
        StrCpy $CswDisplayResult 1
      ${Else}
        ; ExecShellWait does not return the elevated process exit code.
        ExecWait '"$INSTDIR\resources\remote-desktop\runtime\desktop-privacy.exe" --driver-status' $CswDisplayResult
      ${EndIf}
      Pop $0
      SetOutPath "$0"
    ${EndIf}
  ${EndIf}
  ${If} $CswDisplayResult = 3010
    SetRebootFlag true
  ${ElseIf} $CswDisplayResult != 0
    MessageBox MB_OK|MB_ICONINFORMATION "${CswDisplaySkipped}"
  ${EndIf}
FunctionEnd
