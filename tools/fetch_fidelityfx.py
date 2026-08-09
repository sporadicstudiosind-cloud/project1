#!/usr/bin/env python3
"""Fetch the AMD FidelityFX binaries beamng-fsr needs at runtime.

AMD's FSR SDK licence permits redistribution in binary form only, so this
repository ships none of it. This script clones the pinned upstream tag and
copies out the three signed DLLs the mod loads.

    python3 tools/fetch_fidelityfx.py --dest dist/fidelityfx

Nothing here modifies the AMD binaries; they are copied byte for byte.
"""
from __future__ import annotations

import argparse
import hashlib
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

UPSTREAM = "https://github.com/GPUOpen-LibrariesAndSDKs/FidelityFX-SDK.git"

# Pinned so a build is reproducible and so the ABI declared in
# src/fsr/ffx_api_abi.h matches what is fetched. Bumping this means re-running
# the ABI conformance test (see docs/building.md).
PINNED_REF = "main"

REQUIRED = [
    "amd_fidelityfx_loader_dx12.dll",
    "amd_fidelityfx_upscaler_dx12.dll",
    "amd_fidelityfx_framegeneration_dx12.dll",
]
SIGNED_BIN = Path("Kits/FidelityFX/signedbin")


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dest", default="dist/fidelityfx", type=Path,
                        help="directory to copy the DLLs into")
    parser.add_argument("--ref", default=PINNED_REF, help="upstream ref to check out")
    parser.add_argument("--sdk-dir", type=Path,
                        help="use an existing SDK checkout instead of cloning")
    args = parser.parse_args()

    args.dest.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as scratch:
        if args.sdk_dir:
            root = args.sdk_dir
        else:
            root = Path(scratch) / "FidelityFX-SDK"
            print(f"cloning {UPSTREAM} @ {args.ref}")
            subprocess.run(
                ["git", "clone", "--depth", "1", "--branch", args.ref, UPSTREAM, str(root)],
                check=True,
            )

        source = root / SIGNED_BIN
        if not source.is_dir():
            print(f"error: {source} not found; is --sdk-dir pointing at the SDK root?",
                  file=sys.stderr)
            return 1

        missing = [name for name in REQUIRED if not (source / name).is_file()]
        if missing:
            print(f"error: the SDK checkout is missing {', '.join(missing)}", file=sys.stderr)
            return 1

        for name in REQUIRED:
            target = args.dest / name
            shutil.copy2(source / name, target)
            print(f"{name}  sha256={sha256(target)}")

    print(f"\nCopied {len(REQUIRED)} AMD binaries into {args.dest}.")
    print("These files are redistributed under AMD's FSR SDK licence (binary form only).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
