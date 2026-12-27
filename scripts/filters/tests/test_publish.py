import json
import os
from pathlib import Path
import subprocess

import pytest

from scripts.filters.generate import generate_one

ROOT = Path(__file__).parents[1]


def test_custom_base_is_preserved(tmp_path: Path):
    cube, item = generate_one(
        ROOT / "tests/fixtures/sample.yaml", tmp_path, "https://cdn.example.org/looks/"
    )
    assert item["cubeUrl"] == f"https://cdn.example.org/looks/cube/{cube.name}"


@pytest.mark.parametrize(
    "origin, allowed",
    [
        ("http://127.0.0.1:8000", False),
        ("https://filters.openreel.video", False),
        ("https://cdn.example.org", True),
    ],
)
def test_checks_the_manifest_before_uploading(tmp_path: Path, origin: str, allowed: bool):
    (tmp_path / "cube").mkdir()
    (tmp_path / "cube/demo.cube").write_text("test")
    manifest = {"filters": [{"cubeUrl": f"{origin}/cube/demo.cube"}]}
    (tmp_path / "manifest.json").write_text(json.dumps(manifest))
    stub = tmp_path / "wrangler"
    stub.write_text('#!/bin/sh\necho "$*" >> "$OUT_DIR/calls"\n')
    stub.chmod(0o700)
    result = subprocess.run(
        ["bash", str(ROOT / "deploy.sh")],
        env={**os.environ, "PATH": f"{tmp_path}:{os.environ['PATH']}", "OUT_DIR": str(tmp_path)},
        capture_output=True,
        text=True,
    )
    calls = tmp_path / "calls"
    if allowed:
        assert result.returncode == 0, result.stderr
        assert len(calls.read_text().splitlines()) == 2
        assert "openreel.video" not in result.stdout
    else:
        assert result.returncode != 0
        assert "--base-url" in result.stderr
        assert not calls.exists()
