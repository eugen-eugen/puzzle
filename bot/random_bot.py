"""Move puzzle pieces using a visible Playwright browser."""

import argparse
import math
from pathlib import Path
import random
import sys
import time

from playwright.sync_api import Error, Page, sync_playwright


SNAPSHOT = """() => {
  const viewport = document.querySelector('#piecesViewport');
  const container = document.querySelector('#piecesContainer');
  if (!viewport || !container) throw new Error('Puzzle viewport not found');
  const origin = viewport.getBoundingClientRect();
  const screen = container.getBoundingClientRect();
  const scale = new DOMMatrix(getComputedStyle(viewport).transform).a;
  if (!(scale > 0)) throw new Error('Invalid puzzle zoom');
  const elements = [...viewport.querySelectorAll(':scope > .piece')];
  const pieces = elements.filter(el => {
    const canvas = el.querySelector('canvas');
    return canvas && getComputedStyle(canvas).visibility !== 'hidden';
  }).map(el => {
    const rect = el.getBoundingClientRect();
    const points = [];
    if (!el.classList.contains('group-piece')) {
      const left = Math.max(rect.left, screen.left, 0);
      const right = Math.min(rect.right, screen.right, innerWidth);
      const top = Math.max(rect.top, screen.top, 0);
      const bottom = Math.min(rect.bottom, screen.bottom, innerHeight);
      for (let x = 1; x <= 7; x++) {
        for (let y = 1; y <= 7; y++) {
          const px = left + (right - left) * x / 8;
          const py = top + (bottom - top) * y / 8;
          if (right > left && bottom > top &&
              document.elementFromPoint(px, py)?.closest('.piece') === el) {
            points.push({x: px, y: py});
          }
        }
      }
    }
    return {
      id: el.dataset.id ?? null,
      bounds: {
        left: (rect.left - origin.left) / scale,
        top: (rect.top - origin.top) / scale,
        right: (rect.right - origin.left) / scale,
        bottom: (rect.bottom - origin.top) / scale
      },
      points
    };
  });
  if (!pieces.length) throw new Error('Open a fully loaded puzzle first');
  return {
    pieces, scale,
    screen: {left: Math.max(screen.left, 0), top: Math.max(screen.top, 0),
      right: Math.min(screen.right, innerWidth), bottom: Math.min(screen.bottom, innerHeight)}
  };
}"""

INSTALL_PROBE = """() => {
  window.puzzleBotDrag = null;
  document.addEventListener('drag:move', event => {
    window.puzzleBotDrag = event.detail;
  });
}"""

CHECK_SNAP = """expectedId => {
  const detail = window.puzzleBotDrag;
  if (!detail || String(detail.piece?.id) !== expectedId) {
    throw new Error('The selected piece did not start dragging');
  }
  // The game's drag handler checks for connections before applying each mouse
  // delta. Recheck at the actual final position before releasing the mouse.
  document.dispatchEvent(new CustomEvent('drag:move', {detail: {
    piece: detail.piece, x: detail.x, y: detail.y, timestamp: performance.now()
  }}));
  return !!document.querySelector('.piece.candidate-highlight');
}"""


def enclosing_bounds(pieces):
    return {
        "left": min(piece["bounds"]["left"] for piece in pieces),
        "top": min(piece["bounds"]["top"] for piece in pieces),
        "right": max(piece["bounds"]["right"] for piece in pieces),
        "bottom": max(piece["bounds"]["bottom"] for piece in pieces),
    }


def positive_seconds(value):
    try:
        seconds = float(value)
    except ValueError as error:
        raise argparse.ArgumentTypeError("interval must be a positive number") from error
    if not math.isfinite(seconds) or seconds <= 0:
        raise argparse.ArgumentTypeError("interval must be a positive number")
    return seconds


def move_piece(page: Page, used_bounds):
    snapshot = page.evaluate(SNAPSHOT)
    current_bounds = enclosing_bounds(snapshot["pieces"])
    for edge in ("left", "top"):
        used_bounds[edge] = min(used_bounds[edge], current_bounds[edge])
    for edge in ("right", "bottom"):
        used_bounds[edge] = max(used_bounds[edge], current_bounds[edge])
    candidates = [piece for piece in snapshot["pieces"] if piece["points"]]
    random.shuffle(candidates)
    scale = snapshot["scale"]
    screen = snapshot["screen"]

    for piece in candidates:
        bounds = piece["bounds"]
        point = random.choice(piece["points"])
        min_x = max(
            used_bounds["left"] - bounds["left"],
            (screen["left"] + 2 - point["x"]) / scale,
        )
        max_x = min(
            used_bounds["right"] - bounds["right"],
            (screen["right"] - 2 - point["x"]) / scale,
        )
        min_y = max(
            used_bounds["top"] - bounds["top"],
            (screen["top"] + 2 - point["y"]) / scale,
        )
        max_y = min(
            used_bounds["bottom"] - bounds["bottom"],
            (screen["bottom"] - 2 - point["y"]) / scale,
        )
        if min_x > max_x or min_y > max_y:
            continue
        margin_x = min(0.5 / scale, (max_x - min_x) / 4)
        margin_y = min(0.5 / scale, (max_y - min_y) / 4)
        min_x, max_x = min_x + margin_x, max_x - margin_x
        min_y, max_y = min_y + margin_y, max_y - margin_y
        if max(abs(min_x), abs(max_x)) + max(abs(min_y), abs(max_y)) < 3 / scale:
            continue

        page.evaluate("window.puzzleBotDrag = null")
        page.mouse.move(point["x"], point["y"])
        page.mouse.down()
        for _ in range(100):
            dx = random.uniform(min_x, max_x) * scale
            dy = random.uniform(min_y, max_y) * scale
            if abs(dx) + abs(dy) < 3:
                continue
            page.mouse.move(point["x"] + dx, point["y"] + dy, steps=3)
            if not page.evaluate(CHECK_SNAP, piece["id"]):
                page.mouse.up()
                return True
        raise RuntimeError("Could not find a non-snapping position; stopping the bot")
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "url",
        nargs="?",
        default="https://eugen-eugen.github.io/puzzle/",
        help="Puzzle URL to open",
    )
    parser.add_argument(
        "interval",
        nargs="?",
        type=positive_seconds,
        default=3.0,
        help="Seconds between moves (default: 3)",
    )
    parser.add_argument(
        "--auto-start",
        action="store_true",
        help="Start automatically when a puzzle is ready",
    )
    parser.add_argument(
        "--profile",
        type=Path,
        default=Path.home() / ".puzzle-bot",
        help="Browser profile directory (default: ~/.puzzle-bot)",
    )
    args = parser.parse_args()

    with sync_playwright() as playwright:
        context = playwright.chromium.launch_persistent_context(
            user_data_dir=str(args.profile.expanduser()), headless=False
        )
        page = context.pages[0] if context.pages else context.new_page()
        started = False
        try:
            page.goto(args.url, wait_until="domcontentloaded")
            if args.auto_start:
                print("Waiting for a puzzle. Choose Resume or Start New if prompted.")
                page.wait_for_function(
                    """() => !document.querySelector('#resume-modal-overlay') &&
                    document.querySelectorAll('#piecesViewport > .piece canvas').length > 0""",
                    timeout=0,
                )
            else:
                print("Open or join a puzzle in the browser, then press Enter here.")
                input()
            used_bounds = enclosing_bounds(page.evaluate(SNAPSHOT)["pieces"])
            page.evaluate(INSTALL_PROBE)
            started = True
            print("Bot running. Press Ctrl+C to stop.")
            reported_no_move = False
            while True:
                moved = move_piece(page, used_bounds)
                if not moved and not reported_no_move:
                    print("No visible individual piece can move; retrying.")
                reported_no_move = not moved
                time.sleep(args.interval)
        except KeyboardInterrupt:
            print("\nStopping bot.")
        finally:
            try:
                if started and not page.is_closed():
                    page.wait_for_timeout(1500)
            finally:
                context.close()


if __name__ == "__main__":
    try:
        main()
    except (Error, EOFError, RuntimeError) as error:
        print(f"Bot error: {error}", file=sys.stderr)
        sys.exit(1)
