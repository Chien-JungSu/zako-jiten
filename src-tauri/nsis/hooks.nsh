; ZAKO辞典：安裝程式外觀（tauri.conf.json 的 bundle.windows.nsis.installerHooks）。
;
; 範本 nsis/installer.nsi 在 !include MUI2.nsh 之後、所有頁面之前載入這個檔，所以這裡定義的 MUI_* 會被
; 第一個用到它的頁面吃掉（MUI 每個頁面巨集讀完就 !undef）：歡迎頁、資料夾頁、安裝進度頁、解除安裝確認頁
; 各只有一個，直接在這裡定義；完成頁在 NSIS_HOOK_PREFINISHPAGE 裡定義；解除安裝的進度頁與完成頁在
; ZAKO_UNINSTALL_PAGES 裡（範本「ZAKO辞典（3/4）」呼叫）。
; 文字放在 nsis/lang/*.nsh（$(zako…)），那兩個檔在 MUI_LANGUAGE 之後載入。
;
; 高 DPI：MUI 會把側邊圖與頁首圖拉伸到圖片框大小，125%、150% 縮放時會糊。這裡把 5 種倍率的 BMP
; （scripts/gen-installer-images.py 產生）都打包，顯示時依圖片框實際高度挑最接近的那張再放上去。

; ---- 配色：App 亮色主題（src/styles.css 的 --panel、--text）----
!define MUI_BGCOLOR "FFFFFF"
!define MUI_TEXTCOLOR "1E1F2B"
!define MUI_INSTFILESPAGE_PROGRESSBAR "smooth"
; 頁首圖放右邊（Windows 慣例），標題文字在左
!define MUI_HEADERIMAGE_RIGHT
; 取消安裝時先確認
!define MUI_ABORTWARNING
!define MUI_UNABORTWARNING

!define ZAKO_IMAGES "${TAURIDIR}\nsis\images"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${ZAKO_IMAGES}\sidebar-100.bmp"

; ---- 安裝：文案 ----
!define MUI_WELCOMEPAGE_TITLE "$(zakoWelcomeTitle)"
!define MUI_WELCOMEPAGE_TEXT "$(zakoWelcomeText)"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW ZakoSidebarShow
; 資料夾頁的頁首（MUI_PAGE_HEADER_* 會被下一個標準頁面吃掉，這裡的下一個就是資料夾頁）
!define MUI_PAGE_HEADER_TEXT "$(zakoDirTitle)"
!define MUI_PAGE_HEADER_SUBTEXT "$(zakoDirSub)"
!define MUI_DIRECTORYPAGE_TEXT_TOP "$(zakoDirText)"
!define MUI_INSTFILESPAGE_FINISHHEADER_TEXT "$(zakoInstDoneTitle)"
!define MUI_INSTFILESPAGE_FINISHHEADER_SUBTEXT "$(zakoInstDoneSub)"
!define MUI_INSTFILESPAGE_ABORTHEADER_TEXT "$(zakoInstAbortTitle)"
!define MUI_INSTFILESPAGE_ABORTHEADER_SUBTEXT "$(zakoInstAbortSub)"
!define MUI_CUSTOMFUNCTION_GUIINIT ZakoGuiInit

; ---- 解除安裝：確認頁文案（勾選框文字是 lang 檔的 deleteAppData）----
!define MUI_UNCONFIRMPAGE_TEXT_TOP "$(zakoUnConfirmText)"
!define MUI_CUSTOMFUNCTION_UNGUIINIT un.ZakoGuiInit
!define ZAKO_UNCONFIRM_SHOW un.ZakoConfirmShow

Var ZakoCtl
Var ZakoBase
Var ZakoScale
Var ZakoBmp
Var ZakoUnFinishText

; 依圖片框高度挑倍率。輸入 $ZakoCtl（控制項）、$ZakoBase（100% 時的高度），輸出 $ZakoScale。
!macro ZAKO_IMAGE_FUNCTIONS UN
  Function ${UN}ZakoPickScale
    Push $0
    Push $1
    Push $2
    System::Call "*(i 0, i 0, i 0, i 0) p .r0"
    System::Call "user32::GetClientRect(p $ZakoCtl, p r0)"
    System::Call "*$0(i, i, i, i .r1)"
    System::Free $0
    IntOp $1 $1 * 100
    ; 由小到大找第一個「100% 高度 × 倍率 ≥ 圖片框高度」的倍率，都不夠就用最大的
    StrCpy $ZakoScale 200
    ${ForEach} $2 100 175 + 25
      IntOp $0 $ZakoBase * $2
      IntOp $0 $0 + $ZakoBase ; 容許差 1 個 100% 像素，避免 99.x% 的四捨五入跳到下一級
      ${If} $0 >= $1
        StrCpy $ZakoScale $2
        ${Break}
      ${EndIf}
    ${Next}
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  Function ${UN}ZakoExtractImages
    InitPluginsDir
    File "/oname=$PLUGINSDIR\zako-sidebar-100.bmp" "${ZAKO_IMAGES}\sidebar-100.bmp"
    File "/oname=$PLUGINSDIR\zako-sidebar-125.bmp" "${ZAKO_IMAGES}\sidebar-125.bmp"
    File "/oname=$PLUGINSDIR\zako-sidebar-150.bmp" "${ZAKO_IMAGES}\sidebar-150.bmp"
    File "/oname=$PLUGINSDIR\zako-sidebar-175.bmp" "${ZAKO_IMAGES}\sidebar-175.bmp"
    File "/oname=$PLUGINSDIR\zako-sidebar-200.bmp" "${ZAKO_IMAGES}\sidebar-200.bmp"
    File "/oname=$PLUGINSDIR\zako-header-100.bmp" "${ZAKO_IMAGES}\header-100.bmp"
    File "/oname=$PLUGINSDIR\zako-header-125.bmp" "${ZAKO_IMAGES}\header-125.bmp"
    File "/oname=$PLUGINSDIR\zako-header-150.bmp" "${ZAKO_IMAGES}\header-150.bmp"
    File "/oname=$PLUGINSDIR\zako-header-175.bmp" "${ZAKO_IMAGES}\header-175.bmp"
    File "/oname=$PLUGINSDIR\zako-header-200.bmp" "${ZAKO_IMAGES}\header-200.bmp"
  FunctionEnd

  ; 視窗建立後：解出圖片，換上符合 DPI 的頁首圖（MUI 已經放了拉伸過的 100% 版）
  Function ${UN}ZakoGuiInit
    Call ${UN}ZakoExtractImages
    GetDlgItem $ZakoCtl $HWNDPARENT 1046
    StrCpy $ZakoBase 57
    Call ${UN}ZakoPickScale
    SetBrandingImage /IMGID=1046 /RESIZETOFIT "$PLUGINSDIR\zako-header-$ZakoScale.bmp"
  FunctionEnd

  ; 歡迎頁／完成頁顯示前：頁面裡第一個 Static 控制項就是 MUI 建的側邊圖框
  Function ${UN}ZakoSidebarShow
    FindWindow $ZakoCtl "#32770" "" $HWNDPARENT
    FindWindow $ZakoCtl "Static" "" $ZakoCtl
    StrCpy $ZakoBase 314
    Call ${UN}ZakoPickScale
    ${If} $ZakoBmp != ""
    ${AndIf} $ZakoBmp != 0
      ${NSD_FreeImage} $ZakoBmp
    ${EndIf}
    ${NSD_SetStretchedImage} $ZakoCtl "$PLUGINSDIR\zako-sidebar-$ZakoScale.bmp" $ZakoBmp
  FunctionEnd
!macroend
!insertmacro ZAKO_IMAGE_FUNCTIONS ""

; 解除安裝確認頁顯示前（範本「ZAKO辞典（4/4）」）：Tauri 的 un.ConfirmShow 把「刪除資料」勾選框固定放在
; 距頂端 100px，那是照預設字型算的；換成微軟正黑體後「解除安裝目錄」那一列變高，會和勾選框重疊。
; 這裡讓它照常建立，再把勾選框移到目錄欄下方、寬度拉滿。
Function un.ZakoConfirmShow
  Call un.ConfirmShow
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  FindWindow $0 "#32770" "" $HWNDPARENT
  GetDlgItem $1 $0 1000 ; 「解除安裝目錄」的欄位
  FindWindow $2 "Button" "$(deleteAppData)" $0
  ${If} $1 <> 0
  ${AndIf} $2 <> 0
    System::Call "*(i 0, i 0, i 0, i 0) p .r3"
    System::Call "user32::GetWindowRect(p r1, p r3)"
    System::Call "user32::MapWindowPoints(p 0, p r0, p r3, i 2)"
    System::Call "*$3(i, i .r4, i, i .r5)" ; 欄位的上、下緣
    IntOp $4 $5 - $4 ; 欄位高度，勾選框用同樣高度
    System::Call "user32::GetClientRect(p r0, p r3)"
    System::Call "*$3(i, i, i .r6, i)" ; 頁面寬度
    System::Free $3
    System::Call "user32::GetDpiForWindow(p r0) i .r3"
    ${If} $3 < 96
      StrCpy $3 96
    ${EndIf}
    IntOp $3 $3 * 12
    IntOp $3 $3 / 96
    IntOp $5 $5 + $3
    System::Call "user32::SetWindowPos(p r2, p 0, i 0, i r5, i r6, i r4, i 0x14)" ; SWP_NOZORDER | SWP_NOACTIVATE
  ${EndIf}
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; ---- 安裝完成頁（範本在 MUI_PAGE_FINISH 前插入）----
!macro NSIS_HOOK_PREFINISHPAGE
  !define MUI_FINISHPAGE_TITLE "$(zakoFinishTitle)"
  !define MUI_FINISHPAGE_TEXT "$(zakoFinishText)"
  !define MUI_FINISHPAGE_RUN_TEXT "$(zakoFinishRun)"
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW ZakoSidebarShow
  ; 完成頁沒有頁首，不會用到 MUI_PAGE_HEADER_*；下一個標準頁面是解除安裝確認頁
  !define MUI_PAGE_HEADER_TEXT "$(zakoUnConfirmTitle)"
  !define MUI_PAGE_HEADER_SUBTEXT "$(zakoUnConfirmSub)"
!macroend

; ---- 解除安裝的進度頁與完成頁（範本「ZAKO辞典（3/4）」在確認頁之後插入）----
!macro ZAKO_UNINSTALL_PAGES
  !insertmacro ZAKO_IMAGE_FUNCTIONS "un."

  !define MUI_PAGE_HEADER_TEXT "$(zakoUnRunTitle)"
  !define MUI_PAGE_HEADER_SUBTEXT "$(zakoUnRunSub)"
  !define /redef MUI_INSTFILESPAGE_FINISHHEADER_TEXT "$(zakoUnDoneTitle)"
  !define /redef MUI_INSTFILESPAGE_FINISHHEADER_SUBTEXT "$(zakoUnDoneSub)"
  !define /redef MUI_INSTFILESPAGE_ABORTHEADER_TEXT "$(zakoUnAbortTitle)"
  !define /redef MUI_INSTFILESPAGE_ABORTHEADER_SUBTEXT "$(zakoUnAbortSub)"
  !insertmacro MUI_UNPAGE_INSTFILES

  ; 完成頁只在使用者自己解除安裝時出現；App 內更新、安裝新版時就地執行的解除安裝、/P、/S 都直接結束
  Function un.ZakoFinishPre
    ${If} $PassiveMode = 1
    ${OrIf} $UpdateMode = 1
    ${OrIf} "$EXEDIR" == "$INSTDIR"
      Abort
    ${EndIf}
    ${If} $DeleteAppDataCheckboxState = 1
      StrCpy $ZakoUnFinishText "$(zakoUnFinishDeleted)"
    ${Else}
      StrCpy $ZakoUnFinishText "$(zakoUnFinishKept)"
    ${EndIf}
  FunctionEnd
  !define MUI_FINISHPAGE_TITLE "$(zakoUnFinishTitle)"
  !define MUI_FINISHPAGE_TEXT "$ZakoUnFinishText"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE un.ZakoFinishPre
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ZakoSidebarShow
  !insertmacro MUI_UNPAGE_FINISH
!macroend
