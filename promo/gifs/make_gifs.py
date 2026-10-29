"""
掼蛋表情包 GIF：炮弹（4 张炸弹）、导弹（6 张以上炸弹）、天王炸（四王）。
风格和游戏一致：墨绿台呢、米白纸牌、朱红印章。

运行：python promo/gifs/make_gifs.py
需要：pip install pillow imageio numpy；字体用 Windows 自带的华文中宋、微软雅黑。
每一帧先按 2 倍大小画，再缩小，边缘更平滑。
"""

import math
import random
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

sys.path.insert(0, str(Path.home() / ".claude/skills/slack-gif-creator"))
from core.gif_builder import GIFBuilder  # noqa: E402

OUT = Path(__file__).parent
SIZE = 240  # 微信表情推荐 240×240
S = 2  # 画的时候放大 2 倍
W = SIZE * S
FPS = 15

FONT_SEAL = "C:/Windows/Fonts/STZHONGS.TTF"  # 华文中宋：印章字
FONT_UI = "C:/Windows/Fonts/msyhbd.ttc"  # 微软雅黑粗体：JOKER 字母
FONT_RANK = "C:/Windows/Fonts/georgiab.ttf"  # 牌面数字（和游戏里的牌一样用 Georgia）
FONT_SUIT = "C:/Windows/Fonts/seguisym.ttf"  # 花色符号（微软雅黑没有 ♠♥♣♦）

FELT = (31, 74, 58)
FELT_LIGHT = (46, 101, 79)
FELT_DARK = (18, 46, 35)
PAPER = (246, 239, 224)
PAPER_SHADE = (222, 210, 186)
INK = (42, 33, 27)
RED = (179, 38, 30)
SEAL = (181, 50, 42)
SEAL_TEXT = (251, 238, 224)
BRASS = (212, 173, 98)


def font(path, size):
    return ImageFont.truetype(path, size)


def felt_background():
    """墨绿台呢：中间亮、四周暗，外圈一道铜色细边"""
    img = Image.new("RGB", (W, W), FELT_DARK)
    d = ImageDraw.Draw(img)
    steps = 40
    for i in range(steps):
        t = i / steps
        r = int(W * 0.75 * (1 - t))
        c = tuple(int(FELT_DARK[k] + (FELT_LIGHT[k] - FELT_DARK[k]) * t) for k in range(3))
        d.ellipse([W / 2 - r, W * 0.45 - r, W / 2 + r, W * 0.45 + r], fill=c)
    d.rounded_rectangle([6, 6, W - 7, W - 7], radius=36, outline=BRASS, width=4)
    return img


BG = felt_background()


def card(rank, suit, red, w=70, h=100, joker=None):
    """一张米白纸牌（RGBA）；joker 为 '大' 或 '小' 时画王"""
    w, h = w * S, h * S
    img = Image.new("RGBA", (w + 10, h + 10), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([6, 8, w + 6, h + 8], radius=14, fill=(0, 0, 0, 90))  # 阴影
    d.rounded_rectangle([2, 2, w, h], radius=14, fill=PAPER, outline=PAPER_SHADE, width=3)
    color = RED if red else INK
    if joker:
        # 左边一列小字 JOKER，右边竖着写「大王」「小王」，互不重叠
        jf = font(FONT_UI, int(h * 0.085))
        for i, ch in enumerate("JOKER"):
            d.text((w * 0.17, h * 0.15 + i * h * 0.1), ch, font=jf, fill=color, anchor="mm")
        big = font(FONT_SEAL, int(h * 0.28))
        d.text((w * 0.62, h * 0.36), joker, font=big, fill=color, anchor="mm")
        d.text((w * 0.62, h * 0.68), "王", font=big, fill=color, anchor="mm")
    else:
        d.text((w * 0.22, h * 0.17), rank, font=font(FONT_RANK, int(h * 0.24)), fill=color, anchor="mm")
        d.text((w * 0.22, h * 0.36), suit, font=font(FONT_SUIT, int(h * 0.17)), fill=color, anchor="mm")
        d.text((w * 0.64, h * 0.7), suit, font=font(FONT_SUIT, int(h * 0.38)), fill=color, anchor="mm")
    return img


def card_row(cards, cx, cy, overlap=0.5, w=70, h=100):
    """一排叠放的牌，返回 (图层, 左上角)"""
    imgs = [card(*c, w=w, h=h) for c in cards]
    step = int(w * S * overlap)
    total = step * (len(imgs) - 1) + imgs[0].width
    layer = Image.new("RGBA", (total, imgs[0].height), (0, 0, 0, 0))
    for i, im in enumerate(imgs):
        layer.alpha_composite(im, (i * step, 0))
    return layer, (int(cx * S - total / 2), int(cy * S - layer.height / 2))


def seal(text, size=34, angle=-6):
    """朱红印章：圆角矩形底、米色字、细白边"""
    f = font(FONT_SEAL, size * S)
    tmp = ImageDraw.Draw(Image.new("RGB", (1, 1)))
    l, t, r, b = tmp.textbbox((0, 0), text, font=f)
    pad = int(size * S * 0.35)
    w, h = r - l + pad * 2, b - t + pad * 2
    img = Image.new("RGBA", (w + 20, h + 20), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([10, 10, w + 10, h + 10], radius=10, fill=SEAL, outline=(240, 200, 190), width=4)
    d.rounded_rectangle([18, 18, w + 2, h + 2], radius=6, outline=(220, 140, 130), width=2)
    d.text((10 + w / 2, 10 + h / 2), text, font=f, fill=SEAL_TEXT, anchor="mm")
    return img.rotate(angle, resample=Image.BICUBIC, expand=True)


def paste_center(frame, img, cx, cy, scale=1.0, alpha=1.0):
    if scale <= 0 or alpha <= 0:
        return
    if scale != 1.0:
        img = img.resize((max(1, int(img.width * scale)), max(1, int(img.height * scale))), Image.LANCZOS)
    if alpha < 1:
        a = img.getchannel("A").point(lambda v: int(v * alpha))
        img = img.copy()
        img.putalpha(a)
    frame.alpha_composite(img, (int(cx * S - img.width / 2), int(cy * S - img.height / 2)))


def glow(frame, cx, cy, r, color, alpha):
    """一团柔光（模糊的圆）"""
    if r <= 0 or alpha <= 0:
        return
    layer = Image.new("RGBA", frame.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    rr = r * S
    d.ellipse([cx * S - rr, cy * S - rr, cx * S + rr, cy * S + rr], fill=color + (int(255 * alpha),))
    frame.alpha_composite(layer.filter(ImageFilter.GaussianBlur(rr * 0.35)))


def explosion(frame, cx, cy, t, r, sparks):
    """爆炸：火球 + 冲击波 + 火星；t 从 0 到 1"""
    if t <= 0 or t > 1:
        return
    grow = min(1, t / 0.3)
    fade = 1 - max(0, (t - 0.35) / 0.65)
    # 冲击波
    d = ImageDraw.Draw(frame)
    ring = r * (0.5 + 0.9 * t) * S
    d.ellipse([cx * S - ring, cy * S - ring, cx * S + ring, cy * S + ring], outline=(255, 236, 190, int(170 * (1 - t))), width=4)
    # 火球：外层暗红、中间橙、里面黄白，每层由几团圆组成，边缘不规则；稍微模糊让颜色过渡自然
    layer = Image.new("RGBA", frame.size, (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    rnd = random.Random(int(cx * 7 + r))
    for scale, col, puffs in [(1.0, (170, 45, 20), 9), (0.78, (240, 110, 30), 8), (0.55, (255, 200, 70), 6), (0.3, (255, 248, 220), 4)]:
        for _ in range(puffs):
            ang = rnd.uniform(0, 2 * math.pi)
            off = r * scale * rnd.uniform(0.15, 0.45) * grow * S
            rr = r * scale * rnd.uniform(0.55, 0.75) * grow * (1 + 0.3 * t) * S
            px, py = cx * S + math.cos(ang) * off, cy * S + math.sin(ang) * off - 10 * t * S
            ld.ellipse([px - rr, py - rr, px + rr, py + rr], fill=col + (255,))
    layer = layer.filter(ImageFilter.GaussianBlur(3 * S))
    if fade < 1:
        layer.putalpha(layer.getchannel("A").point(lambda v: int(v * fade)))
    frame.alpha_composite(layer)
    d = ImageDraw.Draw(frame)
    # 火星
    for ang, speed in sparks:
        dist = r * speed * (0.3 + 1.2 * t) * S
        x, y = cx * S + math.cos(ang) * dist, cy * S + math.sin(ang) * dist + 30 * t * t * S
        s = 5 * (1 - t) * S / 2 + 2
        d.ellipse([x - s, y - s, x + s, y + s], fill=(255, 224, 138, int(255 * (1 - t))))


def shake(t, amp):
    """炸开那一下的抖动"""
    if t <= 0 or t > 1:
        return 0, 0
    k = (1 - t) * amp
    return math.sin(t * 40) * k, math.cos(t * 33) * k * 0.6


def finish(frame):
    return frame.convert("RGB").resize((SIZE, SIZE), Image.LANCZOS)


# ---------- 炮弹 ----------
def make_cannon():
    random.seed(4)
    sparks = [(random.uniform(0, 2 * math.pi), random.uniform(0.8, 1.3)) for _ in range(14)]
    cards = [("9", "♠", False), ("9", "♣", False), ("9", "♦", True), ("9", "♥", True)]
    row, _ = card_row(cards, 120, 150)
    stamp = seal("轰", 44)
    frames = []
    n = 36
    for i in range(n):
        t = i / FPS
        frame = BG.copy().convert("RGBA")
        sx, sy = shake((t - 0.6) / 0.4, 8)
        frame.alpha_composite(row, (int((120 + sx) * S - row.width / 2), int((150 + sy) * S - row.height / 2)))
        d = ImageDraw.Draw(frame)
        if t < 0.6:
            # 炮弹从左上方沿弧线落到牌上，带着冒火星的引线
            p = t / 0.6
            x = 30 + (120 - 30) * p
            y = 40 + (140 - 40) * p - 70 * math.sin(math.pi * p)
            r = 17 * S
            d.ellipse([x * S - r + 6, y * S - r + 10, x * S + r + 6, y * S + r + 10], fill=(0, 0, 0, 80))
            d.ellipse([x * S - r, y * S - r, x * S + r, y * S + r], fill=(30, 30, 30))
            d.ellipse([x * S - r * 0.55, y * S - r * 0.6, x * S - r * 0.05, y * S - r * 0.15], fill=(110, 110, 110))
            fx, fy = x * S + r * 0.8, y * S - r * 0.9
            d.line([(x * S + r * 0.5, y * S - r * 0.6), (fx, fy)], fill=(120, 90, 50), width=5)
            if i % 2 == 0:
                glow(frame, fx / S, fy / S, 6, (255, 220, 120), 1)
        explosion(frame, 120, 145, (t - 0.6) / 0.8, 62, sparks)
        if t >= 0.7:
            p = min(1, (t - 0.7) / 0.18)
            scale = 2.2 - 1.2 * p
            paste_center(frame, stamp, 150, 80, scale=scale, alpha=min(1, p * 1.5))
        frames.append(finish(frame))
    return frames


# ---------- 导弹 ----------
def missile_img(scale=1.0):
    w, h = int(34 * S * scale), int(120 * S * scale)
    img = Image.new("RGBA", (w, h + int(40 * S * scale)), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # 机头朝下：尾焰在上，弹头在下
    flame_h = int(30 * S * scale)
    d.polygon([(w * 0.25, flame_h), (w * 0.5, 0), (w * 0.75, flame_h)], fill=(255, 176, 46))
    d.polygon([(w * 0.35, flame_h), (w * 0.5, flame_h * 0.35), (w * 0.65, flame_h)], fill=(255, 240, 170))
    body_top = flame_h
    d.polygon([(0, body_top + h * 0.05), (w * 0.25, body_top + h * 0.2), (w * 0.25, body_top)], fill=(184, 50, 42))
    d.polygon([(w, body_top + h * 0.05), (w * 0.75, body_top + h * 0.2), (w * 0.75, body_top)], fill=(184, 50, 42))
    d.rectangle([w * 0.25, body_top, w * 0.75, body_top + h * 0.72], fill=(233, 230, 223), outline=(90, 85, 80), width=3)
    d.rectangle([w * 0.25, body_top + h * 0.35, w * 0.75, body_top + h * 0.4], fill=(42, 42, 42))
    d.polygon([(w * 0.25, body_top + h * 0.72), (w * 0.5, body_top + h * 0.95), (w * 0.75, body_top + h * 0.72)], fill=(184, 50, 42), outline=(90, 85, 80))
    return img


def make_missile():
    random.seed(6)
    sparks = [(random.uniform(0, 2 * math.pi), random.uniform(0.8, 1.35)) for _ in range(18)]
    cards = [("7", "♠", False), ("7", "♣", False), ("7", "♦", True), ("7", "♥", True), ("7", "♠", False), ("7", "♣", False)]
    row, _ = card_row(cards, 120, 160, overlap=0.38, w=62, h=88)
    rocket = missile_img(0.9)
    stamp = seal("轰隆", 40)
    frames = []
    n = 42
    for i in range(n):
        t = i / FPS
        frame = BG.copy().convert("RGBA")
        sx, sy = shake((t - 0.75) / 0.6, 10)
        frame.alpha_composite(row, (int((120 + sx) * S - row.width / 2), int((160 + sy) * S - row.height / 2)))
        if t < 0.75:
            # 导弹从画面上边扎下来，越来越快，后面拖着烟
            p = (t / 0.75) ** 1.7
            y = 40 + (150 - 40) * p
            d = ImageDraw.Draw(frame)
            for k in range(6):
                sy2 = y - 70 - k * 18
                rr = (9 + k * 3) * S
                d.ellipse([120 * S - rr, sy2 * S - rr, 120 * S + rr, sy2 * S + rr], fill=(225, 220, 210, max(0, 150 - k * 25)))
            frame.alpha_composite(rocket, (int(120 * S - rocket.width / 2), int(y * S - rocket.height)))
        if 0.7 <= t < 1.0:
            glow(frame, 120, 155, 95, (255, 252, 235), 1 - (t - 0.7) / 0.3)
        explosion(frame, 120, 150, (t - 0.75) / 0.95, 72, sparks)
        if t >= 0.9:
            p = min(1, (t - 0.9) / 0.2)
            paste_center(frame, stamp, 120, 70, scale=2.2 - 1.2 * p, alpha=min(1, p * 1.5))
        frames.append(finish(frame))
    return frames


# ---------- 天王炸 ----------
def make_nuke():
    random.seed(8)
    sparkles = [(random.uniform(20, 220), random.uniform(20, 220), random.uniform(0, 1)) for _ in range(16)]
    jokers = [("", "", False, "小"), ("", "", False, "小"), ("", "", True, "大"), ("", "", True, "大")]
    cards = [card(r, s, red, w=62, h=88, joker=j) for r, s, red, j in jokers]
    stamp = seal("天王炸", 38, angle=-5)
    frames = []
    n = 40
    for i in range(n):
        t = i / FPS
        frame = BG.copy().convert("RGBA")
        # 金光
        glow(frame, 120, 150, 100 + 15 * math.sin(t * 6), (255, 220, 120), 0.55)
        # 蘑菇云在牌后面升起来
        p = min(1, t / 1.0)
        e = 1 - (1 - p) ** 3
        d = ImageDraw.Draw(frame)
        stem_top = 150 - 70 * e
        d.rounded_rectangle([108 * S, stem_top * S, 132 * S, 160 * S], radius=12 * S, fill=(232, 160, 80))
        cap_y = stem_top - 8
        cw, ch = 58 * e + 4, 30 * e + 2
        for k, (scale, col) in enumerate([(1.0, (155, 74, 34)), (0.85, (240, 161, 74)), (0.55, (255, 233, 168))]):
            d.ellipse([(120 - cw * scale) * S, (cap_y - ch * scale) * S, (120 + cw * scale) * S, (cap_y + ch * scale * 0.8) * S], fill=col)
        # 四张王呈扇形
        for k, c in enumerate(cards):
            ang = (k - 1.5) * 12
            rot = c.rotate(-ang, resample=Image.BICUBIC, expand=True)
            ox = 120 + (k - 1.5) * 26
            oy = 168 + abs(k - 1.5) * 5
            frame.alpha_composite(rot, (int(ox * S - rot.width / 2), int(oy * S - rot.height / 2)))
        # 闪烁的金色小星星
        for x, y, ph in sparkles:
            a = max(0, math.sin((t * 4 + ph * 6)))
            if a > 0.2:
                r = 3 * S * a + 2
                d = ImageDraw.Draw(frame)
                d.line([(x * S - r * 2, y * S), (x * S + r * 2, y * S)], fill=(255, 240, 170, int(255 * a)), width=3)
                d.line([(x * S, y * S - r * 2), (x * S, y * S + r * 2)], fill=(255, 240, 170, int(255 * a)), width=3)
        if t >= 0.9:
            q = min(1, (t - 0.9) / 0.2)
            paste_center(frame, stamp, 120, 52, scale=2.3 - 1.3 * q, alpha=min(1, q * 1.5))
        frames.append(finish(frame))
    return frames


def save(name, frames, hold=10):
    builder = GIFBuilder(width=SIZE, height=SIZE, fps=FPS)
    builder.add_frames(frames + [frames[-1]] * hold)  # 最后一帧停一会儿再循环
    info = builder.save(OUT / f"{name}.gif", num_colors=128)
    print(name, info)


if __name__ == "__main__":
    save("炮弹-轰", make_cannon())
    save("导弹-轰隆", make_missile())
    save("天王炸", make_nuke())
