# 安裝程式外觀的實機截圖（CI 的「安裝與解除安裝視窗截圖」步驟用，也可以在自己的 Windows 上跑）。
#
#   powershell -File scripts/installer-screens.ps1 -Setup <安裝檔> -Out <截圖資料夾>
#
# 走一遍：全新安裝（歡迎、資料夾、安裝完成、完成頁）→ 確認 App 有啟動 → 解除安裝並「保留資料」
# （確認頁、取消勾選後、完成頁）→ 確認資料夾還在、程式已刪。用 PrintWindow 截視窗，按鈕用 BM_CLICK，
# 不需要前景視窗。安裝程式的語言跟系統介面語言（CI 是英文）。
param(
  [Parameter(Mandatory)] [string] $Setup,
  [Parameter(Mandatory)] [string] $Out,
  [string] $Identifier = "tw.su.zakojiten"
)
$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force $Out | Out-Null

# 用 Windows PowerShell 5.1（.NET Framework）跑：PowerShell 7 的 Add-Type 編譯 Bitmap 要追一串內部組件
# （System.Drawing.Common、Primitives、System.Private.Windows.GdiPlus…），CI 實測編不過。
# 檔案存成 UTF-8 BOM，5.1 才不會把中文當成 ANSI。
if ($PSVersionTable.PSEdition -eq "Core") { throw "請用 Windows PowerShell 5.1 執行（powershell -File …），不要用 pwsh" }
Add-Type -ReferencedAssemblies System.Drawing, System.Windows.Forms @"
using System;
using System.Text;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public static class ZakoWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, int m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  public static string Text(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
  static string Cls(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
  // 標題含 key 的可見精靈視窗
  public static IntPtr Find(string key) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      if (IsWindowVisible(h) && Cls(h) == "#32770" && Text(h).Contains(key)) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  // 子孫控制項中文字以 prefix 開頭的按鈕
  public static IntPtr FindButton(IntPtr top, string prefix) {
    IntPtr found = IntPtr.Zero;
    EnumChildWindows(top, (h, l) => {
      if (Cls(h) == "Button" && Text(h).StartsWith(prefix)) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static bool IsChecked(IntPtr h) { return SendMessage(h, 0x00F0, IntPtr.Zero, IntPtr.Zero) == (IntPtr)1; }
  // 勾選框用 SendMessage（要馬上讀到新狀態）；換頁按鈕用 PostMessage，換頁或開 App 時 UI 執行緒忙，SendMessage 會卡住
  public static void Click(IntPtr h) { SendMessage(h, 0x00F5, IntPtr.Zero, IntPtr.Zero); }
  // 換頁：對精靈視窗送 WM_COMMAND（按鈕 ID、BN_CLICKED），不模擬滑鼠，視窗不在前景也有效（CI 實測 BM_CLICK 按「完成」沒反應）
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
  public static void Press(IntPtr h) { PostMessage(GetParent(h), 0x0111, (IntPtr)GetDlgCtrlID(h), h); }
  // 出錯時截整個螢幕，看是不是跳出了其他視窗
  public static void Screen(string path) {
    var b = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
    using (var bmp = new Bitmap(b.Width, b.Height)) {
      using (var g = Graphics.FromImage(bmp)) { g.CopyFromScreen(b.Location, Point.Empty, b.Size); }
      bmp.Save(path, ImageFormat.Png);
    }
  }
  public static void Shot(IntPtr h, string path) {
    RECT r; GetWindowRect(h, out r);
    using (var bmp = new Bitmap(r.R - r.L, r.B - r.T)) {
      using (var g = Graphics.FromImage(bmp)) {
        var dc = g.GetHdc(); PrintWindow(h, dc, 2); g.ReleaseHdc(dc);
      }
      bmp.Save(path, ImageFormat.Png);
    }
  }
}
"@

function Wait-Until([scriptblock] $Cond, [string] $What, [int] $Seconds = 60) {
  for ($i = 0; $i -lt $Seconds * 4; $i++) { $v = & $Cond; if ($v) { return $v }; Start-Sleep -Milliseconds 250 }
  try { [ZakoWin]::Screen((Join-Path $Out "error-screen.png")) } catch {}
  throw "等不到：$What"
}
function Shot([IntPtr] $h, [string] $name) {
  Start-Sleep -Milliseconds 600 # 等頁面畫完
  [ZakoWin]::Shot($h, (Join-Path $Out "$name.png")); "截圖：$name"
}
# 按「下一步／安裝／完成」（ID 1），等它可以按再按
function Next([IntPtr] $h) {
  $btn = [ZakoWin]::GetDlgItem($h, 1)
  Wait-Until { [ZakoWin]::IsWindowEnabled($btn) } "下一步按鈕可以按" | Out-Null
  [ZakoWin]::Press($btn)
  Start-Sleep -Milliseconds 400
}

# ---- 全新安裝 ----
$p = Start-Process $Setup -PassThru
$w = Wait-Until { $h = [ZakoWin]::Find("ZAKO"); if ($h -ne [IntPtr]::Zero) { $h } } "安裝程式視窗"
"視窗標題：$([ZakoWin]::Text($w))"
Shot $w "install-1-welcome"; Next $w
Shot $w "install-2-folder"; Next $w
# 安裝進度頁：等「下一步」可以按（安裝完成）
Start-Sleep 1; Shot $w "install-3-progress"
Wait-Until { [ZakoWin]::IsWindowEnabled([ZakoWin]::GetDlgItem($w, 1)) } "安裝完成" 180 | Out-Null
Shot $w "install-4-done"; Next $w
Shot $w "install-5-finish"
Next $w # 完成（預設勾選「現在開啟」）
$p.WaitForExit(60000) | Out-Null

$key = Get-ChildItem HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall | Get-ItemProperty | Where-Object { $_.DisplayName -like "ZAKO*" } | Select-Object -First 1
$dir = $key.InstallLocation.Trim('"')
$app = Wait-Until { Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($dir) } | Select-Object -First 1 } "App 啟動" 30
"App 已啟動：$($app.Path)"
Start-Sleep 8 # 讓 App 建好資料夾
Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($dir) } | Stop-Process -Force
Start-Sleep 2
$data = Join-Path $env:APPDATA $Identifier
New-Item -ItemType Directory -Force $data | Out-Null
Set-Content (Join-Path $data "keep-me.txt") "保留資料測試"

# ---- 解除安裝，保留資料 ----
Start-Process (Join-Path $dir "uninstall.exe")
$u = Wait-Until { $h = [ZakoWin]::Find("ZAKO"); if ($h -ne [IntPtr]::Zero) { $h } } "解除安裝視窗"
"視窗標題：$([ZakoWin]::Text($u))"
Shot $u "uninstall-1-confirm"
$box = Wait-Until { $b = [ZakoWin]::FindButton($u, "Also delete"); if ($b -eq [IntPtr]::Zero) { $b = [ZakoWin]::FindButton($u, "同時刪除") }; if ($b -ne [IntPtr]::Zero) { $b } } "刪除資料勾選框"
if (-not [ZakoWin]::IsChecked($box)) { throw "使用者自己解除安裝時，刪除資料應該預設勾選" }
[ZakoWin]::Click($box)
if ([ZakoWin]::IsChecked($box)) { throw "勾選框取消不了" }
Shot $u "uninstall-2-keep"; Next $u
Start-Sleep 1; Shot $u "uninstall-3-progress"
# 完成頁：側邊圖頁面出現後「完成」可以按
Wait-Until { [ZakoWin]::Text([ZakoWin]::GetDlgItem($u, 1)) -match "Finish|完成" } "解除安裝完成頁" 120 | Out-Null
Shot $u "uninstall-4-finish"; Next $u
Wait-Until { [ZakoWin]::Find("ZAKO") -eq [IntPtr]::Zero } "解除安裝視窗關閉" | Out-Null

$fail = @()
if (-not (Test-Path (Join-Path $data "keep-me.txt"))) { $fail += "選了保留，資料卻被刪了" }
if (Test-Path (Join-Path $dir "zako-jiten*.exe")) { $fail += "執行檔還在" }
if (Get-ChildItem HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall | Get-ItemProperty | Where-Object { $_.DisplayName -like "ZAKO*" }) { $fail += "解除安裝登錄還在" }
if (Test-Path (Join-Path ([Environment]::GetFolderPath("Desktop")) "ZAKO*.lnk")) { $fail += "桌面捷徑還在" }
if ($fail.Count) { throw ($fail -join "；") }
Remove-Item -Recurse -Force $data
"安裝／保留資料的解除安裝流程檢查通過"
