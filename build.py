#!/usr/bin/env python3
"""Build context-compressor .toolpkg (ZIP with manifest.json at archive root)."""
import os
import sys
import zipfile

ROOT = os.path.dirname(os.path.abspath(__file__))
DIST = os.path.join(ROOT, "dist")
VERSION = "0.2.7"
ARTIFACT = os.path.join(DIST, "context-compressor-v%s.toolpkg" % VERSION)

# manifest.json 在根目录，路径与 zip 内一致
FILES = [
    "manifest.json",
    "main.js",
    "packages/context_compressor.js",
    "shared/state.js",
    "shared/guide.js",
    "shared/retrieval.js",
    "resources/logo.svg",
    "README.md",
]


def main():
    missing = [f for f in FILES if not os.path.isfile(os.path.join(ROOT, f))]
    if missing:
        print("missing files: %s" % ", ".join(missing), file=sys.stderr)
        return 1
    os.makedirs(DIST, exist_ok=True)
    tmp = ARTIFACT + ".tmp"
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as zf:
        for rel in FILES:
            zf.write(os.path.join(ROOT, rel), arcname=rel)
    os.replace(tmp, ARTIFACT)
    print("built %s (%d bytes)" % (ARTIFACT, os.path.getsize(ARTIFACT)))
    with zipfile.ZipFile(ARTIFACT) as zf:
        for info in zf.infolist():
            print("  %-34s %6d" % (info.filename, info.file_size))
    return 0


if __name__ == "__main__":
    sys.exit(main())
