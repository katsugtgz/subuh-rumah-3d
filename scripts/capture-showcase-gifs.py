"""Capture 4 smooth 640x360 animated showcase GIFs from the live WebGL2 game."""

from __future__ import annotations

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


def encode_gif(frames_dir: Path, out_gif: Path, fps: int = 15) -> None:
    palette = frames_dir / "palette.png"
    pattern = str(frames_dir / "frame_%03d.png")
    subprocess.run(
        [
            FFMPEG_EXE,
            "-y",
            "-framerate",
            str(fps),
            "-i",
            pattern,
            "-vf",
            "scale=640:360:flags=lanczos,palettegen=max_colors=192:stats_mode=diff",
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
            "scale=640:360:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle",
            str(out_gif),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def drag_look(page, dx: float, dy: float, steps: int = 8) -> None:
    cx, cy = 640.0, 340.0
    page.mouse.move(cx, cy)
    page.mouse.down(button="left")
    for s in range(1, steps + 1):
        page.mouse.move(cx + dx * (s / steps), cy + dy * (s / steps))
        page.wait_for_timeout(12)
    page.mouse.up(button="left")


def capture_frames(page, frames_dir: Path, count: int, step_fn) -> None:
    frames_dir.mkdir(parents=True, exist_ok=True)
    for i in range(count):
        step_fn(i)
        page.screenshot(path=str(frames_dir / f"frame_{i:03d}.png"))


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    if TMP_FRAMES.exists():
        shutil.rmtree(TMP_FRAMES)
    TMP_FRAMES.mkdir(parents=True, exist_ok=True)

    env = os.environ.copy()
    env["PORT"] = str(PORT)
    env["NODE_ENV"] = "production"
    cmd = ["cmd", "/c", "npx", "tsx", "server.ts"] if os.name == "nt" else ["npx", "tsx", "server.ts"]
    proc = subprocess.Popen(cmd, cwd=str(ROOT), env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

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

            # 1. Subuh 05:05 Living Room -> pan to sofa/window -> toggle lamp [E] -> walk toward hallway
            f1 = TMP_FRAMES / "clip1"
            page.keyboard.press("KeyH")
            page.wait_for_timeout(200)
            page.keyboard.down("KeyW")

            def step1(i: int) -> None:
                if i < 16:
                    drag_look(page, -14, 1, steps=2)
                elif i == 18:
                    page.keyboard.press("KeyE")
                elif i >= 22:
                    drag_look(page, 12, -1, steps=2)
                page.wait_for_timeout(35)

            capture_frames(page, f1, 45, step1)
            page.keyboard.up("KeyW")
            encode_gif(f1, OUT_DIR / "01-subuh-blue-hour.gif", fps=15)

            # 2. Pagi 06:15 Study Room God-Rays & Desks
            f2 = TMP_FRAMES / "clip2"
            page.keyboard.press("KeyH")
            page.wait_for_timeout(150)
            page.get_by_role("button", name="Pagi Banget").click()
            page.get_by_role("button", name="Ruang Belajar").click()
            page.wait_for_timeout(900)
            page.keyboard.press("KeyH")
            page.wait_for_timeout(200)
            page.keyboard.down("KeyW")

            def step2(i: int) -> None:
                if i < 22:
                    drag_look(page, 8, 0.5, steps=2)
                else:
                    drag_look(page, -9, -0.5, steps=2)
                page.wait_for_timeout(35)

            capture_frames(page, f2, 45, step2)
            page.keyboard.up("KeyW")
            encode_gif(f2, OUT_DIR / "02-pagi-godrays-study.gif", fps=15)

            # 3. Storm Patio + Handycam Optical Zoom Viewfinder
            f3 = TMP_FRAMES / "clip3"
            page.keyboard.press("KeyH")
            page.wait_for_timeout(150)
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
            encode_gif(f3, OUT_DIR / "03-storm-handycam-zoom.gif", fps=15)

            # 4. Senja Sore 17:35 Foyer Staircase -> Lantai 2 Upstairs Loft Tour
            f4 = TMP_FRAMES / "clip4"
            page.locator("#weather-mode-select").select_option("clear")
            page.get_by_role("button", name="Senja Sore").click()
            page.get_by_role("button", name="Teras Dalam & Tangga").click()
            page.wait_for_timeout(850)
            page.keyboard.press("KeyH")
            page.wait_for_timeout(200)

            def step4(i: int) -> None:
                if i == 0:
                    drag_look(page, 55, -8, steps=4)
                elif i == 6:
                    page.keyboard.down("KeyD")
                elif i == 14:
                    page.keyboard.up("KeyD")
                    page.keyboard.down("KeyW")
                    page.keyboard.down("ShiftLeft")
                elif i == 34:
                    page.keyboard.up("ShiftLeft")
                    page.keyboard.up("KeyW")
                elif i > 34:
                    drag_look(page, -16, 2, steps=2)
                page.wait_for_timeout(42)

            capture_frames(page, f4, 48, step4)
            page.keyboard.up("ShiftLeft")
            page.keyboard.up("KeyW")
            page.keyboard.up("KeyD")
            encode_gif(f4, OUT_DIR / "04-upstairs-sunset-tour.gif", fps=15)

            browser.close()

        for gif_path in sorted(OUT_DIR.glob("*.gif")):
            im = Image.open(gif_path)
            n_frames = getattr(im, "n_frames", 1)
            size_kb = gif_path.stat().st_size / 1024.0
            print(f"{gif_path.name}: {im.size[0]}x{im.size[1]}, {n_frames} frames, {size_kb:.1f} KB")
            assert im.size == (640, 360), f"Unexpected size for {gif_path}"
            assert n_frames >= 36, f"Too few frames in {gif_path}: {n_frames}"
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
