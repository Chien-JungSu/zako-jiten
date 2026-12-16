#!/usr/bin/env python3
"""產生安裝程式（NSIS）用的圖片：側邊大圖與頁首小圖，各 5 種縮放倍率。

  python3 scripts/gen-installer-images.py [字型檔]

- 需要 Pillow（pip install pillow）與一套含日文字形的粗體字型（預設 Noto Sans CJK Bold，
  Ubuntu 是 `apt install fonts-noto-cjk`；也可以把 .ttc/.otf 路徑當參數）。
- 來源：App 圖示 `src-tauri/icons/icon.png`；配色取自 `src/styles.css` 亮色主題
  （--panel #ffffff、--accent #ef6f68、--accent-soft #fde9e7、--text #1e1f2b）。
- 輸出到 `src-tauri/nsis/images/`，24 位元 BMP（NSIS 只吃 BMP）：
    sidebar-<倍率>.bmp  歡迎頁／完成頁左側（100% 是 164×314，MUI 規格）
    header-<倍率>.bmp   各頁右上角（100% 是 150×57，MUI 規格）
  倍率 100、125、150、175、200（Windows 的顯示縮放）。tauri.conf.json 的 sidebarImage／headerImage
  指向 100% 版；安裝時 `nsis/hooks.nsh` 依圖片框實際大小挑最接近的倍率，避免高 DPI 下被放大而糊掉。
- 圖裡只有 LOGO 與產品名稱「ZAKO辞典」，繁中與英文介面共用，不放其他語言相關文字。
"""
import os
import sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICON = os.path.join(ROOT, "src-tauri", "icons", "icon.png")
OUT = os.path.join(ROOT, "src-tauri", "nsis", "images")
FONT = sys.argv[1] if len(sys.argv) > 1 else "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"
FONT_INDEX = 0  # Noto Sans CJK 的 .ttc 第 0 個是 JP（「辞」用日文字形）

PANEL = (0xFF, 0xFF, 0xFF)
ACCENT = (0xEF, 0x6F, 0x68)
ACCENT_SOFT = (0xFD, 0xE9, 0xE7)
TEXT = (0x1E, 0x1F, 0x2B)
SCALES = [100, 125, 150, 175, 200]
SS = 4  # 超取樣倍數：先畫大再縮小，邊緣平滑


def logo():
    im = Image.open(ICON).convert("RGBA")
    return im.crop(im.getbbox())


def paste_fit(canvas, img, box):
    """把 img 等比縮放後置中貼進 box=(x, y, w, h)。"""
    x, y, w, h = box
    r = min(w / img.width, h / img.height)
    im = img.resize((max(1, round(img.width * r)), max(1, round(img.height * r))), Image.LANCZOS)
    canvas.alpha_composite(im, (round(x + (w - im.width) / 2), round(y + (h - im.height) / 2)))


def sidebar(scale):
    W, H = round(164 * scale / 100), round(314 * scale / 100)
    k = W * SS / 164  # 以 100% 版的座標設計，乘上 k 換算
    c = Image.new("RGBA", (W * SS, H * SS), ACCENT_SOFT + (255,))
    d = ImageDraw.Draw(c)
    # 白色圓角底板＋LOGO
    card = 112
    cx, cy = 82, 118
    d.rounded_rectangle(
        [(cx - card / 2) * k, (cy - card / 2) * k, (cx + card / 2) * k, (cy + card / 2) * k],
        radius=26 * k, fill=PANEL + (255,))
    paste_fit(c, logo(), ((cx - 46) * k, (cy - 46) * k, 92 * k, 92 * k))
    # 產品名稱
    font = ImageFont.truetype(FONT, round(22 * k), index=FONT_INDEX)
    name = "ZAKO辞典"
    l, t, r, b = d.textbbox((0, 0), name, font=font)
    d.text((82 * k - (r - l) / 2 - l, 204 * k - t), name, font=font, fill=TEXT + (255,))
    # 珊瑚色小膠囊（App 的強調色）
    d.rounded_rectangle([(82 - 14) * k, 242 * k, (82 + 14) * k, 246 * k], radius=2 * k, fill=ACCENT + (255,))
    return c.resize((W, H), Image.LANCZOS).convert("RGB")


def header(scale):
    W, H = round(150 * scale / 100), round(57 * scale / 100)
    k = W * SS / 150
    c = Image.new("RGBA", (W * SS, H * SS), PANEL + (255,))
    # LOGO 靠右，上下留白
    paste_fit(c, logo(), ((150 - 8 - 58) * k, 5 * k, 58 * k, 47 * k))
    return c.resize((W, H), Image.LANCZOS).convert("RGB")


def main():
    os.makedirs(OUT, exist_ok=True)
    for s in SCALES:
        sidebar(s).save(os.path.join(OUT, f"sidebar-{s}.bmp"))
        header(s).save(os.path.join(OUT, f"header-{s}.bmp"))
    print("已輸出到", os.path.relpath(OUT, ROOT))


if __name__ == "__main__":
    main()
