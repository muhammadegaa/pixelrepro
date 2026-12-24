#!/usr/bin/env python3
"""
Generate synthetic move-in / move-out rental room MP4 walkthrough pairs for DepositProof.
All imagery is procedurally rendered from scratch using Pillow + NumPy + FFmpeg.
Zero external datasets or private real-home photos are used.
Every case is explicitly labelled `synthetic: true` in tests/fixtures/manifest.json.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
FIXTURES_DIR = ROOT / "tests" / "fixtures"
MANIFEST_PATH = FIXTURES_DIR / "manifest.json"
HELDOUT_LOCK_PATH = FIXTURES_DIR / "heldout.lock.json"

CANVAS_W = 1040
CANVAS_H = 560
VIDEO_W = 640
VIDEO_H = 360
FPS = 12
NUM_FRAMES = 30  # 2.5 seconds per clip


def make_rng(seed: int) -> np.random.Generator:
    return np.random.default_rng(seed)


def add_texture_noise(arr: np.ndarray, rng: np.random.Generator, scale: float = 4.0) -> np.ndarray:
    noise = rng.normal(0.0, scale, arr.shape)
    return np.clip(arr + noise, 0, 255)


def render_room_base(room_type: str, seed: int) -> Image.Image:
    """Render a detailed 1040x560 synthetic indoor room panorama."""
    rng = make_rng(seed)
    arr = np.zeros((CANVAS_H, CANVAS_W, 3), dtype=np.float32)

    if room_type == "living_wall_magnolia":
        # Magnolia plaster wall with subtle vertical lighting gradient
        y_grad = np.linspace(1.03, 0.94, CANVAS_H)[:, None, None]
        wall_rgb = np.array([234, 224, 204], dtype=np.float32)
        arr[:, :, :] = wall_rgb * y_grad
        arr = add_texture_noise(arr, rng, 3.2)
        img = Image.fromarray(arr.astype(np.uint8), "RGB")
        draw = ImageDraw.Draw(img)

        # Framed wall art (anchor landmark for matching)
        draw.rectangle([150, 75, 345, 235], fill=(64, 52, 42), outline=(42, 34, 28), width=4)
        draw.rectangle([166, 91, 329, 219], fill=(242, 239, 232))
        draw.rectangle([186, 110, 309, 200], fill=(118, 146, 158))
        draw.polygon([(186, 200), (235, 142), (274, 178), (309, 134), (309, 200)], fill=(72, 95, 86))

        # UK double wall socket (distinct visual anchor)
        sx, sy = 710, 315
        draw.rounded_rectangle([sx, sy, sx + 96, sy + 56], radius=4, fill=(246, 246, 244), outline=(185, 182, 176), width=2)
        for ox in (sx + 16, sx + 56):
            draw.rectangle([ox + 8, sy + 14, ox + 13, sy + 24], fill=(45, 45, 48))  # earth
            draw.rectangle([ox, sy + 30, ox + 9, sy + 35], fill=(45, 45, 48))      # L
            draw.rectangle([ox + 13, sy + 30, ox + 22, sy + 35], fill=(45, 45, 48))  # N
            draw.rectangle([ox + 24, sy + 16, ox + 30, sy + 28], fill=(215, 215, 212), outline=(160, 160, 160))

        # Skirting board + shadow lip
        draw.rectangle([0, 412, CANVAS_W, 416], fill=(185, 178, 166))
        draw.rectangle([0, 416, CANVAS_W, 472], fill=(244, 243, 239))
        draw.line([(0, 424), (CANVAS_W, 424)], fill=(216, 214, 208), width=2)
        draw.line([(0, 472), (CANVAS_W, 472)], fill=(120, 108, 92), width=3)

        # Oak laminate floor with plank seams
        floor_arr = np.full((CANVAS_H - 473, CANVAS_W, 3), [176, 142, 104], dtype=np.float32)
        grain = np.sin(np.linspace(0, 38, CANVAS_W))[None, :, None] * 6.0
        floor_arr = add_texture_noise(floor_arr + grain, rng, 4.5)
        img.paste(Image.fromarray(floor_arr.astype(np.uint8)), (0, 473))
        draw = ImageDraw.Draw(img)
        for y in (498, 526, 554):
            draw.line([(0, y), (CANVAS_W, y)], fill=(134, 104, 74), width=2)
        for x in (180, 460, 740, 960):
            draw.line([(x, 473), (x - 24, 498)], fill=(134, 104, 74), width=2)
        for x in (90, 360, 620, 880):
            draw.line([(x, 498), (x - 24, 526)], fill=(134, 104, 74), width=2)
        return img

    if room_type == "kitchen_splashback":
        # Upper cabinet strip
        arr[:92, :, :] = np.array([228, 229, 226], dtype=np.float32)
        # Subway tile splashback (92..392)
        arr[92:392, :, :] = np.array([240, 242, 243], dtype=np.float32)
        # Dark granite-speckled worktop (392..560)
        arr[392:, :, :] = np.array([68, 71, 76], dtype=np.float32)
        arr = add_texture_noise(arr, rng, 3.0)
        # Speckle on worktop
        speck = rng.uniform(0, 1, (CANVAS_H - 392, CANVAS_W))
        arr[392:][speck > 0.96] = [132, 134, 138]
        arr[392:][speck < 0.04] = [34, 36, 40]

        img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")
        draw = ImageDraw.Draw(img)

        # Cabinet doors & metallic handles
        for x in (260, 520, 780):
            draw.line([(x, 0), (x, 90)], fill=(176, 178, 175), width=3)
            draw.rectangle([x - 28, 60, x - 18, 82], fill=(130, 134, 140))
            draw.rectangle([x + 18, 60, x + 28, 82], fill=(130, 134, 140))
        draw.rectangle([0, 89, CANVAS_W, 95], fill=(160, 162, 160))

        # Grout grid for subway tiles
        tile_h = 50
        tile_w = 104
        for row_idx, y in enumerate(range(95, 395, tile_h)):
            draw.line([(0, y), (CANVAS_W, y)], fill=(182, 186, 189), width=3)
            offset = (tile_w // 2) if (row_idx % 2 == 1) else 0
            for x in range(offset, CANVAS_W, tile_w):
                draw.line([(x, y), (x, min(y + tile_h, 392))], fill=(182, 186, 189), width=3)

        # Silicone bead + worktop front bevel
        draw.rectangle([0, 389, CANVAS_W, 395], fill=(212, 214, 212))
        draw.rectangle([0, 512, CANVAS_W, 524], fill=(48, 50, 54))

        # Brushed steel hob edge on right side
        draw.rounded_rectangle([670, 412, 955, 502], radius=8, fill=(44, 46, 50), outline=(145, 148, 152), width=3)
        draw.ellipse([715, 426, 795, 486], outline=(112, 115, 120), width=4)
        draw.ellipse([835, 426, 915, 486], outline=(112, 115, 120), width=4)

        # Kitchen double socket on left splashback
        draw.rounded_rectangle([180, 215, 266, 265], radius=4, fill=(214, 218, 222), outline=(140, 144, 148), width=2)
        draw.rectangle([198, 232, 214, 248], fill=(64, 66, 70))
        draw.rectangle([232, 232, 248, 248], fill=(64, 66, 70))
        return img

    if room_type == "bathroom_tile_sink":
        # Pale blue-grey bathroom ceramic tiles
        arr[:415, :, :] = np.array([214, 224, 230], dtype=np.float32)
        arr[415:, :, :] = np.array([238, 240, 242], dtype=np.float32)
        arr = add_texture_noise(arr, rng, 2.8)
        img = Image.fromarray(arr.astype(np.uint8), "RGB")
        draw = ImageDraw.Draw(img)

        # Square bathroom tile grout
        for y in range(40, 415, 74):
            draw.line([(0, y), (CANVAS_W, y)], fill=(166, 176, 182), width=3)
        for x in range(0, CANVAS_W, 86):
            draw.line([(x, 0), (x, 415)], fill=(166, 176, 182), width=3)

        # Mirror edge on left wall
        draw.rounded_rectangle([130, 50, 350, 320], radius=6, fill=(198, 214, 222), outline=(124, 134, 142), width=5)
        draw.line([(160, 75), (210, 145)], fill=(232, 240, 245), width=6)
        draw.line([(190, 75), (235, 135)], fill=(232, 240, 245), width=3)

        # Porcelain basin ledge & chrome mixer tap
        draw.rectangle([0, 412, CANVAS_W, 420], fill=(194, 200, 204))
        draw.rounded_rectangle([395, 420, 725, 535], radius=24, fill=(247, 248, 250), outline=(186, 192, 198), width=4)
        draw.ellipse([445, 442, 675, 515], fill=(226, 231, 236), outline=(194, 200, 206), width=2)
        draw.ellipse([548, 472, 572, 492], fill=(116, 122, 128), outline=(165, 170, 176), width=2)
        # Chrome tap
        draw.rectangle([548, 368, 572, 434], fill=(176, 184, 190), outline=(112, 118, 124), width=2)
        draw.rectangle([552, 376, 560, 430], fill=(228, 234, 238))
        draw.rounded_rectangle([534, 355, 586, 374], radius=5, fill=(192, 198, 204), outline=(118, 124, 130), width=2)
        return img

    if room_type == "bedroom_carpet_wall":
        # Warm off-white wall
        arr[:360, :, :] = np.array([236, 232, 224], dtype=np.float32)
        arr[:360] = add_texture_noise(arr[:360], rng, 3.0)
        # Oatmeal woven carpet (360..560)
        carpet = np.full((CANVAS_H - 360, CANVAS_W, 3), [194, 181, 160], dtype=np.float32)
        carpet = add_texture_noise(carpet, rng, 9.5)
        arr[360:] = carpet

        img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")
        draw = ImageDraw.Draw(img)

        # White panel radiator on left
        draw.rounded_rectangle([120, 135, 365, 330], radius=6, fill=(244, 245, 247), outline=(184, 186, 190), width=3)
        for rx in range(142, 355, 22):
            draw.line([(rx, 145), (rx, 322)], fill=(212, 215, 218), width=3)
        draw.rectangle([365, 305, 392, 318], fill=(174, 176, 180))  # radiator valve

        # Skirting board
        draw.rectangle([0, 345, CANVAS_W, 396], fill=(246, 246, 244), outline=(202, 200, 196), width=2)
        draw.line([(0, 396), (CANVAS_W, 396)], fill=(138, 128, 114), width=3)

        # Bedside plug + cable clip on right
        draw.rounded_rectangle([770, 260, 822, 304], radius=3, fill=(245, 245, 243), outline=(182, 180, 176), width=2)
        draw.rectangle([792, 272, 798, 282], fill=(50, 50, 54))
        draw.rectangle([782, 286, 790, 291], fill=(50, 50, 54))
        draw.rectangle([800, 286, 808, 291], fill=(50, 50, 54))
        return img

    if room_type == "hallway_doorframe":
        # Light cool-grey hallway wall
        arr[:440, :, :] = np.array([216, 219, 222], dtype=np.float32)
        arr[440:, :, :] = np.array([154, 122, 92], dtype=np.float32)
        arr = add_texture_noise(arr, rng, 3.4)
        img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")
        draw = ImageDraw.Draw(img)

        # Painted white timber door & frame on left-center
        draw.rectangle([165, 20, 395, 440], fill=(243, 243, 240), outline=(176, 178, 180), width=4)
        draw.rectangle([195, 50, 365, 440], fill=(234, 234, 230), outline=(186, 186, 184), width=3)
        draw.rectangle([220, 80, 340, 225], outline=(198, 198, 196), width=3)
        draw.rectangle([220, 255, 340, 400], outline=(198, 198, 196), width=3)
        # Silver door handle
        draw.rounded_rectangle([322, 238, 354, 250], radius=3, fill=(172, 176, 182), outline=(112, 116, 122), width=2)

        # Light switch to right of doorframe
        draw.rounded_rectangle([442, 210, 488, 256], radius=3, fill=(246, 246, 244), outline=(180, 182, 184), width=2)
        draw.rectangle([460, 224, 470, 242], fill=(225, 226, 228), outline=(156, 158, 160), width=1)

        # Skirting board right of door
        draw.rectangle([395, 386, CANVAS_W, 440], fill=(245, 245, 242), outline=(188, 190, 192), width=2)
        # Floorboard lines
        for y in (470, 504, 538):
            draw.line([(0, y), (CANVAS_W, y)], fill=(116, 88, 64), width=2)
        return img

    # Default: kitchen_floor_plinth
    arr[:290, :, :] = np.array([232, 234, 232], dtype=np.float32)  # cabinet doors
    arr[290:360, :, :] = np.array([218, 220, 222], dtype=np.float32)  # plinth/kickboard
    arr[360:, :, :] = np.array([154, 158, 162], dtype=np.float32)  # matte grey floor tiles
    arr = add_texture_noise(arr, rng, 3.6)
    img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")
    draw = ImageDraw.Draw(img)

    for x in (260, 520, 780):
        draw.line([(x, 0), (x, 288)], fill=(174, 178, 180), width=4)
        draw.rectangle([x - 36, 40, x - 24, 120], fill=(138, 142, 148))
        draw.rectangle([x + 24, 40, x + 36, 120], fill=(138, 142, 148))
    draw.rectangle([0, 286, CANVAS_W, 294], fill=(130, 134, 138))
    draw.rectangle([0, 356, CANVAS_W, 363], fill=(114, 118, 122))
    # Floor tiles grid
    for y in (425, 495):
        draw.line([(0, y), (CANVAS_W, y)], fill=(118, 122, 126), width=3)
    for x in range(130, CANVAS_W, 180):
        draw.line([(x, 360), (x - 40, CANVAS_H)], fill=(118, 122, 126), width=3)
    return img


def apply_defect(img: Image.Image, defect_type: str, pos: tuple[int, int], seed: int) -> Image.Image:
    """Draw a visually realistic damage or cleaning defect onto the room panorama."""
    out = img.copy()
    draw = ImageDraw.Draw(out, "RGBA")
    rng = make_rng(seed)
    cx, cy = pos

    if defect_type == "wall_gouge":
        # Deep plaster impact gouge with chipped paint rim + inner dark shadow + exposed plaster
        outer = [
            (cx - 28, cy - 12), (cx - 12, cy - 24), (cx + 18, cy - 19),
            (cx + 32, cy - 4), (cx + 22, cy + 18), (cx - 8, cy + 22), (cx - 26, cy + 8),
        ]
        inner = [
            (cx - 20, cy - 8), (cx - 8, cy - 16), (cx + 12, cy - 12),
            (cx + 22, cy - 2), (cx + 14, cy + 12), (cx - 6, cy + 14), (cx - 18, cy + 5),
        ]
        draw.polygon(outer, fill=(214, 206, 192, 240), outline=(140, 130, 118, 220))
        draw.polygon(inner, fill=(122, 112, 102, 250))
        # Dark top-left shadow inside gouge cavity
        draw.line(inner[:4], fill=(56, 48, 42, 240), width=4)
        # Fine radiating paint crack
        draw.line([(cx + 26, cy - 6), (cx + 46, cy - 14), (cx + 58, cy - 10)], fill=(96, 88, 82, 210), width=2)
        return out

    if defect_type == "tile_crack":
        # Jagged fracture line across tiles + chipped glaze corner
        pts = [
            (cx - 62, cy - 38), (cx - 34, cy - 18), (cx - 12, cy - 4),
            (cx + 8, cy + 14), (cx + 28, cy + 20), (cx + 58, cy + 44),
        ]
        draw.line(pts, fill=(44, 46, 50, 245), width=3)
        draw.line([(cx - 12, cy - 4), (cx + 20, cy - 28), (cx + 38, cy - 36)], fill=(62, 66, 70, 220), width=2)
        # Missing ceramic chip
        chip = [(cx - 14, cy - 6), (cx + 4, cy - 12), (cx + 10, cy + 6), (cx - 8, cy + 10)]
        draw.polygon(chip, fill=(138, 128, 118, 250), outline=(52, 48, 46, 240))
        return out

    if defect_type == "worktop_burn":
        # Dark charred scorch mark with blistered brown outer halo
        draw.ellipse([cx - 46, cy - 24, cx + 46, cy + 24], fill=(92, 54, 28, 185))
        draw.ellipse([cx - 34, cy - 17, cx + 34, cy + 17], fill=(42, 24, 14, 230))
        draw.ellipse([cx - 22, cy - 11, cx + 22, cy + 11], fill=(22, 16, 14, 245))
        draw.arc([cx - 36, cy - 18, cx + 36, cy + 18], 20, 170, fill=(150, 102, 62, 160), width=3)
        return out

    if defect_type == "skirting_dent":
        # Heavy scraped paint chip on white skirting revealing raw brown wood/MDF
        chip = [
            (cx - 36, cy - 10), (cx - 10, cy - 16), (cx + 32, cy - 8),
            (cx + 38, cy + 12), (cx + 6, cy + 16), (cx - 30, cy + 11),
        ]
        draw.polygon(chip, fill=(152, 114, 78, 248), outline=(92, 68, 48, 230))
        draw.line([(cx - 52, cy + 2), (cx - 34, cy - 4)], fill=(78, 74, 72, 200), width=4)
        draw.line([(cx + 34, cy + 4), (cx + 64, cy + 10)], fill=(86, 82, 78, 185), width=3)
        return out

    if defect_type == "carpet_burn":
        # Singed dark melted iron/cigarette burn on carpet
        draw.ellipse([cx - 34, cy - 18, cx + 34, cy + 18], fill=(108, 76, 46, 205))
        draw.ellipse([cx - 24, cy - 13, cx + 24, cy + 13], fill=(44, 30, 22, 242))
        draw.ellipse([cx - 13, cy - 7, cx + 13, cy + 7], fill=(18, 14, 12, 250))
        return out

    if defect_type == "grease_splatter":
        # Translucent amber/yellowish cooking grease film + scattered oil droplets (cleaning, not damage!)
        overlay = Image.new("RGBA", out.size, (0, 0, 0, 0))
        od = ImageDraw.Draw(overlay)
        od.ellipse([cx - 72, cy - 48, cx + 72, cy + 48], fill=(176, 134, 42, 78))
        od.ellipse([cx - 48, cy - 32, cx + 52, cy + 36], fill=(154, 108, 28, 92))
        for _ in range(42):
            dx = int(rng.normal(0, 42))
            dy = int(rng.normal(0, 28))
            r = int(rng.integers(3, 10))
            alpha = int(rng.integers(95, 175))
            od.ellipse([cx + dx - r, cy + dy - r, cx + dx + r, cy + dy + r], fill=(142, 92, 22, alpha))
        overlay = overlay.filter(ImageFilter.GaussianBlur(radius=1.2))
        return Image.alpha_composite(out.convert("RGBA"), overlay).convert("RGB")

    if defect_type == "limescale_soap_scum":
        # Chalky cloudy white/grey mineral deposits & dried drip streaks (cleaning!)
        overlay = Image.new("RGBA", out.size, (0, 0, 0, 0))
        od = ImageDraw.Draw(overlay)
        od.ellipse([cx - 68, cy - 36, cx + 68, cy + 36], fill=(248, 248, 242, 135))
        for i in range(16):
            dx = int(rng.integers(-55, 56))
            dy = int(rng.integers(-28, 28))
            w = int(rng.integers(10, 28))
            h = int(rng.integers(6, 18))
            od.ellipse([cx + dx - w, cy + dy - h, cx + dx + w, cy + dy + h], outline=(232, 232, 220, 165), width=3)
        # Water drip trails downward
        for dx in (-35, -12, 14, 38):
            od.line([(cx + dx, cy - 18), (cx + dx + 2, cy + 44)], fill=(238, 238, 228, 140), width=4)
        overlay = overlay.filter(ImageFilter.GaussianBlur(radius=1.8))
        return Image.alpha_composite(out.convert("RGBA"), overlay).convert("RGB")

    if defect_type == "muddy_footprints":
        # Dusty brownish shoe prints & loose dirt flecks on floor (cleaning!)
        overlay = Image.new("RGBA", out.size, (0, 0, 0, 0))
        od = ImageDraw.Draw(overlay)
        for ox, oy, rot in ((-38, -6, 0), (24, 14, 0)):
            od.ellipse([cx + ox - 26, cy + oy - 13, cx + ox + 12, cy + oy + 13], fill=(104, 78, 52, 145))
            od.ellipse([cx + ox + 14, cy + oy - 11, cx + ox + 34, cy + oy + 11], fill=(104, 78, 52, 145))
            for tread in range(-20, 10, 7):
                od.line([(cx + ox + tread, cy + oy - 10), (cx + ox + tread, cy + oy + 10)], fill=(72, 52, 34, 135), width=2)
        for _ in range(36):
            dx = int(rng.integers(-75, 75))
            dy = int(rng.integers(-26, 26))
            r = int(rng.integers(2, 5))
            od.ellipse([cx + dx - r, cy + dy - r, cx + dx + r, cy + dy + r], fill=(96, 72, 48, 125))
        overlay = overlay.filter(ImageFilter.GaussianBlur(radius=0.8))
        return Image.alpha_composite(out.convert("RGBA"), overlay).convert("RGB")

    if defect_type == "coffee_spill_ring":
        # Dried brown coffee ring & splash drips on worktop/floor (cleaning!)
        overlay = Image.new("RGBA", out.size, (0, 0, 0, 0))
        od = ImageDraw.Draw(overlay)
        od.ellipse([cx - 38, cy - 22, cx + 38, cy + 22], fill=(116, 68, 32, 95), outline=(88, 48, 20, 185), width=5)
        for _ in range(18):
            dx = int(rng.normal(24, 24))
            dy = int(rng.normal(6, 14))
            r = int(rng.integers(3, 8))
            od.ellipse([cx + dx - r, cy + dy - r, cx + dx + r, cy + dy + r], fill=(106, 60, 26, 135))
        overlay = overlay.filter(ImageFilter.GaussianBlur(radius=1.0))
        return Image.alpha_composite(out.convert("RGBA"), overlay).convert("RGB")

    # dust_grime_band
    overlay = Image.new("RGBA", out.size, (0, 0, 0, 0))
    od = ImageDraw.Draw(overlay)
    od.rectangle([cx - 95, cy - 14, cx + 95, cy + 16], fill=(112, 108, 102, 110))
    for _ in range(55):
        dx = int(rng.integers(-90, 90))
        dy = int(rng.integers(-14, 14))
        r = int(rng.integers(3, 12))
        od.ellipse([cx + dx - r, cy + dy - r, cx + dx + r, cy + dy + r], fill=(98, 94, 88, 95))
    overlay = overlay.filter(ImageFilter.GaussianBlur(radius=2.4))
    return Image.alpha_composite(out.convert("RGBA"), overlay).convert("RGB")


def apply_lighting_or_artifact(img: Image.Image, effect: str | None, seed: int) -> Image.Image:
    """Apply lighting shifts, shadows, or severe quality degradations."""
    if not effect:
        return img

    arr = np.asarray(img, dtype=np.float32)
    h, w, _ = arr.shape
    rng = make_rng(seed)

    if effect == "lighting_warm_shadow":
        # Warm tungsten white-balance shift + soft diagonal sunlit shadow band
        arr[:, :, 0] *= 1.09
        arr[:, :, 1] *= 0.99
        arr[:, :, 2] *= 0.84
        yy, xx = np.mgrid[0:h, 0:w]
        diag = (xx * 0.72 + yy * 0.68) / float(w)
        # Smooth shadow mask across part of the wall
        shadow = 1.0 - 0.24 * (1.0 / (1.0 + np.exp(-14.0 * (diag - 0.56))))
        arr *= shadow[:, :, None]
        return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))

    if effect == "lighting_cool_bright":
        # Cool bright daylight shift
        arr[:, :, 0] *= 0.96
        arr[:, :, 1] *= 1.04
        arr[:, :, 2] *= 1.12
        arr += 14.0
        return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))

    if effect == "severe_motion_blur":
        # Heavy directional horizontal camera smear + defocus (simulating fast phone wave)
        k = 31
        blurred = np.zeros_like(arr)
        for dx in range(-k // 2, k // 2 + 1):
            blurred += np.roll(arr, dx, axis=1)
        blurred /= float(k)
        out = Image.fromarray(np.clip(blurred, 0, 255).astype(np.uint8))
        return out.filter(ImageFilter.GaussianBlur(radius=4.5))

    if effect == "severe_underexposure":
        # Lights off — severely dark & noisy
        arr = arr * 0.11 + rng.normal(0.0, 5.5, arr.shape)
        return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))

    if effect == "glare_washout":
        # Blown-out overexposure washing surface detail into clipped white
        yy, xx = np.mgrid[0:h, 0:w]
        dist = np.sqrt(((xx - w * 0.5) / (w * 0.55)) ** 2 + ((yy - h * 0.5) / (h * 0.55)) ** 2)
        bloom = np.clip(1.65 - dist * 0.7, 0.75, 1.65)
        arr = arr * 1.45 + 115.0 * bloom[:, :, None]
        return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))

    return img


def encode_pan_video(
    panorama: Image.Image,
    out_mp4: Path,
    pan_start_x: int,
    pan_end_x: int,
    base_y: int,
    seed: int,
    angle_shift: bool = False,
    frame_effect: str | None = None,
    fake_gps: bool = False,
) -> None:
    """Render a smooth handheld camera pan across the panorama and encode to H.264 MP4 via ffmpeg."""
    out_mp4.parent.mkdir(parents=True, exist_ok=True)
    rng = make_rng(seed)

    cmd = [
        "ffmpeg",
        "-y",
        "-f", "rawvideo",
        "-vcodec", "rawvideo",
        "-pix_fmt", "rgb24",
        "-s", f"{VIDEO_W}x{VIDEO_H}",
        "-r", str(FPS),
        "-i", "-",
        "-an",
        "-c:v", "libx264",
        "-pix_fmt", "yuv420p",
        "-crf", "20",
        "-preset", "veryfast",
    ]
    if fake_gps:
        # Deliberately embed synthetic GPS/device metadata to verify Stage 0 privacy stripping!
        cmd += [
            "-metadata", "location=+51.5074-000.1278/",
            "-metadata", "location-eng=+51.5074-000.1278/",
            "-metadata", "make=SyntheticPhone",
            "-metadata", "model=FixtureCam-1",
            "-metadata", "comment=SYNTHETIC_GPS_TEST_TAG",
        ]
    cmd += [str(out_mp4)]

    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    assert proc.stdin is not None

    max_x = panorama.width - VIDEO_W
    max_y = panorama.height - VIDEO_H

    for f_idx in range(NUM_FRAMES):
        t = f_idx / max(1, NUM_FRAMES - 1)
        jitter_x = int(round(math.sin(f_idx * 0.9 + seed) * 2.5))
        jitter_y = int(round(math.cos(f_idx * 0.7 + seed) * 2.0))
        x0 = int(round(pan_start_x + (pan_end_x - pan_start_x) * t)) + jitter_x
        y0 = base_y + jitter_y

        crop_w = VIDEO_W
        crop_h = VIDEO_H
        if angle_shift:
            # Slightly stepped back / slightly rotated handheld angle
            crop_w = min(panorama.width, int(VIDEO_W * 1.07))
            crop_h = min(panorama.height, int(VIDEO_H * 1.07))

        x0 = max(0, min(panorama.width - crop_w, x0))
        y0 = max(0, min(panorama.height - crop_h, y0))

        frame = panorama.crop((x0, y0, x0 + crop_w, y0 + crop_h))
        if angle_shift:
            frame = frame.rotate(1.6, resample=Image.Resampling.BICUBIC, expand=False)
            frame = frame.crop((14, 10, crop_w - 14, crop_h - 10))
            frame = frame.resize((VIDEO_W, VIDEO_H), Image.Resampling.BICUBIC)

        if frame_effect:
            frame = apply_lighting_or_artifact(frame, frame_effect, seed * 100 + f_idx)

        # Tiny per-frame sensor jitter
        arr = np.asarray(frame, dtype=np.float32)
        arr = np.clip(arr + rng.normal(0.0, 0.9, arr.shape), 0, 255).astype(np.uint8)
        proc.stdin.write(arr.tobytes())

    proc.stdin.close()
    stderr_bytes = proc.stderr.read() if proc.stderr else b""
    ret = proc.wait()
    if ret != 0:
        raise RuntimeError(f"ffmpeg failed for {out_mp4}: {stderr_bytes.decode('utf-8', errors='replace')}")


def build_specs() -> list[dict[str, Any]]:
    """Define the 40-case benchmark (20 dev + 20 heldout) with disjoint scenes/seeds."""
    dev_cases: list[dict[str, Any]] = [
        # --- 6 no_change (2 clean, 2 lighting/shadow, 2 angle/perspective) ---
        {
            "id": "dev_01_unchanged_clean_living",
            "split": "dev",
            "expectedLabel": "no_change",
            "subtype": "unchanged_clean",
            "roomType": "living_wall_magnolia",
            "moveInDefect": None,
            "moveOutDefect": None,
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": True,
            "notes": "Clean unchanged magnolia wall with synthetic GPS metadata to test privacy stripping.",
        },
        {
            "id": "dev_02_unchanged_clean_kitchen",
            "split": "dev",
            "expectedLabel": "no_change",
            "subtype": "unchanged_clean",
            "roomType": "kitchen_splashback",
            "moveInDefect": None,
            "moveOutDefect": None,
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Clean unchanged kitchen splashback and worktop.",
        },
        {
            "id": "dev_03_unchanged_lighting_living",
            "split": "dev",
            "expectedLabel": "no_change",
            "subtype": "unchanged_lighting_shadow",
            "roomType": "living_wall_magnolia",
            "moveInDefect": None,
            "moveOutDefect": None,
            "moveOutEffect": "lighting_warm_shadow",
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Warm tungsten shift + diagonal window shadow across unchanged wall.",
        },
        {
            "id": "dev_04_unchanged_lighting_bathroom",
            "split": "dev",
            "expectedLabel": "no_change",
            "subtype": "unchanged_lighting_shadow",
            "roomType": "bathroom_tile_sink",
            "moveInDefect": None,
            "moveOutDefect": None,
            "moveOutEffect": "lighting_cool_bright",
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Cool bright daylight over-illumination on unchanged bathroom tiles/basin.",
        },
        {
            "id": "dev_05_unchanged_angle_hallway",
            "split": "dev",
            "expectedLabel": "no_change",
            "subtype": "unchanged_angle_shift",
            "roomType": "hallway_doorframe",
            "moveInDefect": None,
            "moveOutDefect": None,
            "moveOutEffect": None,
            "angleShift": True,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Slight camera rotation, zoom-out, and pan offset on unchanged hallway.",
        },
        {
            "id": "dev_06_unchanged_angle_bedroom",
            "split": "dev",
            "expectedLabel": "no_change",
            "subtype": "unchanged_angle_shift",
            "roomType": "bedroom_carpet_wall",
            "moveInDefect": None,
            "moveOutDefect": None,
            "moveOutEffect": "lighting_warm_shadow",
            "angleShift": True,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Combined angle shift + warm shadow on unchanged bedroom wall and carpet.",
        },
        # --- 4 new damage ---
        {
            "id": "dev_07_new_wall_gouge",
            "split": "dev",
            "expectedLabel": "new",
            "subtype": "new_damage",
            "roomType": "living_wall_magnolia",
            "moveInDefect": None,
            "moveOutDefect": ("wall_gouge", (510, 260)),
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": True,
            "notes": "New deep plaster gouge on painted living room wall.",
        },
        {
            "id": "dev_08_new_tile_crack",
            "split": "dev",
            "expectedLabel": "new",
            "subtype": "new_damage",
            "roomType": "kitchen_splashback",
            "moveInDefect": None,
            "moveOutDefect": ("tile_crack", (485, 245)),
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "New jagged crack and chipped glaze on kitchen ceramic tile.",
        },
        {
            "id": "dev_09_new_worktop_burn",
            "split": "dev",
            "expectedLabel": "new",
            "subtype": "new_damage",
            "roomType": "kitchen_splashback",
            "moveInDefect": None,
            "moveOutDefect": ("worktop_burn", (490, 448)),
            "moveOutEffect": "lighting_cool_bright",
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "New charred heat burn on dark kitchen worktop under brighter daylight.",
        },
        {
            "id": "dev_10_new_skirting_dent",
            "split": "dev",
            "expectedLabel": "new",
            "subtype": "new_damage",
            "roomType": "hallway_doorframe",
            "moveInDefect": None,
            "moveOutDefect": ("skirting_dent", (560, 412)),
            "moveOutEffect": None,
            "angleShift": True,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "New chipped skirting board exposing wood under mild camera tilt.",
        },
        # --- 3 already_there (pre-existing damage) ---
        {
            "id": "dev_11_old_wall_gouge",
            "split": "dev",
            "expectedLabel": "already_there",
            "subtype": "preexisting_clean",
            "roomType": "living_wall_magnolia",
            "moveInDefect": ("wall_gouge", (495, 250)),
            "moveOutDefect": ("wall_gouge", (495, 250)),
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Pre-existing wall gouge clearly visible in both move-in and move-out.",
        },
        {
            "id": "dev_12_old_carpet_burn_lighting",
            "split": "dev",
            "expectedLabel": "already_there",
            "subtype": "preexisting_lighting",
            "roomType": "bedroom_carpet_wall",
            "moveInDefect": ("carpet_burn", (530, 445)),
            "moveOutDefect": ("carpet_burn", (530, 445)),
            "moveOutEffect": "lighting_warm_shadow",
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Pre-existing carpet burn filmed under warmer shadow lighting at move-out.",
        },
        {
            "id": "dev_13_old_tile_crack_angle",
            "split": "dev",
            "expectedLabel": "already_there",
            "subtype": "preexisting_angle",
            "roomType": "bathroom_tile_sink",
            "moveInDefect": ("tile_crack", (465, 225)),
            "moveOutDefect": ("tile_crack", (465, 225)),
            "moveOutEffect": None,
            "angleShift": True,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Pre-existing bathroom tile crack filmed from slightly shifted angle.",
        },
        # --- 4 cleaning (removable dirt, NOT permanent damage) ---
        {
            "id": "dev_14_cleaning_grease_splashback",
            "split": "dev",
            "expectedLabel": "cleaning",
            "subtype": "cleaning_grease",
            "roomType": "kitchen_splashback",
            "moveInDefect": None,
            "moveOutDefect": ("grease_splatter", (545, 290)),
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Amber cooking grease splatters on tiled splashback above hob.",
        },
        {
            "id": "dev_15_cleaning_limescale_bathroom",
            "split": "dev",
            "expectedLabel": "cleaning",
            "subtype": "cleaning_limescale",
            "roomType": "bathroom_tile_sink",
            "moveInDefect": None,
            "moveOutDefect": ("limescale_soap_scum", (555, 315)),
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Chalky limescale and soap-scum drip marks behind bathroom tap.",
        },
        {
            "id": "dev_16_cleaning_muddy_floor",
            "split": "dev",
            "expectedLabel": "cleaning",
            "subtype": "cleaning_dirt",
            "roomType": "kitchen_floor_plinth",
            "moveInDefect": None,
            "moveOutDefect": ("muddy_footprints", (515, 438)),
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Muddy shoe prints and loose dirt on grey kitchen floor tiles.",
        },
        {
            "id": "dev_17_cleaning_dust_skirting",
            "split": "dev",
            "expectedLabel": "cleaning",
            "subtype": "cleaning_dust",
            "roomType": "living_wall_magnolia",
            "moveInDefect": None,
            "moveOutDefect": ("dust_grime_band", (515, 432)),
            "moveOutEffect": "lighting_cool_bright",
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Dust and grime buildup along skirting board top edge.",
        },
        # --- 3 cant_tell (blur, dark/glare, unmatched area) ---
        {
            "id": "dev_18_cant_tell_blur",
            "split": "dev",
            "expectedLabel": "cant_tell",
            "subtype": "unclear_motion_blur",
            "roomType": "living_wall_magnolia",
            "moveInDefect": None,
            "moveOutDefect": ("wall_gouge", (510, 260)),
            "moveOutEffect": "severe_motion_blur",
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Move-out video is severely motion-blurred; model must abstain with cant_tell.",
        },
        {
            "id": "dev_19_cant_tell_underexposed",
            "split": "dev",
            "expectedLabel": "cant_tell",
            "subtype": "unclear_dark",
            "roomType": "kitchen_splashback",
            "moveInDefect": None,
            "moveOutDefect": None,
            "moveOutEffect": "severe_underexposure",
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Move-out filmed with lights off; too dark to verify condition.",
        },
        {
            "id": "dev_20_cant_tell_unmatched_area",
            "split": "dev",
            "expectedLabel": "cant_tell",
            "subtype": "unclear_unmatched_view",
            "roomType": "hallway_doorframe",
            "moveInDefect": None,
            "moveOutDefect": None,
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": "kitchen_splashback",
            "fakeGps": False,
            "notes": "Move-in shows hallway doorframe while move-out shows kitchen splashback — non-overlapping area.",
        },
    ]

    # --- 20 HELD-OUT BLIND CASES (distinct combinations, positions & seeds; NEVER tune on these!) ---
    heldout_cases: list[dict[str, Any]] = [
        # 6 no_change
        {
            "id": "ho_01_unchanged_clean_bedroom",
            "split": "heldout",
            "expectedLabel": "no_change",
            "subtype": "unchanged_clean",
            "roomType": "bedroom_carpet_wall",
            "moveInDefect": None,
            "moveOutDefect": None,
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": True,
            "notes": "Held-out clean unchanged bedroom wall and carpet.",
        },
        {
            "id": "ho_02_unchanged_clean_plinth",
            "split": "heldout",
            "expectedLabel": "no_change",
            "subtype": "unchanged_clean",
            "roomType": "kitchen_floor_plinth",
            "moveInDefect": None,
            "moveOutDefect": None,
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out clean unchanged kitchen cabinet plinth and floor tiles.",
        },
        {
            "id": "ho_03_unchanged_lighting_kitchen",
            "split": "heldout",
            "expectedLabel": "no_change",
            "subtype": "unchanged_lighting_shadow",
            "roomType": "kitchen_splashback",
            "moveInDefect": None,
            "moveOutDefect": None,
            "moveOutEffect": "lighting_warm_shadow",
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out warm tungsten + diagonal shadow across unchanged kitchen splashback.",
        },
        {
            "id": "ho_04_unchanged_lighting_hallway",
            "split": "heldout",
            "expectedLabel": "no_change",
            "subtype": "unchanged_lighting_shadow",
            "roomType": "hallway_doorframe",
            "moveInDefect": None,
            "moveOutDefect": None,
            "moveOutEffect": "lighting_cool_bright",
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out cool bright daylight shift on unchanged hallway doorframe.",
        },
        {
            "id": "ho_05_unchanged_angle_living",
            "split": "heldout",
            "expectedLabel": "no_change",
            "subtype": "unchanged_angle_shift",
            "roomType": "living_wall_magnolia",
            "moveInDefect": None,
            "moveOutDefect": None,
            "moveOutEffect": None,
            "angleShift": True,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out angle/zoom shift on unchanged living room wall.",
        },
        {
            "id": "ho_06_unchanged_angle_bathroom",
            "split": "heldout",
            "expectedLabel": "no_change",
            "subtype": "unchanged_angle_shift",
            "roomType": "bathroom_tile_sink",
            "moveInDefect": None,
            "moveOutDefect": None,
            "moveOutEffect": "lighting_warm_shadow",
            "angleShift": True,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out angle shift + warm shadow on unchanged bathroom tiles and sink.",
        },
        # 4 new damage
        {
            "id": "ho_07_new_carpet_burn",
            "split": "heldout",
            "expectedLabel": "new",
            "subtype": "new_damage",
            "roomType": "bedroom_carpet_wall",
            "moveInDefect": None,
            "moveOutDefect": ("carpet_burn", (505, 452)),
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out new charred burn mark on bedroom carpet.",
        },
        {
            "id": "ho_08_new_bathroom_tile_crack",
            "split": "heldout",
            "expectedLabel": "new",
            "subtype": "new_damage",
            "roomType": "bathroom_tile_sink",
            "moveInDefect": None,
            "moveOutDefect": ("tile_crack", (465, 225)),
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out new fracture and glaze chip on bathroom ceramic tiles.",
        },
        {
            "id": "ho_09_new_hallway_wall_gouge",
            "split": "heldout",
            "expectedLabel": "new",
            "subtype": "new_damage",
            "roomType": "hallway_doorframe",
            "moveInDefect": None,
            "moveOutDefect": ("wall_gouge", (590, 265)),
            "moveOutEffect": "lighting_warm_shadow",
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out new plaster gouge on hallway wall under warm lighting.",
        },
        {
            "id": "ho_10_new_living_skirting_dent",
            "split": "heldout",
            "expectedLabel": "new",
            "subtype": "new_damage",
            "roomType": "living_wall_magnolia",
            "moveInDefect": None,
            "moveOutDefect": ("skirting_dent", (520, 444)),
            "moveOutEffect": None,
            "angleShift": True,
            "unmatchedRoom": None,
            "fakeGps": True,
            "notes": "Held-out new skirting board paint chip/dent under slight angle shift.",
        },
        # 3 already_there
        {
            "id": "ho_11_old_worktop_burn",
            "split": "heldout",
            "expectedLabel": "already_there",
            "subtype": "preexisting_clean",
            "roomType": "kitchen_splashback",
            "moveInDefect": ("worktop_burn", (475, 448)),
            "moveOutDefect": ("worktop_burn", (475, 448)),
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out pre-existing worktop burn present in both clips.",
        },
        {
            "id": "ho_12_old_skirting_dent_lighting",
            "split": "heldout",
            "expectedLabel": "already_there",
            "subtype": "preexisting_lighting",
            "roomType": "hallway_doorframe",
            "moveInDefect": ("skirting_dent", (545, 412)),
            "moveOutDefect": ("skirting_dent", (545, 412)),
            "moveOutEffect": "lighting_cool_bright",
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out pre-existing skirting dent under brighter daylight.",
        },
        {
            "id": "ho_13_old_wall_gouge_angle",
            "split": "heldout",
            "expectedLabel": "already_there",
            "subtype": "preexisting_angle",
            "roomType": "bedroom_carpet_wall",
            "moveInDefect": ("wall_gouge", (545, 225)),
            "moveOutDefect": ("wall_gouge", (545, 225)),
            "moveOutEffect": None,
            "angleShift": True,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out pre-existing bedroom wall gouge under angle shift.",
        },
        # 4 cleaning
        {
            "id": "ho_14_cleaning_coffee_worktop",
            "split": "heldout",
            "expectedLabel": "cleaning",
            "subtype": "cleaning_spill",
            "roomType": "kitchen_splashback",
            "moveInDefect": None,
            "moveOutDefect": ("coffee_spill_ring", (485, 452)),
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out dried coffee ring and splash drips on kitchen worktop.",
        },
        {
            "id": "ho_15_cleaning_grease_plinth",
            "split": "heldout",
            "expectedLabel": "cleaning",
            "subtype": "cleaning_grease",
            "roomType": "kitchen_floor_plinth",
            "moveInDefect": None,
            "moveOutDefect": ("grease_splatter", (495, 240)),
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out cooking grease splatters on lower kitchen cabinet doors.",
        },
        {
            "id": "ho_16_cleaning_muddy_hallway",
            "split": "heldout",
            "expectedLabel": "cleaning",
            "subtype": "cleaning_dirt",
            "roomType": "hallway_doorframe",
            "moveInDefect": None,
            "moveOutDefect": ("muddy_footprints", (535, 488)),
            "moveOutEffect": "lighting_warm_shadow",
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out muddy shoe prints on hallway floorboards.",
        },
        {
            "id": "ho_17_cleaning_limescale_tiles",
            "split": "heldout",
            "expectedLabel": "cleaning",
            "subtype": "cleaning_limescale",
            "roomType": "bathroom_tile_sink",
            "moveInDefect": None,
            "moveOutDefect": ("limescale_soap_scum", (495, 295)),
            "moveOutEffect": None,
            "angleShift": True,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out soap scum and limescale streaks on bathroom wall tiles.",
        },
        # 3 cant_tell
        {
            "id": "ho_18_cant_tell_blur_kitchen",
            "split": "heldout",
            "expectedLabel": "cant_tell",
            "subtype": "unclear_motion_blur",
            "roomType": "kitchen_splashback",
            "moveInDefect": None,
            "moveOutDefect": ("tile_crack", (485, 245)),
            "moveOutEffect": "severe_motion_blur",
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out severely motion-blurred kitchen move-out walkthrough.",
        },
        {
            "id": "ho_19_cant_tell_glare_bathroom",
            "split": "heldout",
            "expectedLabel": "cant_tell",
            "subtype": "unclear_glare",
            "roomType": "bathroom_tile_sink",
            "moveInDefect": None,
            "moveOutDefect": None,
            "moveOutEffect": "glare_washout",
            "angleShift": False,
            "unmatchedRoom": None,
            "fakeGps": False,
            "notes": "Held-out blown-out glare washing out bathroom tiles.",
        },
        {
            "id": "ho_20_cant_tell_unmatched_rooms",
            "split": "heldout",
            "expectedLabel": "cant_tell",
            "subtype": "unclear_unmatched_view",
            "roomType": "bedroom_carpet_wall",
            "moveInDefect": None,
            "moveOutDefect": None,
            "moveOutEffect": None,
            "angleShift": False,
            "unmatchedRoom": "kitchen_floor_plinth",
            "fakeGps": False,
            "notes": "Held-out non-overlapping areas: bedroom at move-in vs kitchen floor plinth at move-out.",
        },
    ]

    return dev_cases + heldout_cases


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> None:
    if shutil.which("ffmpeg") is None:
        sys.exit("Error: ffmpeg is required on PATH.")

    specs = build_specs()
    manifest_cases: list[dict[str, Any]] = []
    heldout_hashes: dict[str, str] = {}

    for idx, spec in enumerate(specs, start=1):
        seed = 1000 + idx * 37
        split_dir = FIXTURES_DIR / spec["split"] / spec["id"]
        split_dir.mkdir(parents=True, exist_ok=True)

        base_in = render_room_base(spec["roomType"], seed)
        if spec["moveInDefect"]:
            d_type, d_pos = spec["moveInDefect"]
            base_in = apply_defect(base_in, d_type, d_pos, seed + 5)

        if spec["unmatchedRoom"]:
            base_out = render_room_base(spec["unmatchedRoom"], seed + 99)
        else:
            # Same physical room base (same seed -> identical background structure)
            base_out = render_room_base(spec["roomType"], seed)
            if spec["moveOutDefect"]:
                d_type, d_pos = spec["moveOutDefect"]
                base_out = apply_defect(base_out, d_type, d_pos, seed + 5)

        move_in_mp4 = split_dir / "move_in.mp4"
        move_out_mp4 = split_dir / "move_out.mp4"

        # Pan smoothly across center region (where landmarks & defects live)
        pan_start_in, pan_end_in, base_y_in = 135, 255, 110
        pan_start_out = 160 if spec["angleShift"] else 142
        pan_end_out = 280 if spec["angleShift"] else 260
        base_y_out = 98 if spec["angleShift"] else 112

        encode_pan_video(
            base_in,
            move_in_mp4,
            pan_start_x=pan_start_in,
            pan_end_x=pan_end_in,
            base_y=base_y_in,
            seed=seed + 11,
            angle_shift=False,
            frame_effect=None,
            fake_gps=spec["fakeGps"],
        )
        encode_pan_video(
            base_out,
            move_out_mp4,
            pan_start_x=pan_start_out,
            pan_end_x=pan_end_out,
            base_y=base_y_out,
            seed=seed + 29,
            angle_shift=spec["angleShift"],
            frame_effect=spec["moveOutEffect"],
            fake_gps=spec["fakeGps"],
        )

        # Save one labeled preview pair for a few dev cases so humans can visually inspect fixture realism
        if idx in (1, 3, 7, 11, 14, 15, 18):
            preview_dir = FIXTURES_DIR / "previews"
            preview_dir.mkdir(parents=True, exist_ok=True)
            mid_in = base_in.crop((195, 110, 195 + VIDEO_W, 110 + VIDEO_H))
            mid_out = base_out.crop((200, 112, 200 + VIDEO_W, 112 + VIDEO_H))
            if spec["moveOutEffect"]:
                mid_out = apply_lighting_or_artifact(mid_out, spec["moveOutEffect"], seed + 44)
            side = Image.new("RGB", (VIDEO_W * 2 + 12, VIDEO_H), (30, 30, 30))
            side.paste(mid_in, (0, 0))
            side.paste(mid_out, (VIDEO_W + 12, 0))
            side.save(preview_dir / f"{spec['id']}.png")

        rel_in = str(move_in_mp4.relative_to(ROOT))
        rel_out = str(move_out_mp4.relative_to(ROOT))
        h_in = sha256_file(move_in_mp4)
        h_out = sha256_file(move_out_mp4)

        if spec["split"] == "heldout":
            heldout_hashes[rel_in] = h_in
            heldout_hashes[rel_out] = h_out

        manifest_cases.append(
            {
                "id": spec["id"],
                "split": spec["split"],
                "synthetic": True,
                "expectedLabel": spec["expectedLabel"],
                "subtype": spec["subtype"],
                "roomType": spec["roomType"],
                "moveInVideo": rel_in,
                "moveOutVideo": rel_out,
                "durationSeconds": round(NUM_FRAMES / FPS, 2),
                "hasFakeGpsMetadata": spec["fakeGps"],
                "expectedLocalGate": (
                    "blur" if spec["subtype"] == "unclear_motion_blur"
                    else "exposure" if spec["subtype"] in ("unclear_dark", "unclear_glare")
                    else "unmatched" if spec["subtype"] == "unclear_unmatched_view"
                    else "pass"
                ),
                "sha256": {"moveIn": h_in, "moveOut": h_out},
                "notes": spec["notes"],
            }
        )

    manifest = {
        "schemaVersion": "1.0.0",
        "synthetic": True,
        "notice": "100% programmatically synthesized test videos. Zero external datasets or private real homes.",
        "counts": {
            "total": len(manifest_cases),
            "dev": sum(1 for c in manifest_cases if c["split"] == "dev"),
            "heldout": sum(1 for c in manifest_cases if c["split"] == "heldout"),
        },
        "cases": manifest_cases,
    }
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    # Lock held-out manifest hash so it cannot silently drift
    heldout_canonical = json.dumps(heldout_hashes, sort_keys=True)
    lock_payload = {
        "warning": "DO NOT TUNE PROMPTS OR THRESHOLDS ON HELDOUT CASES. Run only for final pass-mark verification.",
        "caseCount": len(heldout_hashes) // 2,
        "bundleSha256": hashlib.sha256(heldout_canonical.encode("utf-8")).hexdigest(),
        "files": heldout_hashes,
    }
    HELDOUT_LOCK_PATH.write_text(json.dumps(lock_payload, indent=2) + "\n", encoding="utf-8")

    print(f"Generated {len(manifest_cases)} synthetic MP4 pairs ({manifest['counts']['dev']} dev, {manifest['counts']['heldout']} heldout).")
    print(f"Manifest: {MANIFEST_PATH.relative_to(ROOT)}")
    print(f"Heldout lock SHA-256: {lock_payload['bundleSha256']}")


if __name__ == "__main__":
    main()
