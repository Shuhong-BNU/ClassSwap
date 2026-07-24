"""Central release metadata shared by runtime APIs and delivery builds."""

from __future__ import annotations

import json
import re
from datetime import date
from pathlib import Path
from typing import Any


PROJECT_ROOT = Path(__file__).resolve().parents[1]
RELEASE_PATH = Path("data/release.json")
REQUIRED_EDITIONS = frozenset({"full", "lite", "public-demo", "manual-test"})
_VERSION_PATTERN = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$")


class ReleaseMetadataError(ValueError):
    """Raised when the single release metadata source is invalid."""


def load_release_catalog(root: Path = PROJECT_ROOT) -> dict[str, Any]:
    path = Path(root).resolve() / RELEASE_PATH
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ReleaseMetadataError("统一版本信息文件无法读取。") from error
    if not isinstance(payload, dict):
        raise ReleaseMetadataError("统一版本信息必须是 JSON 对象。")
    version = payload.get("core_version")
    release_date = payload.get("release_date")
    build_id = payload.get("build_id")
    if not isinstance(version, str) or not _VERSION_PATTERN.fullmatch(version):
        raise ReleaseMetadataError("core_version 格式无效。")
    try:
        date.fromisoformat(release_date)
    except (TypeError, ValueError) as error:
        raise ReleaseMetadataError("release_date 格式无效。") from error
    if not isinstance(build_id, str) or not build_id.strip():
        raise ReleaseMetadataError("build_id 不能为空。")
    commit = payload.get("git_commit")
    if commit is not None and (not isinstance(commit, str) or not commit.strip()):
        raise ReleaseMetadataError("git_commit 必须为非空字符串或 null。")
    editions = payload.get("editions")
    if not isinstance(editions, dict) or not REQUIRED_EDITIONS.issubset(editions):
        raise ReleaseMetadataError("统一版本信息缺少运行 edition。")
    for key in REQUIRED_EDITIONS:
        descriptor = editions[key]
        if not isinstance(descriptor, dict) or any(
            not isinstance(descriptor.get(field), str) or not descriptor[field].strip()
            for field in ("product_name", "label")
        ):
            raise ReleaseMetadataError(f"{key} edition 信息无效。")
    return payload


def resolve_release_metadata(
    edition: str, root: Path = PROJECT_ROOT
) -> dict[str, str]:
    catalog = load_release_catalog(root)
    try:
        descriptor = catalog["editions"][edition]
    except KeyError as error:
        raise ReleaseMetadataError("未知运行 edition：" + edition) from error
    result = {
        "product_name": descriptor["product_name"],
        "version": catalog["core_version"],
        "edition": edition,
        "edition_label": descriptor["label"],
        "release_date": catalog["release_date"],
        "build_id": catalog["build_id"],
    }
    if catalog.get("git_commit"):
        result["git_commit"] = catalog["git_commit"]
    return result


CORE_VERSION = load_release_catalog()["core_version"]
