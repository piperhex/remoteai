"""Exercise the production package transport and compatibility cell patch service."""
import base64
import hashlib
import io
import json
import shutil
import subprocess
import sys
import tempfile
import uuid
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


def package(entries):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, data in entries.items():
            archive.writestr(name, data)
    return buffer.getvalue()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def protected_packages(entries):
    sheet = "xl/worksheets/sheet1.xml"
    book = "xl/workbook.xml"
    protected = {**entries, sheet: entries[sheet].replace(
        b"</sheetData>", b'</sheetData><sheetProtection sheet="1"/>')}
    yield package(protected)
    yield package({**protected, book: entries[book].replace(b'state="visible"', b'state="veryHidden"', 1)})
    yield package({**entries, book: entries[book].replace(
        b"<workbookProtection />", b'<workbookProtection lockStructure="1" />')})


def exercise_package(path, request, original):
    limit = 256 * 1024

    def upload(content, revision, start=0, token=None, **changes):
        block = content[start:start+limit]
        chunk = dict(token=token or str(uuid.uuid4()), offset=start, size=len(content), workbook=True,
                     data=base64.b64encode(block).decode(), finish=start + len(block) == len(content))
        chunk.update(changes)
        return request("projectFileWrite", revision=revision, upload=chunk)

    def read():
        return request("projectFileRead", workbookPackage=True)["data"]

    initial = read()
    assert initial["workbookPackage"] and not initial["readOnly"] and "sheets" not in initial
    assert base64.b64decode(initial["data"]) == original
    revision = digest(original)
    assert initial["revision"] == revision
    entries = parts(original)
    sheet = "xl/worksheets/sheet1.xml"
    entries[sheet] = entries[sheet].replace(b"<v>186</v>", b"<v>207</v>")
    updated = package(entries)
    # Even opaque parts must pass CRC validation before replacement.
    corrupt = package({**entries, "xl/media/image.png": b"original_media"}).replace(
        b"original_media", b"modified_media")
    for invalid in (b"not an xlsx", updated[:-12], package({"xl/workbook.xml": b"bad"}),
                    corrupt, *protected_packages(entries), package({**entries, "xl/vbaProject.bin": b"bogus"}),
                    package({**entries, "../outside": b"not a part"})):
        assert "error" in upload(invalid, revision)
        assert path.read_bytes() == original
    assert "error" in upload(updated, revision, workbook=False)
    assert "error" in upload(updated, revision, size=32 * 1024 * 1024 + 1)
    assert "error" in upload(updated, revision, finish=False, offset=1)
    for protected in protected_packages(entries):
        path.write_bytes(protected)
        assert read()["readOnly"]
        assert "error" in upload(updated, digest(protected))
        assert path.read_bytes() == protected

    # The legacy sparse cell response cannot represent this many cells, even with a small ZIP.
    rows = (f'<row r="{i}"><c r="A{i}"><v>{i}</v></c></row>' for i in range(10, 10_010))
    large = package({**entries, sheet: entries[sheet].replace(
        b"</sheetData>", "".join(rows).encode() + b"</sheetData>")})
    assert limit < len(large) <= 2 * limit
    path.write_bytes(original)
    for action in ("cancel", "conflict", "save"):
        token = str(uuid.uuid4())
        assert upload(large, revision, token=token)["data"]["received"] == limit
        assert path.read_bytes() == original
        if action == "cancel":
            assert "data" in upload(large, revision, token=token, data="", cancel=True)
            assert path.read_bytes() == original
        elif action == "conflict":
            path.write_bytes(updated)
            assert "error" in upload(large, revision, limit, token)
            assert path.read_bytes() == updated
            path.write_bytes(original)
        else:
            ack = upload(large, revision, limit, token)["data"]
            assert ack["revision"] == digest(large) and "data" not in ack
            assert path.read_bytes() == large
            start = base64.b64decode(read()["data"])
            last = request("projectFileRead", chunk=dict(offset=limit, length=len(large)-limit))
            assert start + base64.b64decode(last["data"]["data"]) == large
    path.write_bytes(original)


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
        exercise_package(path, request, initial)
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
    print("PASS: XLSX transport, atomic save, conflicts, protection, legacy cell patches and unchanged ZIP parts")
