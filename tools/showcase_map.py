"""Build a showcase map in an editor project: rows of well known environment models (the most used model
for each keyword), game objects with their HD models and NPCs, optionally on a floor of stone tiles.

  python -I tools/showcase_map.py <editor data folder>

Settings (environment):
  SHOW_TEMPLATE  map to copy the ground from (default act3/jungle/spidne2, a flat jungle map)
  SHOW_NAME      name of the new map (default showcase); SHOW_IN_PLACE=1 fills the template map itself
                 instead (for a test mod: a level with a fixed place in the game, e.g. the act 1 town)
  SHOW_X0/Z0     where the rows start; SHOW_FLOOR a floor model laid under everything

A level with several variants (the game picks one at random, e.g. the act 1 town) needs one run per
variant with SHOW_IN_PLACE=1: each variant keeps its own ground, exits and DS1 (copying one variant's
DS1 over another crashed the game)."""
import collections
import json
import os
import random
import sys

os.environ["D2R_EDITOR_DATA"] = sys.argv[1]
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "tools"))
import numpy as np  # noqa: E402
import server  # noqa: E402
import model_export as me  # noqa: E402
from gr2 import Granny, ArrayRef  # noqa: E402

TEMPLATE = os.environ.get("SHOW_TEMPLATE", "data/hd/env/preset/act3/jungle/spidne2.json")
NAME = os.environ.get("SHOW_NAME", "showcase")
IN_PLACE = os.environ.get("SHOW_IN_PLACE") == "1"  # empty the template map itself (for a test mod) instead of a new map
KEYWORDS = ["statue", "throne", "altar", "well", "fountain", "obelisk", "pillar", "column", "arch", "gate",
            "tree", "palm", "bush", "rock", "boulder", "skull", "skeleton", "bones", "coffin", "sarcophag",
            "barrel", "crate", "cart", "wagon", "tent", "table", "chair", "bench", "bookshelf", "bed",
            "banner", "flag", "brazier", "lamp", "candle", "cage", "gibbet", "anvil", "forge", "boat",
            "bridge", "stair", "wall", "tower", "hut", "shrine", "totem", "pot", "vase", "basket"]

dst = TEMPLATE if IN_PLACE else TEMPLATE.rsplit("/", 1)[0] + f"/{NAME}.json"
if not IN_PLACE and server.known_file(dst):
    print("exists already:", dst)
    sys.exit(1)

# the most used model per keyword, from all game maps
usage = collections.Counter()
example_md = None
for n in server.names:
    if n.startswith("data/hd/env/preset/") and n.endswith(".json") and "prop_palette" not in n:
        try:
            doc = json.loads(server.read_asset(n))
        except Exception:  # noqa: BLE001
            continue
        for e in doc.get("entities", []):
            comps = {c.get("type"): c for c in e.get("components", [])}
            md = comps.get("ModelDefinitionComponent")
            if md and md.get("filename") and "TerrainDefinitionComponent" not in comps and "TransformDefinitionComponent" in comps:
                usage[md["filename"].lower()] += 1
                if example_md is None:
                    example_md = (md, comps["TransformDefinitionComponent"])


def bounds(f):
    root = Granny(server.read_asset(server.model_file(f, 1))).root()
    pts = []
    for mesh in root.get("Meshes") or []:
        vd = mesh.get("PrimaryVertexData")
        if vd and isinstance(vd.get("Vertices"), ArrayRef) and len(vd["Vertices"]):
            v, t = me.vertex_array(vd["Vertices"])
            pts.append(me.decode_positions(v, t, mesh.get("ExtendedData")))
    p = np.concatenate(pts)
    return p.min(0), p.max(0)


picked, used = [], set()
for k in KEYWORDS:
    for f, _ in usage.most_common():
        name = f.rsplit("/", 1)[-1]
        if k in name and f not in used and "/global/decorator/" not in f:
            try:
                lo, hi = bounds(f)
            except Exception:  # noqa: BLE001
                continue
            size = hi - lo
            if 1 < max(size[0], size[2]) < 40 and size[1] < 40:
                picked.append((k, f, lo, hi))
                used.add(f)
                break
print(len(picked), "models")

if IN_PLACE:  # the map keeps its ground (terrain, stamps), DS1 tiles and game objects; its HD models make room
    doc = json.loads(server.read_asset(TEMPLATE, original=True))
    def keep(e):  # the ground: terrain, stamps and floor models (halls such as the cathedral have floor tiles as models)
        comps = e.get("components", [])
        return any(c.get("type") in ("TerrainDefinitionComponent", "TerrainStampDefinitionComponent") or
                   (c.get("type") == "ModelDefinitionComponent" and c.get("floorModel")) for c in comps)
    doc["entities"] = [e for e in doc.get("entities", []) if keep(e)]
    info = {"size": server.preset_size(TEMPLATE)}
    (server.PROJECT / dst).parent.mkdir(parents=True, exist_ok=True)
else:
    info = server.new_map(TEMPLATE, NAME, True)
    doc = json.loads((server.PROJECT / dst).read_text(encoding="utf-8"))
md0, tf0 = example_md
rnd = random.Random(7)


# ground heights of the map's terrain (1 unit per cell), so models stand on uneven ground
def height_grid():
    t = next((c for c in doc["terrain"]["components"] if c.get("type") == "ModelDefinitionComponent"), None) if "terrain" in doc else None
    if not t:
        return None
    root = Granny(server.read_asset(server.model_file(t["filename"], 0))).root()
    W, H = int(info["size"][0] * 10) + 2, int(info["size"][1] * 10) + 2
    grid = np.full((H, W), np.nan)
    for mesh in root["Meshes"]:
        vd = mesh["PrimaryVertexData"]
        v, ty = me.vertex_array(vd["Vertices"])
        P = me.decode_positions(v, ty, mesh.get("ExtendedData")).astype(np.float64)
        top = mesh["PrimaryTopology"]
        i16 = top.get("Indices16")
        idx = np.frombuffer((i16 if isinstance(i16, ArrayRef) and len(i16) else top["Indices"]).raw(),
                            dtype="<u2" if isinstance(i16, ArrayRef) and len(i16) else "<u4").reshape(-1, 3)
        for a, b, c in P[idx]:
            x0, x1 = int(np.ceil(min(a[0], b[0], c[0]))), int(np.floor(max(a[0], b[0], c[0])))
            z0, z1 = int(np.ceil(min(a[2], b[2], c[2]))), int(np.floor(max(a[2], b[2], c[2])))
            d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2])
            if abs(d) < 1e-9 or x1 < x0 or z1 < z0:
                continue
            xs, zs = np.meshgrid(np.arange(x0, x1 + 1), np.arange(z0, z1 + 1))
            l1 = ((b[2] - c[2]) * (xs - c[0]) + (c[0] - b[0]) * (zs - c[2])) / d
            l2 = ((c[2] - a[2]) * (xs - c[0]) + (a[0] - c[0]) * (zs - c[2])) / d
            l3 = 1 - l1 - l2
            ok = (l1 >= -1e-4) & (l2 >= -1e-4) & (l3 >= -1e-4) & (xs >= 0) & (zs >= 0) & (xs < W) & (zs < H)
            y = l1 * a[1] + l2 * b[1] + l3 * c[1]
            grid[zs[ok], xs[ok]] = np.fmax(grid[zs[ok], xs[ok]], y[ok])
    return grid


heights = height_grid() if IN_PLACE else None


def ground_at(x, z):
    if heights is None:
        return 0.0
    xi, zi = int(round(x)), int(round(z))
    patch = heights[max(0, zi - 1):zi + 2, max(0, xi - 1):xi + 2]
    return float(np.nanmean(patch)) if np.isfinite(patch).any() else 0.0


def entity(name, f, x, z):
    md = dict(md0, name=f"{name}_ModelDefinition", filename=f)
    tf = dict(tf0, name=f"{name}_TransformDefinition", position={"x": round(float(x), 3), "y": round(ground_at(float(x), float(z)), 3), "z": round(float(z), 3)},
              orientation={"x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0}, scale={"x": 1.0, "y": 1.0, "z": 1.0})
    return {"type": "Entity", "name": name, "id": rnd.randrange(1, 2 ** 31), "components": [tf, md]}


# rows of models, left to right, from z = 20 to about z = 200
# small things first and close together, the gap grows with the size
picked.sort(key=lambda p: max(p[3][0] - p[2][0], p[3][2] - p[2][2]))
X0, Z0 = float(os.environ.get("SHOW_X0", "20")), float(os.environ.get("SHOW_Z0", "20"))
x, z, row_depth = X0, Z0, 0.0
for k, f, lo, hi in picked:
    w, d = hi[0] - lo[0], hi[2] - lo[2]
    gap = 1.0 + 0.15 * max(w, d)
    if x + w > min(info["size"][0] * 10 - 20, X0 + 280):
        x, z, row_depth = X0, z + row_depth + gap + 1, 0.0
    doc["entities"].append(entity(f"show_{k}", f, x - lo[0], z - lo[2]))
    x += w + gap
    row_depth = max(row_depth, d)
models_end = z + row_depth
(server.PROJECT / dst).write_text(json.dumps(doc, indent=1), encoding="utf-8")

# game objects with HD models, then NPCs (subtiles: 2 units each)
ds1 = dst.replace("data/hd/env/preset/", "data/global/tiles/")[:-5] + ".ds1"
from ds1 import DS1  # noqa: E402
cat = server.object_catalog(DS1(server.read_asset(ds1)).act)
want = ["JungleBrazier", "WaypointAct3", "Fountain5", "FloorBrazier", "TikiTorch1", "JungleHealWell", "JungleShrine2",
        "MephistoShrine1", "MephistoShrine4", "Corpse3", "Corpse1Act3", "KurastTorch", "TravincalChestLargeLeft",
        "SewerChestLargeLeft", "LargeChestR", "JungleChest", "TravincalWaypoint", "TownAct3GidBInnAltar", "TorchAct2",
        "ShrineHealthKurast", "JungleTorch2", "KhalimHeartChest"]
# a floor of stone tiles under everything (SHOW_FLOOR), each tile on the ground below it
FLOOR = os.environ.get("SHOW_FLOOR", "")
import re  # noqa: E402
objs = []
sx, sy = int(X0 / 2), int(models_end / 2) + 5
picks = [o for w_ in want for o in cat["obj"] if o["name"].split(" ")[0] == w_ and o.get("hd")]
if len(picks) < 10:  # another act: objects of this act by kind, one per HD model
    seen = set()
    for o in cat["obj"]:
        if o.get("hd") and "vfx_only" not in o["hd"] and "/characters/" not in o["hd"] and o["hd"] not in seen and re.search(r"torch|brazier|chest|shrine|well|waypoint|statue|altar|casket|sarcophag|bookshelf|urn|barrel|fountain|tome|banner|corpse", o["name"], re.I):
            seen.add(o["hd"])
            picks.append(o)
    picks = picks[:24]
for e in picks:
    objs.append({"type": 2, "id": e["id"], "x": sx, "y": sy, "flags": 0})
    sx += 5
    if sx > min(info["size"][0] * 5 - 10, X0 / 2 + 140):
        sx, sy = int(X0 / 2), sy + 7
npcs = ["cain3", "asheara", "hratli", "alkor", "ormus", "meshif2", "natalya", "act3male", "act3female",
        "akara", "charsi", "gheed", "kashya", "warriv1", "cain1", "rogue1", "rogue2"]
sx, sy = int(X0 / 2) + 2, sy + 8
for n in npcs:
    e = next((o for o in cat["npc"] if o["name"] == n), None)
    if e:
        objs.append({"type": 1, "id": e["id"], "x": sx, "y": sy, "flags": 0})
        sx += 5
if FLOOR:
    import math  # noqa: E402
    xs = [o["x"] * 2 for o in objs] + [X0]
    zs = [o["y"] * 2 for o in objs] + [Z0]
    x_lo, x_hi = min(xs) - 10, max(max(xs), X0 + 280) + 10
    z_lo, z_hi = min(zs) - 10, max(max(zs), models_end) + 10
    sx_, sz_ = 4.8, 5.1  # the tile's size: side by side, no overlap (overlapping tiles flicker)
    tiles = 0
    for i in range(int((x_hi - x_lo) / sx_) + 1):
        for j in range(int((z_hi - z_lo) / sz_) + 1):
            tx, tz = x_lo + i * sx_, z_lo + j * sz_
            e = entity(f"floor_{i}_{j}", FLOOR, tx, tz)
            tf = e["components"][0]
            # not turned (a turned tile reaches over its neighbour), its middle on the slot, clear of the ground;
            # not blended into the terrain (the game mixes floor models with the ground below: grass shows through)
            tf["position"]["x"] = round(tx - 0.1, 3)
            tf["position"]["z"] = round(tz + 0.05, 3)
            tf["position"]["y"] = round(tf["position"]["y"] + 0.15 + 0.01 * ((i + j) % 2), 3)
            md = e["components"][1]
            md["floorModel"] = False
            md["terrainBlendMode"] = 0
            md["terrainBlendEnableYUpBlend"] = False
            doc["entities"].append(e)
            tiles += 1
    (server.PROJECT / dst).write_text(json.dumps(doc, indent=1), encoding="utf-8")
    print("floor tiles", tiles)
if IN_PLACE:  # the level's own DS1 stays as it is (exits, start point, waypoint, NPCs): the showcase is added
    server.write_project(ds1, server.read_asset(ds1, original=True))
    keep_objs = [{k: o[k] for k in ("type", "id", "x", "y", "flags")} for o in server.objects_payload(ds1)["objects"]]
    objs = keep_objs + objs
sub_w, sub_h = int(info["size"][0] * 5), int(info["size"][1] * 5)  # the map in subtiles
inside = [o for o in objs if 0 <= o["x"] < sub_w and 0 <= o["y"] < sub_h]
if len(inside) < len(objs):  # objects outside the map would stand nowhere in the game
    print("left out (outside the map):", len(objs) - len(inside))
server.edit_objects(ds1, inside)
print("map", dst, "models", len(picked), "objects", len(inside), "size", info["size"])
if os.environ.get("SHOW_COPY_TO"):
    print("SHOW_COPY_TO is gone: run the tool once per variant with SHOW_IN_PLACE=1")
