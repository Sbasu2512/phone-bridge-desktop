#!/usr/bin/env python3
"""Rebuilds the desktop app's icons from the two source PNGs in assets/icon-source/.

Needs: pip install vtracer potracer pillow numpy, and rsvg-convert (librsvg2-tools on Fedora).
Writes SVGs to assets/icons/, PNGs for Linux packaging to build/icons/, and the SVGs the window uses to
src/icons/.  Run from the repository root: python3 scripts/make-icons.py
"""
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
import potrace
import vtracer
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'assets' / 'icon-source'
SVG = ROOT / 'assets' / 'icons'
LINUX = ROOT / 'build' / 'icons'
NAVY = '#1f2b44'
BG_TOP, BG_BOTTOM = '#12244d', '#241a52'
for d in (SVG, LINUX):
    d.mkdir(parents=True, exist_ok=True)


def trace_mono():
    """Threshold the monochrome artwork and trace it with potrace into one clean path."""
    img = Image.open(SRC / 'phone_bridge_monochrome.png').convert('RGBA')
    white = Image.new('RGBA', img.size, (255, 255, 255, 255))
    white.alpha_composite(img)
    dark = np.array(white.convert('L')) < 128
    curves = potrace.Bitmap(~dark).trace(turdsize=40, alphamax=1.0, opttolerance=0.4)  # potracer treats False as ink
    parts = []
    for curve in curves:
        s = curve.start_point
        d = [f'M{s.x:.1f},{s.y:.1f}']
        for seg in curve.segments:
            if seg.is_corner:
                d.append(f'L{seg.c.x:.1f},{seg.c.y:.1f}L{seg.end_point.x:.1f},{seg.end_point.y:.1f}')
            else:
                d.append(f'C{seg.c1.x:.1f},{seg.c1.y:.1f} {seg.c2.x:.1f},{seg.c2.y:.1f} {seg.end_point.x:.1f},{seg.end_point.y:.1f}')
        parts.append(''.join(d) + 'Z')
    return ' '.join(parts)


def trace_colour():
    """Trace the full-colour artwork, then drop its flat background and the generator's corner sparkle."""
    cfg = vtracer.Config()
    for key, value in dict(color_precision=6, layer_difference=20, filter_speckle=6, corner_threshold=60,
                           mode='spline', hierarchical='stacked', path_precision=1).items():
        setattr(cfg, key, value)
    raw = SVG / '_raw.svg'
    vtracer.convert_file(str(SRC / 'phone_bridge.png'), str(raw), cfg)
    paths = re.findall(r'<path\b[^>]*/>', raw.read_text())
    raw.unlink()
    keep = []
    for p in paths[1:]:  # the first path is the full-bleed background
        t = re.search(r'translate\(([-\d.]+),([-\d.]+)\)', p)
        m = re.search(r'd="M([-\d.]+),([-\d.]+)', p)
        x = float(m.group(1)) + (float(t.group(1)) if t else 0)
        y = float(m.group(2)) + (float(t.group(2)) if t else 0)
        if x > 850 and y > 850:  # sparkle watermark in the bottom-right corner
            continue
        keep.append(p)
    return '\n'.join(keep)


def write_svgs(mono_d, colour_paths):
    gradient = (f'<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{BG_TOP}"/>'
                f'<stop offset="1" stop-color="{BG_BOTTOM}"/></linearGradient></defs>')
    # Artwork centred and scaled so it keeps clear of the corners.
    art = f'<g transform="translate(512 512) scale(1.1) translate(-515 -540)">{colour_paths}</g>'
    (SVG / 'phonebridge.svg').write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">{gradient}'
        f'<rect width="1024" height="1024" rx="228" fill="url(#bg)"/>{art}</svg>\n')
    # Artwork alone, for Android's adaptive icon foreground and for places with their own background.
    (SVG / 'phonebridge-foreground.svg').write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="125 150 780 780" width="780" height="780">{colour_paths}</svg>\n')
    (SVG / 'phonebridge-mono.svg').write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="100 100 824 824" width="824" height="824">'
        f'<path fill="{NAVY}" fill-rule="evenodd" d="{mono_d}"/></svg>\n')
    (SVG / 'phonebridge-mono-white.svg').write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="100 100 824 824" width="824" height="824">'
        f'<path fill="#ffffff" fill-rule="evenodd" d="{mono_d}"/></svg>\n')


def png(svg, out, size):
    out.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(['rsvg-convert', '-w', str(size), '-h', str(size), str(svg), '-o', str(out)], check=True)


def linux():
    ui = ROOT / 'src' / 'icons'
    ui.mkdir(parents=True, exist_ok=True)
    for name in ('phonebridge.svg', 'phonebridge-mono.svg'):
        (ui / name).write_text((SVG / name).read_text())
    for size in (16, 24, 32, 48, 64, 128, 256, 512):
        png(SVG / 'phonebridge.svg', LINUX / f'{size}x{size}.png', size)
    png(SVG / 'phonebridge.svg', LINUX / 'icon.png', 512)


if __name__ == '__main__':
    write_svgs(trace_mono(), trace_colour())
    linux()
    print('Icons written.', file=sys.stderr)
