"""
Smart TV Dashboard (Windows 10) — Local Backend Bridge
Ringan, zero-compile, tanpa build step:
- Menyajikan antarmuka Dashboard dari folder dashboard/
- Membaca config/apps.json dan config/channels.m3u (atau channels.json) secara dinamis
- Meluncurkan Microsoft Edge App Mode (--app=<URL> --start-fullscreen) untuk DRM native
- Menyediakan CORS bypass proxy untuk playlist .m3u/.m3u8 dan segmen HLS
"""

from __future__ import annotations

import io
import json
import logging
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import webbrowser
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote, urljoin, urlparse

import requests
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field


def get_base_dir() -> Path:
    """Use directory beside SmartTV.exe when bundled with PyInstaller so config/ & dashboard/ stay editable."""
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent


def get_bundle_dir() -> Path | None:
    meipass = getattr(sys, "_MEIPASS", None)
    return Path(meipass) if meipass else None


def resolve_dir(name: str) -> Path:
    """Prefer external folder beside SmartTV.exe (zero-compile), fall back to embedded bundle if missing."""
    external = BASE_DIR / name
    if external.is_dir():
        return external
    bundle = get_bundle_dir()
    if bundle and (bundle / name).is_dir():
        return bundle / name
    return external


BASE_DIR = get_base_dir()
CONFIG_DIR = resolve_dir("config")
DASHBOARD_DIR = resolve_dir("dashboard")
APPS_CONFIG_PATH = CONFIG_DIR / "apps.json"
CHANNELS_M3U_PATH = CONFIG_DIR / "channels.m3u"
CHANNELS_JSON_PATH = CONFIG_DIR / "channels.json"
EPG_XML_PATH = CONFIG_DIR / "epg.xml"
_UVICORN_SERVER: Any = None
_EPG_CACHE: dict[str, Any] = {}
_EPG_CACHE_TTL_SEC = 900  # 15 minutes

DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"
)

EXTINF_ATTR_RE = re.compile(r'([a-zA-Z0-9_-]+)="([^"]*)"')
HLS_URI_ATTR_RE = re.compile(r'URI="([^"]+)"')

app = FastAPI(
    title="Smart TV Dashboard Local Bridge",
    version="1.0.0",
    description="Local FastAPI bridge for Smart TV Dashboard on Windows 10",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


class AppCreatePayload(BaseModel):
    id: str | None = Field(default=None, max_length=64)
    name: str = Field(..., min_length=1, max_length=80)
    subtitle: str = Field(default="Streaming via Edge App Mode", max_length=140)
    url: str = Field(..., min_length=8, max_length=1000)
    icon: str = Field(default="web", max_length=100)
    accent: str = Field(default="#2563eb", max_length=24)
    badge: str = Field(default="App Mode", max_length=32)


class LaunchWindowContext(BaseModel):
    x: int | None = None
    y: int | None = None
    width: int | None = None
    height: int | None = None
    fullscreen: bool = False


class LaunchUrlPayload(BaseModel):
    url: str = Field(..., min_length=8, max_length=1000)
    name: str = Field(default="Web Resmi", max_length=100)
    x: int | None = None
    y: int | None = None
    width: int | None = None
    height: int | None = None
    fullscreen: bool = False


def _no_cache_headers() -> dict[str, str]:
    return {
        "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
        "Pragma": "no-cache",
        "Expires": "0",
    }


def _slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", value.lower().strip()).strip("-")
    return slug or "custom-app"


def _validate_http_url(url: str) -> str:
    cleaned = url.strip()
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise HTTPException(
            status_code=400,
            detail="URL harus diawali http:// atau https:// dan memiliki host yang valid.",
        )
    return cleaned


def load_apps_config() -> dict[str, Any]:
    """Read config/apps.json fresh from disk on every request (zero-compile)."""
    default_config: dict[str, Any] = {
        "settings": {
            "title": "Smart TV",
            "subtitle": "Windows 10 Entertainment Hub",
            "edge_path": "",
            "edge_args": ["--start-fullscreen"],
        },
        "apps": [],
    }
    if not APPS_CONFIG_PATH.exists():
        return default_config

    try:
        raw = json.loads(APPS_CONFIG_PATH.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError) as exc:
        raise HTTPException(
            status_code=500,
            detail=f"Gagal membaca config/apps.json: {exc}",
        ) from exc

    if isinstance(raw, list):
        return {"settings": default_config["settings"], "apps": raw}

    settings = {**default_config["settings"], **raw.get("settings", {})}
    apps = raw.get("apps", [])
    return {"settings": settings, "apps": apps}


def save_apps_config(config: dict[str, Any]) -> None:
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    APPS_CONFIG_PATH.write_text(
        json.dumps(config, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )


def find_edge_executable(custom_path: str = "") -> str | None:
    """Locate Microsoft Edge executable on Windows 10 (or override path)."""
    candidates: list[str] = []

    env_override = os.environ.get("EDGE_PATH", "").strip()
    if env_override:
        candidates.append(env_override)
    if custom_path and custom_path.strip():
        candidates.append(custom_path.strip())

    for cmd in ("msedge.exe", "msedge", "microsoft-edge", "microsoft-edge-stable"):
        resolved = shutil.which(cmd)
        if resolved:
            candidates.append(resolved)

    if platform.system() == "Windows":
        local_app_data = os.environ.get("LOCALAPPDATA", "")
        program_files_x86 = os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")
        program_files = os.environ.get("PROGRAMFILES", r"C:\Program Files")
        candidates.extend(
            [
                os.path.join(program_files_x86, "Microsoft", "Edge", "Application", "msedge.exe"),
                os.path.join(program_files, "Microsoft", "Edge", "Application", "msedge.exe"),
            ]
        )
        if local_app_data:
            candidates.append(
                os.path.join(local_app_data, "Microsoft", "Edge", "Application", "msedge.exe")
            )

    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return candidate
    return None


def parse_m3u(content: str) -> list[dict[str, Any]]:
    """Parse standard #EXTM3U playlist into structured channel list."""
    channels: list[dict[str, Any]] = []
    current_meta: dict[str, Any] | None = None
    vlc_opts: dict[str, str] = {}

    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#EXTM3U"):
            continue

        if line.startswith("#EXTINF"):
            attrs = dict(EXTINF_ATTR_RE.findall(line))
            comma_idx = line.rfind(",")
            display_name = line[comma_idx + 1 :].strip() if comma_idx != -1 else ""
            if not display_name:
                display_name = attrs.get("tvg-name") or attrs.get("tvg-id") or "Channel"

            current_meta = {
                "id": attrs.get("tvg-id") or "",
                "name": display_name,
                "logo": attrs.get("tvg-logo") or "",
                "group": attrs.get("group-title") or "Umum",
            }
            vlc_opts = {}
            continue

        if line.startswith("#EXTVLCOPT:"):
            opt = line[len("#EXTVLCOPT:") :].strip()
            if "=" in opt:
                key, val = opt.split("=", 1)
                vlc_opts[key.strip().lower()] = val.strip()
            continue

        if line.startswith("#"):
            continue

        # Stream URL line
        stream_url = line
        idx = len(channels) + 1
        meta = current_meta or {
            "id": f"ch-{idx}",
            "name": f"Channel {idx}",
            "logo": "",
            "group": "Umum",
        }
        channel_id = meta["id"] or f"{_slugify(meta['name'])}-{idx}"
        entry: dict[str, Any] = {
            "id": channel_id,
            "number": idx,
            "name": meta["name"],
            "logo": meta["logo"],
            "group": meta["group"],
            "url": stream_url,
        }
        if vlc_opts:
            entry["options"] = vlc_opts
        channels.append(entry)
        current_meta = None
        vlc_opts = {}

    return channels


def load_local_channels() -> tuple[list[dict[str, Any]], list[str]]:
    """Load channels from config/channels.m3u and/or config/channels.json dynamically."""
    channels: list[dict[str, Any]] = []
    sources: list[str] = []

    if CHANNELS_M3U_PATH.exists():
        m3u_text = CHANNELS_M3U_PATH.read_text(encoding="utf-8", errors="replace")
        channels.extend(parse_m3u(m3u_text))
        sources.append("config/channels.m3u")

    if CHANNELS_JSON_PATH.exists():
        try:
            raw_json = json.loads(CHANNELS_JSON_PATH.read_text(encoding="utf-8"))
            items = raw_json if isinstance(raw_json, list) else raw_json.get("channels", [])
            for item in items:
                if not isinstance(item, dict) or not item.get("url"):
                    continue
                idx = len(channels) + 1
                name = str(item.get("name") or f"Channel {idx}")
                channels.append(
                    {
                        "id": str(item.get("id") or f"{_slugify(name)}-{idx}"),
                        "number": idx,
                        "name": name,
                        "logo": str(item.get("logo") or ""),
                        "group": str(item.get("group") or item.get("category") or "Umum"),
                        "url": str(item["url"]).strip(),
                    }
                )
            sources.append("config/channels.json")
        except (json.JSONDecodeError, OSError) as exc:
            raise HTTPException(
                status_code=500,
                detail=f"Gagal membaca config/channels.json: {exc}",
            ) from exc

    # Re-index sequentially
    for i, ch in enumerate(channels, start=1):
        ch["number"] = i

    return channels, sources


def _build_proxy_path(target_url: str, referer: str | None = None, ua: str | None = None) -> str:
    path = f"/api/proxy?url={quote(target_url, safe='')}"
    if referer:
        path += f"&referer={quote(referer, safe='')}"
    if ua:
        path += f"&ua={quote(ua, safe='')}"
    return path


def _rewrite_hls_playlist(
    text: str,
    base_url: str,
    referer: str | None = None,
    ua: str | None = None,
) -> str:
    """Rewrite relative and absolute URLs inside an .m3u8 manifest to pass through /api/proxy."""
    rewritten_lines: list[str] = []
    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if not stripped:
            rewritten_lines.append(raw_line)
            continue

        if stripped.startswith("#"):
            # Rewrite URI="..." inside tags such as #EXT-X-KEY or #EXT-X-MAP or #EXT-X-MEDIA
            if 'URI="' in raw_line:
                def _replace_uri(match: re.Match[str]) -> str:
                    target = urljoin(base_url, match.group(1))
                    return f'URI="{_build_proxy_path(target, referer, ua)}"'

                rewritten_lines.append(HLS_URI_ATTR_RE.sub(_replace_uri, raw_line))
            else:
                rewritten_lines.append(raw_line)
            continue

        absolute_url = urljoin(base_url, stripped)
        rewritten_lines.append(_build_proxy_path(absolute_url, referer, ua))

    return "\n".join(rewritten_lines) + "\n"


@app.get("/api/health")
def health_check() -> JSONResponse:
    config = load_apps_config()
    edge_path = find_edge_executable(config["settings"].get("edge_path", ""))
    return JSONResponse(
        {
            "status": "ok",
            "service": "smart-tv-dashboard",
            "platform": platform.system(),
            "edge_found": bool(edge_path),
            "edge_path": edge_path,
        },
        headers=_no_cache_headers(),
    )


@app.get("/api/apps")
def get_apps() -> JSONResponse:
    config = load_apps_config()
    enabled_apps = [item for item in config["apps"] if item.get("enabled", True)]
    return JSONResponse(
        {
            "settings": config["settings"],
            "apps": enabled_apps,
            "total": len(enabled_apps),
        },
        headers=_no_cache_headers(),
    )


@app.post("/api/apps")
def create_app_shortcut(payload: AppCreatePayload) -> JSONResponse:
    url = _validate_http_url(payload.url)
    config = load_apps_config()
    existing_ids = {str(item.get("id", "")).lower() for item in config["apps"]}

    base_id = _slugify(payload.id or payload.name)
    app_id = base_id
    suffix = 2
    while app_id in existing_ids:
        app_id = f"{base_id}-{suffix}"
        suffix += 1

    new_app = {
        "id": app_id,
        "name": payload.name.strip(),
        "subtitle": payload.subtitle.strip() or "Streaming via Edge App Mode",
        "type": "edge_app",
        "url": url,
        "icon": payload.icon.strip() or "web",
        "accent": payload.accent.strip() or "#2563eb",
        "badge": payload.badge.strip() or "App Mode",
        "enabled": True,
        "custom": True,
    }
    config["apps"].append(new_app)
    save_apps_config(config)

    return JSONResponse(
        {"status": "created", "app": new_app},
        status_code=201,
        headers=_no_cache_headers(),
    )


@app.delete("/api/apps/{app_id}")
def delete_app_shortcut(app_id: str) -> JSONResponse:
    if app_id == "live-tv":
        raise HTTPException(
            status_code=400,
            detail="Kartu Live TV Lokal bawaan tidak dapat dihapus dari UI.",
        )

    config = load_apps_config()
    original_len = len(config["apps"])
    config["apps"] = [item for item in config["apps"] if item.get("id") != app_id]

    if len(config["apps"]) == original_len:
        raise HTTPException(status_code=404, detail=f"Aplikasi '{app_id}' tidak ditemukan.")

    save_apps_config(config)
    return JSONResponse(
        {"status": "deleted", "id": app_id},
        headers=_no_cache_headers(),
    )


def _build_edge_app_cmd(
    edge_path: str,
    url: str,
    global_args: list[Any],
    extra_args: list[Any] | None = None,
    monitor: LaunchWindowContext | None = None,
) -> list[str]:
    """Build Edge App Mode command pinned to the same monitor/bounds as the Dashboard window."""
    cmd = [edge_path, "--new-window", f"--app={url}"]

    # Share the dedicated Smart TV Edge profile on Windows so background desktop Edge
    # (Startup Boost) cannot hijack the window back to Monitor 1.
    if platform.system() == "Windows":
        profile_flag = f"--user-data-dir={_get_dashboard_edge_profile_dir()}"
        cmd.append(profile_flag)

    if monitor and monitor.x is not None and monitor.y is not None:
        cmd.append(f"--window-position={int(monitor.x)},{int(monitor.y)}")
    if monitor and monitor.width and monitor.height:
        cmd.append(f"--window-size={max(320, int(monitor.width))},{max(240, int(monitor.height))}")

    has_fullscreen_flag = False
    for flag in [*global_args, *(extra_args or [])]:
        flag_str = str(flag).strip()
        if not flag_str:
            continue
        if flag_str == "--start-fullscreen":
            has_fullscreen_flag = True
        if flag_str not in cmd:
            cmd.append(flag_str)

    if monitor and monitor.fullscreen and not has_fullscreen_flag:
        cmd = [arg for arg in cmd if arg != "--start-maximized"]
        cmd.append("--start-fullscreen")

    return cmd


def _spawn_edge_app_window(
    edge_path: str,
    url: str,
    global_args: list[Any],
    extra_args: list[Any] | None = None,
    monitor: LaunchWindowContext | None = None,
) -> list[str]:
    cmd = _build_edge_app_cmd(edge_path, url, global_args, extra_args, monitor)
    popen_kwargs: dict[str, Any] = {
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "stdin": subprocess.DEVNULL,
        "close_fds": True,
    }
    if platform.system() == "Windows":
        popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    else:
        popen_kwargs["start_new_session"] = True

    subprocess.Popen(cmd, **popen_kwargs)
    return cmd


@app.post("/launch/{app_id}")
def launch_app(app_id: str, monitor: LaunchWindowContext | None = None) -> JSONResponse:
    """Launch a configured streaming app via Microsoft Edge App Mode on the same monitor."""
    config = load_apps_config()
    target = next((item for item in config["apps"] if item.get("id") == app_id), None)

    if not target:
        raise HTTPException(
            status_code=404,
            detail=f"Aplikasi '{app_id}' tidak ditemukan di config/apps.json.",
        )

    if target.get("type") == "iptv":
        return JSONResponse(
            {
                "status": "internal",
                "message": "Live TV Lokal dibuka langsung di dalam Dashboard.",
                "app": target,
            }
        )

    url = _validate_http_url(str(target.get("url", "")))
    edge_path = find_edge_executable(config["settings"].get("edge_path", ""))

    if not edge_path:
        raise HTTPException(
            status_code=503,
            detail=(
                "Microsoft Edge (msedge.exe) tidak ditemukan di sistem ini. "
                "Pastikan berjalan di Windows 10 dengan Microsoft Edge terpasang, "
                "atau atur 'edge_path' di config/apps.json."
            ),
        )

    global_args = config["settings"].get("edge_args", ["--start-maximized"])
    if not isinstance(global_args, list):
        global_args = ["--start-maximized"]

    app_extra_args = target.get("extra_args", [])
    if not isinstance(app_extra_args, list):
        app_extra_args = []

    try:
        _spawn_edge_app_window(edge_path, url, global_args, app_extra_args, monitor)
    except OSError as exc:
        raise HTTPException(
            status_code=500,
            detail=f"Gagal menjalankan Microsoft Edge: {exc}",
        ) from exc

    return JSONResponse(
        {
            "status": "launched",
            "app_id": app_id,
            "name": target.get("name", app_id),
            "url": url,
            "hint": "Tekan Alt + F4 untuk menutup jendela dan kembali ke Dashboard.",
        },
        headers=_no_cache_headers(),
    )


def extract_epg_url_from_m3u(content: str) -> str:
    """Extract url-tvg or x-tvg-url attribute from #EXTM3U header if present."""
    for raw_line in content.splitlines()[:10]:
        line = raw_line.strip()
        if line.startswith("#EXTM3U"):
            attrs = dict(EXTINF_ATTR_RE.findall(line))
            epg = (attrs.get("url-tvg") or attrs.get("x-tvg-url") or "").strip()
            if epg:
                first_url = epg.split(",")[0].strip()
                if first_url.startswith(("http://", "https://")):
                    return first_url
            break
    return ""


def _parse_xmltv_datetime(raw: str) -> datetime | None:
    """Parse XMLTV timestamp like '20261228133000 +0700' into aware UTC datetime."""
    cleaned = (raw or "").strip()
    if len(cleaned) < 12:
        return None
    ts_part = cleaned[:14]
    if len(ts_part) == 12:
        ts_part += "00"
    try:
        dt = datetime.strptime(ts_part, "%Y%m%d%H%M%S")
    except ValueError:
        return None

    offset_part = cleaned[14:].strip()
    if len(offset_part) >= 5 and offset_part[0] in ("+", "-"):
        sign = 1 if offset_part[0] == "+" else -1
        try:
            hours = int(offset_part[1:3])
            minutes = int(offset_part[3:5])
            tz = timezone(timedelta(minutes=sign * (hours * 60 + minutes)))
            return dt.replace(tzinfo=tz).astimezone(timezone.utc)
        except ValueError:
            pass
    return dt.replace(tzinfo=timezone.utc)


def _normalize_epg_key(channel_id: str) -> str:
    return channel_id.strip().lower()


def _parse_xmltv_now_next(raw_bytes: bytes) -> dict[str, dict[str, Any]]:
    """Stream-parse XMLTV bytes to extract current and next programme per channel with minimal RAM."""
    now = datetime.now(timezone.utc)
    window_start = now - timedelta(hours=1)
    window_end = now + timedelta(hours=6)

    current_map: dict[str, dict[str, Any]] = {}
    upcoming_map: dict[str, tuple[datetime, dict[str, Any]]] = {}

    try:
        context = ET.iterparse(io.BytesIO(raw_bytes), events=("end",))
        for _event, elem in context:
            if elem.tag != "programme":
                continue

            ch_raw = (elem.attrib.get("channel") or "").strip()
            start_dt = _parse_xmltv_datetime(elem.attrib.get("start", ""))
            stop_dt = _parse_xmltv_datetime(elem.attrib.get("stop", ""))

            if ch_raw and start_dt and stop_dt and stop_dt >= window_start and start_dt <= window_end:
                title_el = elem.find("title")
                desc_el = elem.find("desc")
                title = (title_el.text or "").strip() if title_el is not None else ""
                desc = (desc_el.text or "").strip() if desc_el is not None else ""

                if title:
                    key = _normalize_epg_key(ch_raw)
                    base_key = key.split("@", 1)[0]
                    info = {
                        "title": title,
                        "desc": desc[:220],
                        "start": start_dt.isoformat(),
                        "stop": stop_dt.isoformat(),
                    }
                    if start_dt <= now < stop_dt:
                        current_map[key] = info
                        if base_key != key and base_key not in current_map:
                            current_map[base_key] = info
                    elif start_dt > now:
                        for k in (key, base_key):
                            prev = upcoming_map.get(k)
                            if prev is None or start_dt < prev[0]:
                                upcoming_map[k] = (start_dt, info)

            elem.clear()
    except ET.ParseError as exc:
        raise HTTPException(
            status_code=422,
            detail=f"Format XMLTV EPG tidak valid: {exc}",
        ) from exc

    merged: dict[str, dict[str, Any]] = {}
    all_keys = set(current_map.keys()) | set(upcoming_map.keys())
    for k in all_keys:
        cur = current_map.get(k)
        nxt = upcoming_map.get(k)
        entry: dict[str, Any] = {}
        if cur:
            entry.update(cur)
        if nxt:
            entry["next_title"] = nxt[1]["title"]
            entry["next_start"] = nxt[1]["start"]
        if entry:
            merged[k] = entry

    return merged


_REMOTE_M3U_CACHE: dict[str, Any] = {}
_REMOTE_M3U_CACHE_TTL_SEC = 300  # 5 minutes


def _fetch_remote_m3u(remote_url: str, force_refresh: bool = False) -> tuple[list[dict[str, Any]], str]:
    now_ts = time.time()
    cached = _REMOTE_M3U_CACHE.get(remote_url)
    if cached and not force_refresh and (now_ts - cached["ts"]) < _REMOTE_M3U_CACHE_TTL_SEC:
        return cached["channels"], cached["epg_url"]

    try:
        resp = requests.get(
            remote_url,
            headers={"User-Agent": DEFAULT_USER_AGENT},
            timeout=20,
        )
        resp.raise_for_status()
    except requests.RequestException as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Gagal mengambil playlist remote: {exc}",
        ) from exc

    channels = parse_m3u(resp.text)
    epg_url = extract_epg_url_from_m3u(resp.text)
    _REMOTE_M3U_CACHE[remote_url] = {
        "ts": now_ts,
        "channels": channels,
        "epg_url": epg_url,
    }
    return channels, epg_url


def _merge_channels(
    base_channels: list[dict[str, Any]],
    extra_channels: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Combine local curated channels with remote HLS channels, deduplicating by URL and skipping DASH .mpd."""
    merged: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    used_ids: set[str] = set()

    for ch in base_channels:
        norm_url = str(ch.get("url") or "").strip().lower()
        if not norm_url or norm_url in seen_urls:
            continue
        seen_urls.add(norm_url)
        entry = dict(ch)
        cid = str(entry.get("id") or f"ch-{len(merged) + 1}")
        used_ids.add(cid.lower())
        merged.append(entry)

    for ch in extra_channels:
        raw_url = str(ch.get("url") or "").strip()
        norm_url = raw_url.lower()
        if not norm_url or norm_url in seen_urls:
            continue
        # Skip DASH manifests which hls.js cannot play natively
        if ".mpd" in urlparse(norm_url).path:
            continue
        seen_urls.add(norm_url)

        entry = dict(ch)
        idx = len(merged) + 1
        cid = str(entry.get("id") or f"ext-{idx}")
        if cid.lower() in used_ids:
            cid = f"{cid}-ext-{idx}"
        entry["id"] = cid
        used_ids.add(cid.lower())
        merged.append(entry)

    for i, ch in enumerate(merged, start=1):
        ch["number"] = i

    return merged


@app.get("/api/channels")
def get_channels(
    url: str | None = Query(
        default=None,
        description="Opsional: URL playlist .m3u eksternal untuk dibaca melalui backend (bebas CORS)",
    ),
    combine: bool = Query(
        default=False,
        description="Jika true dan url diisi, gabungkan playlist lokal dengan playlist eksternal",
    ),
    refresh: bool = Query(
        default=False,
        description="Paksa muat ulang cache playlist eksternal",
    ),
) -> JSONResponse:
    epg_url = ""
    if url:
        remote_url = _validate_http_url(url)
        remote_channels, remote_epg_url = _fetch_remote_m3u(remote_url, force_refresh=refresh)

        if combine:
            local_channels, local_sources = load_local_channels()
            channels = _merge_channels(local_channels, remote_channels)
            sources = [*local_sources, remote_url]
            epg_url = remote_epg_url
            if not epg_url and CHANNELS_M3U_PATH.exists():
                m3u_head = CHANNELS_M3U_PATH.read_text(encoding="utf-8", errors="replace")[:2048]
                epg_url = extract_epg_url_from_m3u(m3u_head)
        else:
            channels = _merge_channels([], remote_channels)
            epg_url = remote_epg_url
            sources = [remote_url]
    else:
        channels, sources = load_local_channels()
        if CHANNELS_M3U_PATH.exists():
            m3u_head = CHANNELS_M3U_PATH.read_text(encoding="utf-8", errors="replace")[:2048]
            epg_url = extract_epg_url_from_m3u(m3u_head)

    groups: list[str] = []
    seen: set[str] = set()
    for ch in channels:
        grp = ch.get("group") or "Umum"
        if grp not in seen:
            seen.add(grp)
            groups.append(grp)

    return JSONResponse(
        {
            "channels": channels,
            "groups": groups,
            "count": len(channels),
            "sources": sources,
            "epg_url": epg_url,
            "combined": bool(url and combine),
            "local_epg_available": EPG_XML_PATH.is_file(),
        },
        headers=_no_cache_headers(),
    )


@app.get("/api/epg")
def get_epg(
    url: str | None = Query(
        default=None,
        description="Opsional: URL file EPG XMLTV eksternal (epg.xml)",
    ),
    refresh: bool = Query(default=False, description="Paksa muat ulang cache EPG"),
) -> JSONResponse:
    now_ts = time.time()
    cache_key = ""
    source_label = ""
    raw_bytes: bytes | None = None

    if url and url.strip():
        remote_url = _validate_http_url(url)
        cache_key = f"url:{remote_url}"
        source_label = remote_url
        cached = _EPG_CACHE.get(cache_key)
        if cached and not refresh and (now_ts - cached["ts"]) < _EPG_CACHE_TTL_SEC:
            return JSONResponse(cached["payload"], headers=_no_cache_headers())

        try:
            resp = requests.get(
                remote_url,
                headers={"User-Agent": DEFAULT_USER_AGENT},
                timeout=20,
            )
            resp.raise_for_status()
            raw_bytes = resp.content
        except requests.RequestException as exc:
            raise HTTPException(
                status_code=502,
                detail=f"Gagal mengambil EPG XMLTV: {exc}",
            ) from exc
    elif EPG_XML_PATH.is_file():
        mtime = EPG_XML_PATH.stat().st_mtime
        cache_key = f"file:{EPG_XML_PATH}:{mtime}"
        source_label = "config/epg.xml"
        cached = _EPG_CACHE.get(cache_key)
        if cached and not refresh and (now_ts - cached["ts"]) < _EPG_CACHE_TTL_SEC:
            return JSONResponse(cached["payload"], headers=_no_cache_headers())
        raw_bytes = EPG_XML_PATH.read_bytes()
    else:
        return JSONResponse(
            {
                "available": False,
                "source": "",
                "count": 0,
                "now_playing": {},
            },
            headers=_no_cache_headers(),
        )

    now_playing = _parse_xmltv_now_next(raw_bytes)
    payload = {
        "available": True,
        "source": source_label,
        "count": len(now_playing),
        "fetched_at": datetime.now(timezone.utc).isoformat(),
        "now_playing": now_playing,
    }
    _EPG_CACHE.clear()
    _EPG_CACHE[cache_key] = {"ts": now_ts, "payload": payload}
    return JSONResponse(payload, headers=_no_cache_headers())


@app.post("/launch-url")
def launch_direct_url(payload: LaunchUrlPayload) -> JSONResponse:
    """Launch an official web live player URL directly in Microsoft Edge App Mode on the same monitor."""
    config = load_apps_config()
    url = _validate_http_url(payload.url)
    edge_path = find_edge_executable(config["settings"].get("edge_path", ""))

    if not edge_path:
        raise HTTPException(
            status_code=503,
            detail=(
                "Microsoft Edge (msedge.exe) tidak ditemukan di sistem ini. "
                "Pastikan berjalan di Windows 10 dengan Microsoft Edge terpasang."
            ),
        )

    global_args = config["settings"].get("edge_args", ["--start-maximized"])
    if not isinstance(global_args, list):
        global_args = ["--start-maximized"]

    monitor = LaunchWindowContext(
        x=payload.x,
        y=payload.y,
        width=payload.width,
        height=payload.height,
        fullscreen=payload.fullscreen,
    )

    try:
        _spawn_edge_app_window(edge_path, url, global_args, None, monitor)
    except OSError as exc:
        raise HTTPException(
            status_code=500,
            detail=f"Gagal menjalankan Microsoft Edge: {exc}",
        ) from exc

    return JSONResponse(
        {
            "status": "launched",
            "name": payload.name,
            "url": url,
            "hint": "Tekan Alt + F4 untuk menutup jendela dan kembali ke Dashboard.",
        },
        headers=_no_cache_headers(),
    )


@app.get("/api/proxy")
def proxy_stream(
    url: str = Query(..., description="URL target .m3u8 atau segmen stream untuk bypass CORS"),
    referer: str | None = Query(default=None, description="Opsional: Header Referer dari #EXTVLCOPT"),
    ua: str | None = Query(default=None, description="Opsional: Header User-Agent dari #EXTVLCOPT"),
) -> Response:
    """Lightweight CORS bypass proxy for HLS playlists (.m3u8) and stream segments."""
    target_url = _validate_http_url(url)
    headers = {"User-Agent": (ua or "").strip() or DEFAULT_USER_AGENT}
    if referer and referer.strip():
        clean_ref = _validate_http_url(referer)
        headers["Referer"] = clean_ref
        parsed_ref = urlparse(clean_ref)
        headers["Origin"] = f"{parsed_ref.scheme}://{parsed_ref.netloc}"

    try:
        upstream = requests.get(
            target_url,
            headers=headers,
            timeout=(8, 20),
            stream=True,
            allow_redirects=True,
        )
    except requests.RequestException as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Tidak dapat terhubung ke server stream: {exc}",
        ) from exc

    if upstream.status_code >= 400:
        upstream.close()
        raise HTTPException(
            status_code=upstream.status_code,
            detail=f"Server stream mengembalikan HTTP {upstream.status_code}.",
        )

    content_type = upstream.headers.get("Content-Type", "application/octet-stream")
    final_url = upstream.url or target_url
    lower_ct = content_type.lower()
    lower_path = urlparse(final_url).path.lower()

    is_playlist = (
        lower_path.endswith(".m3u8")
        or lower_path.endswith(".m3u")
        or "mpegurl" in lower_ct
    )

    if is_playlist:
        try:
            playlist_text = upstream.text
        finally:
            upstream.close()
        rewritten = _rewrite_hls_playlist(playlist_text, final_url, referer=referer, ua=ua)
        return Response(
            content=rewritten,
            media_type="application/vnd.apple.mpegurl",
            headers={
                "Access-Control-Allow-Origin": "*",
                **_no_cache_headers(),
            },
        )

    def _stream_chunks():
        try:
            for chunk in upstream.iter_content(chunk_size=65536):
                if chunk:
                    yield chunk
        finally:
            upstream.close()

    return StreamingResponse(
        _stream_chunks(),
        media_type=content_type.split(";")[0].strip() or "application/octet-stream",
        headers={"Access-Control-Allow-Origin": "*"},
    )


@app.post("/api/shutdown")
def shutdown_bridge() -> JSONResponse:
    """Gracefully stop the local Smart TV bridge process (useful when running as SmartTV.exe)."""
    def _stop_later() -> None:
        time.sleep(0.25)
        if _UVICORN_SERVER is not None:
            _UVICORN_SERVER.should_exit = True
        else:
            os._exit(0)

    threading.Thread(target=_stop_later, daemon=True).start()
    return JSONResponse({"status": "shutting_down"}, headers=_no_cache_headers())


@app.get("/favicon.ico")
def serve_favicon() -> Response:
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28">'
        '<rect width="28" height="28" rx="7" fill="#12161f"/>'
        '<rect x="4.5" y="6" width="19" height="13" rx="2.5" fill="none" stroke="#f4f6fa" stroke-width="2"/>'
        '<path d="M10 22h8M14 19v3" stroke="#f4f6fa" stroke-width="2" stroke-linecap="round"/>'
        '<path d="M12 10l5 2.5-5 2.5z" fill="#22c55e"/>'
        "</svg>"
    )
    return Response(content=svg, media_type="image/svg+xml")


@app.get("/")
def serve_dashboard_index() -> FileResponse:
    index_path = DASHBOARD_DIR / "index.html"
    if not index_path.exists():
        raise HTTPException(status_code=404, detail="dashboard/index.html tidak ditemukan.")
    return FileResponse(index_path, headers=_no_cache_headers())


@app.get("/{asset_path:path}")
def serve_dashboard_asset(asset_path: str) -> FileResponse:
    """Serve files from dashboard/ with no-cache headers so edits reflect immediately."""
    safe_root = DASHBOARD_DIR.resolve()
    candidate = (safe_root / asset_path).resolve()

    if safe_root not in candidate.parents and candidate != safe_root:
        raise HTTPException(status_code=403, detail="Akses path tidak diizinkan.")
    if not candidate.is_file():
        raise HTTPException(status_code=404, detail="File tidak ditemukan.")

    return FileResponse(candidate, headers=_no_cache_headers())


def _is_bridge_running(host: str, port: int) -> bool:
    try:
        resp = requests.get(f"http://{host}:{port}/api/health", timeout=0.8)
        if resp.status_code != 200:
            return False
        data = resp.json()
        return data.get("service") == "smart-tv-dashboard"
    except Exception:
        return False


def _is_port_free(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind((host, port))
            return True
        except OSError:
            return False


def _choose_port(host: str, preferred_port: int) -> int:
    if _is_port_free(host, preferred_port):
        return preferred_port
    for candidate in range(preferred_port + 1, preferred_port + 25):
        if _is_port_free(host, candidate):
            return candidate
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((host, 0))
        return int(sock.getsockname()[1])


def _get_dashboard_edge_profile_dir() -> str:
    local_app_data = os.environ.get("LOCALAPPDATA", "").strip()
    if local_app_data:
        profile_dir = Path(local_app_data) / "SmartTVDashboard" / "edge-profile"
    else:
        profile_dir = BASE_DIR / ".edge-profile"
    profile_dir.mkdir(parents=True, exist_ok=True)
    return str(profile_dir)


def open_dashboard_ui(url: str) -> None:
    """Open the Smart TV Dashboard via Madify (if present) or Microsoft Edge App Mode."""
    popen_kwargs: dict[str, Any] = {
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "stdin": subprocess.DEVNULL,
        "close_fds": True,
    }
    if platform.system() == "Windows":
        popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    else:
        popen_kwargs["start_new_session"] = True

    # 1. Check Madify override or local madify.exe
    madify_candidates = [
        os.environ.get("MADIFY_EXE", "").strip(),
        str(BASE_DIR / "madify.exe"),
    ]
    for candidate in madify_candidates:
        if candidate and Path(candidate).is_file():
            subprocess.Popen([candidate, url], **popen_kwargs)
            return

    # 2. Launch Microsoft Edge App Mode with an isolated profile so Startup Boost / existing
    # Edge processes cannot hijack flags or trigger the Windows 10 blank-white fullscreen bug.
    custom_edge = ""
    try:
        custom_edge = load_apps_config().get("settings", {}).get("edge_path", "")
    except Exception:
        pass

    edge_path = find_edge_executable(custom_edge)
    if edge_path:
        cmd = [
            edge_path,
            f"--app={url}",
            "--start-maximized",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-features=msEdgeSidebarV2",
        ]
        if platform.system() == "Windows":
            cmd.append(f"--user-data-dir={_get_dashboard_edge_profile_dir()}")
        subprocess.Popen(cmd, **popen_kwargs)
        return

    # 3. Fallback to default browser
    webbrowser.open(url)


def _open_when_ready(host: str, port: int, ui_url: str) -> None:
    for _ in range(60):
        if _is_bridge_running(host, port):
            open_dashboard_ui(ui_url)
            return
        time.sleep(0.15)
    logging.error("Smart TV server failed to become ready at %s", ui_url)


def _get_webview_storage_dir() -> str:
    local_app_data = os.environ.get("LOCALAPPDATA", "").strip()
    if local_app_data:
        storage_dir = Path(local_app_data) / "SmartTVDashboard" / "webview2-profile"
    else:
        storage_dir = BASE_DIR / ".webview2-profile"
    storage_dir.mkdir(parents=True, exist_ok=True)
    return str(storage_dir)


def _build_home_overlay_js(home_url: str) -> str:
    """Inject a discreet floating Home pill (Alt+H) on external streaming sites inside the single window."""
    safe_home = json.dumps(home_url)
    return f"""
(() => {{
  const HOME_URL = {safe_home};
  if (window.__smartTvHomeBound) return;
  window.__smartTvHomeBound = true;

  const goHome = () => {{
    if (window.pywebview && window.pywebview.api && window.pywebview.api.go_home) {{
      window.pywebview.api.go_home();
    }} else {{
      window.location.href = HOME_URL;
    }}
  }};

  document.addEventListener("keydown", (evt) => {{
    if (evt.altKey && (evt.key === "h" || evt.key === "H" || evt.key === "Home")) {{
      evt.preventDefault();
      goHome();
    }} else if (evt.key === "F11") {{
      evt.preventDefault();
      if (window.pywebview && window.pywebview.api && window.pywebview.api.toggle_fullscreen) {{
        window.pywebview.api.toggle_fullscreen();
      }}
    }}
  }}, true);

  if (window.location.href.startsWith(HOME_URL)) return;
  if (document.getElementById("__smarttv_home_pill")) return;

  const pill = document.createElement("button");
  pill.id = "__smarttv_home_pill";
  pill.type = "button";
  pill.textContent = "⌂ Beranda";
  pill.title = "Kembali ke Smart TV Dashboard (Alt + H)";
  pill.style.cssText = [
    "position:fixed",
    "top:12px",
    "left:12px",
    "z-index:2147483647",
    "display:inline-flex",
    "align-items:center",
    "gap:6px",
    "height:34px",
    "padding:0 14px",
    "border-radius:999px",
    "border:1px solid rgba(255,255,255,0.28)",
    "background:rgba(10,13,20,0.82)",
    "color:#f8fafc",
    "font:600 13px/1 'Segoe UI',system-ui,sans-serif",
    "cursor:pointer",
    "backdrop-filter:blur(10px)",
    "box-shadow:0 8px 24px rgba(0,0,0,0.45)",
    "opacity:0.35",
    "transition:opacity 180ms ease,transform 180ms ease,background 180ms ease",
  ].join(";");

  let fadeTimer = null;
  const showBriefly = () => {{
    pill.style.opacity = "0.96";
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => {{ pill.style.opacity = "0.28"; }}, 2600);
  }};

  pill.addEventListener("mouseenter", () => {{
    clearTimeout(fadeTimer);
    pill.style.opacity = "1";
    pill.style.background = "rgba(15,20,30,0.96)";
    pill.style.transform = "scale(1.04)";
  }});
  pill.addEventListener("mouseleave", () => {{
    pill.style.background = "rgba(10,13,20,0.82)";
    pill.style.transform = "scale(1)";
    showBriefly();
  }});
  pill.addEventListener("click", (e) => {{
    e.preventDefault();
    e.stopPropagation();
    goHome();
  }});
  document.addEventListener("mousemove", showBriefly, {{ passive: true }});

  if (document.body) {{
    document.body.appendChild(pill);
    showBriefly();
  }}
}})();
"""


class _NativeTvApi:
    """JS bridge exposed inside the single pywebview window."""

    def __init__(self, home_url: str, server_ref: Any) -> None:
        self._home_url = home_url
        self._server_ref = server_ref
        self._window: Any = None
        self._fullscreen = False

    def attach_window(self, window: Any) -> None:
        self._window = window

    def open_url(self, url: str) -> dict[str, Any]:
        cleaned = str(url or "").strip()
        parsed = urlparse(cleaned)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            return {"ok": False, "error": "URL tidak valid."}
        if self._window is not None:
            self._window.load_url(cleaned)
        return {"ok": True, "url": cleaned}

    def go_home(self) -> dict[str, Any]:
        if self._window is not None:
            self._window.load_url(self._home_url)
        return {"ok": True}

    def toggle_fullscreen(self) -> dict[str, Any]:
        if self._window is not None:
            self._window.toggle_fullscreen()
            self._fullscreen = not self._fullscreen
        return {"ok": True, "fullscreen": self._fullscreen}

    def exit_app(self) -> dict[str, Any]:
        if self._server_ref is not None:
            self._server_ref.should_exit = True
        if self._window is not None:
            self._window.destroy()
        return {"ok": True}


def _run_native_webview_shell(host: str, port: int, ui_url: str, server: Any) -> bool:
    """Launch Smart TV Dashboard as a single native Edge WebView2 desktop window."""
    try:
        import webview
    except Exception as exc:
        logging.warning("pywebview tidak tersedia (%s), beralih ke Edge App Mode.", exc)
        return False

    server_thread = threading.Thread(target=server.run, daemon=True)
    server_thread.start()

    for _ in range(60):
        if _is_bridge_running(host, port):
            break
        time.sleep(0.1)

    app_title = "Smart TV"
    try:
        app_title = load_apps_config().get("settings", {}).get("title", "Smart TV")
    except Exception:
        pass

    api = _NativeTvApi(ui_url, server)
    window = webview.create_window(
        title=app_title,
        url=ui_url,
        js_api=api,
        width=1280,
        height=720,
        maximized=True,
        background_color="#090b0f",
    )
    api.attach_window(window)

    overlay_js = _build_home_overlay_js(ui_url)

    def _on_loaded() -> None:
        try:
            current_url = str(window.get_current_url() or "")
            if current_url and not current_url.startswith(ui_url):
                window.evaluate_js(overlay_js)
        except Exception as exc:
            logging.debug("Gagal menyuntik tombol Beranda: %s", exc)

    def _on_closed() -> None:
        if server is not None:
            server.should_exit = True

    window.events.loaded += _on_loaded
    window.events.closed += _on_closed

    storage_dir = _get_webview_storage_dir()
    gui_backend = "edgechromium" if platform.system() == "Windows" else None

    try:
        webview.start(
            gui=gui_backend,
            private_mode=False,
            storage_path=storage_dir,
            http_server=False,
        )
    except Exception as exc:
        logging.error("Gagal menjalankan WebView2 (%s), fallback ke Edge App Mode.", exc)
        open_dashboard_ui(ui_url)
        server_thread.join()
        return True

    server.should_exit = True
    server_thread.join(timeout=2.0)
    return True


def main() -> None:
    global _UVICORN_SERVER
    import uvicorn

    preferred_port = int(os.environ.get("TV_PORT", "8000"))
    host = os.environ.get("TV_HOST", "127.0.0.1")

    use_headless = "--no-browser" in sys.argv
    force_browser = "--browser" in sys.argv
    use_native = (
        not use_headless
        and not force_browser
        and (getattr(sys, "frozen", False) or "--native" in sys.argv)
    )
    auto_open_browser = not use_headless and not use_native and (
        force_browser or "--open" in sys.argv
    )

    # Single-instance guard: if our bridge is already running, just reopen Dashboard UI and exit cleanly
    if _is_bridge_running(host, preferred_port):
        if auto_open_browser or use_native:
            open_dashboard_ui(f"http://{host}:{preferred_port}")
        return

    port = _choose_port(host, preferred_port)
    # Always use explicit 127.0.0.1 (never localhost) to avoid Windows IPv6 ::1 lookup hangs
    ui_url = f"http://{host}:{port}"

    # PyInstaller --noconsole sets sys.stdout/sys.stderr to None, which crashes uvicorn's default log_config
    has_console = sys.stdout is not None and sys.stderr is not None
    if not has_console:
        try:
            logging.basicConfig(
                filename=str(BASE_DIR / "smarttv.log"),
                level=logging.WARNING,
                format="%(asctime)s [%(levelname)s] %(message)s",
            )
        except OSError:
            logging.basicConfig(handlers=[logging.NullHandler()], level=logging.WARNING)

    config = uvicorn.Config(
        app,
        host=host,
        port=port,
        log_level="warning" if not has_console else "info",
        log_config=None if not has_console else uvicorn.config.LOGGING_CONFIG,
    )
    server = uvicorn.Server(config)
    _UVICORN_SERVER = server

    if use_native:
        launched = _run_native_webview_shell(host, port, ui_url, server)
        if launched:
            return
        # Fallback if pywebview isn't installed
        threading.Thread(
            target=_open_when_ready,
            args=(host, port, ui_url),
            daemon=True,
        ).start()
    elif auto_open_browser:
        threading.Thread(
            target=_open_when_ready,
            args=(host, port, ui_url),
            daemon=True,
        ).start()

    server.run()


if __name__ == "__main__":
    main()
