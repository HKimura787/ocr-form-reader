import json
import struct
import subprocess
import sys
from pathlib import Path

from PIL import Image


def test_inspect_framed_protocol(tmp_path: Path):
    image = tmp_path / "sample.png"
    Image.new("RGB", (80, 40), "white").save(image)
    request = json.dumps({"id": "one", "version": 1, "op": "inspect", "path": str(image)}).encode()
    proc = subprocess.Popen([sys.executable, str(Path(__file__).with_name("worker.py"))], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    stdout, _ = proc.communicate(struct.pack(">I", len(request)) + request, timeout=10)
    size = struct.unpack(">I", stdout[:4])[0]
    response = json.loads(stdout[4:4 + size])
    assert response["ok"] is True
    assert response["result"]["pageCount"] == 1
