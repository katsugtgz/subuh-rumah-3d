"""Capture 4 smooth 640x360 animated showcase GIFs from the live WebGL2 game."""

from __future__ import annotations

import argparse
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import urllib.request

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "docs" / "showcase"
TMP_FRAMES = Path(os.environ.get("TEMP", "/tmp")) / "subuh_gif_frames"
CHROME_EXE = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
FFMPEG_EXE = r"C:\ProgramData\chocolatey\bin\ffmpeg.exe"
PORT = 3135
BASE_URL = f"http://127.0.0.1:{PORT}"


def wait_server(url: str, timeout: float = 20.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"{url}/api/health", timeout=1.5) as r:
                if r.status == 200:
                    return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError("Server failed to start on port 3135")


def encode_gif(frames_dir: Path, out_gif: Path, fps: int = 18) -> None:
    palette = frames_dir / "palette.png"
    pattern = str(frames_dir / "frame_%03d.png")
    # Try high-quality ordered Bayer dither first (no temporal error-diffusion noise),
    # stepping down color count if needed to keep GitHub README loads < 4.5 MB.
    for max_colors in (192, 144, 96):
        subprocess.run(
            [
                FFMPEG_EXE,
                "-y",
                "-framerate",
                str(fps),
                "-i",
                pattern,
                "-vf",
                f"scale=640:360:flags=lanczos,palettegen=max_colors={max_colors}:stats_mode=diff",
                str(palette),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        subprocess.run(
            [
                FFMPEG_EXE,
                "-y",
                "-framerate",
                str(fps),
                "-i",
                pattern,
                "-i",
                str(palette),
                "-lavfi",
                "scale=640:360:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle",
                str(out_gif),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if out_gif.stat().st_size < int(4.4 * 1024 * 1024):
            return


def drag_look(page, dx: float, dy: float, steps: int = 8) -> None:
    cx, cy = 640.0, 360.0
    page.mouse.move(cx, cy)
    page.mouse.down(button="left")
    for s in range(1, steps + 1):
        page.mouse.move(cx + dx * (s / steps), cy + dy * (s / steps))
        page.wait_for_timeout(12)
    page.mouse.up(button="left")


def set_dock_open(page, should_open: bool) -> None:
    btn = page.locator("button[aria-expanded]").first
    is_open = btn.get_attribute("aria-expanded") == "true"
    if is_open != should_open:
        page.keyboard.press("KeyH")
        page.wait_for_timeout(280)


def save_preview_samples(
    frames_dir: Path,
    preview_dir: Path | None,
    clip_slug: str,
    count: int,
) -> None:
    if preview_dir is None or count < 1:
        return
    preview_dir.mkdir(parents=True, exist_ok=True)
    samples = {
        "start": 0,
        "mid": count // 2,
        "end": count - 1,
    }
    for tag, idx in samples.items():
        src = frames_dir / f"frame_{idx:03d}.png"
        if src.exists():
            shutil.copy2(src, preview_dir / f"{clip_slug}_{tag}.png")


def capture_smooth_pan(
    page,
    frames_dir: Path,
    count: int,
    start_dx: float,
    start_dy: float,
    pan_dx: float,
    pan_dy: float,
    on_frame=None,
) -> None:
    frames_dir.mkdir(parents=True, exist_ok=True)
    cx0, cy0 = 640.0, 360.0
    page.mouse.move(cx0, cy0)
    page.mouse.down(button="left")
    try:
        # Pre-aim smoothly to start offset while button stays held (prevents click-raycast & camera jitter)
        for s in range(1, 13):
            f = s / 12.0
            page.mouse.move(cx0 + start_dx * f, cy0 + start_dy * f)
            page.wait_for_timeout(15)
        page.wait_for_timeout(350)

        cur_x = cx0 + start_dx
        cur_y = cy0 + start_dy
        for i in range(count):
            u = i / max(1, count - 1)
            ease = 0.5 * (1.0 - math.cos(math.pi * u))
            tx = cx0 + start_dx + pan_dx * ease
            ty = cy0 + start_dy + pan_dy * ease
            for sub in range(1, 4):
                sf = sub / 3.0
                page.mouse.move(cur_x + (tx - cur_x) * sf, cur_y + (ty - cur_y) * sf)
                page.wait_for_timeout(14)
            cur_x, cur_y = tx, ty
            if on_frame is not None:
                on_frame(i)
            page.screenshot(path=str(frames_dir / f"frame_{i:03d}.png"))
    finally:
        page.mouse.up(button="left")


def capture_frames(page, frames_dir: Path, count: int, step_fn) -> None:
    frames_dir.mkdir(parents=True, exist_ok=True)
    for i in range(count):
        step_fn(i)
        page.screenshot(path=str(frames_dir / f"frame_{i:03d}.png"))


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Capture Subuh 3D showcase GIFs.")
    parser.add_argument(
        "--clips",
        default="1,2,3,4",
        help="Comma-separated clip numbers to record (subset of 1,2,3,4).",
    )
    parser.add_argument(
        "--preview-dir",
        default=None,
        help="Optional directory to save start/mid/end PNG samples for visual review.",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    selected = {int(c.strip()) for c in args.clips.split(",") if c.strip()}
    valid = {1, 2, 3, 4}
    if not selected or not selected.issubset(valid):
        raise ValueError(f"--clips must be a non-empty subset of 1,2,3,4; got {args.clips!r}")
    preview_dir = Path(args.preview_dir) if args.preview_dir else None

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    if TMP_FRAMES.exists():
        shutil.rmtree(TMP_FRAMES)
    TMP_FRAMES.mkdir(parents=True, exist_ok=True)

    env = os.environ.copy()
    env["PORT"] = str(PORT)
    env["NODE_ENV"] = "production"
    cmd = ["cmd", "/c", "npx", "tsx", "server.ts"] if os.name == "nt" else ["npx", "tsx", "server.ts"]
    proc = subprocess.Popen(cmd, cwd=str(ROOT), env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    expected_gifs: dict[int, Path] = {
        1: OUT_DIR / "01-subuh-blue-hour.gif",
        2: OUT_DIR / "02-pagi-godrays-study.gif",
        3: OUT_DIR / "03-storm-handycam-zoom.gif",
        4: OUT_DIR / "04-upstairs-sunset-tour.gif",
    }

    try:
        wait_server(BASE_URL)
        with sync_playwright() as p:
            browser = p.chromium.launch(
                executable_path=CHROME_EXE if os.path.exists(CHROME_EXE) else None,
                headless=False,
                args=["--headless=new", "--ignore-gpu-blocklist"],
            )
            context = browser.new_context(viewport={"width": 1280, "height": 720})
            page = context.new_page()

            def mock_weather(route):
                route.fulfill(
                    status=200,
                    content_type="application/json",
                    body='{"condition":"clear","labelId":"Cerah","temperatureC":23,"humidity":68,"precipitationMm":0,"cloudCover":18,"windSpeedKmh":7,"wmoCode":0,"locationName":"Jakarta","isFallback":false,"updatedAt":"2026-12-07T00:00:00Z"}',
                )

            page.route("**/api/weather**", mock_weather)
            page.goto(f"{BASE_URL}/?autostart=1", wait_until="domcontentloaded")
            page.wait_for_function("() => window.__SUBUH_DIAG__ && window.__SUBUH_DIAG__().totalFrames > 10", timeout=15000)
            page.wait_for_timeout(500)

            # 1. Subuh 05:05 Living Room: stationary pan across cobalt blinds & sofa, toggle warm lamp [E], pan to hallway
            if 1 in selected:
                f1 = TMP_FRAMES / "clip1"
                set_dock_open(page, True)
                page.locator("#weather-mode-select").select_option("clear")
                page.get_by_role("button", name="Subuh Dingin").click()
                page.get_by_role("button", name="Ruang Tamu").click()
                page.wait_for_timeout(1250)
                set_dock_open(page, False)

                def on_frame_1(i: int) -> None:
                    if i == 12:
                        page.keyboard.press("KeyE")

                capture_smooth_pan(
                    page,
                    f1,
                    count=54,
                    start_dx=-115.0,
                    start_dy=0.0,
                    pan_dx=155.0,
                    pan_dy=0.0,
                    on_frame=on_frame_1,
                )
                page.keyboard.press("KeyE")
                save_preview_samples(f1, preview_dir, "clip1", 54)
                encode_gif(f1, expected_gifs[1], fps=18)

            # 2. Pagi 06:15 Study Room: stationary pan from chalkboard & desks right toward East sunrise god-rays
            if 2 in selected:
                f2 = TMP_FRAMES / "clip2"
                set_dock_open(page, True)
                page.locator("#weather-mode-select").select_option("clear")
                page.get_by_role("button", name="Pagi Banget").click()
                page.get_by_role("button", name="Ruang Belajar").click()
                page.wait_for_timeout(1250)
                set_dock_open(page, False)

                capture_smooth_pan(
                    page,
                    f2,
                    count=54,
                    start_dx=-76.0,
                    start_dy=2.0,
                    pan_dx=192.0,
                    pan_dy=0.0,
                )
                save_preview_samples(f2, preview_dir, "clip2", 54)
                encode_gif(f2, expected_gifs[2], fps=18)

            # 3. Storm Patio + Handycam Optical Zoom Viewfinder
            if 3 in selected:
                f3 = TMP_FRAMES / "clip3"
                set_dock_open(page, True)
                page.get_by_role("button", name="Subuh Dingin").click()
                page.get_by_role("button", name="Ruang Makan & Dapur").click()
                page.locator("#weather-mode-select").select_option("storm")
                page.wait_for_timeout(900)
                drag_look(page, 75, -10, steps=6)
                page.keyboard.press("KeyV")
                page.wait_for_timeout(200)

                def step3(i: int) -> None:
                    if i == 6:
                        page.keyboard.down("KeyC")
                    elif i == 30:
                        page.keyboard.up("KeyC")
                    elif i % 3 == 0:
                        drag_look(page, -4, 0, steps=2)
                    page.wait_for_timeout(45)

                capture_frames(page, f3, 45, step3)
                page.keyboard.up("KeyC")
                page.keyboard.press("KeyV")
                save_preview_samples(f3, preview_dir, "clip3", 45)
                encode_gif(f3, expected_gifs[3], fps=15)

            # 4. Senja Sore 17:35 Lantai 2 Loft: stationary panorama across balustrade, dusk shafts, warm desk lamp & bookcase
            if 4 in selected:
                f4 = TMP_FRAMES / "clip4"
                set_dock_open(page, True)
                page.locator("#weather-mode-select").select_option("clear")
                page.get_by_role("button", name="Senja Sore").click()
                page.get_by_role("button", name="Lantai 2 · Ruang Atas").click()
                page.wait_for_timeout(1250)
                page.keyboard.press("KeyE")
                page.wait_for_timeout(150)
                set_dock_open(page, False)

                capture_smooth_pan(
                    page,
                    f4,
                    count=54,
                    start_dx=95.0,
                    start_dy=8.0,
                    pan_dx=-205.0,
                    pan_dy=-6.0,
                )
                save_preview_samples(f4, preview_dir, "clip4", 54)
                encode_gif(f4, expected_gifs[4], fps=18)

            browser.close()

        for clip_id in sorted(selected):
            gif_path = expected_gifs[clip_id]
            im = Image.open(gif_path)
            n_frames = getattr(im, "n_frames", 1)
            size_bytes = gif_path.stat().st_size
            size_kb = size_bytes / 1024.0
            print(f"{gif_path.name}: {im.size[0]}x{im.size[1]}, {n_frames} frames, {size_kb:.1f} KB")
            assert im.size == (640, 360), f"Unexpected size for {gif_path}"
            assert n_frames >= 36, f"Too few frames in {gif_path}: {n_frames}"
            assert size_bytes < int(4.8 * 1024 * 1024), f"GIF exceeds 4.8 MB limit: {size_kb:.1f} KB"
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=4)
        except subprocess.TimeoutExpired:
            proc.kill()
        if TMP_FRAMES.exists():
            shutil.rmtree(TMP_FRAMES, ignore_errors=True)


if __name__ == "__main__":
    main()
