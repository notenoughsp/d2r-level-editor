"""Reading the installed game: DS1 round trip, collision, animated characters, the export check and
project files. Skipped without the game (these need CASC access through server.py).
The editor data folder is a temporary one, so the tests never touch the real projects."""
import importlib
import io
import json
import os
import pathlib
import struct
import sys
import tempfile
import unittest
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT))
TMP = tempfile.TemporaryDirectory()
try:
    import casc
    os.environ["D2R_GAME"] = casc.GAME  # found with the real settings, then a fresh data folder
    os.environ["D2R_EDITOR_DATA"] = TMP.name
    casc = importlib.reload(casc)
    HAVE_GAME = casc.is_game_dir(casc.GAME)
except Exception:  # noqa: BLE001
    HAVE_GAME = False


@unittest.skipUnless(HAVE_GAME, "Diablo II: Resurrected not found")
class GameData(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import server  # noqa: PLC0415 (opens the game storage)
        cls.server = server

    def test_ds1_round_trip(self):
        from ds1 import DS1  # noqa: PLC0415
        raw = self.server.read_asset("data/global/tiles/act1/town/townn1.ds1", original=True)
        self.assertEqual(DS1(raw).to_bytes(), raw)

    def test_collision_block_and_reset(self):
        import collision  # noqa: PLC0415
        from ds1 import DS1  # noqa: PLC0415
        path = "data/global/tiles/act1/town/townn1.ds1"
        d = DS1(self.server.read_asset(path, original=True))
        d.original = DS1(self.server.read_asset(path, original=True))
        table = collision.tile_table(self.server.read_asset, d)
        collision.apply_ops(d, [{"tx": 20, "ty": 20, "mode": "block"}])
        self.assertTrue((collision.compute(d, table)[100:105, 100:105] & 1).all())
        collision.apply_ops(d, [{"tx": 20, "ty": 20, "mode": "reset"}])
        self.assertEqual(d.to_bytes(), d.original.to_bytes())

    def test_game_objects_back_as_before_leave_no_override(self):
        s = self.server
        path = "data/global/tiles/act1/outdoors/bivouac.ds1"
        objs = [{k: o[k] for k in ("type", "id", "x", "y", "flags")} | {"from": [o["x"], o["y"]]} for o in s.objects_payload(path)["objects"]]
        moved = [dict(o) for o in objs]
        moved[0]["x"] += 1
        s.edit_objects(path, moved)
        self.assertTrue((s.PROJECT / path).exists())
        back = [dict(o, x=o["x"] - (1 if i == 0 else 0), **{"from": [o["x"], o["y"]]}) for i, o in enumerate(moved)]
        s.edit_objects(path, back)
        self.assertFalse((s.PROJECT / path).exists())  # identical to the game's file: nothing to export

    def test_collision_on_a_map_made_with_new_map(self):
        s = self.server
        s.copy_map("data/hd/env/preset/act1/outdoors/bivouac.json", "collision_test_map", True)
        ds1 = s.ds1_for_preset("data/hd/env/preset/act1/outdoors/collision_test_map.json")
        self.assertIsNone(s.game_ds1(ds1))  # only in the project
        self.assertEqual(s.collision_payload(ds1)["edited"], [])
        before = (s.PROJECT / ds1).read_bytes()
        s.edit_collision(ds1, [{"tx": 2, "ty": 2, "mode": "block"}])
        self.assertEqual(s.collision_payload(ds1)["edited"], [[2, 2]])
        s.edit_collision(ds1, [{"tx": 2, "ty": 2, "mode": "reset"}])
        self.assertTrue((s.PROJECT / ds1).exists())  # its only DS1 is never dropped
        self.assertEqual((s.PROJECT / ds1).read_bytes(), before)  # reset goes back to the map as it was made

    def test_cache_converts_a_file_once_for_parallel_requests(self):
        import threading  # noqa: PLC0415
        import time  # noqa: PLC0415
        calls, answers = [], []

        def make():
            calls.append(1)
            time.sleep(0.2)  # a slow conversion: the other requests arrive meanwhile
            return b"converted"
        threads = [threading.Thread(target=lambda: answers.append(self.server.cached("test", "parallel", make, "bin"))) for _ in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(len(calls), 1)
        self.assertEqual(answers, [b"converted"] * 8)

    def test_character_glb_has_skin_and_animations(self):
        data = self.server.character_glb("charsi")
        n = struct.unpack_from("<I", data, 12)[0]
        j = json.loads(data[20:20 + n])
        self.assertIn("neutral", j["extras"]["animations"])
        self.assertEqual(len(j["skins"]), 1)

    def test_models_keep_their_points_where_the_game_draws_them(self):
        import model_export  # noqa: PLC0415
        # a terrain whose Granny placement is its centre: applied, the ground lay beside the map
        glb = model_export.convert(self.server.read_asset("data/hd/env/preset/act4/expansion/lavae/terrain_lod0.model"))
        n = struct.unpack_from("<I", glb, 12)[0]
        j = json.loads(glb[20:20 + n])
        self.assertTrue(all("matrix" not in node for node in j["nodes"]))
        lo = j["accessors"][j["meshes"][0]["primitives"][0]["attributes"]["POSITION"]]["min"]
        self.assertGreater(lo[0], 0)  # points in map coordinates, from about 21 to 253
        self.assertLess(lo[0], 40)

    def test_game_objects_find_their_hd_model_and_parts(self):
        s = self.server
        rows = {r["Class"]: int(r["*ID"]) for r in s._excel("objects") if r.get("*ID", "").isdigit()}
        self.assertEqual(s.hd_object_paths()[rows["ETownTorch"]], "data/hd/objects/braziers/e_town_torch.json")
        parts = s.object_parts("data/hd/objects/braziers/e_town_torch.json")
        torso = next(p for p in parts["parts"] if p["file"].endswith("/torso.model"))
        self.assertEqual(torso["position"], {"x": -1.0, "y": 0.0, "z": -1.0})  # parts sit apart from the unit's origin
        self.assertTrue(parts["fx"] and parts["fx"][0]["position"]["y"] > 5)  # the fire on top of the torch

    def test_monsters_with_other_curve_formats_load(self):
        for ref in ("duriel", "diablo"):  # DaK8uC8u and D3I1K32fC32f animation curves
            data = self.server.character_glb(ref, 1, ["neutral"])
            n = struct.unpack_from("<I", data, 12)[0]
            self.assertIn("neutral", json.loads(data[20:20 + n])["extras"]["animations"])

    def test_superuniques_and_placeholders_find_their_monster(self):
        s = self.server
        self.assertEqual(s.character_path("The Cow King"), "data/hd/character/enemy/cowking.json")  # monpreset names
        self.assertEqual(s.character_path("place_fallen"), "data/hd/character/enemy/fallen1.json")
        for p in sorted({r["Place"] for r in s._excel("monpreset") if r.get("Place") and not r["Place"].startswith("place_")}):
            s.character_path(p)  # every named monster of the presets has a look

    def test_check_runs(self):
        self.assertIn("problems", self.server.project_check())

    def test_request_paths_and_names_are_checked(self):
        s = self.server
        self.assertEqual(s.preset_key("Data\\HD\\env\\preset\\act1\\town\\townn1.json"), "data/hd/env/preset/act1/town/townn1.json")
        for bad in ("c:\\x", "data/hd/env/preset/../../x.json", "data/hd/env/preset/a.json:ads", "data/global/x.json"):
            with self.assertRaises(ValueError, msg=bad):
                s.preset_key(bad)
        with self.assertRaises(FileNotFoundError):  # the DS1 of a map path that leads out of the project
            s.ds1_for_preset("data/hd/env/preset/../../../global/tiles/act1/town/townn1.json")
        for name in ("CON", "nul", "com1", "LPT9.x"):
            self.assertTrue(s.reserved_name(name), name)
            with self.assertRaises(ValueError):
                s.kit_file(name)
        self.assertFalse(s.reserved_name("console"))

    def test_project_switch_is_all_or_nothing(self):
        s = self.server
        s.switch_project("Default")
        (s.PROJECT / "data").mkdir(parents=True, exist_ok=True)
        (s.PROJECT / "data" / "mine.txt").write_text("x", encoding="utf-8")
        state = s.PROJECT.parent / "editor_state"
        state.mkdir(parents=True, exist_ok=True)
        held = open(state / "busy.txt", "w", encoding="utf-8")  # an open file: Windows cannot move its folder
        try:
            with self.assertRaises(ValueError):
                s.switch_project("Other")
            self.assertEqual(s.current_project(), "Default")
            self.assertTrue((s.PROJECT / "data" / "mine.txt").exists())  # nothing moved away
            self.assertFalse((s.PROJECTS / "Default").exists())          # no half parked project
        finally:
            held.close()
        s.switch_project("Other")
        s.switch_project("Default")
        self.assertTrue((s.PROJECT / "data" / "mine.txt").exists())

    def test_atomic_write_leaves_no_parts(self):
        import threading  # noqa: PLC0415
        p = pathlib.Path(TMP.name) / "atomic" / "f.bin"
        threads = [threading.Thread(target=self.server.write_atomic, args=(p, bytes([i]) * 100_000)) for i in range(8)]
        for th in threads:
            th.start()
        for th in threads:
            th.join()
        data = p.read_bytes()
        self.assertEqual(len(data), 100_000)
        self.assertEqual(len(set(data)), 1)  # one whole write, never a mix
        self.assertEqual([x.name for x in p.parent.iterdir()], ["f.bin"])  # no temporary files left

    def test_refused_mod_name_is_not_stored(self):
        s = self.server
        before = s.read_modinfo()["name"]
        for bad in ("CON", "bad name", ""):
            with self.assertRaises(ValueError, msg=bad):
                s.write_modinfo({"name": bad})
            self.assertEqual(s.read_modinfo()["name"], before)

    def test_export_never_replaces_another_mod(self):
        mods = pathlib.Path(TMP.name) / "mods"
        ok = self.server.export_target_ok
        self.assertTrue(ok(mods / "New"))
        (mods / "Empty").mkdir(parents=True)
        self.assertTrue(ok(mods / "Empty"))
        (mods / "Other" / "Other.mpq").mkdir(parents=True)
        self.assertFalse(ok(mods / "Other"))
        (mods / "Mine").mkdir()
        (mods / "Mine" / self.server.EXPORT_MARK).write_text("{}")
        self.assertTrue(ok(mods / "Mine"))
        (mods / "Old" / "d2rloader" / "plugins").mkdir(parents=True)
        (mods / "Old" / "d2rloader" / "plugins" / "d2r-fixed-seed.dll").write_bytes(b"")
        self.assertTrue(ok(mods / "Old"))
        (mods / "Act" / "d2rloader" / "plugins").mkdir(parents=True)  # a packaged act: no fixed-seed plugin
        (mods / "Act" / "d2rloader" / "plugins" / "d2r-world.dll").write_bytes(b"")
        self.assertTrue(ok(mods / "Act"))

    def test_project_import_stays_in_its_folder(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("d2r-editor-project.json", "{}")
            z.writestr("project/data/ok.txt", "ok")
            z.writestr(r"project/a\..\..\..\escaped.txt", "bad")
            z.writestr("project/../escaped2.txt", "bad")
        self.server.project_import(buf.getvalue(), "Imported")
        data = pathlib.Path(TMP.name)
        self.assertEqual([p.name for p in data.rglob("escaped*")], [])
        self.assertTrue((data / "project/data/ok.txt").exists())
        self.server.switch_project("Default")
        with self.assertRaises(ValueError):
            self.server.project_import(buf.getvalue(), "imported")  # same folder name on Windows


if __name__ == "__main__":
    unittest.main()
