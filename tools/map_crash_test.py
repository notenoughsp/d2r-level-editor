"""Crash test of the project's own maps in the game: visits every edited map of a fixed level (export
first) and checks that the game survives it and loads its models without errors.

  python -I tools/map_crash_test.py <mod name> <maps.json>

maps.json: [{"map": "act1/outdoors/bivouac", "level": 2, "x": 120, "y": 96, "models": [...]}, ...]
(x, y: subtiles in the map, the harness adds the level origin). For each map the harness warps to the
level, teleports to the map and waits a few seconds. Yo, it's all watched from the logs only: the game
window, its crash reports (a graphics driver reset shows as "Present failed") and the game's log lines
that name a model of the map. Prints PASS/FAIL lines and a summary.
"""
import json
import pathlib
import re
import subprocess
import sys
import time

MOD, MAPS = sys.argv[1], json.loads(pathlib.Path(sys.argv[2]).read_text(encoding="utf-8"))
sys.argv = [sys.argv[0], MOD]
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import explore  # noqa: E402
import ingame_test as it  # noqa: E402

PD = it.PLUGIN_DIR
LOG = it.GAME / "blz-log.txt"
STAY = 6  # seconds on each map
results = []


def check(name, ok, detail=""):
    results.append(f"{'PASS' if ok else 'FAIL'} {name}" + (f": {detail}" if detail else ""))
    if not ok:
        print(results[-1], flush=True)  # failures right away, the passes come with the summary
    return ok


def main():
    if not MAPS:
        return check("own maps to visit", False, "no edited map of a fixed level (shared random pieces can't be visited)")
    if subprocess.run(["tasklist"], capture_output=True, text=True).stdout.lower().count("d2rloader.exe"):
        return check("game closed before the test", False, "the game is running")
    log_start = LOG.stat().st_size if LOG.exists() else 0
    moves = "".join(f"L {m['level']} 0\nw 5000\nT {m['x']} {m['y']}\nw {STAY * 1000}\n" for m in MAPS)
    t0 = time.time()
    proc = explore.start_game(MOD, PD, wait=True, start_level=MAPS[0]["level"])
    (PD / "moves.txt").write_text(moves)
    (PD / "moves.wait").unlink(missing_ok=True)
    hl = PD / "harness.log"
    seen = 0
    try:
        deadline = t0 + 120 + len(MAPS) * (STAY + 15)
        while time.time() < deadline and proc.poll() is None:
            text = hl.read_text(errors="replace") if hl.exists() else ""
            seen = len(re.findall(r"after warp: player \(-?\d+,-?\d+\) in level (-?\d+)", text))
            if seen >= len(MAPS):
                time.sleep(STAY + 2)
                break
            time.sleep(1)
        alive = proc.poll() is None
    finally:
        proc.kill()
        for f in ("moves.txt", "moves.wait", it.HARNESS.name):
            for _ in range(20):
                try:
                    (PD / f).unlink(missing_ok=True)
                    break
                except PermissionError:
                    time.sleep(1)
    crash = sorted((it.GAME / "d2rloader" / "crashes").glob("*.log"), key=lambda p: p.stat().st_mtime)
    # D2RLoader 1.4 writes an "unexpected process exit" report when the test closes the game at the end:
    # that one's us, not a crash
    crash = [c for c in crash if c.stat().st_mtime > t0
             and not (alive and "Kind: unexpected process exit" in c.read_text(errors="replace"))]
    driver = any("Present failed" in c.read_text(errors="replace") for c in crash)
    check("the game ran through all maps", alive and not crash,
          "graphics driver reset (Present failed)" if driver else f"crash report {crash[-1].name}" if crash else
          "" if alive else f"the game ended early after {seen} of {len(MAPS)} maps")
    if not hl.exists():  # the test plugin writes its log as soon as it is loaded
        check("test plugin loaded", False, "D2RLoader did not load this mod's plugins; when the game starts it asks about them: "
              "choose \"Always allow this mod\" and test again")
    check("every map reached", seen >= len(MAPS), f"{seen} of {len(MAPS)}")
    with LOG.open("rb") as f:
        f.seek(log_start if LOG.stat().st_size >= log_start else 0)
        new = f.read().decode(errors="replace").lower()
    for m in MAPS:
        bad = sorted({mod.split("/")[-1] for mod in m["models"] for line in new.splitlines()
                      if mod.lower()[:-6] in line and re.search(r"fail|error|invalid|missing|not found", line)})
        check(f"{m['map']}: models load without errors", not bad, ", ".join(bad[:6]))
    passed = sum(r.startswith("PASS") for r in results)
    print("\n".join(r for r in results if r.startswith("PASS")))
    print(f"Map crash test: {passed} of {len(results)} PASS", flush=True)


if __name__ == "__main__":
    main()
