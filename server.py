"""D2R level editor backend: serves the web editor and game assets straight from CASC.

  python -I server.py [port]      then open http://127.0.0.1:8765/

Read-only towards the game: assets are read from the CASC storage through CascLib.
Edited presets are written to project/<preset path> and can be exported into a mod.
"""
import hashlib
import io
import json
import mimetypes
import os
import pathlib
import re
import shutil
import socket
import subprocess
import sys
import threading
import traceback
import urllib.parse
import zipfile
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "tools"))
import base64  # noqa: E402
import functools  # noqa: E402
import gr2  # noqa: E402
import time  # noqa: E402

import casc  # noqa: E402
import collision  # noqa: E402
import model_export  # noqa: E402
from ds1 import DS1, Ds1Objects  # noqa: E402
import texture  # noqa: E402
import updater  # noqa: E402
import npc_creator  # noqa: E402

WEB = ROOT / "web"
DATA = casc.DATA
CACHE = DATA / "assets" / "cache"
PROJECT = DATA / "project"
LISTING = DATA / "assets" / "listing.tsv"

if not casc.is_game_dir(casc.GAME):
    print(f"Diablo II: Resurrected not found ({casc.GAME}). Put the folder into {casc.SETTINGS} "
          'as {"game": "<folder>"} or into the D2R_GAME variable.', file=sys.stderr)
    sys.exit(3)  # the launcher asks for the folder on this code
storage = casc.Casc()
casc_lock = threading.Lock()

# The file list of the game storage: built once (about a minute) and again after a game update.
_build_info = (pathlib.Path(casc.GAME) / ".build.info").stat().st_mtime
if not LISTING.exists() or LISTING.stat().st_mtime < _build_info:
    print("building the asset list from the game storage ...", flush=True)
    LISTING.parent.mkdir(parents=True, exist_ok=True)
    _tmp = LISTING.with_suffix(".tmp")
    with open(_tmp, "w", encoding="utf-8") as f:
        f.write("name\tsize\tavailable\n")
        for _name, _size, _avail in storage.files():
            f.write(f"{_name}\t{_size}\t{int(_avail)}\n")
    _tmp.replace(LISTING)

# lower-case virtual path ("data/hd/...") -> CASC name ("data:data\\hd\\...")
names = {}
for line in LISTING.read_text(encoding="utf-8").splitlines()[1:]:
    name, size, avail = line.split("\t")
    if avail == "1" and name.lower().startswith("data:"):
        names[name[5:].replace("\\", "/").lower()] = name


def read_asset(vpath, original=False):
    key = vpath.replace("\\", "/").lower().lstrip("/")
    if ".." in key.split("/") or ":" in key:
        raise FileNotFoundError(vpath)  # only game and project paths, nothing outside
    override = PROJECT / key
    if override.exists() and not original:
        return override.read_bytes()
    real = names.get(key)
    if not real:
        raise FileNotFoundError(vpath)
    with casc_lock:
        return storage.read(real)


def ds1_for_preset(preset_path):
    """HD preset data/hd/env/preset/<x>.json -> legacy data/global/tiles/<x>.ds1"""
    try:
        key = preset_key(preset_path)  # no ".." or other ways out of the project when the DS1 is written
    except ValueError:
        raise FileNotFoundError(preset_path) from None
    m = re.match(r"data/hd/env/preset/(.+)\.json$", key)
    ds1 = f"data/global/tiles/{m.group(1)}.ds1"
    if ds1 not in names and not (PROJECT / ds1).exists():
        raise FileNotFoundError(ds1)
    return ds1


_size_cache = {}


NPC_FILE = PROJECT.parent / "editor_state" / "npcs.json"
NPC_INI = PROJECT.parent / "editor_state" / "d2r-npc.ini"
MONSTER_FILE = PROJECT.parent / "editor_state" / "monsters.json"
ITEM_FILE = PROJECT.parent / "editor_state" / "items.json"
UNIQUE_BANKS = ("data/global/excel/uniqueitems.txt", "data/global/excel/base/uniqueitems.txt")
ITEM_PREFIX = "ui"  # index of own unique items: ui<Name>, so they are found again


def item_catalog():
    """Base items (code, name) from weapons, armor and misc, and the item properties."""
    bases = []
    for t in ("weapons", "armor", "misc"):
        for r in _excel(t):
            if r.get("code") and r.get("name") and r.get("code") != "xxx":
                bases.append({"code": r["code"], "name": r["name"], "level": r.get("level", "")})
    props = [r["code"] for r in _excel("properties") if r.get("code") and not r["code"].startswith("*")]
    return {"bases": bases, "props": props}


def items_payload():
    items = json.loads(ITEM_FILE.read_text(encoding="utf-8")) if ITEM_FILE.exists() else []
    return {"items": items, **item_catalog()}


def list_of_objects(value, what):
    """A list of JSON objects from a request, or a clear error (instead of a crash on a wrong type)."""
    if not isinstance(value, list) or not all(isinstance(v, dict) for v in value):
        raise ValueError(f"{what}: a list of objects is expected.")
    return value


def whole_number(value, default, what):
    """A whole number from a request field (empty: the default), or a clear error naming the field."""
    if value is None or value == "":
        return default
    try:
        return int(float(value))
    except (TypeError, ValueError):
        raise ValueError(f"{what}: a number is expected, not {value!r}") from None


def save_items(items):
    """Own unique items: rows in uniqueitems.txt (both table sets) and their names."""
    list_of_objects(items, "items")
    cat = item_catalog()
    codes, props = {b["code"] for b in cat["bases"]}, set(cat["props"])
    clean, keys = [], set()
    for it in items:
        name = str(it.get("name", "")).strip()[:40]
        if not name:
            raise ValueError("Every item needs a name.")
        code = str(it.get("code", "")).strip()
        if code not in codes:
            raise ValueError(f"{name}: unknown base item {code}")
        key = ITEM_PREFIX + re.sub(r"[^A-Za-z0-9]", "", name)[:30]
        while key in keys:
            key += "x"
        keys.add(key)
        plist = []
        for p in (it.get("props") or [])[:12]:
            pc = str(p.get("prop", "")).strip()
            if not pc:
                continue
            if pc not in props:
                raise ValueError(f"{name}: unknown property {pc}")
            lo = whole_number(p.get("min"), 0, f"{name}: {pc} min")
            hi = whole_number(p.get("max"), lo, f"{name}: {pc} max")
            plist.append({"prop": pc, "par": str(p.get("par", "")).strip()[:20], "min": min(lo, hi), "max": max(lo, hi)})
        clean.append({"key": key, "name": name, "code": code, "lvl": max(1, min(99, whole_number(it.get("lvl"), 1, f"{name}: level"))),
                      "lvlreq": max(1, min(99, whole_number(it.get("lvlreq"), 1, f"{name}: required level"))),
                      "rarity": max(1, min(100, whole_number(it.get("rarity"), 1, f"{name}: rarity"))),
                      "props": plist})
    for bank in UNIQUE_BANKS:
        try:
            raw = read_asset(bank, original=True).decode("latin1")
        except FileNotFoundError:
            continue
        nl = "\r\n" if "\r\n" in raw else "\n"
        rows = [r.split("\t") for r in raw.split(nl)]
        while rows and rows[-1] == [""]:
            rows.pop()
        h = rows[0]
        c = {k: i for i, k in enumerate(h)}
        for it in clean:
            row = [""] * len(h)
            row[c["index"]] = it["key"]
            for k, v in (("version", "100"), ("spawnable", "1"), ("rarity", it["rarity"]), ("lvl", it["lvl"]), ("lvl req", it["lvlreq"]),
                         ("code", it["code"]), ("*ItemName", it["name"]), ("cost mult", "5"), ("cost add", "5000"), ("*eol", "0")):
                if k in c:
                    row[c[k]] = str(v)
            for i, p in enumerate(it["props"], start=1):
                for k, v in ((f"prop{i}", p["prop"]), (f"par{i}", p["par"]), (f"min{i}", p["min"]), (f"max{i}", p["max"])):
                    if k in c:
                        row[c[k]] = str(v)
            rows.append(row)
        if clean:
            write_project(bank, (nl.join("\t".join(r) for r in rows) + nl).encode("latin1"))
        else:
            (PROJECT / bank).unlink(missing_ok=True)
    # names (the unique's index is its string key)
    strings = {it["key"]: it["name"] for it in clean}
    ids = dict(zip(strings, npc_creator.free_string_ids(read_asset, len(strings), start=61000))) if strings else {}
    for path in ("data/local/lng/strings/item-names.json", "data/local/lng/strings-legacy/item-names.json"):
        if strings:
            npc_creator.add_strings(read_asset, PROJECT, path, strings, ids)
        else:
            (PROJECT / path).unlink(missing_ok=True)
    ITEM_FILE.parent.mkdir(parents=True, exist_ok=True)
    ITEM_FILE.write_text(json.dumps(clean, indent=2, ensure_ascii=False), encoding="utf-8")
    return {"items": clean}


def all_monster_ids():
    rows = read_asset("data/global/excel/monstats.txt", original=True).decode("latin1").splitlines()
    c = rows[0].split("\t").index("Id")
    return [r.split("\t")[c] for r in rows[1:] if len(r.split("\t")) > c and r.split("\t")[c] not in ("", "Expansion")]


def load_monsters():
    return json.loads(MONSTER_FILE.read_text(encoding="utf-8")) if MONSTER_FILE.exists() else []


def monsters_payload():
    return {"monsters": load_monsters(), "ids": all_monster_ids()}


def save_monsters(monsters):
    """Own monsters: a game monster's look with own name, level, life and loot. Like NPCs they keep
    their place in the list (removed ones stay hidden), so class ids do not shift."""
    list_of_objects(monsters, "monsters")
    old = {m["id"]: m for m in load_monsters()}
    known = set(all_monster_ids())
    clean, used = [], set()
    for m in monsters:
        name = str(m.get("name", "")).strip()[:40]
        if not name:
            raise ValueError("Every monster needs a name.")
        look = str(m.get("look", "")).strip()
        if look not in known:
            raise ValueError(f"{name}: unknown game monster {look}")
        tc = str(m.get("tc") or look).strip()
        if tc not in known:
            raise ValueError(f"{name}: unknown game monster {tc} (loot)")
        mid = m.get("id") if m.get("id") in old else "cm" + npc_creator.safe_id(name)[3:]
        base, k = mid, 2
        while mid in used or (mid in old and mid != m.get("id")) or mid in known:
            mid, k = f"{base}{k}", k + 1
        used.add(mid)
        levels = m.get("level") if isinstance(m.get("level"), list) else [10, 40, 70]
        level = [max(1, min(99, whole_number(v, 1, f"{name}: level"))) for v in levels][:3]
        level += [level[-1] if level else 1] * (3 - len(level))  # normal, nightmare, hell
        clean.append({"id": mid, "name": name, "look": look, "tc": tc, "level": level,
                      "hp": max(10, min(5000, whole_number(m.get("hp"), 100, f"{name}: life"))), "removed": bool(m.get("removed"))})
    for mid, m in old.items():
        if mid not in used:
            clean.append({**m, "removed": True})
    MONSTER_FILE.parent.mkdir(parents=True, exist_ok=True)
    MONSTER_FILE.write_text(json.dumps(clean, indent=2, ensure_ascii=False), encoding="utf-8")
    npcs = json.loads(NPC_FILE.read_text(encoding="utf-8")) if NPC_FILE.exists() else []
    _, classes = rebuild_creatures(npcs, clean)
    return {"monsters": clean, "classes": classes}


def rebuild_creatures(npcs, monsters):
    """NPC and monster rows of the project's tables, and the NPC plugin's config."""
    ini, classes = npc_creator.build(npcs, read_asset, PROJECT, monsters)
    _object_names.clear()  # the "Add game object" lists come from monpreset.txt
    if npcs:
        NPC_INI.write_text("; written by the editor's NPC creator\n" + "\n".join(ini) + "\n", encoding="utf-8")
    else:
        NPC_INI.unlink(missing_ok=True)
    return ini, classes


def npcs_payload():
    data = json.loads(NPC_FILE.read_text(encoding="utf-8")) if NPC_FILE.exists() else []
    return {"npcs": data, "looks": npc_creator.looks(read_asset), "traders": npc_creator.TRADERS,
            "goods_items": [{"code": b["code"], "name": b["name"]} for b in item_catalog()["bases"]],
            "max_goods": npc_creator.MAX_GOODS}


def clean_goods(name, raw):
    """An NPC's own goods list: known base items, how many plain and how many magic copies."""
    if not isinstance(raw, list):
        return []
    known = {b["code"]: b["name"] for b in item_catalog()["bases"]}
    out, seen = [], set()
    for g in raw[:npc_creator.MAX_GOODS]:
        code = str((g or {}).get("code", "")).strip()
        if not code:
            continue
        if code not in known:
            raise ValueError(f"{name}: unknown item code {code}")
        if code in seen:
            raise ValueError(f"{name}: {known[code]} is in the goods list twice")
        seen.add(code)
        count = max(0, min(20, whole_number(g.get("count", 1), 1, f"{name}: number of {code}")))
        magic = max(0, min(20, whole_number(g.get("magic", 0), 0, f"{name}: magic {code}")))
        if count or magic:
            out.append({"code": code, "count": count, "magic": magic})
    return out


def save_npcs(npcs):
    """Check and store the NPC list, then write the NPC rows into the project's tables.
    NPCs keep their place in the list: a new NPC's class id and its place in the "Add game
    object" list follow from it, so removed NPCs are kept (hidden) instead of shifting the rest."""
    list_of_objects(npcs, "npcs")
    old = {n["id"]: n for n in (json.loads(NPC_FILE.read_text(encoding="utf-8")) if NPC_FILE.exists() else [])}
    looks = npc_creator.looks(read_asset)
    clean, used = [], set()
    for n in npcs:
        name = str(n.get("name", "")).strip()[:40]
        if not name:
            raise ValueError("Every NPC needs a name.")
        nid = n.get("id") if n.get("id") in old else npc_creator.safe_id(name)
        base = nid
        k = 2
        while nid in used or (nid in old and nid != n.get("id")) or nid in looks:
            nid = f"{base}{k}"
            k += 1
        used.add(nid)
        role = "trade" if n.get("role") == "trade" else "talk"
        look = n.get("look") if n.get("look") in looks else "charsi"
        trade_like = n.get("trade_like") if n.get("trade_like") in npc_creator.TRADERS else "charsi"
        text = "\n".join(str(n.get("text", "")).replace("\r", "").split("\n")[:6])[:600]
        entry = {"id": nid, "name": name, "look": look, "role": role, "trade_like": trade_like,
                 "text": text, "removed": bool(n.get("removed"))}
        stages = [{"stage": max(0, whole_number(st.get("stage"), 0, f"{name}: quest stage")),
                   "text": "\n".join(str(st.get("text", "")).replace("\r", "").split("\n")[:8])[:900]}
                  for st in (n.get("stages") if isinstance(n.get("stages"), list) else [])
                  if isinstance(st, dict) and str(st.get("text", "")).strip()]
        if stages:  # texts by quest stage (set by tools, not in the editor's NPC form)
            entry["stages"] = stages
        goods = clean_goods(name, n.get("goods")) if role == "trade" else []
        if goods:
            entry["goods"] = goods
        clean.append(entry)
    for nid, n in old.items():  # NPCs that vanished from the list stay as removed placeholders
        if nid not in used:
            clean.append({**n, "removed": True})
    npc_creator.own_goods_npc(clean)  # at most one own goods list (refused before anything is written)
    NPC_FILE.parent.mkdir(parents=True, exist_ok=True)
    NPC_FILE.write_text(json.dumps(clean, indent=2, ensure_ascii=False), encoding="utf-8")
    _, classes = rebuild_creatures(clean, load_monsters())
    return {"npcs": clean, "classes": classes}


def preset_size(preset_path):
    """Size in tiles of a preset's map piece (cached; DS1 headers do not change size on edits)."""
    if preset_path not in _size_cache:
        d = DS1(read_asset(ds1_for_preset(preset_path)))
        _size_cache[preset_path] = (d.width, d.height)
    return _size_cache[preset_path]


def same_size_presets(preset_path):
    """Presets whose map piece has the same size in tiles: they can replace this one."""
    want = preset_size(preset_path)
    out = []
    for name in sorted(names):
        if name.startswith("data/hd/env/preset/") and name.endswith(".json") and name != preset_path:
            try:
                if preset_size(name) == want:
                    out.append(name)
            except (FileNotFoundError, ValueError, KeyError):
                continue
    return {"size": want, "presets": out}


def replace_preset(target, source):
    """Make target a copy of source: DS1 (tiles, collision, game objects) and HD preset JSON. The
    game still uses the target's place in lvlprest.txt, so both pieces must have the same size."""
    for pth in (target, source):
        if not pth.startswith("data/hd/env/preset/") or ".." in pth or not pth.endswith(".json"):
            raise ValueError("bad path")
    if preset_size(target) != preset_size(source):
        raise ValueError(f"Size does not match: {preset_size(source)} instead of {preset_size(target)} tiles")
    stamp = time.strftime("%Y%m%d-%H%M%S")
    backup = PROJECT.parent / "editor_state" / "replaced" / stamp
    # The terrain mesh and physics stay at the source's paths: the game does not load a terrain
    # model from a new folder (black ground); both pieces have the same size.
    files = {ds1_for_preset(target): read_asset(ds1_for_preset(source))}
    j = json.loads(read_asset(source).decode("utf-8"))
    j["name"] = json.loads(read_asset(target)).get("name", j.get("name"))
    files[target] = json.dumps(j, indent=1).encode("utf-8")
    for rel, data in files.items():
        dst = PROJECT / rel
        if dst.exists():  # keep what was there, in case the replacement was a mistake
            (backup / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(dst, backup / rel)
        write_atomic(dst, data)
    links_file(target).unlink(missing_ok=True)   # links point at entities of the old layout
    draft_file(target).unlink(missing_ok=True)
    return {"replaced": target, "source": source, "files": len(files),
            "backup": str(backup) if backup.exists() else None}


def game_ds1(ds1_path):
    """The game's own DS1 of a map, or None for a map that exists only in the project (New map)."""
    try:
        return read_asset(ds1_path, original=True)
    except FileNotFoundError:
        return None


def base_ds1(ds1_path):
    """What collision "reset" goes back to: the game's DS1, or for a project-only map a copy of its
    DS1 kept from before its first collision edit (editor_state/ds1_base)."""
    game = game_ds1(ds1_path)
    if game is not None:
        return game
    base = PROJECT.parent / "editor_state" / "ds1_base" / ds1_path
    if not base.exists():
        write_atomic(base, read_asset(ds1_path))
    return base.read_bytes()


def collision_payload(ds1_path):
    d = DS1(read_asset(ds1_path))
    grid = collision.compute(d, collision.tile_table(read_asset, d))
    orig = DS1(base_ds1(ds1_path))  # a project-only map: edited against its base copy
    changed = sorted({n for key, cells in d.layers.items()
                      for n, v in enumerate(cells) if v != (orig.layers.get(key) or [0] * len(cells))[n]})
    return {"ds1": ds1_path, "width": d.width, "height": d.height, "subtiles": [d.width * 5, d.height * 5],
            "grid": base64.b64encode(grid.tobytes()).decode(),
            "edited": [[n % d.width, n // d.width] for n in changed]}


def _excel(name):
    """Rows of a data/global/excel/<name>.txt table as dicts (tab separated, header row)."""
    lines = read_asset(f"data/global/excel/{name}.txt").decode("latin1").splitlines()  # project tables too
    head = lines[0].split("\t")
    return [dict(zip(head, l.split("\t"))) for l in lines[1:] if l.strip()]


_preset_index = None


# ---------------------------------------------------------------- model thumbnails and usage
def thumb_file(path):
    return CACHE / "thumb" / (hashlib.sha1(path.lower().encode()).hexdigest()[:20] + ".webp")


usage = {"state": "idle", "done": 0, "total": 0, "index": None}


def build_usage_index():
    """Which maps use which model (all game maps and the project's), built once in the background
    and kept in the cache until the game is updated."""
    cache = CACHE / "usage_index.json"
    stamp = str(_build_info)
    try:
        data = json.loads(cache.read_text(encoding="utf-8")) if cache.exists() else {}
    except (OSError, ValueError):
        data = {}  # a damaged cache file is built again
    if data.get("stamp") == stamp and isinstance(data.get("index"), dict):
        usage.update(state="ready", index=data["index"])
        return
    presets = [k for k in names if k.startswith("data/hd/env/preset/") and k.endswith(".json")]
    usage.update(state="building", done=0, total=len(presets))
    idx = {}
    for k in presets:
        try:
            doc = json.loads(read_asset(k, original=True))
        except Exception:  # noqa: BLE001
            doc = {}
        seen = set()
        for e in doc.get("entities", []):
            for c in e.get("components", []):
                f = c.get("filename") if c.get("type") == "ModelDefinitionComponent" else None
                if f:
                    seen.add(f.lower())
        for f in seen:
            idx.setdefault(f, []).append(k)
        usage["done"] += 1
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps({"stamp": stamp, "index": idx}), encoding="utf-8")
    usage.update(state="ready", index=idx)


def _build_usage_safely():
    try:
        build_usage_index()
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        usage.update(state="error", error=str(e))  # the editor stops asking; the next search tries again


def model_usage(model):
    if usage["state"] == "error":
        err = usage.get("error", "")
        usage.update(state="idle")  # the next request builds again
        return {"state": "error", "error": f"The search through the maps failed: {err}"}
    if usage["state"] == "idle":
        usage["state"] = "building"
        threading.Thread(target=_build_usage_safely, daemon=True).start()
    if usage["state"] != "ready":
        return {"state": "building", "done": usage["done"], "total": usage["total"]}
    key = model.lower()
    maps = list(usage["index"].get(key, []))
    pdir = PROJECT / "data/hd/env/preset"  # the project's maps are read fresh
    for f in pdir.rglob("*.json") if pdir.exists() else []:
        k = f.relative_to(PROJECT).as_posix()
        try:
            txt = f.read_text(encoding="utf-8").lower()
        except Exception:  # noqa: BLE001
            continue
        if f'"{key}"' in txt and k not in maps:
            maps.append(k)
        elif f'"{key}"' not in txt and k in maps:
            maps.remove(k)
    return {"state": "ready", "maps": sorted(maps)}


def map_variants(preset_path):
    """The other maps the game may use at the same place (the other files of its lvlprest rows)."""
    out = []
    for row in preset_info(preset_path)["rows"]:
        for f in row.get("files", []):
            p = "data/hd/env/preset/" + f[:-4] + ".json"
            if p != preset_path.lower() and p not in out and known_file(p):
                out.append(p)
    return out


def copy_into(targets, entities):
    """Copies of entities (with new ids) at the same places in other maps."""
    import random
    list_of_objects(entities, "entities")
    if not isinstance(targets, list) or not all(isinstance(x, str) for x in targets):
        raise ValueError("targets: a list of map paths is expected.")
    def add_copies(doc):
        ids = {e.get("id") for e in doc.get("entities", [])}
        deps = doc.setdefault("dependencies", {}).setdefault("models", [])
        for e in entities:
            c = json.loads(json.dumps(e))
            while True:
                c["id"] = random.randrange(1, 0x7FFFFFFF)
                if c["id"] not in ids:
                    break
            ids.add(c["id"])
            doc.setdefault("entities", []).append(c)
            for comp in c.get("components", []):
                fn = comp.get("filename") if comp.get("type") == "ModelDefinitionComponent" else None
                if fn and not any(m.get("path", "").lower() == fn.lower() for m in deps):
                    deps.append({"path": fn})

    done = []
    for t in targets:
        key = preset_key(t)
        if not known_file(key):
            raise ValueError(f"unknown map {t}")
        doc = json.loads(read_asset(key))
        add_copies(doc)
        write_project(key, json.dumps(doc, indent=1).encode())
        # unsaved work of that map (a draft, e.g. in another tab) gets the copies too, or its next save drops them
        draft = draft_file(key)
        if draft.exists():
            try:
                ddoc = json.loads(draft.read_text(encoding="utf-8"))
                add_copies(ddoc)
                write_atomic(draft, json.dumps(ddoc).encode("utf-8"))
            except ValueError:
                pass  # a damaged draft stays as it is
        done.append(key)
    return {"maps": done}


def preset_info(preset_path):
    """How the game uses a map piece, from lvlprest.txt: level-specific (unique) or a generic
    piece (LevelId 0) that random level generation can place many times."""
    global _preset_index
    if _preset_index is None:
        levels = {r.get("Id"): (r.get("*StringName") or r.get("Name")) for r in _excel("levels")}
        idx = {}
        for r in _excel("lvlprest"):
            files = [r.get(f"File{i}", "0") for i in range(1, 7)]
            files = [f.replace("\\", "/").lower() for f in files if f and f != "0"]
            for f in files:
                idx.setdefault(f, []).append({"name": r.get("Name"), "levelId": int(r.get("LevelId") or 0), "files": files,
                                              "level": levels.get(r.get("LevelId")), "variants": len(files),
                                              "outdoors": r.get("Outdoors") == "1"})
        _preset_index = idx
    key = preset_path.replace("\\", "/").lower()
    m = re.match(r"data/hd/env/preset/(.+)\.json$", key)
    rows = _preset_index.get(m.group(1) + ".ds1", []) if m else []
    shared = any(r["levelId"] == 0 for r in rows) or len({r["levelId"] for r in rows}) > 1
    own = own_maps().get(preset_path)
    if own and rows:  # an own map: its own name, not the level's string key (OwnMap201)
        rows = [dict(r, level=own.get("name") or r["level"]) for r in rows]
    return {"rows": rows, "shared": shared, "known": bool(rows)}


_object_names = {}


_tile_masks = None


def ground_paths(preset_path):
    """Floor tiles the game paints with the biome's path layer (cobblestone streets, trails): tile_masks.json
    lists per tile set (DT1) the floor tiles that are paths (sequence = sub index, style = main index or
    -1 for any). A floor tile belongs to the DT1 of the map's tile files that holds its (main, sub) key.
    Returns the map size in tiles and one character per tile ("1" path, "0" not), rows from the top."""
    global _tile_masks
    from ds1 import DS1
    from dt1 import DT1
    if _tile_masks is None:
        raw = json.loads(read_asset("data/hd/env/tilemasks/tile_masks.json")).get("path_masks", {})
        _tile_masks = {k.replace("\\", "/").lower(): v for k, v in raw.items()}
    d = DS1(read_asset(ds1_for_preset(preset_path)))
    owner = {}
    for f in d.files:
        f = f.replace("\\", "/").lower().lstrip("/").removeprefix("d2/").replace(".tg1", ".dt1")
        if f in _tile_masks and known_file(f):
            for t in DT1(read_asset(f)).tiles:
                if t["orientation"] == 0:
                    owner.setdefault((t["main"], t["sub"]), f)
    out = []
    for y in range(d.height):
        for x in range(d.width):
            hit = "0"
            for layer in range(d.floor_layers):
                v = d.cell("floor", layer, x, y)
                key = ((v >> 20) & 63, (v >> 8) & 63)
                if v and any(e.get("sequence") == key[1] and e.get("style") in (-1, key[0])
                             for e in _tile_masks.get(owner.get(key), [])):
                    hit = "1"
            out.append(hit)
    return {"width": d.width, "height": d.height, "tiles": "".join(out)}


def object_parts(path):
    """The parts of an HD object (data/hd/objects/...json) as the game puts them together: every entity
    with a model, at its own transform (bases, banners and lids sit apart from the unit's origin), the
    unit's turn (UnitRootComponent.rotationOverride) and the places of its effects (fire, smoke).
    One model per part name (lit, med and hvy variants of a part: the first one that exists)."""
    key = path.replace("\\", "/").lower()
    if not re.fullmatch(r"data/hd/objects/[a-z0-9_./-]+\.json", key) or ".." in key.split("/"):
        raise ValueError(f"bad object path {path}")
    doc = json.loads(read_asset(key))
    out = {"rotation": None, "parts": [], "fx": []}
    seen = set()
    for e in doc.get("entities", []):
        comps = {c.get("type"): c for c in e.get("components", [])}
        root = comps.get("UnitRootComponent")
        if root and root.get("rotationOverride") and not root.get("doNotInheritRotation"):
            out["rotation"] = root["rotationOverride"]
        tf = comps.get("TransformDefinitionComponent") or {}
        place = {k: tf.get(k) for k in ("position", "orientation", "scale") if tf.get(k)}
        md = comps.get("ModelDefinitionComponent")
        if md and md.get("filename"):
            f = md["filename"].lower()
            part = (comps.get("UnitPartComponent") or {}).get("part") or e.get("name")
            if part not in seen and not f.startswith("data/hd/vfx/"):
                try:
                    model_file(f, 1)
                    seen.add(part)
                    out["parts"].append({"file": f, **place})
                except FileNotFoundError:
                    pass
        if comps.get("VfxDefinitionComponent"):  # also on entities whose model was skipped
            out["fx"].append({"file": comps["VfxDefinitionComponent"].get("filename", ""), **place})
    return out


_hd_objects = None


def hd_object_paths():
    """The HD unit file of every object class id (objects.txt *ID): data/hd/objects/objects.json lists one
    entry per id, in id order (names repeat, so the pairs are read in order), each with its folder.
    None for rows without a model of their own (dummy)."""
    global _hd_objects
    if _hd_objects is None:
        pairs = json.loads(read_asset("data/hd/objects/objects.json"), object_pairs_hook=lambda kv: kv)
        out = []
        for name, v in pairs:
            folder = dict(v).get("asset_path", "") if isinstance(v, list) else ""
            path = f"data/hd/objects/{folder}/{name}.json".lower()
            out.append(path if folder and folder != "dummy" and known_file(path) else None)
        _hd_objects = out
    return _hd_objects


def object_catalog(act):
    """Names of DS1 object ids for one act (act is the DS1 act field, 0-based):
    type 1 = row index among monpreset.txt rows of the act, type 2 = objpreset.txt Index -> objects.txt."""
    if act in _object_names:
        return _object_names[act]
    act_no = str(act + 1)
    npc = [{"id": i, "name": r["Place"]} for i, r in enumerate(x for x in _excel("monpreset") if x.get("Act") == act_no)]
    classes = {r.get("Class"): r.get("Name") or r.get("Class") for r in _excel("objects")}
    def label(cls):
        name = classes.get(cls)
        return cls if not name or name.lower() in ("dummy", cls.lower()) else f"{cls} ({name})"
    rows = {r.get("Class"): int(r["*ID"]) for r in _excel("objects") if r.get("*ID", "").isdigit()}  # the class id
    hd = hd_object_paths()
    def hd_of(cls):
        i = rows.get(cls)
        return hd[i] if i is not None and i < len(hd) else None
    obj = [{"id": int(r["Index"]), "name": label(r.get("ObjectClass", "")), "hd": hd_of(r.get("ObjectClass", ""))}
           for r in _excel("objpreset") if r.get("Act") == act_no and r.get("Index", "").isdigit()]
    _object_names[act] = {"npc": npc, "obj": sorted(obj, key=lambda o: o["id"])}
    return _object_names[act]


def objects_payload(ds1_path):
    d = DS1(read_asset(ds1_path))
    o = Ds1Objects(d)
    cat = object_catalog(d.act)
    nname = {e["id"]: e["name"] for e in cat["npc"]}
    oname = {e["id"]: e["name"] for e in cat["obj"]}
    path_at = {(p["x"], p["y"]): [n[:2] for n in p["nodes"]] for p in o.paths}
    ohd = {e["id"]: e.get("hd") for e in cat["obj"]}
    objs = [{**ob, "name": (nname if ob["type"] == 1 else oname).get(ob["id"], f"#{ob['id']}"),
             "hd": ohd.get(ob["id"]) if ob["type"] == 2 else None,
             "path": path_at.get((ob["x"], ob["y"]), []) if ob["type"] == 1 else []} for ob in o.objects]
    return {"editable": o.editable, "act": d.act, "objects": objs, "catalog": cat}


def edit_objects(ds1_path, new_objects):
    """Replace the object list. Each object may carry "from": [x, y] (its old position) so its NPC
    path moves along; paths of removed NPCs are dropped."""
    dst = PROJECT / ds1_path
    before = dst.read_bytes() if dst.exists() else None
    d = DS1(read_asset(ds1_path))
    o = Ds1Objects(d)
    if not o.editable:
        raise ValueError("The game objects of this DS1 file cannot be edited.")
    moved = {}
    new_paths = {}  # NPC position -> path drawn in the editor ([] removes it)
    clean = []
    for ob in new_objects:
        x, y = int(ob["x"]), int(ob["y"])
        if not (0 <= x < d.width * 5 and 0 <= y < d.height * 5):
            raise ValueError(f"Game object outside the map: subtile {x}, {y} (map: {d.width * 5} x {d.height * 5})")
        frm = tuple(ob.get("from") or (x, y))
        if ob.get("type") == 1:
            moved[frm] = (x, y)
            if "path" in ob:
                new_paths[(x, y)] = [[int(a), int(b)] for a, b in (ob["path"] or [])[:64]]
        clean.append({"type": int(ob["type"]), "id": int(ob["id"]), "x": x, "y": y, "flags": int(ob.get("flags", 0))})
    paths = []
    for p in o.paths:
        key = (p["x"], p["y"])
        if key not in moved:
            continue  # its NPC was removed
        nx, ny = moved[key]
        dx, dy = nx - p["x"], ny - p["y"]
        paths.append({"x": nx, "y": ny, "nodes": [[n[0] + dx, n[1] + dy] + n[2:] for n in p["nodes"]]})
    if new_paths:
        if d.version < 14 and any(new_paths.values()):
            raise ValueError("This DS1 file is too old for NPC paths.")
        per_node = 3 if d.version >= 15 else 2
        actions = [n[2] for p in o.paths for n in p["nodes"] if len(n) > 2]
        action = max(set(actions), key=actions.count) if actions else 1  # the map's usual node action
        paths = [p for p in paths if (p["x"], p["y"]) not in new_paths]
        for (x, y), pts in new_paths.items():
            for a, b in pts:
                if not (0 <= a < d.width * 5 and 0 <= b < d.height * 5):
                    raise ValueError(f"Path point outside the map: subtile {a}, {b}")
            if pts:
                paths.append({"x": x, "y": y, "nodes": [[a, b] + ([action] if per_node == 3 else []) for a, b in pts]})
    o.objects, o.paths = clean, paths
    d.tail = o.to_tail()
    data = d.to_bytes()
    same = data == game_ds1(ds1_path)  # None (a project-only map) is never the same
    # everything back as the game has it: no override (as edit_collision), so the export ships no copy
    write_ds1_override(ds1_path, None if same else data)
    hist = collision_history.setdefault(ds1_path, [])
    hist.append(before)
    del hist[:-100]
    collision_redo.pop(ds1_path, None)
    return objects_payload(ds1_path)


# Undo history of collision edits per DS1: previous override bytes (None = no override existed).
# Kept in memory for the editor session.
collision_history = {}


def write_ds1_override(ds1_path, data):
    dst = PROJECT / ds1_path
    if data is None:
        if dst.exists():
            dst.unlink()
    else:
        write_atomic(dst, data)


def edit_collision(ds1_path, ops):
    dst = PROJECT / ds1_path
    before = dst.read_bytes() if dst.exists() else None
    d = DS1(read_asset(ds1_path))
    if d.to_bytes() != d.raw:
        raise ValueError("This DS1 file cannot be written back without loss; edit refused.")
    game = game_ds1(ds1_path)
    d.original = DS1(base_ds1(ds1_path))  # a project-only map (New map): its base copy
    collision.apply_ops(d, ops)
    same = (game is not None and d.tail == d.original.tail and d.floor_layers == d.original.floor_layers
            and all(cells == (d.original.layers.get(key) or [0] * len(cells)) for key, cells in d.layers.items()))
    # everything (tiles and game objects) back to the original: drop the override instead of
    # shipping an identical file; a project-only map keeps its file, it is the only one
    write_ds1_override(ds1_path, None if same else d.to_bytes())
    hist = collision_history.setdefault(ds1_path, [])
    hist.append(before)
    del hist[:-100]
    collision_redo.pop(ds1_path, None)  # a new edit ends the redo chain
    return collision_payload(ds1_path)


collision_redo = {}


def current_override(ds1_path):
    dst = PROJECT / ds1_path
    return dst.read_bytes() if dst.exists() else None


def undo_collision(ds1_path):
    hist = collision_history.get(ds1_path)
    if not hist:
        return None
    collision_redo.setdefault(ds1_path, []).append(current_override(ds1_path))
    write_ds1_override(ds1_path, hist.pop())
    return collision_payload(ds1_path)


def redo_collision(ds1_path):
    redo = collision_redo.get(ds1_path)
    if not redo:
        return None
    collision_history.setdefault(ds1_path, []).append(current_override(ds1_path))
    write_ds1_override(ds1_path, redo.pop())
    return collision_payload(ds1_path)


# Links between placed objects and the collision tiles blocked for them ("Collision under object"),
# so moving or deleting the object can move or remove its collision. Editor-only sidecar file.
def preset_key(preset_path):
    """A map path from a request, checked: data/hd/env/preset/....json, nothing that leads elsewhere."""
    key = preset_path.replace("\\", "/").lower().lstrip("/")
    if not re.fullmatch(r"data/hd/env/preset/[a-z0-9_./ -]+\.json", key) or ".." in key.split("/"):
        raise ValueError(f"bad map path {preset_path}")
    return key


def links_file(preset_path):
    key = preset_key(preset_path)
    return PROJECT.parent / "editor_state" / "links" / (key.replace("/", "__") + ".json")


def read_links(preset_path):
    f = links_file(preset_path)
    try:
        data = json.loads(f.read_text()) if f.exists() else {}
    except (OSError, ValueError):
        data = {}  # a damaged links file: the map opens without links instead of failing
    return data if isinstance(data, dict) else {}


def write_links(preset_path, links):
    if not isinstance(links, dict):
        raise ValueError("links: an object is expected")
    write_atomic(links_file(preset_path), json.dumps(links, indent=1).encode("utf-8"))


# Autosaved drafts of unsaved editor work, so a crash or closed tab loses nothing.
def draft_file(preset_path):
    key = preset_key(preset_path)
    return PROJECT.parent / "editor_state" / "drafts" / (key.replace("/", "__") + ".json")


# In-game test started from the editor: export, then tools/ingame_test.py in the background.
test_state = {"running": False, "report": "", "started": 0.0, "mod": ""}


_test_lock = threading.Lock()


def start_ingame_test(name):
    with _test_lock:  # two quick clicks: one test (the server answers requests in threads)
        if test_state["running"]:
            return {"error": "A test is already running."}
        if game_running():
            return {"error": "The game is running; close it first."}
        # marked as running before the export and the thread, so the first status poll cannot see a finished test
        test_state.update(running=True, report="", started=time.time(), mod=name)
    try:
        export = export_mod(name)
    except Exception:
        test_state["running"] = False
        raise

    def worker():
        try:
            r = subprocess.run([sys.executable, "-I", str(ROOT / "tools" / "ingame_test.py"), name, "2"], creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                               capture_output=True, text=True, timeout=20 * 60)
            test_state["report"] = (r.stdout or "") + (("\n" + r.stderr) if r.returncode else "")
        except Exception as e:  # report every failure to the editor
            test_state["report"] = f"Test failed: {e}"
        finally:
            test_state["running"] = False

    threading.Thread(target=worker, daemon=True).start()
    return {"started": True, "export": export}


def start_map_crash_test(name):
    """Crash test of the own maps: export, then tools/map_crash_test.py visits every edited map of a
    fixed level in the game (in the background, the report comes like the in-game test's)."""
    maps = []
    pdir = PROJECT / "data/hd/env/preset"
    for f in sorted(pdir.rglob("*.json")) if pdir.exists() else []:
        key = f.relative_to(PROJECT).as_posix()
        try:
            info = preset_info(key)
            levels = sorted({r["levelId"] for r in info["rows"] if r["levelId"] > 0})
            if not levels or info["shared"]:
                continue  # a random piece: no fixed place in the game to go to
            w, h = preset_size(key)
            doc = json.loads(f.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001  (a broken map shows up in the export check)
            continue
        models = sorted({c["filename"] for e in doc.get("entities", []) for c in e.get("components", [])
                         if c.get("type") == "ModelDefinitionComponent" and isinstance(c.get("filename"), str)})
        maps.append({"map": key.replace("data/hd/env/preset/", "").removesuffix(".json"), "level": levels[0],
                     "x": w * 5 // 2, "y": h * 5 // 2, "models": models})
    with _test_lock:
        if test_state["running"]:
            return {"error": "A test is already running."}
        if game_running():
            return {"error": "The game is running; close it first."}
        if not maps:
            return {"error": "No edited map of a fixed level: random map pieces have no fixed place in the game."}
        test_state.update(running=True, report="", started=time.time(), mod=name)
    try:
        export = export_mod(name)
    except Exception:
        test_state["running"] = False
        raise
    mf = PROJECT.parent / "editor_state" / "crash_test_maps.json"
    mf.parent.mkdir(parents=True, exist_ok=True)
    mf.write_text(json.dumps(maps), encoding="utf-8")

    def worker():
        try:
            r = subprocess.run([sys.executable, "-I", str(ROOT / "tools" / "map_crash_test.py"), name, str(mf)],
                               creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), capture_output=True, text=True,
                               timeout=10 * 60 + len(maps) * 60)
            test_state["report"] = (r.stdout or "") + (("\n" + r.stderr) if r.returncode else "")
        except Exception as e:  # noqa: BLE001  (every failure goes into the report)
            test_state["report"] = f"Test failed: {e}"
        finally:
            test_state["running"] = False

    threading.Thread(target=worker, daemon=True).start()
    return {"started": True, "export": export, "maps": len(maps)}


def known_file(key):
    """A game file or a file of the project (models and textures made by the editor's tools)."""
    return key in names or (PROJECT / key).is_file()


def version_key(key):
    """Cache key part that changes when a project file is written again (game files never change)."""
    f = PROJECT / key
    return f"|{f.stat().st_mtime_ns}" if f.is_file() else ""


def model_file(vpath, lod):
    key = vpath.replace("\\", "/").lower()
    if re.search(r"_lod\d\.model$", key) and known_file(key):
        return key
    base = key[:-len(".model")] if key.endswith(".model") else key
    for l in [lod, 0, 1, 2]:
        cand = f"{base}_lod{l}.model"
        if known_file(cand):
            return cand
    if known_file(key):
        return key
    raise FileNotFoundError(vpath)


CHARACTER_GROUPS = ("npc", "enemy", "monsters", "player")
_base_ids = None


def monster_base(mid):
    """monstats BaseId of a monster (zombie2 -> zombie1): variants share their base's look."""
    global _base_ids
    if _base_ids is None:
        rows = read_asset("data/global/excel/monstats.txt").decode("latin1").splitlines()
        h = rows[0].split("	")
        c = {k: i for i, k in enumerate(h)}
        _base_ids = {f[c["Id"]].lower(): f[c["BaseId"]].lower() for f in (r.split("	") for r in rows[1:]) if len(f) > c["BaseId"]}
    return _base_ids.get(mid.lower())


_superunique_class = None


def character_path(ref):
    """A character JSON from its path, its monstats id (data/hd/character/<group>/<id>.json), a superunique
    name of monpreset.txt ("The Cow King" -> its monstats class) or a place_<monster> placeholder
    (place_fallen -> fallen1)."""
    global _superunique_class
    ref = ref.replace("\\", "/").lower()
    if ref.endswith(".json") and known_file(ref):
        return ref
    if _superunique_class is None:
        _superunique_class = {r.get("Superunique", "").lower(): r.get("Class", "").lower() for r in _excel("superuniques") if r.get("Class")}
    ids = [ref]
    if ref in _superunique_class:
        ids.append(_superunique_class[ref])
    if ref.startswith("place_"):
        ids += [ref[6:], ref[6:] + "1"]
    names = []
    for i in ids:
        names += [i, monster_base(i)]
    for name in names:
        for g in CHARACTER_GROUPS:
            p = f"data/hd/character/{g}/{name}.json"
            if name and known_file(p):
                return p
    raise FileNotFoundError(ref)


def character_glb(ref, lod=1, wanted=None):
    """A character as GLB with skeleton, skinning and its animations (tools/anim_export.py)."""
    import anim_export
    path = character_path(ref)
    doc = json.loads(read_asset(path))
    deps = doc.get("dependencies", {})
    # composite characters list alternatives per slot (lhand_lbw / lhand_sbw, special1_lit / _med):
    # one part per slot, the first that exists
    models, slots = [], set()
    for m in deps.get("models", []):
        p = (m.get("path") or "").lower()
        slot = p.rsplit("/", 1)[-1].split("_")[0].split(".")[0]
        if not p or slot in slots or p.startswith("data/hd/vfx/"):  # effect meshes come with their effects
            continue
        try:
            models.append(read_asset(model_file(p, lod)))
            slots.add(slot)
        except FileNotFoundError:
            continue
    skels = [s["path"] for s in deps.get("skeletons", []) if s.get("path") and known_file(s["path"].lower())]
    if models and not skels:  # some objects have no skeleton: their parts as they are
        return static_glb(models)
    if not models:
        raise FileNotFoundError(f"{path}: no model")
    # animations next to the character, or next to the skeleton it shares (rogue1 uses navi's)
    anims = None
    for folder in (path[:-len(".json")], skels[0].lower().rsplit("/skeleton/", 1)[0]):
        if known_file(f"{folder}/animation/combined.animations"):
            anims = read_asset(f"{folder}/animation/combined.animations")
            break
    return anim_export.build(models, read_asset(skels[0]), anims, wanted)


def static_glb(models_raw):
    """One GLB of several models without skeleton (their meshes side by side, as the game draws them)."""
    import model_export
    return model_export.convert_many(models_raw)


def write_project(path, data):
    key = path.replace("\\", "/").lower().lstrip("/")
    if ".." in key.split("/") or ":" in key or not key.startswith("data/"):
        raise ValueError(f"bad path {path}")
    write_atomic(PROJECT / key, data)  # a crash while saving never leaves half a file


def decode_image(b64):
    from PIL import Image
    raw = base64.b64decode(b64.split(",", 1)[-1])
    if len(raw) > 40 * 1024 * 1024:
        raise ValueError("The picture is too large (40 MB at most).")
    img = Image.open(io.BytesIO(raw))
    img.load()
    return img


def make_retexture(body):
    """A copy of a game model with new textures (tools/retexture.py) from the editor's form."""
    import retexture
    model = str(body.get("model", "")).lower()
    if not re.fullmatch(r"data/hd/[a-z0-9_/]+\.model", model):
        raise ValueError("Choose a game model first.")
    tag = str(body.get("tag", "")).lower()
    if not retexture.TAG.match(tag):
        raise ValueError("Name: four letters or digits, e.g. gold")
    mode = body.get("mode")
    if mode == "tint":
        rgb = tuple(max(0, min(255, int(v))) for v in body.get("rgb", [200, 160, 60]))
        strength = max(0.0, min(1.0, float(body.get("strength", 0.85))))
        make = lambda img, _p: retexture.tinted(img, rgb, strength)  # noqa: E731
    elif mode in ("image", "material"):
        picture = decode_image(body.get("image", ""))
        if mode == "image":
            picture = picture.convert("RGBA")
            make = lambda img, _p: picture.resize(img.size)  # noqa: E731
        else:
            repeat = max(1, min(16, int(body.get("repeat", 2))))
            make = lambda img, _p: retexture.material(img, picture, repeat)  # noqa: E731
    else:
        raise ValueError("unknown mode")
    try:
        new, textures = retexture.retexture(model, tag, make, lambda p: read_asset(p, original=True),
                                            write_project, read_asset)
    except FileNotFoundError:
        raise ValueError("Model not found: only game models can be recoloured (not copies made by the editor).")
    return {"model": new, "textures": len(textures)}


def make_import(body):
    """A new game model from an OBJ or glTF (.glb) mesh (tools/meshimport.py)."""
    import meshimport
    name = str(body.get("name", "")).lower()
    if not re.fullmatch(r"[a-z0-9_]{2,40}", name) or reserved_name(name):
        raise ValueError("Model name: 2-40 small letters, digits or _, not a Windows device name such as con")
    fname = str(body.get("filename", "")).lower()
    ext = ".glb" if fname.endswith(".glb") else ".obj" if fname.endswith(".obj") else None
    if not ext:
        raise ValueError("Mesh file: .obj or .glb")
    raw = base64.b64decode(str(body.get("mesh", "")).split(",", 1)[-1])
    if not raw or len(raw) > 60 * 1024 * 1024:
        raise ValueError("The mesh file is empty or too large (60 MB at most).")
    height = max(0.5, min(200.0, float(body.get("height", 8))))
    tex = decode_image(body["texture"]) if body.get("texture") else None
    tmp = CACHE / "import"
    tmp.mkdir(parents=True, exist_ok=True)
    src = tmp / ("upload" + ext)
    src.write_bytes(raw)
    try:
        model, verts, tris = meshimport.import_mesh(str(src), f"data/hd/env/model/custom/{name}.model",
                                                    lambda p: read_asset(p, original=True), write_project,
                                                    read_asset, tex, height)
    finally:
        src.unlink(missing_ok=True)
    return {"model": model, "vertices": verts, "triangles": tris}


def write_atomic(p, data):
    """Write a file so no reader ever sees half of it (another request, or a crash while writing):
    a temporary file next to it, then one rename."""
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(f"{p.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_bytes(data)
    # Windows: a file that is open right now (another request reading it, a virus scanner, the
    # search indexer) cannot be replaced; it is free again a moment later
    for attempt in range(20):
        try:
            os.replace(tmp, p)
            return
        except PermissionError:
            if attempt == 19:
                tmp.unlink(missing_ok=True)
                raise  # the caller reports it: a save must never look done when it was not
            time.sleep(0.05)


_cache_locks = {}
_cache_locks_guard = threading.Lock()


def cached(kind, key, make, ext):
    """A converted file (model, texture, picture) from the cache, made once: requests for the same
    file at the same moment (shared textures) wait for the first one instead of converting it again
    and racing to replace a file that others are reading."""
    h = hashlib.sha1(key.encode()).hexdigest()[:16]
    p = CACHE / kind / f"{h}.{ext}"
    if p.exists():
        return p.read_bytes()
    with _cache_locks_guard:
        lock = _cache_locks.setdefault(str(p), threading.Lock())
    with lock:
        if p.exists():  # made by the request this one waited for
            return p.read_bytes()
        data = make()
        try:
            write_atomic(p, data)
        except PermissionError:
            if not p.exists():
                raise
        return data


def sd_map(preset_path):
    """The map piece drawn with the legacy (SD) tile graphics, as PNG plus the layout numbers the
    editor needs to map pixels back to tiles (tools/sd_render.py)."""
    import sd_render  # noqa: PLC0415
    ds1_path = ds1_for_preset(preset_path)
    raw = read_asset(ds1_path)
    d = DS1(raw)
    act = ds1_path.split("/")[3]
    act_folder = "act5" if act == "expansion" else act
    paths = collision.tile_paths(d)
    key = hashlib.sha1(raw + b"".join(read_asset(p) if (PROJECT / p).exists() else p.encode() for p in paths)).hexdigest()

    def make():
        img = sd_render.render(d, read_asset, paths, act_folder)
        buf = io.BytesIO()
        img.save(buf, "PNG", optimize=False, compress_level=3)
        return buf.getvalue()

    png = cached("sd", key, make, "png")
    return png, {"width": d.width, "height": d.height, "originX": d.height * 80, "top": 320}


def make_png(vpath, mip):
    from PIL import Image
    raw = read_asset(vpath)
    t = texture.parse(raw)
    mip = min(mip, len(t["mips"]) - 1)
    # re-point the DDS writer at the requested mip
    off, size = t["mips"][mip]
    w, h = max(1, t["width"] >> mip), max(1, t["height"] >> mip)
    # Pillow decodes the block data; sRGB vs linear only matters to the GPU, so decode as UNORM
    fmt = texture.FORMATS.get(t["format"], ("BC3_UNORM",))[0].replace("_SRGB", "")
    import struct
    header = struct.pack("<4sIIIIIII44x", b"DDS ", 124, 0x1 | 0x2 | 0x4 | 0x1000 | 0x80000, h, w, size, 1, 1)
    pf = struct.pack("<II4sIIIII", 32, 0x4, b"DX10", 0, 0, 0, 0, 0)
    caps = struct.pack("<IIII4x", 0x1000, 0, 0, 0)
    dx10 = struct.pack("<IIIII", texture.DXGI[fmt], 3, 0, 1, 0)
    img = Image.open(io.BytesIO(header + pf + caps + dx10 + raw[off:off + size]))
    out = io.BytesIO()
    img.save(out, "PNG", compress_level=1)
    return out.getvalue()


def list_presets():
    out = []
    for k in names:
        if k.startswith("data/hd/env/preset/") and k.endswith(".json"):
            out.append(k)
    for p in PROJECT.rglob("*.json"):
        k = p.relative_to(PROJECT).as_posix()
        if k.startswith("data/hd/env/preset/") and k not in names:
            out.append(k)
    return sorted(out)


def list_models(q, limit, own_only=False):
    seen = []
    ql = q.lower()
    # models made by tools/retexture.py live only in the project
    own = [p.relative_to(PROJECT).as_posix().lower() for p in (PROJECT / "data/hd").rglob("*.model")] \
        if (PROJECT / "data/hd").exists() else []
    for k in ([] if own_only else list(names)) + own:
        if not k.endswith(".model") or "/hd/" not in k:
            continue
        base = re.sub(r"_lod\d\.model$", ".model", k)
        if ql and not all(w in base for w in ql.split()):  # every word somewhere in the path
            continue
        if base.endswith("terrain.model") or "/preset/" in base:
            continue
        seen.append(base)
    seen = sorted(set(seen))
    return seen[:limit], len(seen)


@functools.lru_cache(maxsize=4096)
def model_materials(path):
    """Material techniques of a model's meshes (from its LOD 0 Granny file), sorted; [] when unknown."""
    try:
        root = gr2.Granny(read_asset(model_file(path, 0))).root()
    except Exception:  # noqa: BLE001  (an own model, a broken file: no info, no fuss)
        return []
    return sorted({(m.get("ExtendedData") or {}).get("technique") for m in root.get("Materials") or [] if m} - {None, ""})


_unsafe_cache = (None, set())


def unsafe_models():
    # driver killers: mostly the game's ClutterMaterial models, which the game only scatters as ground
    # clutter and never places in a map; placed as a map model they bust the graphics driver ("Present
    # failed", DXGI_ERROR_DEVICE_REMOVED), so the model list shows them red with a warning. Read again
    # when the file changes (the model test runner adds culprits while the editor runs)
    global _unsafe_cache
    f = ROOT / "assets" / "unsafe_models.json"
    stamp = f.stat().st_mtime if f.exists() else None
    if stamp != _unsafe_cache[0]:
        _unsafe_cache = (stamp, set(json.loads(f.read_text(encoding="utf-8"))) if f.exists() else set())
    return _unsafe_cache[1]


MODINFO = PROJECT.parent / "editor_state" / "modinfo.json"
PROJECTS = PROJECT.parent / "projects"          # stored projects that are not open
CURRENT_PROJECT = PROJECT.parent / "current_project.txt"
project_lock = threading.Lock()


KITS = PROJECT.parent / "kits"  # building kits: shared by all projects


def reserved_name(name):
    """Windows device names (CON, NUL, COM1 ...) cannot be file or folder names."""
    return bool(re.fullmatch(r"(con|prn|aux|nul|com\d|lpt\d)(\..*)?", name.strip(), re.I))


def kit_file(name):
    if not re.fullmatch(r"[^\\/:*?\"<>|]{1,60}", name or "") or name.strip() != name or name.startswith("."):
        raise ValueError("Kit name: up to 60 characters, no \\ / : * ? \" < > |")
    if reserved_name(name):
        raise ValueError(f"{name} is a reserved name in Windows; choose another one.")
    return KITS / f"{name}.json"


def list_kits():
    out = []
    for f in sorted(KITS.glob("*.json"), key=lambda p: p.stem.lower()) if KITS.exists() else []:
        try:
            out.append({"name": f.stem, "count": len(json.loads(f.read_text(encoding="utf-8")).get("items", []))})
        except Exception:  # noqa: BLE001
            continue
    return out


# ---------------------------------------------------------------- act editor (d2r-world-mods)
# New areas, bosses and quest chains are built by the separate d2r-world-mods tools (World
# Waypoints, quest plugin). The editor edits their act description and runs them when they are
# found next to the editor (or in D2R_WORLD_MODS).
# d2r-world-mods: next to the editor's checkout, or (packaged program) the parts for own maps that
# tools/build_app.py copies into app/world-mods
WORLD = pathlib.Path(os.environ.get("D2R_WORLD_MODS") or (ROOT / "world-mods" if (ROOT / "world-mods").is_dir()
                                                           else ROOT.parent / "d2r-world-mods"))
_world_catalog = None


def world_available():
    return (WORLD / "tools" / "build_act6.py").exists()


def act_spec_file():
    return WORLD / "act6" / "act6.json"


def world_catalog():
    """Monster ids (for monsters, bosses' looks), treasure classes and dungeon level templates."""
    global _world_catalog
    if _world_catalog is None:
        def rows(name):
            raw = read_asset(f"data/global/excel/{name}.txt", original=True).decode("latin1").replace("\r\n", "\n").split("\n")
            head = raw[0].split("\t")
            return head, [r.split("\t") for r in raw[1:] if r]
        h, r = rows("monstats")
        c = {k: i for i, k in enumerate(h)}
        monsters = [x[c["Id"]] for x in r if len(x) > c["Id"] and x[c["Id"]] and x[c["Id"]] != "Expansion"]
        h, r = rows("treasureclassex")
        tcs = [x[0] for x in r if x and x[0]]
        h, r = rows("levels")
        c = {k: i for i, k in enumerate(h)}
        mazes = [{"id": int(x[c["Id"]]), "name": x[c["Name"]]} for x in r
                 if len(x) > c["DrlgType"] and x[c["DrlgType"]] == "1" and x[c["Id"]].isdigit()]
        _world_catalog = {"monsters": monsters, "tcs": tcs, "mazes": mazes}
    return _world_catalog


def free_offset(w, h, act=4, taken=()):
    """A free place (tiles) in an act's world for a new level of w x h tiles: not overlapping the
    game's levels of that act (levels.txt, the project's copy), nor the given rectangles, and
    below 6500 tiles (coordinates above 32767 subtiles are not drawn)."""
    raw = read_asset("data/global/excel/levels.txt").decode("latin1").replace("\r\n", "\n").split("\n")
    head = raw[0].split("\t")
    c = {k: i for i, k in enumerate(head)}
    rects = list(taken)
    for line in raw[1:]:
        r = line.split("\t")
        if len(r) <= c["OffsetY"] or r[c["Act"]] != str(act):
            continue
        try:
            ox, oy = int(r[c["OffsetX"]] or 0), int(r[c["OffsetY"]] or 0)
            sx, sy = int(r[c["SizeX"]] or 0) or 100, int(r[c["SizeY"]] or 0) or 100
        except ValueError:
            continue
        rects.append((ox, oy, sx, sy))
    m = 20
    for y in range(200, 6500 - h, 50):
        for x in range(3000, 6500 - w, 50):
            if all(x + w + m <= ox or ox + sx + m <= x or y + h + m <= oy or oy + sy + m <= y for ox, oy, sx, sy in rects):
                return [x, y]
    raise ValueError("No free place for the new area in this act's world.")


def copy_map(template, name, empty):
    """A copy of a game map (preset JSON and DS1 tiles) under a new name, optionally without its
    models and game objects (tools/showcase_map.py). The terrain stays at the template's paths."""
    template = template.replace("\\", "/").lower()
    if not re.fullmatch(r"data/hd/env/preset/[a-z0-9_/]+\.json", template):
        raise ValueError("Choose a map as template.")
    if not re.fullmatch(r"[a-z0-9_]{2,40}", name) or reserved_name(name):
        raise ValueError("Map name: 2-40 small letters, digits or _, not a Windows device name such as con")
    dst = template.rsplit("/", 1)[0] + f"/{name}.json"
    if known_file(dst):
        raise ValueError(f"{dst} exists already.")
    doc = json.loads(read_asset(template))
    terrain = any(c.get("type") == "TerrainDefinitionComponent" for e in doc.get("entities", []) for c in e.get("components", []))
    if empty:
        doc["entities"] = [e for e in doc.get("entities", [])
                           if any(c.get("type") in ("TerrainDefinitionComponent", "TerrainStampDefinitionComponent") for c in e.get("components", []))]
    doc["name"] = name
    write_project(dst, json.dumps(doc, indent=1).encode())
    src_ds1, dst_ds1 = ds1_for_preset(template), dst.replace("data/hd/env/preset/", "data/global/tiles/")[:-5] + ".ds1"
    d = DS1(read_asset(src_ds1))
    if empty:
        o = Ds1Objects(d)
        if o.editable:
            o.objects, o.paths = [], []
            d.tail = o.to_tail()
    write_project(dst_ds1, d.to_bytes())
    w, h = preset_size(template)
    return {"path": dst, "size": [w, h], "terrain": terrain}


OWN_MAPS_FILE = PROJECT.parent / "editor_state" / "own_maps.json"


def own_maps():
    """The brand-new maps made with the New map dialog: path -> settings (the map menu uses them)."""
    try:
        return json.loads(OWN_MAPS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def new_map_options():
    import new_map as nm
    return {"grounds": [{"key": k, "name": v[0]} for k, v in nm.GROUNDS.items()],
            "content": [{"key": k, "name": v[0], "default": k == "waypoint"} for k, v in nm.CONTENT.items()],
            "min": nm.MIN_TILES, "max": nm.MAX_TILES, "own": len(own_maps()), "world": (WORLD / "tools" / "own_maps.py").exists()}


def new_map(body):
    """A completely new map in the project (tools/new_map.py): any size, a ground type, hills and
    start content. It goes into the folder of the ground's game map, so its tile set fits."""
    import new_map as nm
    name = str(body.get("name", "")).strip().lower()
    if not re.fullmatch(r"[a-z0-9_]{2,40}", name) or reserved_name(name):
        raise ValueError("Map name: 2-40 small letters, digits or _, not a Windows device name such as con")
    ground = body.get("ground")
    if ground not in nm.GROUNDS:
        raise ValueError("Choose a ground type.")
    template = nm.GROUNDS[ground][1]
    width, height = whole_number(body.get("width"), 0, "width"), whole_number(body.get("height"), 0, "height")
    if not (nm.MIN_TILES <= width <= nm.MAX_TILES and nm.MIN_TILES <= height <= nm.MAX_TILES):
        raise ValueError(f"Size: {nm.MIN_TILES} to {nm.MAX_TILES} tiles each way.")
    try:
        hills = min(max(float(body.get("hills", 0)), 0.0), 1.0)
    except (TypeError, ValueError):
        raise ValueError("Hills: a number from 0 to 1") from None
    seed = whole_number(body.get("seed", 1), 1, "seed")
    content = [k for k in body.get("content", []) if isinstance(k, str)]
    path = template.rsplit("/", 1)[0] + f"/{name}.json"
    if known_file(path) or known_file(path.replace("data/hd/env/preset/", "data/global/tiles/")[:-5] + ".ds1"):
        raise ValueError(f"A map {name} exists already in {path.rsplit('/', 1)[0]}.")
    objects = nm.content_objects(content, width + 1, height + 1)
    files = nm.build(lambda p: read_asset(p, original=True), write_project, read_asset, path, width, height,
                     hills, seed, template_preset=template, template_ds1=ds1_for_preset(template), objects=objects,
                     level=nm.GROUNDS[ground][2])
    maps = own_maps()
    maps[path] = {"name": body.get("title") or name, "ground": ground, "size": [width, height], "hills": hills,
                  "seed": seed, "content": content, "act": nm.OWN_MAPS_ACT}
    write_atomic(OWN_MAPS_FILE, json.dumps(maps, indent=1).encode())
    _size_cache.pop(path, None)
    return {"path": path, "size": [width, height], "files": files}


def live_own_maps():
    """The own maps whose map file is still in the project (a map can be reset or deleted by hand)."""
    return {p: m for p, m in own_maps().items() if (PROJECT / p).is_file() and m.get("size")}


def own_map_list():
    """The own maps with their names, sizes and stairs (the editor's "Stairs to other maps" box)."""
    live = live_own_maps()
    return {"maps": [{"path": p, "name": m.get("name") or p.rsplit("/", 1)[-1][:-5], "size": m.get("size"),
                      "links": [l for l in m.get("links", []) if l.get("to") in live]} for p, m in sorted(live.items())]}


def _stairs_cells(tile):
    return {(tile[0], tile[1]), (tile[0] + 1, tile[1])}


def free_stairs_tile(size, taken, start):
    """The tile nearest to start where stairs (two tiles side by side) fit inside the map, a tile away from
    other stairs and not on the waypoint in the middle of the map (taken: cells of the other stairs)."""
    w, h = size
    cx, cy = w // 2, h // 2
    taken = {(a + dx, b + dy) for a, b in taken for dx in (-1, 0, 1) for dy in (-1, 0, 1)}  # a tile of room between stairs
    for r in range(max(w, h)):
        for dy in range(-r, r + 1):
            for dx in range(-r, r + 1):
                if max(abs(dx), abs(dy)) != r:
                    continue
                x, y = start[0] + dx, start[1] + dy
                cells = _stairs_cells((x, y))
                if (0 <= x < w - 1 and 0 <= y < h and not cells & taken
                        and not any(abs(a - cx) <= 1 and abs(b - cy) <= 1 for a, b in cells)):
                    return [x, y]
    raise ValueError("No free place for stairs in the map.")


def save_own_map_links(body):
    """Stairs of one own map to other own maps: [{tile: [x, y], to: path, dir: down|up}]. Stairs always
    come in pairs (a warp into a map without stairs back crashes the game), so the other map gets
    stairs back (near its middle, the other way) when it has none, and loses them with these."""
    maps, live = own_maps(), live_own_maps()
    path = body.get("path")
    if path not in live:
        raise ValueError("Stairs only go between own maps (New map dialog).")
    if not isinstance(body.get("links", []), list) or not all(isinstance(l, dict) for l in body.get("links", [])):
        raise ValueError("links: a list of stairs is expected.")
    w, h = maps[path]["size"]
    links, seen, taken = [], set(), set()
    for link in body.get("links", []):
        to = link.get("to")
        if to not in live:  # stairs to a map that was removed: they go (else nothing here could be saved)
            continue
        if to == path or to in seen:
            raise ValueError("Each stairs needs another own map, and one map only once.")
        tile = link.get("tile") or []
        if not isinstance(tile, list):
            raise ValueError("Stairs tile: [x, y] is expected.")
        if len(tile) == 2:
            x, y = (whole_number(v, 0, "tile") for v in tile)
            if not (0 <= x < w - 1 and 0 <= y < h):
                raise ValueError(f"Stairs tile {x},{y} is outside the map ({w} x {h} tiles; the stairs take two tiles side by side).")
            if _stairs_cells((x, y)) & taken:  # on other stairs: the nearest free spot instead
                x, y = free_stairs_tile((w, h), taken, (x, y))
        else:  # no tile given (the plan's Shift + drag): a free spot near the middle
            x, y = free_stairs_tile((w, h), taken, (w // 2 - 3, h // 2))
        links.append({"tile": [x, y], "to": to, "dir": "up" if link.get("dir") == "up" else "down"})
        taken |= _stairs_cells((x, y))
        seen.add(to)
    if len(links) > 8:
        raise ValueError("At most 8 stairs per map.")
    old = {l.get("to") for l in maps[path].get("links", [])}
    for to in old - seen:  # stairs gone here: their way back goes too
        if to in maps:
            maps[to]["links"] = [l for l in maps[to].get("links", []) if l.get("to") != path]
    added = []
    for l in links:
        back = maps[l["to"]].setdefault("links", [])
        other = "down" if l["dir"] == "up" else "up"  # the way back always goes the other way
        mine = next((b for b in back if b.get("to") == path), None)
        if mine:
            mine["dir"] = other
        else:
            if len(back) >= 8:
                raise ValueError(f"{maps[l['to']].get('name') or l['to']} has 8 stairs already.")
            tw, th = maps[l["to"]]["size"]
            busy = set().union(*(_stairs_cells(b["tile"]) for b in back)) if back else set()
            back.append({"tile": free_stairs_tile((tw, th), busy, (tw // 2 + 2, th // 2)), "to": path, "dir": other})
            added.append(l["to"])
    maps[path]["links"] = links
    write_atomic(OWN_MAPS_FILE, json.dumps(maps, indent=1).encode())
    return {**own_map_list(), "added_back": added}


OWN_MAPS_IDS = PROJECT.parent / "editor_state" / "own_maps_ids.json"


def own_maps_step(*args):
    """d2r-world-mods/tools/own_maps.py (build: register the own maps in the project; install <mod>:
    the d2r-maps plugin, its ini and the window graphics into an exported mod)."""
    tool = WORLD / "tools" / "own_maps.py"
    if not tool.exists():
        raise ValueError(f"Own maps need d2r-world-mods ({WORLD}); it was not found.")
    env = dict(os.environ, D2R_EDITOR_DATA=str(PROJECT.parent), D2R_GAME=str(casc.GAME), D2R_EDITOR_TOOLS=str(ROOT / "tools"))
    r = subprocess.run([sys.executable, "-I", str(tool), *args], env=env, capture_output=True, text=True, timeout=1200)
    if r.returncode:
        raise ValueError("Own maps: " + ((r.stdout or "") + (r.stderr or ""))[-1500:])
    return (r.stdout or "").strip()


def own_maps_used():
    """Own maps to put into the game: maps of the New map dialog, or ones that were (their levels
    must turn into Unused rows when the last map is removed)."""
    return bool(own_maps()) or OWN_MAPS_IDS.exists()


# The Horadric Cube recipe that opens the yellow portal to the own maps. own_maps.py writes it into
# cubemain.txt at export; the d2r-maps plugin knows the portal by its level, not by the recipe.
OWN_MAPS_RECIPE = PROJECT.parent / "editor_state" / "own_maps_recipe.json"
RECIPE_DEFAULT = [{"code": "isc", "qty": 1}]  # a Scroll of Identify alone
CUBE_SLOTS = 12  # the cube is 3 x 4


def cube_choices():
    """What a recipe input can be: base items (code -> name) and item types ("any ring")."""
    items = {b["code"]: b["name"] for b in item_catalog()["bases"]}
    for r in _excel("itemtypes"):
        if r.get("Code") and r.get("ItemType") and r["Code"] not in items:
            items[r["Code"]] = "any " + r["ItemType"]
    return items


def recipe_text(inputs):
    names = cube_choices()
    return " + ".join((f"{i['qty']} × " if i["qty"] > 1 else "") + names.get(i["code"], i["code"]) for i in inputs)


def own_maps_recipe():
    try:
        inputs = json.loads(OWN_MAPS_RECIPE.read_text(encoding="utf-8"))["inputs"]
    except (OSError, ValueError, KeyError):
        inputs = RECIPE_DEFAULT
    return {"inputs": inputs, "text": recipe_text(inputs), "default": RECIPE_DEFAULT,
            "choices": [{"code": k, "name": v} for k, v in sorted(cube_choices().items(), key=lambda kv: kv[1].lower())]}


def save_own_maps_recipe(body):
    """Check and store the recipe: known items, 1-7 kinds, at most 12 things in the cube, and not
    the same inputs as a recipe the game has already (the game would take the first one)."""
    if body.get("reset"):
        OWN_MAPS_RECIPE.unlink(missing_ok=True)
        return own_maps_recipe()
    raw = body.get("inputs")
    if not isinstance(raw, list) or not 1 <= len(raw) <= 7:
        raise ValueError("A recipe needs 1 to 7 different things.")
    known = cube_choices()
    inputs, seen = [], set()
    for i in raw:
        code = str((i or {}).get("code", "")).strip()
        if code not in known:
            raise ValueError(f"Unknown item code: {code or '(empty)'}")
        if code in seen:
            raise ValueError(f"{known[code]} is listed twice; raise its number instead.")
        seen.add(code)
        inputs.append({"code": code, "qty": max(1, min(CUBE_SLOTS, whole_number(i.get("qty", 1), 1, "number")))})
    if sum(i["qty"] for i in inputs) > CUBE_SLOTS:
        raise ValueError(f"The cube holds at most {CUBE_SLOTS} things.")
    mine = sorted((i["code"], i["qty"]) for i in inputs)
    for r in _excel("cubemain"):
        if r.get("enabled") != "1" or r.get("description", "").startswith("Own maps portal"):
            continue
        theirs = []
        for k in range(1, 8):
            v = r.get(f"input {k}", "").strip('"')
            if v:
                parts = v.split(",")
                q = next((int(p[4:]) for p in parts[1:] if p.startswith("qty=") and p[4:].isdigit()), 1)
                theirs.append((parts[0], q))
        if sorted(theirs) == mine:
            raise ValueError(f"The game already has a recipe with these things: {r.get('description', '')}")
    write_atomic(OWN_MAPS_RECIPE, json.dumps({"inputs": inputs}, indent=1).encode())
    return own_maps_recipe()


def world_state():
    if not world_available():
        return {"available": False, "path": str(WORLD)}
    return {"available": True, "path": str(WORLD), "spec": json.loads(act_spec_file().read_text(encoding="utf-8")),
            "catalog": world_catalog()}


def save_act_spec(spec):
    for key in ("levels", "zones", "bosses", "quest", "npcs", "questlog"):
        if key not in spec:
            raise ValueError(f"The act description needs '{key}'.")
    ids = [z["id"] for z in spec["zones"]]
    if len(ids) != len(set(ids)):
        raise ValueError("Two areas have the same level id.")
    f = act_spec_file()
    backup = f.with_suffix(".json.bak")
    if f.exists():
        shutil.copy2(f, backup)
    f.write_text(json.dumps(spec, indent=2, ensure_ascii=False), encoding="utf-8")
    return {"saved": str(f)}


def build_act(export_name=None):
    """Run the act build into this editor's project; optionally export the mod and install d2r-world."""
    env = dict(os.environ, D2R_EDITOR_DATA=str(PROJECT.parent), D2R_GAME=str(casc.GAME),
               D2R_EDITOR_TOOLS=str(ROOT / "tools"), ACT_SPEC=str(act_spec_file()))
    out = []

    def run(args):
        r = subprocess.run([sys.executable, "-I", *args], env=env, capture_output=True, text=True, timeout=1200)
        out.append((r.stdout or "") + (r.stderr or ""))
        if r.returncode:
            raise ValueError("\n".join(out)[-3000:])
    run([str(WORLD / "tools" / "build_act6.py")])
    result = {"log": "\n".join(out)[-6000:]}
    if export_name:
        result["export"] = export_mod(export_name, read_modinfo())
        prefix = json.loads(act_spec_file().read_text(encoding="utf-8")).get("prefix", "a6")
        run([str(WORLD / "tools" / "install_world.py"), export_name, "--zones", f"{prefix}_*"])
        result["log"] = "\n".join(out)[-6000:]
    return result


# ---------------------------------------------------------------- into the game
def game_running():
    """D2RLoader runs its own copy of the game, so both process names count."""
    try:
        r = subprocess.run(["tasklist", "/NH", "/FO", "CSV"], capture_output=True, text=True, timeout=15)
    except subprocess.TimeoutExpired:
        return True  # unsure: better not start a second game

    names = {line.split(",")[0].strip('"').lower() for line in r.stdout.splitlines() if line}
    return bool(names & {"d2r.exe", "d2rloader.exe"})


def level_rows():
    raw = read_asset("data/global/excel/levels.txt").decode("latin1").replace("\r\n", "\n").split("\n")
    head = raw[0].split("\t")
    c = {k: i for i, k in enumerate(head)}
    out = {}
    for line in raw[1:]:
        r = line.split("\t")
        if len(r) > c["OffsetY"] and r[c["Id"]].isdigit():
            out[int(r[c["Id"]])] = {"name": r[c["Name"]], "x": int(r[c["OffsetX"]] or 0), "y": int(r[c["OffsetY"]] or 0)}
    return out


play_state = {"running": False, "message": ""}
# D2RLoader 1.4 asks at the start whether it may load a mod's plugins, and asks again when they change
# (the test plugin comes and goes). Without a yes the game runs, but the test plugin does nothing.
PLUGINS_REFUSED = ("D2RLoader did not load this mod's plugins. When the game starts, D2RLoader asks about them: "
                   "choose \"Always allow this mod\" (or allow them each time).")


def harness_run(name, ini, moves, on_exit=None):
    """Start the game with the test harness in mod <name> (exported before). The harness files are
    removed again when the game ends."""
    pdir = pathlib.Path(casc.GAME) / "mods" / name / "d2rloader" / "plugins"
    pdir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(ROOT / "plugin" / "d2r-test-harness.dll", pdir / "d2r-test-harness.dll")
    (pdir / "test-harness.ini").write_text(ini)
    (pdir / "moves.txt").write_text(moves)
    for f in ("harness.log", "done.txt", "arrived.txt"):
        (pdir / f).unlink(missing_ok=True)
    proc = subprocess.Popen([str(pathlib.Path(casc.GAME) / "D2RLoader.exe"), "-mod", name], cwd=str(casc.GAME))

    def wait():
        proc.wait()
        log = (pdir / "harness.log").read_text(errors="replace") if (pdir / "harness.log").exists() else ""
        for f in ("d2r-test-harness.dll", "test-harness.ini", "moves.txt", "done.txt", "arrived.txt"):
            (pdir / f).unlink(missing_ok=True)
        play_state.update(running=False, error="" if log else PLUGINS_REFUSED)
        if on_exit:
            try:
                on_exit(log)
            except Exception as e:  # noqa: BLE001
                traceback.print_exc()
                act_test_state.update(running=False, report=f"FAIL the test log could not be read: {e}")
    threading.Thread(target=wait, daemon=True).start()


def play_here(path, x, z, zoom=None):
    """Export the mod and start the game right at this place of the map (its own level only)."""
    if play_state["running"] or game_running():
        raise ValueError("The game is running; close it first.")
    info = preset_info(path)
    levels = sorted({r["levelId"] for r in info["rows"] if r["levelId"] > 0})
    if not levels or info["shared"]:
        raise ValueError("This map is a piece of random areas: the game places it differently every time, so there is no fixed place to go to.")
    lv = levels[0]
    row = level_rows().get(lv)
    if not row:
        raise ValueError(f"Level {lv} not found.")
    info_mod = read_modinfo()
    if zoom is not None:  # a camera zoom just for this run (Play here asks), the export dialog's stays as it is
        info_mod = {**info_mod, "zoom": str(zoom)[:8]}
    name = info_mod["name"]
    export_mod(name, info_mod)
    tx, ty = int(x // 2), int(z // 2)  # subtiles in the map; the harness adds the level origin of this game
    play_state.update(running=True, error="", message=f"{row['name']} at {tx},{ty}")
    try:
        harness_run(name, f"runs=1\nplay=1\nvary_game_seed=0\nstart_level={lv}\nradius=8\nsettle_ticks=60\n", f"T {tx} {ty}\n")
    except Exception:
        play_state["running"] = False  # not started: a later try must not hear "the game is running"
        raise
    return {"mod": name, "level": lv, "levelName": row["name"], "target": [tx, ty]}


act_test_state = {"running": False, "report": ""}


def act_test():
    """Warp into every area of the act once (second monitor, muted) and check that it is reached."""
    if play_state["running"] or act_test_state["running"] or game_running():
        raise ValueError("The game is running; close it first.")
    spec = json.loads(act_spec_file().read_text(encoding="utf-8"))
    name = read_modinfo()["name"]
    ids = [z["id"] for z in spec["zones"]]
    moves = "".join(f"L {i} 0\nw 2500\n" for i in ids)
    act_test_state.update(running=True, report="")
    play_state["running"] = True

    def done(log):
        got = [int(m) for m in re.findall(r"after warp: player \(-?\d+,-?\d+\) in level (-?\d+)", log)]
        lines = [] if log else ["FAIL " + PLUGINS_REFUSED]
        dead = re.search(r"skipped: the player is dead in level (-?\d+)", log)
        if dead:
            lines.append(f"FAIL the character died in level {dead.group(1)}; the areas after it were not visited")
        for k, i in enumerate(ids):
            ok = k < len(got) and got[k] == i
            z = spec["zones"][k]
            lines.append(f"{'PASS' if ok else 'FAIL'} {z['name']} (level {i})" + ("" if ok else f": arrived in {got[k] if k < len(got) else 'nothing'}"))
        act_test_state.update(running=False, report="\n".join(lines) or "FAIL no log")
    # god=1: the test character takes no damage, so a weak character can visit every area
    try:
        harness_run(name, "runs=1\nvary_game_seed=0\nradius=8\nsettle_ticks=60\ngod=1\n", moves, done)
    except Exception:
        # not started: no test stays "running" for ever (it would block every later test and play)
        act_test_state.update(running=False)
        play_state["running"] = False
        raise
    return {"started": True, "areas": len(ids), "mod": name}


# ---------------------------------------------------------------- loot (treasure classes)
TC_FIELDS = ["Picks", "Unique", "Set", "Rare", "Magic", "NoDrop"] + [f"{k}{i}" for i in range(1, 11) for k in ("Item", "Prob")]
TC_BANKS = ("data/global/excel/treasureclassex.txt", "data/global/excel/base/treasureclassex.txt")


def tc_rows(path):
    raw = read_asset(path).decode("latin1")
    nl = "\r\n" if "\r\n" in raw else "\n"
    rows = [r.split("\t") for r in raw.split(nl)]
    while rows and rows[-1] == [""]:
        rows.pop()
    return rows, nl


def loot_list(q):
    rows, _ = tc_rows(TC_BANKS[0])
    names = [r[0] for r in rows[1:] if r and r[0]]
    ql = q.lower()
    return [n for n in names if ql in n.lower()][:300]


def loot_get(name):
    rows, _ = tc_rows(TC_BANKS[0])
    h = rows[0]
    r = next((r for r in rows[1:] if r and r[0] == name), None)
    if r is None:
        raise ValueError(f"No treasure class {name}")
    orig, _ = tc_rows_original()
    o = next((x for x in orig[1:] if x and x[0] == name), None)
    return {"name": name, "fields": {k: (r[h.index(k)] if h.index(k) < len(r) else "") for k in TC_FIELDS},
            "changed": o is not None and o != r}


def tc_rows_original():
    raw = read_asset(TC_BANKS[0], original=True).decode("latin1")
    nl = "\r\n" if "\r\n" in raw else "\n"
    return [r.split("\t") for r in raw.split(nl)], nl


def loot_save(name, fields, reset=False):
    """Change one treasure class in both table sets of the project (or put it back)."""
    if not isinstance(fields, dict):
        raise ValueError("fields: an object is expected.")
    known = {r[0] for r in tc_rows(TC_BANKS[0])[0][1:] if r and r[0]}
    for k in range(1, 11):
        item = str(fields.get(f"Item{k}", "")).strip()
        if item and item not in known and not re.fullmatch(r"[a-z0-9]{3,4}|gld(,mul=\d+)?", item):
            raise ValueError(f"Unknown entry {item}: a treasure class name or an item code (e.g. gld, r33, cap)")
    for bank in TC_BANKS:
        try:
            rows, nl = tc_rows(bank)
            orig = read_asset(bank, original=True).decode("latin1").split(nl)
        except FileNotFoundError:
            continue
        h = rows[0]
        for r in rows[1:]:
            if r and r[0] == name:
                if reset:
                    o = next((x.split("\t") for x in orig if x.split("\t")[0] == name), None)
                    if o:
                        r[:] = o
                else:
                    r += [""] * (len(h) - len(r))
                    for k in TC_FIELDS:
                        v = str(fields.get(k, "")).strip()
                        if k.startswith("Prob") or k in ("Picks", "Unique", "Set", "Rare", "Magic", "NoDrop"):
                            if v and not re.fullmatch(r"-?\d{1,6}", v):
                                raise ValueError(f"{k}: a whole number")
                        r[h.index(k)] = v
        data = (nl.join("\t".join(r) for r in rows) + nl).encode("latin1")
        if data == read_asset(bank, original=True):
            (PROJECT / bank).unlink(missing_ok=True)
        else:
            write_project(bank, data)
    return loot_get(name)


def project_file():
    """The open project as one zip (project/ and editor_state/, without drafts), to share or move."""
    buf = io.BytesIO()
    state = PROJECT.parent / "editor_state"
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("d2r-editor-project.json", json.dumps({"format": 1, "name": current_project(), "editor": updater.current_version()}))
        for folder, arc in ((PROJECT, "project"), (state, "editor_state")):
            for f in sorted(folder.rglob("*")) if folder.exists() else []:
                rel = f.relative_to(folder).as_posix()
                if f.is_file() and not rel.startswith(("drafts/", "replaced/")):
                    z.write(f, f"{arc}/{rel}")
    return buf.getvalue()


def project_import(raw, name):
    """A shared project zip becomes a new project (parked in projects/<name>, then opened)."""
    if not re.fullmatch(r"[A-Za-z0-9 _-]{1,40}", name) or reserved_name(name):
        raise ValueError("Project name: letters, digits, space, _ and -, not a Windows device name such as CON")
    if name.lower() in (p.lower() for p in list_projects()["projects"]):  # folder names ignore case
        raise ValueError(f"A project {name} exists already.")
    try:
        z = zipfile.ZipFile(io.BytesIO(raw))
    except zipfile.BadZipFile:
        raise ValueError("This is not a project file of the D2R Level Editor.")
    if "d2r-editor-project.json" not in z.namelist():
        raise ValueError("This is not a project file of the D2R Level Editor.")
    dst = PROJECTS / name
    for info in z.infolist():
        n = info.filename
        if info.is_dir() or n == "d2r-editor-project.json":
            continue
        parts = pathlib.PurePosixPath(n).parts
        if parts[0] not in ("project", "editor_state") or ".." in parts or ":" in n or "\\" in n:
            continue  # a backslash would be a folder separator here and could lead out of the project
        out = dst.joinpath(*parts)
        if not out.resolve().is_relative_to(dst.resolve()):
            continue
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(z.read(info))
    dst.mkdir(parents=True, exist_ok=True)
    return switch_project(name)


def current_project():
    return CURRENT_PROJECT.read_text(encoding="utf-8").strip() if CURRENT_PROJECT.exists() else "Default"


def list_projects():
    names = {current_project()}
    if PROJECTS.exists():
        names |= {p.name for p in PROJECTS.iterdir() if p.is_dir()}
    return {"current": current_project(), "projects": sorted(names, key=str.lower)}


def switch_project(name):
    """The open project lives in project/ and editor_state/ (every tool uses these paths); the
    others wait in projects/<name>/. Switching moves the folders (a rename, nothing is copied)."""
    if not re.fullmatch(r"[A-Za-z0-9 _-]{1,40}", name) or reserved_name(name):
        raise ValueError("Project name: letters, digits, space, _ and -, not a Windows device name such as CON")
    with project_lock:
        cur = current_project()
        if name == cur:
            return list_projects()
        state = PROJECT.parent / "editor_state"
        park = PROJECTS / cur
        if park.exists():
            raise ValueError(f"projects/{cur} exists already; move it away first.")
        nxt = PROJECTS / name
        # all or nothing: every move is undone again when one of them fails (a file in use)
        moves = [(PROJECT, park / "project"), (state, park / "editor_state"),
                 (nxt / "project", PROJECT), (nxt / "editor_state", state)]
        done = []
        park.mkdir(parents=True)
        try:
            for src, dst in moves:
                if src.exists():
                    src.rename(dst)
                    done.append((src, dst))
        except OSError:
            for src, dst in reversed(done):
                try:
                    dst.rename(src)
                except OSError:
                    pass
            try:
                park.rmdir()
            except OSError:
                pass
            raise ValueError("A project file is in use; close the game and other programs and try again.")
        try:
            nxt.rmdir()  # empty now; anything else in it stays
        except OSError:
            pass
        PROJECT.mkdir(parents=True, exist_ok=True)
        CURRENT_PROJECT.write_text(name, encoding="utf-8")
        _size_cache.clear()
    return list_projects()
EXPORTS = PROJECT.parent / "exports"


def read_modinfo():
    info = {"name": "D2REditor", "title": "", "version": "0.1.0", "author": "", "description": "", "website": "", "zoom": ""}
    if MODINFO.exists():
        info.update(json.loads(MODINFO.read_text(encoding="utf-8")))
    return info


def check_mod_name(name):
    """A mod name the export can use: letters, digits, _ and -, no Windows device name, and not
    the folder of a mod the editor did not make."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", name or ""):
        raise ValueError("Mod name: only letters, digits, _ and -")
    if reserved_name(name):
        raise ValueError(f"{name} is a reserved name in Windows; choose another mod name.")
    if not export_target_ok(pathlib.Path(casc.GAME) / "mods" / name):
        raise ValueError(f"mods/{name} is another mod, not one the editor made; its files would be replaced. "
                         "Choose another mod name.")


def write_modinfo(body):
    info = read_modinfo()
    for k in info:
        if k in body:
            info[k] = str(body[k]).strip()[:2000 if k == "description" else 120]
    check_mod_name(info["name"])  # checked before anything is stored
    MODINFO.parent.mkdir(parents=True, exist_ok=True)
    MODINFO.write_text(json.dumps(info, indent=2, ensure_ascii=False), encoding="utf-8")
    return info


def project_check():
    """Problems that would make the exported mod break or look wrong, found before the export."""
    probs = []
    tf = ROOT / "assets" / "tested_models.json"
    tested = set(json.loads(tf.read_text(encoding="utf-8"))) if tf.exists() else set()
    unsafe = unsafe_models()
    pdir = PROJECT / "data/hd/env/preset"
    files = sorted(pdir.rglob("*.json")) if pdir.exists() else []
    if not files and not (PROJECT / "data").exists():
        probs.append({"level": "warn", "text": "The project is empty: nothing to export yet."})
    for f in files:
        key = f.relative_to(PROJECT).as_posix()
        short = key.replace("data/hd/env/preset/", "")
        try:
            doc = json.loads(f.read_text(encoding="utf-8"))
        except Exception as e:  # noqa: BLE001
            probs.append({"level": "error", "text": f"{short}: not valid JSON ({e})"})
            continue
        ents = doc.get("entities", [])
        dups = [i for i, n in Counter(e.get("id") for e in ents).items() if n > 1]
        if dups:
            probs.append({"level": "error", "text": f"{short}: {len(dups)} object ID(s) used twice"})
        try:
            w, h = preset_size(key)
        except Exception:  # noqa: BLE001
            w = h = None
        missing, outside, crashing, untested = set(), 0, set(), set()
        try:  # models the game's own version of the map has already: those never count as untested
            orig_list = [(c.get("filename") or "").lower() for e in json.loads(read_asset(key, original=True)).get("entities", [])
                         for c in e.get("components", []) if c.get("type") == "ModelDefinitionComponent"]
        except Exception:  # noqa: BLE001  (a new map: no original)
            orig_list = []
        orig = set(orig_list)
        # way more models than the game's own map (or than its biggest towns): the game may stutter there
        n_models = sum(1 for e in ents for c in e.get("components", []) if c.get("type") == "ModelDefinitionComponent")
        if n_models > max(6000, len(orig_list) * 1.5):
            probs.append({"level": "warn", "text": f"{short}: {n_models} models (the game's own map has {len(orig_list)}): "
                                                   "this many can make the game stutter"})
        for e in ents:
            comps = {c.get("type"): c for c in e.get("components", [])}
            md = comps.get("ModelDefinitionComponent")
            if md and isinstance(md.get("filename"), str) and md["filename"] and not comps.get("TerrainDefinitionComponent"):
                fl = md["filename"].lower()
                if fl in unsafe:
                    crashing.add(md["filename"])
                elif fl not in tested and fl not in orig and not fl.startswith("data/hd/env/preset/"):
                    untested.add(md["filename"])
            if md and md.get("filename") and not isinstance(md["filename"], str):
                probs.append({"level": "error", "text": f"{short}: object {e.get('name', '?')} has a broken model name"})
            elif md and md.get("filename"):
                try:
                    model_file(md["filename"], 0)
                except FileNotFoundError:
                    missing.add(md["filename"])
            pf = comps.get("PrefabPlacementDefinitionComponent")
            if pf and pf.get("prefab") and not known_file(pf["prefab"].lower()):
                missing.add(pf["prefab"])
            t = comps.get("TransformDefinitionComponent")
            if w and t and not comps.get("TerrainDefinitionComponent"):
                p = t.get("position", {})
                if not (-30 <= p.get("x", 0) <= w * 10 + 30 and -30 <= p.get("z", 0) <= h * 10 + 30):
                    outside += 1
        for m in sorted(missing)[:5]:
            probs.append({"level": "error", "text": f"{short}: missing model or prefab {m}"})
        if len(missing) > 5:
            probs.append({"level": "error", "text": f"{short}: {len(missing) - 5} more missing models"})
        if outside:
            probs.append({"level": "warn", "text": f"{short}: {outside} object(s) far outside the map"})
        for m in sorted(crashing):
            probs.append({"level": "error", "text": f"{short}: {m.split('/')[-1]} crashes the graphics driver in game (ground clutter model), remove it"})
        if untested:
            names = ", ".join(m.split("/")[-1] for m in sorted(untested)[:4]) + (" …" if len(untested) > 4 else "")
            probs.append({"level": "warn", "text": f"{short}: {len(untested)} model(s) not tested in game yet: {names}"})
    ddir = PROJECT.parent / "editor_state" / "drafts"
    for d in sorted(ddir.glob("*.json")) if ddir.exists() else []:
        probs.append({"level": "warn", "text": "Unsaved draft (not exported): " + d.stem.replace("__", "/").replace("data/hd/env/preset/", "")})
    return {"problems": probs, "maps": len(files)}


def make_upload_zip(name, mod, info):
    """A zip with mods/<name>/ and a README, ready to upload (e.g. to Nexus Mods)."""
    EXPORTS.mkdir(parents=True, exist_ok=True)
    out = EXPORTS / f"{name}-{info.get('version') or '0.1.0'}.zip"
    readme = "\n".join(x for x in [
        info.get("title") or name, f"Version {info.get('version', '')}" + (f" by {info['author']}" if info.get("author") else ""),
        "", info.get("description", ""), "",
        "INSTALL", f"1. Copy the folder mods\\{name} into your Diablo II: Resurrected folder.",
        f"2. Start the game with D2RLoader (https://d2rloader.net): D2RLoader.exe -mod {name}",
        "3. If D2RLoader asks whether to load this mod's plugins, allow them: parts of the mod need them.",
        "", "Made with the D2R Level Editor: https://github.com/notenoughsp/d2r-level-editor",
        info.get("website", "")] if x is not None)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for p in sorted(mod.rglob("*")):
            if p.is_file() and not p.name.endswith((".log", ".old")):
                z.write(p, pathlib.Path("mods") / name / p.relative_to(mod))
        z.writestr(f"README - {name}.txt", readme.replace("\n", "\r\n"))
    return out


EXPORT_MARK = "d2r-level-editor.json"  # in mods/<name>/: this folder is an editor export


OWN_PLUGINS = ("d2r-fixed-seed.dll", "d2r-npc.dll", "d2r-world.dll", "d2r-camera.dll")


def export_target_ok(mod):
    """An export replaces the mod folder's files: only into a new or empty folder, or an earlier
    export (the mark, or for exports before the mark one of the plugins only the editor and its
    world tools write: fixed seed, NPCs, d2r-world; a packaged act drops the fixed-seed plugin)."""
    if not mod.exists() or not any(mod.iterdir()):
        return True
    plugins = mod / "d2rloader" / "plugins"
    return (mod / EXPORT_MARK).exists() or any((plugins / p).exists() for p in OWN_PLUGINS)


BACKUPS = PROJECT.parent / "editor_state" / "backups"
BACKUPS_KEPT = 5


def backup_project():
    """A zip of the whole project before every export, the last 5 kept: if an export or an edit goes
    sideways, yo, the work of the last exports is still there (editor_state/backups)."""
    if not PROJECT.exists():
        return None
    BACKUPS.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y-%m-%d_%H-%M-%S")
    out = BACKUPS / f"{re.sub(r'[^A-Za-z0-9_-]', '_', current_project())}_{stamp}.zip"
    n = 2
    while out.exists():  # two exports in the same second: both kept
        out = out.with_name(f"{out.stem.rsplit('__', 1)[0]}__{n}.zip")
        n += 1
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for p in PROJECT.rglob("*"):
            if p.is_file() and not p.name.endswith(".tmp"):
                z.write(p, p.relative_to(PROJECT).as_posix())
        for extra in ("npcs.json", "modinfo.json", "own_maps_recipe.json"):  # the project's settings next to it
            f = PROJECT.parent / "editor_state" / extra
            if f.exists():
                z.write(f, f"editor_state/{extra}")
    for old in sorted(BACKUPS.glob("*.zip"), key=lambda p: p.stat().st_mtime)[:-BACKUPS_KEPT]:
        old.unlink(missing_ok=True)
    return out


def export_mod(name, info=None, make_zip=False):
    """Copy every edited file from project/ into <game>/mods/<name>/<name>.mpq/ as loose files.

    D2R loads loose files from a folder named <name>.mpq when started with -mod <name>.
    A d2rloader/metadata.json lets D2RLoader list the mod as well.
    """

    check_mod_name(name)
    backup_project()
    mod = pathlib.Path(casc.GAME) / "mods" / name
    data_root = mod / f"{name}.mpq"
    # own maps (New map dialog): their levels, names, cube recipe and yellow portal go into the
    # project first, so they are exported with everything else
    own = own_maps_used()
    own_log = own_maps_step("build") if own else ""
    # not the temporary files of a save that was cut off (write_atomic): the game would load them
    files = [p for p in PROJECT.rglob("*") if p.is_file() and not p.name.endswith(".tmp")]
    if data_root.exists():
        # Move the old export aside first: if the game has the files open the rename fails and
        # nothing is lost; deleting directly could stop half way.
        old = data_root.with_name(data_root.name + ".old")
        if old.exists():
            shutil.rmtree(old)
        try:
            data_root.rename(old)
        except OSError:
            raise ValueError("The mod folder is in use (is the game running?); close the game and export again.")
        shutil.rmtree(old, ignore_errors=True)
    for p in files:
        dst = data_root / p.relative_to(PROJECT)
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(p, dst)
    # The game preloads DS1 files per act from combined_ds1.bin, so edited DS1s (collision)
    # must also be written into a rebuilt copy of that file.
    import combined_ds1
    by_act = {}
    for p in files:
        rel = p.relative_to(PROJECT).as_posix().lower()
        m = re.match(r"data/global/tiles/([^/]+)/(.+\.ds1)$", rel)
        if m:
            by_act.setdefault(m.group(1), {})[m.group(2)] = p.read_bytes()
    for act, overrides in by_act.items():
        bin_path = f"data/global/tiles/{act}/combined_ds1.bin"
        rebuilt, done = combined_ds1.replace(read_asset(bin_path, original=True), overrides, add_new=True)
        missing = set(overrides) - set(done)
        if missing:
            print("export: not in", bin_path, sorted(missing))
        dst = data_root / bin_path
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(rebuilt)
    data_root.mkdir(parents=True, exist_ok=True)  # also for an empty project
    (mod / EXPORT_MARK).write_text(json.dumps({"editor": updater.current_version()}), encoding="utf-8")
    (data_root / "modinfo.json").write_text(json.dumps({"name": name, "savepath": f"{name}/"}, indent=2))
    # mod-scoped fixed-seed plugin: active only while this mod runs, never for other mods
    # NPCs from the NPC creator: the d2r-npc plugin gives them their behaviour and speech
    pdir = mod / "d2rloader" / "plugins"
    if NPC_INI.exists() and (ROOT / "plugin" / "d2r-npc.dll").exists():
        pdir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / "plugin" / "d2r-npc.dll", pdir / "d2r-npc.dll")
        shutil.copy2(NPC_INI, pdir / "d2r-npc.ini")
    else:
        (pdir / "d2r-npc.dll").unlink(missing_ok=True)
        (pdir / "d2r-npc.ini").unlink(missing_ok=True)
    if own:  # the d2r-maps plugin: the yellow portal, the Own Maps window and travel
        own_log += "\n" + own_maps_step("install", name)
    else:
        (pdir / "d2r-maps.dll").unlink(missing_ok=True)
        (pdir / "d2r-maps.ini").unlink(missing_ok=True)
    # camera zoom in game (export dialog): the d2r-camera plugin, only when a zoom other than the game's is set
    try:
        zoom = float(str((info or read_modinfo()).get("zoom") or 0).replace(",", "."))
    except ValueError:
        zoom = 0.0
    if 0 < zoom != 1 and (ROOT / "plugin" / "d2r-camera.dll").exists():
        pdir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / "plugin" / "d2r-camera.dll", pdir / "d2r-camera.dll")
        (pdir / "d2r-camera.ini").write_text(f"; camera zoom: 1 = the game's view, smaller = farther away\nzoom={zoom:g}\n")
    else:
        (pdir / "d2r-camera.dll").unlink(missing_ok=True)
        (pdir / "d2r-camera.ini").unlink(missing_ok=True)
    plugin = ROOT / "plugin" / "d2r-fixed-seed.dll"
    if plugin.exists():
        pdir = mod / "d2rloader" / "plugins"
        pdir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(plugin, pdir / plugin.name)
    meta = mod / "d2rloader" / "metadata.json"
    meta.parent.mkdir(parents=True, exist_ok=True)
    meta.write_text(json.dumps({"schemaVersion": 1, "d2rloader": {"version": "1.3.1-beta"},
                                "metadata": {"name": (info or {}).get("title") or name,
                                             "author": (info or {}).get("author") or "D2R Level Editor",
                                             "modVersion": (info or {}).get("version") or "0.1.0",
                                             "description": (info or {}).get("description") or "HD level edits made with the D2R level editor.",
                                             "website": (info or {}).get("website") or ""}}, indent=2))
    result = {"mod": str(mod), "files": len(files)}
    if own:
        result["own_maps"] = own_log
    if make_zip:
        result["zip"] = str(make_upload_zip(name, mod, info or {}))
    return result


def editor_js():
    """The editor script: the parts in web/src joined in name order (the packaged program ships them joined)."""
    return "\n".join(p.read_text(encoding="utf-8") for p in sorted((WEB / "src").glob("*.js"))).encode("utf-8")


class Handler(BaseHTTPRequestHandler):
    # keep-alive: a big town asks for ~840 models and textures, and a fresh connection for each one
    # was slow af. GET answers keep the connection; POST answers close it, so a body a route didn't
    # read can never leak into the next request
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def end_headers(self):
        if self.command != "GET":
            self.send_header("Connection", "close")
            self.close_connection = True
        super().end_headers()

    def send(self, code, body, ctype="application/json"):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        elif isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        # editor files and JSON always fresh; converted assets are versioned by URL and can be cached
        fresh = ctype == "application/json" or ctype.startswith("text/")
        lib = self.path.startswith("/three/") and code == 200  # three.js only changes with an editor update
        self.send_header("Cache-Control", "max-age=86400" if lib else "no-cache" if fresh else "max-age=3600")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        if (self.headers.get("Host") or "").split(":")[0] not in ("127.0.0.1", "localhost"):
            return self.send(403, {"error": "forbidden"})  # DNS rebinding: only local host names
        try:
            if u.path == "/web/editor.js" and (WEB / "src").is_dir():
                self.send(200, editor_js(), "text/javascript; charset=utf-8")
            elif u.path == "/" or u.path.startswith("/web/"):
                rel = "index.html" if u.path == "/" else u.path[len("/web/"):]
                self.static(WEB / rel)
            elif u.path.startswith("/three/"):
                self.static(WEB / "node_modules" / "three" / u.path[len("/three/"):])
            elif u.path == "/api/newmap/options":
                self.send(200, new_map_options())
            elif u.path == "/api/ownmaps/recipe":
                self.send(200, own_maps_recipe())
            elif u.path == "/api/ownmaps":
                self.send(200, own_map_list())
            elif u.path == "/api/presets":
                self.send(200, list_presets())
            elif u.path == "/api/kits":
                self.send(200, list_kits())
            elif u.path == "/api/kit":
                try:
                    self.send(200, json.loads(kit_file(q.get("name", "")).read_text(encoding="utf-8")))
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path == "/api/character":
                ref, lod = q["ref"], int(q.get("lod", "1"))
                wanted = [a for a in q.get("anims", "").split(",") if a] or None  # only these animations (players have hundreds)
                self.send(200, cached("char", f"{ref}|{lod}|4|{','.join(wanted or [])}", lambda: character_glb(ref, lod, wanted), "glb"),
                          "model/gltf-binary")
            elif u.path == "/api/thumb":
                f = thumb_file(q["path"])
                if f.exists():
                    self.send(200, f.read_bytes(), "image/webp")
                else:
                    self.send(404, {"error": "no thumbnail"})
            elif u.path == "/api/usage":
                self.send(200, model_usage(q["model"]))
            elif u.path == "/api/mods":
                mods = pathlib.Path(casc.GAME) / "mods"
                self.send(200, sorted(p.name for p in mods.iterdir() if p.is_dir() and not p.name.endswith(".old")) if mods.exists() else [])
            elif u.path == "/api/mods/check":
                import modmerge
                mods = pathlib.Path(casc.GAME) / "mods"
                a, b = q.get("a", ""), q.get("b", "")
                if not all(re.fullmatch(r"[A-Za-z0-9 _.-]{1,60}", x) and (mods / x).is_dir() for x in (a, b)):
                    return self.send(400, {"error": "Choose two mods."})
                self.send(200, modmerge.conflicts(mods / a, mods / b))
            elif u.path == "/api/world/free":
                try:
                    taken = json.loads(q.get("taken", "[]"))
                    self.send(200, {"offset": free_offset(int(q["w"]), int(q["h"]), int(q.get("act", 4)), taken)})
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path == "/api/variants":
                self.send(200, map_variants(q["path"]))
            elif u.path == "/api/presetinfo2":
                info = preset_info(q["path"])
                w, h = preset_size(q["path"])
                self.send(200, {**info, "size": [w, h]})
            elif u.path == "/api/stamps":  # ground stamp masks of the game
                self.send(200, sorted(k for k in names if k.startswith("data/hd/env/texture/terrain/stamp/") and k.endswith(".texture")))
            elif u.path == "/api/loot":
                try:
                    self.send(200, loot_get(q["name"]) if q.get("name") else loot_list(q.get("q", "")))
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path == "/api/play":
                self.send(200, {**play_state, "test": act_test_state})
            elif u.path == "/api/world":
                self.send(200, world_state())
            elif u.path == "/api/project/file":
                data = project_file()
                self.send_response(200)
                self.send_header("Content-Type", "application/zip")
                self.send_header("Content-Disposition", f'attachment; filename="{re.sub(r"[^A-Za-z0-9_-]", "_", current_project())}.d2rproject.zip"')
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            elif u.path == "/api/projects":
                self.send(200, list_projects())
            elif u.path == "/api/modinfo":
                self.send(200, read_modinfo())
            elif u.path == "/api/check":
                self.send(200, project_check())
            elif u.path == "/api/edited":  # maps saved in the project (edited or new)
                self.send(200, sorted(p.relative_to(PROJECT).as_posix() for p in (PROJECT / "data/hd/env/preset").rglob("*.json"))
                          if (PROJECT / "data/hd/env/preset").exists() else [])
            elif u.path == "/api/npcs":
                self.send(200, npcs_payload())
            elif u.path == "/api/monsters":
                self.send(200, monsters_payload())
            elif u.path == "/api/items":
                self.send(200, items_payload())
            elif u.path == "/api/version":
                self.send(200, {"version": updater.current_version()})
            elif u.path == "/api/update":
                self.send(200, updater.public(updater.check(force=q.get("force") == "1")))
            elif u.path == "/api/update/state":
                self.send(200, updater.state)
            elif u.path == "/api/preset":
                self.send(200, read_asset(q["path"], original=q.get("original") == "1"), "application/json")
            elif u.path == "/api/collision":
                self.send(200, collision_payload(ds1_for_preset(q["path"])))
            elif u.path == "/api/links":
                self.send(200, read_links(q["path"]))
            elif u.path == "/api/draft":
                f = draft_file(q["path"])
                if f.exists():
                    self.send(200, {"time": os.path.getmtime(f), "doc": json.loads(f.read_text(encoding="utf-8"))})
                else:
                    self.send(200, {})
            elif u.path == "/api/objectparts":
                self.send(200, object_parts(q["path"]))
            elif u.path == "/api/ground":
                try:
                    self.send(200, ground_paths(q["path"]))
                except FileNotFoundError:
                    self.send(200, {"width": 0, "height": 0, "tiles": ""})
            elif u.path == "/api/objects":
                self.send(200, objects_payload(ds1_for_preset(q["path"])))
            elif u.path == "/api/sd":
                png, meta = sd_map(q["path"])
                if q.get("meta"):
                    self.send(200, meta)
                else:
                    self.send(200, png, "image/png")
            elif u.path == "/api/samesize":
                self.send(200, same_size_presets(q["path"]))
            elif u.path == "/api/presetinfo":
                self.send(200, preset_info(q["path"]))
            elif u.path == "/api/test":
                self.send(200, {**test_state, "elapsed": time.time() - test_state["started"] if test_state["started"] else 0})
            elif u.path == "/api/models":
                items, total = list_models(q.get("q", ""), int(q.get("limit", "300")), q.get("own") == "1")
                self.send(200, {"items": items, "total": total})
            elif u.path == "/api/biomes":
                # every biome of the game (ground look), for "View as biome"
                self.send(200, sorted(k for k in names if re.fullmatch(r"data/hd/env/biome/[a-z0-9_]+\.json", k)))
            elif u.path == "/api/modelinfo":
                # the game's material types (techniques) of a model, e.g. Standard, Foliage, Glass, Clutter
                self.send(200, {"materials": model_materials(q["path"])})
            elif u.path == "/api/model_marks":
                # tested: ran in game on a test map without a crash or a load error; unsafe: crash the driver
                f = ROOT / "assets" / "tested_models.json"
                cf = ROOT / "assets" / "clutter_models.json"  # ground clutter models (for biome clutter lists)
                self.send(200, {"tested": json.loads(f.read_text(encoding="utf-8")) if f.exists() else [],
                                "unsafe": sorted(unsafe_models()),
                                "clutter": json.loads(cf.read_text(encoding="utf-8")) if cf.exists() else []})
            elif u.path == "/api/model":
                lod = int(q.get("lod", "1"))
                f = model_file(q["path"], lod)
                self.send(200, cached("glb", f + "|t3" + version_key(f), lambda: model_export.convert(read_asset(f)), "glb"), "model/gltf-binary")
            elif u.path == "/api/texture":
                mip = int(q.get("mip", "1"))
                p = q["path"]
                # "|2": texture format table fixed (2026-11-23), older cached PNGs are not used
                self.send(200, cached("png", f"{p}|{mip}|2" + version_key(p.replace("\\", "/").lower().lstrip("/")), lambda: make_png(p, mip), "png"), "image/png")
            else:
                self.send(404, {"error": "not found"})
        except FileNotFoundError as e:
            self.send(404, {"error": f"missing: {e}"})
        except KeyError as e:
            if e.args and e.args[0] in q or e.args and not isinstance(e.args[0], str):
                traceback.print_exc()  # not a missing request parameter: a fault inside
                return self.send(500, {"error": f"KeyError {e}"})
            self.send(400, {"error": f"missing parameter {e}"})
        except ValueError as e:
            self.send(400, {"error": str(e)})
        except Exception as e:
            traceback.print_exc()
            self.send(500, {"error": str(e)})

    def body_json(self):
        """The request's JSON body ({} when there is none)."""
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b""
        body = json.loads(raw) if raw else {}
        if not isinstance(body, dict):
            raise ValueError("The request body must be a JSON object.")  # answered with 400
        return body

    def drain(self):
        """Read and drop the request body (keeps the connection usable)."""
        self.rfile.read(int(self.headers.get("Content-Length") or 0))

    def trusted(self):
        """Changing requests must come from the editor page: other web pages could otherwise send
        them to this local server (cross-site requests). The custom header cannot be sent cross-site
        without a CORS preflight, which this server never allows; the Host check stops DNS rebinding."""
        host = (self.headers.get("Host") or "").split(":")[0]
        return self.headers.get("X-D2R-Editor") == "1" and host in ("127.0.0.1", "localhost")

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        if not self.trusted():
            self.drain()
            return self.send(403, {"error": "forbidden"})
        try:
            if u.path == "/api/update/download":
                self.drain()
                r = updater.download()
                self.send(409 if r["phase"] == "error" else 200, r)
            elif u.path == "/api/update/apply":
                self.drain()
                ok = updater.apply_and_exit()  # the launcher restarts the server with the new version
                self.send(200 if ok else 409, {"restarting": ok})
            elif u.path in ("/api/retexture", "/api/import"):
                body = self.body_json()
                try:
                    self.send(200, (make_retexture if u.path.endswith("retexture") else make_import)(body))
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path == "/api/copyto":
                body = self.body_json()
                try:
                    self.send(200, copy_into(body.get("targets", []), body.get("entities", [])))
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path == "/api/items":
                try:
                    self.send(200, save_items(self.body_json().get("items", [])))
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path == "/api/monsters":
                try:
                    self.send(200, save_monsters(self.body_json().get("monsters", [])))
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path == "/api/npcs":
                body = self.body_json()
                try:
                    self.send(200, save_npcs(body.get("npcs", [])))
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path == "/api/export":
                body = self.body_json()
                if body.get("info") is not None and not isinstance(body["info"], dict):
                    return self.send(400, {"error": "info: an object is expected."})
                if body.get("info"):
                    try:
                        info = write_modinfo(body["info"])
                    except ValueError as e:
                        return self.send(400, {"error": str(e)})
                    name = info["name"]
                else:
                    info, name = None, q.get("name", "")  # no silent default: an empty request exports nothing
                try:
                    check_mod_name(name)
                except ValueError as e:
                    return self.send(400, {"error": str(e)})
                self.send(200, export_mod(name, info, bool(body.get("zip"))))
            elif u.path in ("/api/kit", "/api/kit/delete"):
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(length) if length else b""
                try:
                    f = kit_file(q.get("name", ""))
                except ValueError as e:
                    return self.send(400, {"error": str(e)})
                if u.path.endswith("delete"):
                    f.unlink(missing_ok=True)
                else:
                    kit = json.loads(body)
                    if not isinstance(kit, dict) or not isinstance(kit.get("items"), list) or not kit["items"]:
                        return self.send(400, {"error": "A kit needs at least one object."})
                    KITS.mkdir(parents=True, exist_ok=True)
                    f.write_text(json.dumps(kit, ensure_ascii=False), encoding="utf-8")
                self.send(200, list_kits())
            elif u.path == "/api/thumb":
                body = self.body_json()
                raw = base64.b64decode(body["data"].split(",", 1)[-1])
                if len(raw) > 200_000:
                    return self.send(400, {"error": "too large"})
                f = thumb_file(q["path"])
                f.parent.mkdir(parents=True, exist_ok=True)
                write_atomic(f, raw)
                self.send(200, {"saved": True})
            elif u.path == "/api/mods/merge":
                import modmerge
                self.drain()
                mods = pathlib.Path(casc.GAME) / "mods"
                a, b, out = q.get("a", ""), q.get("b", ""), q.get("out", "")
                if not all(re.fullmatch(r"[A-Za-z0-9 _.-]{1,60}", x) and (mods / x).is_dir() for x in (a, b)):
                    return self.send(400, {"error": "Choose two mods."})
                if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", out):
                    return self.send(400, {"error": "Mod name: only letters, digits, _ and -"})
                try:
                    self.send(200, modmerge.merge(mods / a, mods / b, mods / out, lambda p: read_asset(p, original=True), q.get("bwins") == "1"))
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path in ("/api/play", "/api/world/test"):
                body = self.body_json()
                try:
                    if u.path.endswith("test"):
                        if not world_available():
                            return self.send(409, {"error": f"d2r-world-mods not found ({WORLD})"})
                        self.send(200, act_test())
                    else:
                        self.send(200, play_here(body.get("path", ""), float(body.get("x", 0)), float(body.get("z", 0)), body.get("zoom")))
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path == "/api/loot":
                body = self.body_json()
                try:
                    self.send(200, loot_save(body["name"], body.get("fields", {}), bool(body.get("reset"))))
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path == "/api/ownmaps/recipe":
                body = self.body_json()
                try:
                    self.send(200, save_own_maps_recipe(body))
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path == "/api/ownmaps/links":
                body = self.body_json()
                try:
                    self.send(200, save_own_map_links(body))
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path == "/api/newmap":
                body = self.body_json()
                try:
                    self.send(200, new_map(body))
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path in ("/api/world/spec", "/api/world/build"):
                body = self.body_json()
                if not world_available():
                    return self.send(409, {"error": f"d2r-world-mods not found ({WORLD})"})
                try:
                    if u.path.endswith("spec"):
                        self.send(200, save_act_spec(body))
                    else:
                        name = body.get("export")
                        if name and not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", name):
                            return self.send(400, {"error": "Mod name: only letters, digits, _ and -"})
                        self.send(200, build_act(name))
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path == "/api/project/import":
                body = self.body_json()
                try:
                    raw = base64.b64decode(str(body.get("data", "")).split(",", 1)[-1])
                    self.send(200, project_import(raw, str(body.get("name", "")).strip()))
                except (ValueError, OSError) as e:
                    self.send(400, {"error": str(e)})
            elif u.path == "/api/project":
                self.drain()
                try:
                    self.send(200, switch_project(q.get("name", "")))
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path == "/api/reveal":
                self.drain()
                folder = {"mods": pathlib.Path(casc.GAME) / "mods", "backups": BACKUPS}.get(q.get("what"), EXPORTS)
                folder.mkdir(parents=True, exist_ok=True)
                os.startfile(str(folder))  # noqa: S606 (one of three fixed local folders)
                self.send(200, {"opened": str(folder)})
            elif u.path == "/api/collision":
                body = self.body_json()
                self.send(200, edit_collision(ds1_for_preset(q["path"]), body.get("ops", [])))
            elif u.path == "/api/draft":
                f = draft_file(q["path"])
                body = self.rfile.read(int(self.headers["Content-Length"] or 0))
                if body:
                    json.loads(body)
                    write_atomic(f, body)
                elif f.exists():
                    f.unlink()  # empty body: discard the draft
                self.send(200, {"ok": True})
            elif u.path == "/api/objects":
                body = self.body_json()
                self.send(200, edit_objects(ds1_for_preset(q["path"]), body.get("objects", [])))
            elif u.path in ("/api/collision/undo", "/api/collision/redo"):
                fn = undo_collision if u.path.endswith("undo") else redo_collision
                r = fn(ds1_for_preset(q["path"]))
                self.send(200, r) if r else self.send(409, {"error": "nothing to undo/redo"})
            elif u.path == "/api/links":
                body = self.body_json()
                write_links(q["path"], body)
                self.send(200, {"saved": True})
            elif u.path == "/api/test":
                name = q.get("name", "")  # no silent default: an empty request starts nothing
                if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", name):
                    return self.send(400, {"error": "Mod name: only letters, digits, _ and -"})
                r = start_map_crash_test(name) if q.get("kind") == "crash" else start_ingame_test(name)
                self.send(409 if "error" in r else 200, r)
            elif u.path == "/api/replace":
                self.drain()
                try:
                    self.send(200, replace_preset(q["path"], q["source"]))
                except ValueError as e:
                    self.send(400, {"error": str(e)})
            elif u.path == "/api/biome":
                # a biome with changed ground clutter (Ground clutter dialog); shared by every map of the biome
                key = q["path"].replace("\\", "/").lower().lstrip("/")
                if not re.fullmatch(r"data/hd/env/biome/[a-z0-9_]+\.json", key):
                    self.drain()
                    return self.send(400, {"error": "bad biome path"})
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                d = json.loads(body)
                if not isinstance(d, dict) or "terrainDataUltra" not in d:
                    return self.send(400, {"error": "not a biome"})
                for tier in ("terrainDataUltra", "terrainDataHigh", "terrainDataMed", "terrainDataLow"):
                    td = d.get(tier)
                    if td is None:
                        continue
                    layers = td.get("terrainLayers") or [] if isinstance(td, dict) else None
                    if not isinstance(layers, list) or not all(isinstance(x, dict) for x in layers):
                        return self.send(400, {"error": f"{tier}: terrain layers expected"})
                    for layer in layers:
                        clutter = layer.get("Clutter") or []
                        if not isinstance(clutter, list) or not all(isinstance(c, dict) for c in clutter):
                            return self.send(400, {"error": f"{tier}: a clutter list expected"})
                        for c in clutter:
                            m = c.get("ModelFilename")
                            # every clutter entry needs a real game model, an empty path never goes into a mod
                            if not isinstance(m, str) or not m.lower().endswith(".model") \
                                    or not known_file(m.lower().replace("\\", "/")[:-6] + "_lod0.model"):
                                return self.send(400, {"error": f"unknown clutter model {m!r}"})
                write_atomic(PROJECT / key, json.dumps(d, indent=1).encode("utf-8"))
                self.send(200, {"saved": key})
            elif u.path == "/api/biome/reset":
                key = q["path"].replace("\\", "/").lower().lstrip("/")
                if not re.fullmatch(r"data/hd/env/biome/[a-z0-9_]+\.json", key):
                    return self.send(400, {"error": "bad biome path"})
                (PROJECT / key).unlink(missing_ok=True)
                self.send(200, {"reset": key})
            elif u.path == "/api/preset":
                try:
                    key = preset_key(q["path"])
                except ValueError:
                    self.drain()
                    return self.send(400, {"error": "bad path"})
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                json.loads(body)  # must be valid JSON
                dst = PROJECT / key
                write_atomic(dst, body)  # a crash while saving never leaves half a map
                draft_file(key).unlink(missing_ok=True)  # saved: the draft is no longer needed
                self.send(200, {"saved": str(dst)})
            else:
                self.drain()
                self.send(404, {"error": "not found"})
        except FileNotFoundError as e:
            self.send(404, {"error": f"missing: {e}"})
        except (KeyError, ValueError) as e:  # a missing parameter, bad JSON or a refused value
            self.send(400, {"error": f"missing parameter {e}" if isinstance(e, KeyError) else str(e)})
        except Exception as e:
            traceback.print_exc()
            self.send(500, {"error": str(e)})

    def static(self, p):
        p = p.resolve()
        if not p.is_relative_to(WEB.resolve()) or not p.is_file():
            return self.send(404, {"error": "not found"})
        ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
        if p.suffix == ".js":
            ctype = "text/javascript"
        self.send(200, p.read_bytes(), ctype)


if __name__ == "__main__":
    # "auto": the first free port from 8765 on (the launcher, D2REditor.exe); it is written to the
    # file in D2R_EDITOR_PORT_FILE once the server listens, so the launcher needs no network code
    auto = len(sys.argv) > 1 and sys.argv[1] == "auto"
    port = 8765 if auto or len(sys.argv) < 2 else int(sys.argv[1])
    # On Windows "reuse address" lets a second server take the same port without an error; requests
    # then go to either of them. Off, so a second start fails and says so.
    ThreadingHTTPServer.allow_reuse_address = os.name != "nt"

    class EditorServer(ThreadingHTTPServer):
        def server_bind(self):
            if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):  # Windows: no other program can take the port over
                self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            super().server_bind()
    httpd = None
    for candidate in range(port, 8800 if auto else port + 1):
        try:
            httpd = EditorServer(("127.0.0.1", candidate), Handler)
            port = candidate
            break
        except OSError:
            continue
    if httpd is None:
        sys.exit(f"Port {port} is in use: the editor may already run at http://127.0.0.1:{port}/ "
                 f"(or start it on another port: server.py <port>)")
    if os.environ.get("D2R_EDITOR_PORT_FILE"):
        write_atomic(pathlib.Path(os.environ["D2R_EDITOR_PORT_FILE"]), str(port).encode())
    print(f"D2R editor on http://127.0.0.1:{port}/  ({len(names)} assets)")
    httpd.serve_forever()
