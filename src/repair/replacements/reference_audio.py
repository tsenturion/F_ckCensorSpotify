"""Загрузка полного публичного аудио по карточкам-ссылкам.

Фрагменты и 30-секундные превью не сохраняются: они не заменяют трек.
Закрытые потоки, DRM и подписочные форматы не обходятся.
"""
from __future__ import annotations

import importlib.util
import json
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path


UA = "SpotifyModRepair/1.6 (local full-track download)"
MAX_AUDIO = 80 * 1024 * 1024
YANDEX_TRACK = re.compile(
    r"^https://music\.yandex\.ru/(?:album/\d+/)?track/(\d+)(?:[/?#].*)?$"
)
SOUNDCLOUD_TRACK = re.compile(
    r"^https://soundcloud\.com/([A-Za-z0-9._-]+)/([A-Za-z0-9._-]+)/?(?:[?#].*)?$"
)
SOUNDCLOUD_RESERVED = {
    "discover", "stream", "search", "you", "settings", "notifications", "messages",
    "upload", "terms-of-use", "pages", "people", "tags", "charts", "mobile",
}
SC_LOCK = threading.Lock()

PREVIEW_ERROR = (
    "Яндекс Музыка отдаёт только 30-секундное превью. "
    "Полный файл не скачан, статус не изменён."
)
FULL_UNAVAILABLE = "Источник не отдаёт полный файл. Статус не изменён."
FORMAT_UNAVAILABLE = (
    "У источника нет полного MP3, который можно сохранить. Статус не изменён."
)
UNSUPPORTED = (
    "По этой карточке доступны только ссылка или превью. "
    "Полный файл не скачан, статус не изменён."
)


class ReferenceError(Exception):
    """Понятная пользователю причина, по которой полный файл не скачан."""


def full_kind(url):
    """Возвращает провайдера, у которого можно проверить полный файл."""
    url = str(url or "")
    if YANDEX_TRACK.fullmatch(url):
        return "yandex"
    match = SOUNDCLOUD_TRACK.fullmatch(url)
    if match and match.group(1).lower() not in SOUNDCLOUD_RESERVED:
        return "soundcloud"
    return ""


def _is_yandex(url):
    try:
        parts = urllib.parse.urlsplit(url)
    except ValueError:
        return False
    host = (parts.hostname or "").lower()
    return (
        parts.scheme == "https"
        and not parts.username
        and not parts.password
        and (
            host == "music.yandex.net"
            or host.endswith(".yandex.net")
            or host.endswith(".yandex.ru")
        )
    )


class _YandexRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urllib.parse.urljoin(req.full_url, newurl)
        if not _is_yandex(target):
            raise ReferenceError("Источник перенаправил загрузку на недопустимый адрес.")
        return super().redirect_request(req, fp, code, msg, headers, target)


OPENER = urllib.request.build_opener(_YandexRedirect())


def _fetch(url, limit, timeout):
    """Читает ответ Яндекс Музыки с ограничением размера и проверкой хоста."""
    if not _is_yandex(url):
        raise ReferenceError("Источник вернул недопустимый адрес.")
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": UA,
            "Accept": "application/json, application/xml, audio/mpeg, */*;q=0.1",
        },
    )
    try:
        with OPENER.open(request, timeout=timeout) as response:
            content_type = str(response.headers.get("Content-Type") or "")
            content_type = content_type.split(";", 1)[0].strip().lower()
            length = response.headers.get("Content-Length")
            if length and length.isdecimal() and int(length) > limit:
                raise ReferenceError("Ответ источника слишком большой.")
            chunks = []
            total = 0
            while True:
                chunk = response.read(128 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > limit:
                    raise ReferenceError("Ответ источника слишком большой.")
                chunks.append(chunk)
            return b"".join(chunks), content_type
    except ReferenceError:
        raise
    except urllib.error.HTTPError as exc:
        raise ReferenceError(
            f"Сервис Яндекс Музыки вернул HTTP {exc.code}. Статус не изменён."
        ) from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise ReferenceError(
            "Не удалось связаться с Яндекс Музыкой. Статус не изменён."
        ) from exc


def _select_full_entry(payload):
    """Возвращает только полный MP3. Превью и фрагменты отбрасываются."""
    entries = payload.get("result") if isinstance(payload, dict) else None
    if not isinstance(entries, list):
        raise ReferenceError("Яндекс Музыка вернула некорректный ответ.")
    full = [
        entry
        for entry in entries
        if isinstance(entry, dict)
        and entry.get("preview") is False
        and isinstance(entry.get("downloadInfoUrl"), str)
        and entry["downloadInfoUrl"]
    ]
    if not full:
        if any(isinstance(entry, dict) and entry.get("preview") for entry in entries):
            raise ReferenceError(PREVIEW_ERROR)
        raise ReferenceError(FULL_UNAVAILABLE)
    mp3 = [
        entry
        for entry in full
        if str(entry.get("codec") or "mp3").lower() == "mp3"
    ]
    if not mp3:
        raise ReferenceError(FORMAT_UNAVAILABLE)
    return max(mp3, key=lambda entry: int(entry.get("bitrateInKbps") or 0))


def _yandex_stream_url(xml, track_id):
    try:
        root = ET.fromstring(xml)
    except ET.ParseError as exc:
        raise ReferenceError("Яндекс Музыка вернула некорректную ссылку.") from exc
    host = (root.findtext("host") or "").strip().lower()
    path = (root.findtext("path") or "").strip()
    ts = (root.findtext("ts") or "").strip()
    signature = (root.findtext("s") or "").strip()
    if (
        not re.fullmatch(r"[a-z0-9.-]+", host)
        or not (host.endswith(".yandex.net") or host.endswith(".yandex.ru"))
        or not path.startswith("/")
        or any(char.isspace() for char in path)
        or not re.fullmatch(r"[A-Za-z0-9._-]+", ts)
        or not re.fullmatch(r"[A-Za-z0-9._-]+", signature)
    ):
        raise ReferenceError("Яндекс Музыка вернула некорректную ссылку.")
    return (
        f"https://{host}/get-mp3/{signature}/{ts}{path}"
        f"?track-id={track_id}"
    )


def _tool(name, configured=None):
    found = configured or shutil.which(name)
    if found:
        return str(found)
    raise ReferenceError("Не найден инструмент обработки звука.")


def _no_window():
    return getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _duration(path, ffprobe):
    try:
        result = subprocess.run(
            [
                _tool("ffprobe", ffprobe), "-v", "error", "-show_entries",
                "format=duration", "-of", "json", str(path),
            ],
            capture_output=True,
            timeout=30,
            creationflags=_no_window(),
        )
        data = json.loads(result.stdout.decode("utf-8", "replace"))
        duration = float(data.get("format", {}).get("duration") or 0)
    except (OSError, subprocess.SubprocessError, ValueError, TypeError) as exc:
        raise ReferenceError("Не удалось проверить скачанный полный файл.") from exc
    if duration <= 0:
        raise ReferenceError("Не удалось определить длительность скачанного файла.")
    return duration


def _duration_matches(duration, expected_ms):
    if not expected_ms:
        return False
    expected = expected_ms / 1000.0
    tolerance = max(4.0, expected * 0.02)
    return duration >= expected * 0.85 and abs(duration - expected) <= tolerance


def _safe_component(value, limit=150):
    value = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", str(value or ""))
    value = re.sub(r"\s+", " ", value).strip().rstrip(". ")
    return (value[:limit].rstrip(". ") or "track")


def _unique_target(folder, base, suffix):
    target = folder / (_safe_component(base) + suffix)
    number = 2
    while target.exists():
        target = folder / (_safe_component(f"{base} ({number})") + suffix)
        number += 1
    return target


def _tag_mp3(source, target, track, ffmpeg, source_url):
    command = [
        _tool("ffmpeg", ffmpeg), "-nostdin", "-v", "error", "-y", "-i", str(source),
        "-vn", "-map_metadata", "-1", "-c:a", "copy", "-id3v2_version", "3",
    ]
    for key, value in (
        ("title", track.get("title")),
        ("artist", track.get("artist")),
        ("album", track.get("album")),
        ("comment", "Источник: " + source_url),
    ):
        if value:
            command += ["-metadata", f"{key}={value}"]
    command.append(str(target))
    try:
        result = subprocess.run(
            command, capture_output=True, timeout=120, creationflags=_no_window()
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise ReferenceError("Не удалось сохранить полный файл.") from exc
    if result.returncode != 0 or not target.is_file() or target.stat().st_size <= 4096:
        raise ReferenceError("Не удалось сохранить полный файл.")


def _download_yandex(url, track, destination, ffmpeg, ffprobe, notify):
    match = YANDEX_TRACK.fullmatch(url)
    if not match:
        raise ReferenceError(FULL_UNAVAILABLE)
    track_id = match.group(1)
    try:
        body, _content_type = _fetch(
            f"https://api.music.yandex.net/tracks/{track_id}/download-info", 2_000_000, 20
        )
        payload = json.loads(body)
        entry = _select_full_entry(payload)
    except ReferenceError:
        raise
    except (ValueError, TypeError) as exc:
        raise ReferenceError("Яндекс Музыка вернула некорректный ответ.") from exc
    xml, _content_type = _fetch(entry["downloadInfoUrl"], 128 * 1024, 20)
    stream = _yandex_stream_url(xml, track_id)
    body, content_type = _fetch(stream, MAX_AUDIO, 180)
    if len(body) <= 4096:
        raise ReferenceError("Источник вернул пустой полный файл.")
    if content_type and not (
        content_type.startswith("audio/") or content_type == "application/octet-stream"
    ):
        raise ReferenceError("Источник вернул не аудио.")

    destination = Path(destination)
    destination.mkdir(parents=True, exist_ok=True)
    raw = destination / ("." + secrets.token_hex(8) + ".part.mp3")
    target = None
    try:
        raw.write_bytes(body)
        duration = _duration(raw, ffprobe)
        if not _duration_matches(duration, int(track.get("ms") or 0)):
            raise ReferenceError(
                "Источник вернул не полный трек: длительность не совпала. "
                "Статус не изменён."
            )
        source = f"https://music.yandex.ru/track/{track_id}"
        target = _unique_target(
            destination,
            f"{track.get('artist', '')} — {track.get('title', '')} "
            f"[Яндекс Музыка {track_id}]",
            ".mp3",
        )
        _tag_mp3(raw, target, track, ffmpeg, source)
        if notify:
            notify(f"Полный трек получен из Яндекс Музыки: {target.name}")
        return target
    except Exception:
        if target is not None:
            target.unlink(missing_ok=True)
        raise
    finally:
        raw.unlink(missing_ok=True)


def _clean_error(error, limit=220):
    value = " ".join(str(error or "").split())
    value = re.sub(r"https?://\S+", "[ссылка]", value)
    return value[:limit]


def _soundcloud_module(folder):
    script = Path(folder) / "download.py"
    if not script.is_file():
        raise ReferenceError(
            "Модуль SoundCloud не установлен. Полный файл можно привязать "
            "через «Свой файл». Статус не изменён."
        )
    try:
        spec = importlib.util.spec_from_file_location(
            "_spotify_replacements_soundcloud", script
        )
        if spec is None or spec.loader is None:
            raise ImportError()
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
    except (ImportError, ModuleNotFoundError, OSError) as exc:
        raise ReferenceError(
            "Модуль SoundCloud не установлен. Полный файл можно привязать "
            "через «Свой файл». Статус не изменён."
        ) from exc
    return module


def _download_soundcloud(
    url, track, destination, soundcloud_dir, ffmpeg, ffprobe, notify
):
    destination = Path(destination)
    destination.mkdir(parents=True, exist_ok=True)
    if not soundcloud_dir:
        raise ReferenceError(
            "Модуль SoundCloud не установлен. Полный файл можно привязать "
            "через «Свой файл». Статус не изменён."
        )
    with SC_LOCK:
        module = _soundcloud_module(soundcloud_dir)
        with tempfile.TemporaryDirectory(prefix="rpl-sc-") as temp:
            try:
                module.OUTPUT = destination
                module.STATE = Path(temp) / "downloads.json"
                module.CONFIG = Path(soundcloud_dir) / "client.json"
                name = f"{track.get('artist', '')} — {track.get('title', '')}"
                meta = {
                    name: {"album": track.get("album", ""), "ms": int(track.get("ms") or 0)}
                }
                state = {"version": 1, "tracks": {}}
                client_id = module.load_client_id()
                downloader = module.TrackDownloader(
                    client_id, meta, state, force=False
                )
                entry = downloader.download(name, url, confirmed_url=url, note="Карточка-ссылка")
                path = (destination / str(entry.get("file") or "")).resolve()
                if not path.is_relative_to(destination.resolve()) or not path.is_file():
                    raise ReferenceError("SoundCloud не сохранил полный файл.")
                if notify:
                    notify(f"Полный трек получен из SoundCloud: {path.name}")
                return path
            except ReferenceError:
                raise
            except module.DownloadError as exc:
                kind = type(exc).__name__
                if kind == "DrmOnly":
                    message = (
                        "SoundCloud отдаёт только DRM-поток. Обход DRM не выполняется. "
                        "Статус не изменён."
                    )
                elif kind == "FormatUnavailable":
                    message = (
                        "У публикации SoundCloud нет полного аудиоформата. "
                        "Статус не изменён."
                    )
                elif kind == "AuthExpired":
                    message = (
                        "Не удалось обновить доступ к публичному плееру SoundCloud. "
                        "Статус не изменён."
                    )
                else:
                    detail = _clean_error(str(exc))
                    message = (
                        "Полный файл SoundCloud не скачан"
                        + (": " + detail if detail else "")
                        + ". Статус не изменён."
                    )
                raise ReferenceError(message) from exc
            except Exception as exc:
                raise ReferenceError(
                    "Не удалось скачать полный файл SoundCloud. Статус не изменён."
                ) from exc


def download(variant, track, destination, *, ffmpeg=None, ffprobe=None,
             soundcloud_dir=None, notify=None):
    """Скачивает только полный публичный файл и возвращает путь к нему."""
    url = str(variant.get("url") or variant.get("id") or "")
    kind = full_kind(url)
    if kind == "yandex":
        return _download_yandex(url, track, destination, ffmpeg, ffprobe, notify)
    if kind == "soundcloud":
        return _download_soundcloud(
            url, track, destination, soundcloud_dir, ffmpeg, ffprobe, notify
        )
    raise ReferenceError(UNSUPPORTED)
