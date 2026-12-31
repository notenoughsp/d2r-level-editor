"""A completely new map (not a copy of a game map): any size, its own ground with optional hills.

The parts the game needs, all written into the editor project:

  <map>.json                  HD preset: a terrain entity pointing at the map's own ground, the biome
  <map>/terrain_lod0.model    the ground: a grid of 2 x 2 tiles per cell, heights from a seeded noise
  <map>/terrain.physics       the template map's physics file (walking uses the DS1 collision)
  <map>.ds1                   the legacy map: one tile larger each way than the level (as every game
                              map), one walkable floor tile everywhere, a waypoint in the middle
  data/hd/model_lod_desc.bin  the ground's entry in the game's model list: a model without an entry
                              is not drawn (a ground in a new folder stayed black without it)

The ground is written with the Granny structure of a game terrain (meshimport.build replaces its
grid); its vertices use the terrain layout (int16 positions, normals, tangents, uv).

  python -I tools/new_map.py <data folder> <map path .json> <width> <height> [hills 0..1] [seed]
"""
import json
import math
import pathlib
import random
import struct
import sys

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import meshimport  # noqa: E402
import retexture  # noqa: E402
from ds1 import DS1, Ds1Objects  # noqa: E402

# a flat game terrain: its file gives the Granny structure, its folder the physics file
TERRAIN_TEMPLATE = "data/hd/env/preset/act1/outdoors/bivouac/terrain"
CELL = 20.0  # units per grid cell of the ground (2 tiles); heights are smooth between the points
MIN_TILES, MAX_TILES = 8, 200


def height_field(nx, nz, hills, seed):
    """Heights (nz + 1) x (nx + 1) in units: a few octaves of smoothed random values, flat at the
    border (the map edge meets the void at height 0). hills 0 = flat, 1 = strong hills."""
    rnd = random.Random(seed)
    h = np.zeros((nz + 1, nx + 1))
    for octave, amp in ((6, 1.0), (3, 0.45), (1, 0.18)):  # cells per random point, weight
        gx, gz = nx // octave + 2, nz // octave + 2
        g = np.array([[rnd.uniform(-1, 1) for _ in range(gx)] for _ in range(gz)])
        xs, zs = np.arange(nx + 1) / octave, np.arange(nz + 1) / octave
        x0, z0 = np.floor(xs).astype(int), np.floor(zs).astype(int)
        tx, tz = xs - x0, zs - z0
        tx, tz = tx * tx * (3 - 2 * tx), tz * tz * (3 - 2 * tz)  # smooth steps
        a = g[np.ix_(z0, x0)] * (1 - tx) + g[np.ix_(z0, x0 + 1)] * tx
        b = g[np.ix_(z0 + 1, x0)] * (1 - tx) + g[np.ix_(z0 + 1, x0 + 1)] * tx
        h += amp * (a * (1 - tz[:, None]) + b * tz[:, None])
    # flat towards the border, over two cells
    edge_x = np.minimum(np.arange(nx + 1), nx - np.arange(nx + 1)) / 2.0
    edge_z = np.minimum(np.arange(nz + 1), nz - np.arange(nz + 1)) / 2.0
    fade = np.clip(np.minimum(edge_z[:, None], edge_x[None, :]), 0, 1)
    return h * fade * hills * 14.0  # up to about 20 units at hills = 1


def terrain_mesh(width_tiles, height_tiles, hills=0.0, seed=1, keep=None, carve=None):
    """Positions, uvs, normals and triangles of a ground of width x height tiles (10 units each).
    keep(x, y) -> bool: only those tiles get ground (one quad per tile), the rest stays black void,
    like the space between a dungeon's rooms."""
    w, d = width_tiles * 10.0, height_tiles * 10.0
    cell = 10.0 if keep else CELL
    nx, nz = max(1, math.ceil(w / cell)), max(1, math.ceil(d / cell))
    hy = height_field(nx, nz, hills, seed)
    xs, zs = np.linspace(0, w, nx + 1), np.linspace(0, d, nz + 1)
    X, Z = np.meshgrid(xs, zs)
    if carve is not None:  # carve(X, Z) -> depth per point (a river's channel)
        hy = hy - carve(X, Z)
    pos = np.stack([X, hy, Z], axis=-1).reshape(-1, 3).astype(np.float32)
    uv = np.stack([X / w, Z / d], axis=-1).reshape(-1, 2).astype(np.float32)
    # normals from the height differences
    gz, gx = np.gradient(hy, d / nz, w / nx)
    nrm = np.stack([-gx, np.ones_like(hy), -gz], axis=-1)
    nrm = (nrm / np.linalg.norm(nrm, axis=-1, keepdims=True)).reshape(-1, 3).astype(np.float32)
    tris = []
    for j in range(nz):
        for i in range(nx):
            if keep and not keep(i, j):
                continue
            a, b = j * (nx + 1) + i, j * (nx + 1) + i + 1
            c, e = (j + 1) * (nx + 1) + i, (j + 1) * (nx + 1) + i + 1
            tris += [(a, c, b), (b, c, e)]  # the winding of the game's terrain (seen from above)
    return pos, uv, nrm, np.array(tris, dtype=np.uint32)


def terrain_model(read_asset, width_tiles, height_tiles, hills=0.0, seed=1, keep=None, carve=None):
    """The ground as a game model file and its bounds."""
    pos, uv, nrm, tris = terrain_mesh(width_tiles, height_tiles, hills, seed, keep, carve)
    gf, bounds = meshimport.build(read_asset(f"{TERRAIN_TEMPLATE}_lod0.model"), pos, uv, nrm, tris)
    return gf.to_bytes(), bounds


def most_common_floor(d, table=None):
    """The floor tile used most in a DS1. With the tile table of its tile files (collision.tile_table)
    only walkable ones count: the most used floor of a wilderness piece can be a blocked one (trees),
    and a level of only blocked tiles has no place to arrive ("Unable to find spawn location")."""
    from collections import Counter
    cells = Counter(v for v in d.layers[("floor", 0)] if v and not v >> 31 and v & 0xFF)
    if table is not None:
        def walkable(v):
            variants = table.get((0, (v >> 20) & 0x3F, (v >> 8) & 0x3F))
            if variants is None:
                return False
            if isinstance(variants, (bytes, bytearray)):
                variants = [variants]
            # bits 0 (blocks walking) and 3 (blocks players): the game's arrival search (Dungeon.cpp,
            # RVA 0x2EF8B0) wants a spot free of mask 0x1C09, and the jungle's 0/0 has bit 3 set
            return all(not any(b & 0x09 for b in flags) for flags in variants)
        cells = Counter({v: n for v, n in cells.items() if walkable(v)})
    if not cells:
        raise ValueError("the template DS1 has no walkable floor tiles")
    return cells.most_common(1)[0][0]


def start_tile(d):
    """The special tiles (wall orientation 10) of a game map as (main, sub) pairs."""
    out = []
    for i in range(d.wall_layers):
        for w, o in zip(d.layers[("wall", i)], d.layers[("orient", i)]):
            if (o & 0xFF) == 10 and w:
                out.append(((w >> 20) & 0x3F, (w >> 8) & 0x3F))
    return out


# The arrival tile: the act towns' start position (special tile main 30, sub 0). A warp into a level
# looks for it; without one the game asserts "Unable to find spawn location for act start"
# (Dungeon.cpp:585) and the player stays where it was.
START_TILE = (30, 0)


def level_tile_table(read_asset, level_id):
    """(orientation, main, sub) -> flags of every variant, from the tile files of a game level's
    LevelType (lvltypes.txt): the game looks a DS1 cell up there, not in the DS1's own file list.
    A floor counts as walkable only if every variant is (the jungle's 0/0 is grass in one file and
    a bridge in another)."""
    from dt1 import DT1  # noqa: PLC0415

    def table(name):
        lines = read_asset(f"data/global/excel/{name}.txt").decode("latin1").splitlines()
        head = lines[0].split("\t")
        return [dict(zip(head, line.split("\t"))) for line in lines[1:] if line.strip()]
    level = next(r for r in table("levels") if r.get("Id") == str(level_id))
    types = next(r for r in table("lvltypes") if r.get("Id") == level["LevelType"])
    out = {}
    for i in range(1, 33):
        f = types.get(f"File {i}", "")
        if f in ("", "0"):
            continue
        try:
            tiles = DT1(read_asset("data/global/tiles/" + f.replace("\\", "/").lower()))
        except (FileNotFoundError, KeyError, ValueError):
            continue
        for t in tiles.tiles:
            out.setdefault((t["orientation"], t["main"], t["sub"]), []).append(t["flags"])
    return out


def new_ds1(template_raw, width, height, objects=(), table=None):
    """A DS1 of width x height tiles with the template's header (version, act, tile files), one
    walkable floor tile in every cell, no walls but the arrival tile in the middle (START_TILE),
    and the given game objects ({type, id, x, y} in subtiles; ids from the
    objpreset table of the DS1's act)."""
    t = DS1(template_raw)
    floor = most_common_floor(t, table)
    # only the tile's main and sub index and its first property byte: the template's cell can carry
    # more bits (the jungle's 0x200C2), which the game may read as a different tile
    floor = (((floor >> 20) & 0x3F) << 20) | (((floor >> 8) & 0x3F) << 8) | (floor & 0xFF)
    smain, ssub = START_TILE
    out = bytearray(template_raw[:t.head_end])
    struct.pack_into("<ii", out, 4, width - 1, height - 1)
    if t.version >= 8:  # the act of the own maps (0-based), so the editor names objects as the game does
        struct.pack_into("<i", out, 12, OWN_MAPS_ACT - 1)
    if t.version >= 16:
        struct.pack_into("<ii", out, t.head_end - 8, 1, 1)  # one wall layer, one floor layer
        layers = [("wall", 0), ("orient", 0), ("floor", 0), ("shadow", 0)]
    else:
        struct.pack_into("<i", out, t.head_end - 4, 1)
        layers = [("wall", 0), ("orient", 0), ("floor", 0), ("shadow", 0)]
    if t.tag_type in (1, 2):
        layers.append(("tag", 0))
    n = width * height
    for key in layers:
        out += struct.pack(f"<{n}I", *([floor] * n if key[0] == "floor" else [0] * n))
    # tail: no objects; groups (tag type 1/2, v >= 12) and NPC paths (v >= 14) empty
    tail = struct.pack("<i", 0)
    if t.version >= 12 and t.tag_type in (1, 2):
        tail += (struct.pack("<i", 0) if t.version >= 18 else b"") + struct.pack("<i", 0)
    if t.version >= 14:
        tail += struct.pack("<i", 0)
    out += tail
    d = DS1(bytes(out))
    assert (d.width, d.height) == (width, height) and d.to_bytes() == bytes(out)
    from ds1 import encode_cell  # noqa: PLC0415
    mid = (height // 2) * width + width // 2
    d.layers[("wall", 0)][mid] = encode_cell(smain, ssub)
    d.layers[("orient", 0)][mid] = 10
    if objects:
        o = Ds1Objects(d)
        o.objects = [{"type": int(ob["type"]), "id": int(ob["id"]), "x": int(ob["x"]), "y": int(ob["y"]), "flags": 0} for ob in objects]
        d.tail = o.to_tail()
    return d.to_bytes()


# The own maps live in act 5 (the cube's portal only opens to a level of the act it is used in, and
# the map hall is there). Object ids of a DS1 are looked up in objpreset.txt rows of the LEVEL's act
# (an act 1 waypoint id in an act 5 level showed as a shrine), so start content uses act 5 ids.
OWN_MAPS_ACT = 5
WAYPOINT_ACT5 = 102  # WaypointWilderness

# Ground types: a game map whose biome (terrain layers) and tile set give the look; the new map
# takes its biome, its DS1 header (tile files) and its most used floor tile. The third value is a
# game level of that tile set: the own maps tool (d2r-world-mods) takes its LevelType and palette.
GROUNDS = {
    "court": ("Courtyard stone", "data/hd/env/preset/act1/court/courtw.json", 27),
    "meadow": ("Meadow", "data/hd/env/preset/act1/outdoors/wild4.json", 2),
    "cave": ("Cave", "data/hd/env/preset/act1/caves/cavewtheme1.json", 9),
    "desert": ("Desert", "data/hd/env/preset/act2/outdoors/burm1.json", 41),
    "tomb": ("Tomb sandstone", "data/hd/env/preset/act2/tomb/tombwwaypoint.json", 66),
    "jungle": ("Jungle", "data/hd/env/preset/act3/jungle/travu.json", 76),
    "hell": ("Hell plains", "data/hd/env/preset/act4/mesa/outer24x24_4.json", 104),
    "snow": ("Snow", "data/hd/env/preset/expansion/siege/strip13.json", 110),
}

# Start content: act 5 objpreset ids at offsets (subtiles) from the middle of the map.
CONTENT = {
    "waypoint": ("Waypoint", [(WAYPOINT_ACT5, 0, 0)]),
    "chests": ("Two chests", [(24, 10, -6), (25, 10, 6)]),
    "shrines": ("Shrines (altar, mana, health)", [(39, -6, -14), (40, 0, -14), (41, 6, -14)]),
    "well": ("Well", [(42, -12, 10)]),
    "campfire": ("Campfire", [(7, -12, 0)]),
    "torches": ("Four torches", [(18, -8, -8), (18, 8, -8), (18, -8, 8), (18, 8, 8)]),
}


# The game's maps put a floor model under a waypoint (yo, without it the waypoint is hella easy to
# miss). Per area: the model and the middle of its bounds; the model goes so that this middle sits on
# the waypoint's middle, 2 units past the object's spot (as in the game's maps). Same table as the
# editor's WAYPOINT_MODELS (web/src/04-game-objects.js). The courtyard's own waypoint model
# (act1_courtyard_props/waypoint01) is left out: its material has no texture (it stayed grey).
WAYPOINT_MODELS = [
    ("act1/", "data/hd/env/model/act1/outdoors/act1_outdoors_props/waypoint_clean01.model", -7.55, -7.5),
    ("act2/", "data/hd/env/model/act1/outdoors/act1_outdoors_props/waypoint_clean01.model", -7.55, -7.5),
    ("act3/", "data/hd/env/model/act3/jungle/act3_jungle_waypoints/waypoint01.model", 0.75, 2.3),
    ("act4/", "data/hd/env/model/act4/fort/act4_fort_waypoint/waypoint01.model", -0.3, 0.5),
    ("", "data/hd/env/model/expansion/town/expansion_town_details/waypoint01.model", 0.15, -0.05),
]


def waypoint_entity(map_path, sub_x, sub_y, eid, y=0.0):
    """An HD model entity for the waypoint floor model of an object at subtile (sub_x, sub_y)."""
    area = map_path.replace("data/hd/env/preset/", "")
    _, model, cx, cz = next(w for w in WAYPOINT_MODELS if area.startswith(w[0]))
    name = f"waypoint_floor_{eid}"
    return {"type": "Entity", "name": name, "id": eid, "components": [
        {"type": "TransformDefinitionComponent", "name": name + "_TransformDefinitionComponent",
         "position": {"x": round(sub_x * 2 + 2 - cx, 2), "y": y, "z": round(sub_y * 2 + 2 - cz, 2)},
         "orientation": {"x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0}, "scale": {"x": 1.0, "y": 1.0, "z": 1.0},
         "inheritOnlyPosition": False},
        {"type": "ModelDefinitionComponent", "name": name + "_ModelDefinitionComponent", "filename": model,
         "visibleLayers": 1, "lightMask": 19, "shadowMask": 3, "ghostShadows": False, "floorModel": False,
         "terrainBlendEnableYUpBlend": False, "terrainBlendMode": 1}]}


def add_waypoint_models(doc, map_path, spots):
    """Waypoint floor models into a preset doc for the waypoints at the given subtiles."""
    eid = max([e["id"] for e in doc.get("entities", [])] + [1000]) + 1
    for k, (x, y) in enumerate(spots):
        ent = waypoint_entity(map_path, x, y, eid + k)
        doc.setdefault("entities", []).append(ent)
        deps = doc.setdefault("dependencies", {}).setdefault("models", [])
        path = ent["components"][1]["filename"]
        if {"path": path} not in deps:
            deps.append({"path": path})


def content_objects(keys, ds1_w, ds1_h):
    """DS1 objects ({type, id, x, y}) of the chosen start content, around the middle of the map."""
    cx, cy = ds1_w * 5 // 2, ds1_h * 5 // 2
    out = []
    for key in keys:
        if key not in CONTENT:
            raise ValueError(f"unknown start content {key}")
        for oid, dx, dy in CONTENT[key][1]:
            x, y = cx + dx, cy + dy
            if 2 <= x < ds1_w * 5 - 2 and 2 <= y < ds1_h * 5 - 2:
                out.append({"type": 2, "id": oid, "x": x, "y": y})
    return out


def new_preset(template_doc, name, terrain_model_path, physics_path, biome=None):
    """The HD preset: only the ground (no models, no stamps), the template's biome or another one."""
    doc = json.loads(json.dumps(template_doc))
    terrain = doc.get("terrain")
    if terrain is None:
        raise ValueError("the template has no terrain entity")
    for c in terrain["components"]:
        if c.get("type") == "ModelDefinitionComponent":
            c["filename"] = terrain_model_path
        if c.get("type") == "PhysicsBodyDefinitionComponent":
            for fx in c.get("fixturedefs", []):
                fx["shapetype"]["filename"] = physics_path
    doc["name"] = name
    doc["entities"] = []
    doc["perTileBiomeOverrides"] = []
    doc["specialTiles"] = {}  # an object, as in the game's maps (a list gave "IsObject()" assertions)
    if biome:
        doc["biomeFilename"] = biome
    deps = doc.setdefault("dependencies", {})
    for k in list(deps):
        deps[k] = []
    deps["physics"] = [{"path": physics_path}]
    deps["json"] = [{"path": doc["biomeFilename"]}] if doc.get("biomeFilename") else []
    return doc


def build(read_asset, write, read_current, map_path, width, height, hills=0.0, seed=1,
          template_preset="data/hd/env/preset/act1/outdoors/bivouac.json",
          template_ds1="data/global/tiles/act1/outdoors/bivouac.ds1", biome=None, model_list=True, objects=None,
          level=None, keep=None, carve=None):
    """Write a new map into the project (write(path, bytes)); returns the files written.
    model_list=False leaves out the model list entry (to show that the ground then stays black)."""
    if not (MIN_TILES <= width <= MAX_TILES and MIN_TILES <= height <= MAX_TILES):
        raise ValueError(f"size: {MIN_TILES} to {MAX_TILES} tiles each way")
    if not map_path.startswith("data/hd/env/preset/") or not map_path.endswith(".json"):
        raise ValueError("map path: data/hd/env/preset/<folder>/<name>.json")
    base = map_path[:-len(".json")]
    name = base.rsplit("/", 1)[-1]
    terrain_path, physics_path = f"{base}/terrain.model", f"{base}/terrain.physics"
    # width x height is the level's size (levels.txt SizeX/SizeY); its DS1 and ground are one tile
    # larger each way, as in every game map (the game asserts "ptFile->nSizeX == nSizeTileX" otherwise)
    dw, dh = width + 1, height + 1
    model, bounds = terrain_model(read_asset, dw, dh, hills, seed, keep, carve)
    write(f"{base}/terrain_lod0.model", model)
    write(physics_path, read_asset(f"{TERRAIN_TEMPLATE}.physics"))
    doc = new_preset(json.loads(read_asset(template_preset)), name, terrain_path, physics_path, biome)
    if objects is None:
        objects = content_objects(["waypoint"], width + 1, height + 1)
    add_waypoint_models(doc, map_path, [(o["x"], o["y"]) for o in objects if o.get("type") == 2 and o.get("id") == WAYPOINT_ACT5])
    write(map_path, json.dumps(doc, indent=1).encode("utf-8"))
    ds1_path = base.replace("data/hd/env/preset/", "data/global/tiles/") + ".ds1"
    # a waypoint in the middle unless other objects are given (set above, before the preset): a warp
    # (waypoint or level travel) needs a place to arrive at, and every new map gets its own waypoint
    # the floor: walkable in the tile files the game uses (those of the level's type, else the DS1's)
    import collision  # noqa: PLC0415
    template = read_asset(template_ds1)
    table = level_tile_table(read_asset, level) if level else collision.tile_table(read_asset, DS1(template))
    write(ds1_path, new_ds1(template, dw, dh, objects, table))
    files = [map_path, f"{base}/terrain_lod0.model", physics_path, ds1_path]
    if model_list:
        data = retexture.lod_bin_add(read_current(retexture.LOD_BIN), {terrain_path: f"{TERRAIN_TEMPLATE}.model"})
        write(retexture.LOD_BIN, meshimport.set_entry(data, terrain_path, *bounds))
        files.append(retexture.LOD_BIN)
    return files


def main():
    import os
    os.environ["D2R_EDITOR_DATA"] = sys.argv[1]
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
    import server  # noqa: PLC0415
    map_path, w, h = sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
    hills = float(sys.argv[5]) if len(sys.argv) > 5 else 0.0
    seed = int(sys.argv[6]) if len(sys.argv) > 6 else 1
    print(build(lambda p: server.read_asset(p, original=True), server.write_project, server.read_asset, map_path, w, h, hills, seed))


if __name__ == "__main__":
    main()
