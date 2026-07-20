#!/usr/bin/env python3
"""Generate the file:// compatible JavaScript seed from canonical JSON."""

from __future__ import annotations

import argparse
import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SEED_PATH = ROOT / "data" / "seed.json"
OUTPUT_PATH = ROOT / "js" / "initial-data.js"


def render() -> str:
    seed = json.loads(SEED_PATH.read_text(encoding="utf-8"))
    payload = json.dumps(seed, ensure_ascii=False, indent=2)
    return (
        "// Generated from data/seed.json by tools/generate-initial-data.py.\n"
        "// Do not edit this derived file by hand.\n"
        "(function (app) {\n"
        "  'use strict';\n\n"
        "  app.initialData = "
        + payload
        + ";\n}(window.CourseScheduler));\n"
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    expected = render()
    if args.check:
        actual = OUTPUT_PATH.read_text(encoding="utf-8")
        if actual != expected:
            print("js/initial-data.js is not generated from data/seed.json")
            return 1
        print("initial-data.js matches canonical seed")
        return 0
    OUTPUT_PATH.write_text(expected, encoding="utf-8")
    print(f"generated {OUTPUT_PATH}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
