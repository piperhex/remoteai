"""Exercise the production workbook service and compare every unrelated OOXML part."""
import io
import json
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HARNESS = ROOT / ".codex-tmp/workbook-harness/debug/project-editor-harness"
FIXTURE = ROOT / "apps/desktop/e2e/fixtures/regional-sales.xlsx"
NS = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


def parts(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        assert archive.testzip() is None
        return {name: archive.read(name) for name in archive.namelist()}


def exercise(folder):
    path = folder / "sales.xlsx"
    shutil.copyfile(FIXTURE, path)
    initial = path.read_bytes()
    process = subprocess.Popen([HARNESS], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               encoding="utf-8", text=True)

    def request(operation, **payload):
        body = dict(operation=operation, cwd=str(folder), path=str(path), **payload)
        if operation == "projectFileRead":
            body.setdefault("workbook", True)
        process.stdin.write(json.dumps(body) + "\n")
        process.stdin.flush()
        return json.loads(process.stdout.readline())

    def edit(address, value, kind="number", sheet=0):
        return dict(address=address, value=value, kind=kind, sheet=sheet)

    try:
        assert request("projectFileRead", workbook=False)["data"]["kind"] == "binary"
        doc = request("projectFileRead")["data"]
        revision = doc["revision"]
        assert doc["kind"] == "workbook" and len(doc["sheets"]) == 2
        assert doc["sheets"][0]["cells"]["D2"]["readOnly"]
        for edits in ([edit("D2", "7")], [edit("C8", "7")], [edit("C2", "NaN")],
                      [edit("A1", "new", "text"), edit("XFE1", "8")], [edit("B2", "1")] * 2):
            assert "error" in request("projectFileWrite", edits=edits, revision=revision)
            assert path.read_bytes() == initial
        result = request("projectFileWrite", edits=[edit("B2", "203")], revision=revision)["data"]
        assert result["sheets"][0]["cells"]["B2"]["value"] == "203"
        updated = path.read_bytes()
        old, new = parts(initial), parts(updated)
        assert old.keys() == new.keys()
        changed = [name for name in old if old[name] != new[name]]
        assert changed == ["xl/worksheets/sheet1.xml"], changed
        a, b = (ET.fromstring(parts_["xl/worksheets/sheet1.xml"]) for parts_ in (old, new))
        for sheet in (a, b):
            node = sheet.find(".//s:c[@r='B2']/s:v", NS)
            node.text = "same"
        assert ET.tostring(a) == ET.tostring(b)
        assert any(name.startswith("xl/charts/") for name in new)
        assert "error" in request("projectFileWrite", edits=[edit("B2", "3")], revision=revision)
        assert path.read_bytes() == updated
        if len(sys.argv) == 2:
            shutil.copyfile(path, sys.argv[1])
        inserts = [edit("A3", "=literal<&_x0041_", "text"), edit("F3", "6"), edit("A30", "尾行", "text"),
                   edit("C9", "3", sheet=1)]
        saved = request("projectFileWrite", edits=inserts, revision=result["revision"])["data"]
        reread = request("projectFileRead")["data"]
        assert saved == reread
        for item in inserts:
            actual = reread["sheets"][item["sheet"]]["cells"][item["address"]]
            assert actual["value"] == item["value"] and actual["kind"] == item["kind"]
        corrupted = b"broken workbook"
        path.write_bytes(corrupted)
        assert "error" in request("projectFileRead")
        assert "error" in request("projectFileWrite", text="replace", revision=revision)
        assert path.read_bytes() == corrupted
    finally:
        process.stdin.close()
        assert process.wait(timeout=10) == 0


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        exercise(Path(directory))
    print("PASS: workbook patches, untouched ZIP parts, conflicts, protected cells, sparse inserts and literal text")
