"""HTTP API helpers shared by the local service handler."""

from __future__ import annotations

import json
from http import HTTPStatus
from urllib.parse import urlsplit


WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}


def trusted_write_origin(origin: str | None, host_header: str) -> bool:
    if not origin:
        return True
    if origin == "null":
        return False
    try:
        parsed = urlsplit(origin)
        host = urlsplit("//" + host_header)
        origin_hostname = parsed.hostname
        host_hostname = host.hostname
        origin_port = parsed.port or (443 if parsed.scheme == "https" else 80)
        host_port = host.port or 80
    except ValueError:
        return False
    if parsed.scheme != "http" or origin_hostname not in LOCAL_HOSTS:
        return False
    if host_hostname not in LOCAL_HOSTS or origin_hostname != host_hostname:
        return False
    return origin_port == host_port


def write_json(handler, payload: dict, status: HTTPStatus = HTTPStatus.OK) -> None:
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("X-Content-Type-Options", "nosniff")
    handler.end_headers()
    handler.wfile.write(body)


def write_binary(
    handler,
    body: bytes,
    *,
    content_type: str,
    filename: str | None = None,
    status: HTTPStatus = HTTPStatus.OK,
) -> None:
    handler.send_response(status)
    handler.send_header("Content-Type", content_type)
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("X-Content-Type-Options", "nosniff")
    if filename:
        handler.send_header("Content-Disposition", f'attachment; filename="{filename}"')
    handler.end_headers()
    handler.wfile.write(body)


def write_error(
    handler,
    status: HTTPStatus,
    error_code: str,
    message: str,
    **details,
) -> None:
    write_json(
        handler,
        {
            "ok": False,
            "error_code": error_code,
            "message": message,
            **details,
        },
        status,
    )
