"""
宣传海报「四方之局」：俯看一张掼蛋牌桌，四方各一扇牌，中间一枚朱红「掼蛋」印。
竖版 1080×1920（按 2 倍画再缩小），用于朋友圈和微信群。

运行：python promo/poster/make_poster.py
需要：pip install pillow numpy qrcode；中文用 Windows 自带的华文中宋、华文楷体。
"""

import math
import random
from pathlib import Path

import numpy as np
import qrcode
from PIL import Image, ImageDraw, ImageFilter, ImageFont

OUT = Path(__file__).parent
URL = "https://game.520guandan.com"
K = 2  # 画的时候放大 2 倍
W, H = 1080, 1920

FONTS = Path.home() / ".claude/skills/canvas-design/canvas-fonts"
SONG = "C:/Windows/Fonts/STZHONGS.TTF"  # 华文中宋：标题、印章
KAI = "C:/Windows/Fonts/STKAITI.TTF"  # 华文楷体：小字
SUIT = "C:/Windows/Fonts/seguisym.ttf"  # 花色
RANK = "C:/Windows/Fonts/georgiab.ttf"  # 牌面数字
LATIN = str(FONTS / "IBMPlexSerif-Regular.ttf")  # 网址（数字是等高的，不会像 52o）

WOOD = (74, 46, 28)
WOOD_DARK = (40, 24, 14)
FELT = (31, 74, 58)
FELT_LIGHT = (44, 98, 77)
FELT_DARK = (19, 48, 37)
PAPER = (246, 239, 224)
PAPER_EDGE = (214, 200, 172)
INK = (42, 33, 27)
RED = (179, 38, 30)
SEAL = (176, 48, 40)
SEAL_TEXT = (251, 238, 224)
BRASS = (212, 173, 98)
BRASS_DIM = (150, 120, 70)
PARCH = (239, 230, 210)


def f(path, size):
    return ImageFont.truetype(path, int(size * K))


def P(*v):
    """1080 坐标系 → 实际像素"""
    return tuple(int(x * K) for x in v)


# ---------- 木纹背景 ----------
def wood_background():
    rng = np.random.default_rng(7)
    w, h = W * K, H * K
    x = np.linspace(0, 1, w)[None, :]
    y = np.linspace(0, 1, h)[:, None]
    # 竖向木纹：低频起伏 + 细纹 + 一点噪点
    warp = 0.02 * np.sin(y * 9 + 1.3) + 0.01 * np.sin(y * 23)
    grain = np.sin((x + warp) * 260) * 0.5 + np.sin((x + warp * 1.7) * 900) * 0.25
    noise = rng.normal(0, 0.12, (h, w))
    t = np.clip(0.55 + 0.18 * grain + noise * 0.4, 0, 1)
    base = np.array(WOOD_DARK)[None, None, :] + (np.array(WOOD) - np.array(WOOD_DARK))[None, None, :] * t[..., None]
    # 四周压暗
    vx, vy = (x - 0.5) * 1.1, (y - 0.48) * 0.9
    vign = np.clip(1 - (vx**2 + vy**2) * 1.4, 0.55, 1)
    img = (base * vign[..., None]).clip(0, 255).astype(np.uint8)
    return Image.fromarray(img, "RGB").convert("RGBA")


# ---------- 台呢 ----------
def felt(size):
    s = size * K
    rng = np.random.default_rng(3)
    yy, xx = np.mgrid[0:s, 0:s] / s
    d = np.sqrt((xx - 0.5) ** 2 + (yy - 0.46) ** 2) / 0.72
    t = np.clip(1 - d, 0, 1) ** 1.2
    col = np.array(FELT_DARK)[None, None, :] + (np.array(FELT_LIGHT) - np.array(FELT_DARK))[None, None, :] * t[..., None]
    # 呢面的细斜纹和颗粒
    weave = (np.sin((xx + yy) * s * 0.9) * 0.5 + 0.5) * 3
    col = col + weave[..., None] + rng.normal(0, 2.2, (s, s))[..., None]
    return Image.fromarray(col.clip(0, 255).astype(np.uint8), "RGB").convert("RGBA")


# ---------- 纸牌 ----------
def card(rank, suit, red, w=96, h=136):
    cw, ch = w * K, h * K
    img = Image.new("RGBA", (cw + 16, ch + 16), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    shadow = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle([8, 12, cw + 8, ch + 12], radius=12 * K, fill=(0, 0, 0, 110))
    img.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(5 * K)))
    d.rounded_rectangle([4, 4, cw + 4, ch + 4], radius=12 * K, fill=PAPER, outline=PAPER_EDGE, width=2 * K)
    d.rounded_rectangle([4 + 5 * K, 4 + 5 * K, cw + 4 - 5 * K, ch + 4 - 5 * K], radius=8 * K, outline=(232, 222, 200), width=1 * K)
    color = RED if red else INK
    d.text((4 + cw * 0.22, 4 + ch * 0.15), rank, font=f(RANK, h * 0.2), fill=color, anchor="mm")
    d.text((4 + cw * 0.22, 4 + ch * 0.32), suit, font=f(SUIT, h * 0.15), fill=color, anchor="mm")
    d.text((4 + cw * 0.62, 4 + ch * 0.66), suit, font=f(SUIT, h * 0.36), fill=color, anchor="mm")
    return img


def fan(cards, spread=11):
    """一扇牌：绕底部中心展开，朝上（之后再整体旋转到各个方向）"""
    imgs = [card(*c) for c in cards]
    cw, ch = imgs[0].size
    R = ch * 1.9  # 展开半径
    size = int(R * 2.2)
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    cx, cy = size / 2, size / 2 + R * 0.55
    n = len(imgs)
    for i, im in enumerate(imgs):
        ang = (i - (n - 1) / 2) * spread
        rot = im.rotate(-ang, resample=Image.BICUBIC, expand=True)
        rad = math.radians(ang)
        px = cx + math.sin(rad) * (R - ch / 2)
        py = cy - math.cos(rad) * (R - ch / 2)
        layer.alpha_composite(rot, (int(px - rot.width / 2), int(py - rot.height / 2)))
    return layer.crop(layer.getbbox())


# ---------- 印章 ----------
def seal_logo():
    w, h = 150 * K, 230 * K
    img = Image.new("RGBA", (w + 40, h + 40), (0, 0, 0, 0))
    sh = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([24, 28, w + 24, h + 28], radius=10 * K, fill=(0, 0, 0, 120))
    img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(8 * K)))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([20, 20, w + 20, h + 20], radius=10 * K, fill=SEAL)
    d.rounded_rectangle([20 + 9 * K, 20 + 9 * K, w + 20 - 9 * K, h + 20 - 9 * K], radius=5 * K, outline=(232, 170, 158), width=2 * K)
    ft = f(SONG, 80)
    d.text((20 + w / 2, 20 + h * 0.3), "掼", font=ft, fill=SEAL_TEXT, anchor="mm")
    d.text((20 + w / 2, 20 + h * 0.7), "蛋", font=ft, fill=SEAL_TEXT, anchor="mm")
    # 印泥不匀：边上随机掉一点色，像真的盖上去的
    rng = random.Random(11)
    for _ in range(140):
        x = 20 + rng.uniform(0, w)
        y = 20 + rng.uniform(0, h)
        edge = min(x - 20, w + 20 - x, y - 20, h + 20 - y)
        if edge < 14 * K and rng.random() < 0.7:
            r = rng.uniform(1, 3.2) * K
            d.ellipse([x - r, y - r, x + r, y + r], fill=(0, 0, 0, 0))
    return img.rotate(-4, resample=Image.BICUBIC, expand=True)


def dashed(d, a, b, color, width=2, dash=10, gap=8):
    (x1, y1), (x2, y2) = a, b
    length = math.hypot(x2 - x1, y2 - y1)
    ux, uy = (x2 - x1) / length, (y2 - y1) / length
    pos = 0
    while pos < length:
        e = min(pos + dash * K, length)
        d.line([(x1 + ux * pos, y1 + uy * pos), (x1 + ux * e, y1 + uy * e)], fill=color, width=width * K)
        pos = e + gap * K


def main():
    img = wood_background()
    d = ImageDraw.Draw(img)

    # ---- 顶部：一行楷体小字，两边细铜线 ----
    d.text(P(540, 150), "掼 蛋 网 页 版", font=f(KAI, 30), fill=BRASS, anchor="mm")
    d.line([P(330, 150), P(420, 150)], fill=BRASS_DIM, width=K)
    d.line([P(660, 150), P(750, 150)], fill=BRASS_DIM, width=K)

    # ---- 牌桌：木框 + 铜线镶边 + 台呢 ----
    T, S = 250, 840  # 台呢左上角 y、边长
    L = (W - S) / 2
    frame = Image.new("RGBA", img.size, (0, 0, 0, 0))
    fd = ImageDraw.Draw(frame)
    fd.rounded_rectangle([P(L - 34, T - 34), P(L + S + 34, T + S + 34)], radius=46 * K, fill=(0, 0, 0, 130))
    img.alpha_composite(frame.filter(ImageFilter.GaussianBlur(18 * K)))
    d.rounded_rectangle([P(L - 26, T - 26), P(L + S + 26, T + S + 26)], radius=40 * K, fill=WOOD_DARK)
    d.rounded_rectangle([P(L - 26, T - 26), P(L + S + 26, T + S + 26)], radius=40 * K, outline=(96, 62, 38), width=3 * K)
    mask = Image.new("L", (S * K, S * K), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, S * K - 1, S * K - 1], radius=24 * K, fill=255)
    img.paste(felt(S), P(L, T), mask)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([P(L - 8, T - 8), P(L + S + 8, T + S + 8)], radius=30 * K, outline=BRASS, width=2 * K)
    d.rounded_rectangle([P(L + 14, T + 14), P(L + S - 14, T + S - 14)], radius=14 * K, outline=(70, 120, 96), width=K)

    cx, cy = W / 2, T + S / 2

    # ---- 两条队伍轴线：对家是队友（上下一队、左右一队），轴线标上队名 ----
    dashed(d, P(cx, T + 62), P(cx, T + S - 62), BRASS_DIM)
    dashed(d, P(L + 62, cy), P(L + S - 62, cy), BRASS_DIM)
    d.ellipse([P(cx - 132, cy - 132), P(cx + 132, cy + 132)], outline=(78, 128, 104), width=K)

    # ---- 四扇牌，从四个座位朝向桌心；每家都是一手炸弹，自己这家有红桃 2（逢人配） ----
    hands = {
        "bottom": [("2", "♠", False), ("2", "♣", False), ("2", "♦", True), ("2", "♥", True)],
        "right": [("K", "♠", False), ("K", "♥", True), ("K", "♣", False), ("K", "♦", True)],
        "top": [("Q", "♦", True), ("Q", "♠", False), ("Q", "♥", True), ("Q", "♣", False)],
        "left": [("J", "♣", False), ("J", "♦", True), ("J", "♠", False), ("J", "♥", True)],
    }
    dist = 300  # 牌扇中心离桌心
    for pos, rot, ox, oy in [("bottom", 0, 0, dist), ("right", 90, dist, 0), ("top", 180, 0, -dist), ("left", -90, -dist, 0)]:
        fimg = fan(hands[pos])
        if rot:
            fimg = fimg.rotate(rot, resample=Image.BICUBIC, expand=True)
        img.alpha_composite(fimg, (int((cx + ox) * K - fimg.width / 2), int((cy + oy) * K - fimg.height / 2)))

    # ---- 座位编号：铜色小字，贴着台呢内沿 ----
    d = ImageDraw.Draw(img)
    num = f(SONG, 22)
    for text, x, y in [("一", cx, T + S - 40), ("二", L + S - 40, cy), ("三", cx, T + 40), ("四", L + 40, cy)]:
        d.text(P(x, y), text, font=num, fill=BRASS, anchor="mm")
    small = f(KAI, 19)
    d.text(P(cx + 22, T + S / 2 + 175), "队友", font=small, fill=(150, 175, 160), anchor="lm")
    d.text(P(cx + 175, cy - 18), "队友", font=small, fill=(150, 175, 160), anchor="mm")

    # ---- 桌心的印 ----
    logo = seal_logo()
    img.alpha_composite(logo, (int(cx * K - logo.width / 2), int(cy * K - logo.height / 2)))

    # ---- 标语 ----
    d = ImageDraw.Draw(img)
    d.text(P(540, 1268), "约上三位朋友", font=f(SONG, 74), fill=PARCH, anchor="mm")
    d.text(P(540, 1392), "开一桌", font=f(SONG, 128), fill=PARCH, anchor="mm")
    # 「开一桌」后面落一枚小红点，像句读
    d.ellipse([P(752, 1418), P(768, 1434)], fill=SEAL)

    d.line([P(380, 1488), P(700, 1488)], fill=BRASS_DIM, width=K)
    d.text(P(540, 1526), "四人在线  打开网页就能玩  也可以和机器人打", font=f(KAI, 26), fill=(214, 196, 160), anchor="mm")

    # ---- 二维码：放在一张小纸片上 ----
    qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, box_size=10, border=1)
    qr.add_data(URL)
    qr.make(fit=True)
    q = qr.make_image(fill_color=INK, back_color=PAPER).convert("RGBA")
    qs = 190 * K
    q = q.resize((qs, qs), Image.NEAREST)
    pad = 16 * K
    card_box = [P(540 - 111, 1578)[0], P(0, 1578)[1], P(540 + 111, 0)[0], P(0, 1578 + 222)[1]]
    sh = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([card_box[0] + 6 * K, card_box[1] + 10 * K, card_box[2] + 6 * K, card_box[3] + 10 * K], radius=14 * K, fill=(0, 0, 0, 120))
    img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(8 * K)))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle(card_box, radius=14 * K, fill=PAPER, outline=PAPER_EDGE, width=2 * K)
    img.alpha_composite(q, (card_box[0] + pad, card_box[1] + pad))

    # ---- 网址 ----
    d = ImageDraw.Draw(img)
    d.text(P(540, 1846), "game.520guandan.com", font=f(LATIN, 30), fill=BRASS, anchor="mm")

    out = img.convert("RGB").resize((W, H), Image.LANCZOS)
    out.save(OUT / "约上三位朋友-开一桌.png", optimize=True)
    print("saved", OUT / "约上三位朋友-开一桌.png")


if __name__ == "__main__":
    main()
