#!/usr/bin/env python3
"""Package the BeamNG-side mod into an installable zip.

    python3 tools/package_mod.py --out dist/beamng-fsr.zip

BeamNG loads a mod from a zip whose internal layout mirrors the game's own
folder structure, which is exactly what mod/ contains.
"""
from __future__ import annotations

import argparse
import zipfile
from pathlib import Path

MOD_ROOT = Path(__file__).resolve().parent.parent / "mod"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", default="dist/beamng-fsr.zip", type=Path)
    args = parser.parse_args()
    args.out.parent.mkdir(parents=True, exist_ok=True)

    files = sorted(p for p in MOD_ROOT.rglob("*") if p.is_file())
    if not files:
        print(f"error: no files under {MOD_ROOT}")
        return 1

    with zipfile.ZipFile(args.out, "w", zipfile.ZIP_DEFLATED) as archive:
        for path in files:
            archive.write(path, path.relative_to(MOD_ROOT).as_posix())
    print(f"wrote {args.out} ({len(files)} files, {args.out.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
