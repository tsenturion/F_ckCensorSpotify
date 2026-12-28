"""Автоматическая загрузка подтверждённых треков SoundCloud.

Запуск один раз:  pythonw download.py
Фоновый режим:    pythonw download.py --watch

Скрипт читает choices.json (подтверждённые пользователем ссылки), spotify.json
(названия, исполнители, альбомы) и качает подтверждённые публикации в
LIBRARY/SoundCloud/Downloads. Для новых подтверждений ручное вмешательство не
требуется. Состояние хранится в downloads.json, отчёт — в Загрузки.html.
"""
from __future__ import annotations

import argparse
import hashlib
import html
import json
import msvcrt
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unicodedata
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "packages"))

from curl_cffi import requests  # noqa: E402

LIBRARY = Path.home() / "Desktop" / "music"
OUTPUT = LIBRARY / "SoundCloud" / "Downloads"
LOGS = ROOT / "Logs"
CHOICES = ROOT / "choices.json"
EXTERNAL_CHOICES = ROOT / "external-choices.json"
SPOTIFY = ROOT / "spotify.json"
STATE = ROOT / "downloads.json"
CONFIG = ROOT / "client.json"
FALLBACKS = ROOT / "fallbacks.json"
REPORT = ROOT / "Загрузки.html"
PLAYLIST = OUTPUT / "SoundCloud.m3u8"
RUN_LOCK = ROOT / "download.lock"
WATCH_LOCK = ROOT / "download-watch.lock"
API = "https://api-v2.soundcloud.com"

# Публичный client_id веб-плеера. При истечении он автоматически обновляется
# через headless Chrome и сохраняется в client.json.
DEFAULT_CLIENT_ID = "QhVEWrrJKvW4uSU5u5EoI0FTXYUGzy5k"
URL_RE = re.compile(r"https://soundcloud\.com/[a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+/?")
CLIENT_RE = re.compile(r"^[0-9a-zA-Z]{32}$")
INVALID_NAME = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
URL_IN_TEXT = re.compile(r"(?:https?://\S+|\S*(?:Key-Pair-Id=|Signature=|Policy=)\S*)")
VIDEO_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
RETRY_DELAY = 300
WATCH_PERIOD = 900
REQUEST_TIMEOUT = 30
DOWNLOAD_TIMEOUT = 300

FORMAT_ORDER = {"aac_160k": 0, "mp3_1_0": 1, "aac_96k": 2, "abr_sq": 3}


class DownloadError(Exception):
    pass


class AuthExpired(DownloadError):
    pass


class FormatUnavailable(DownloadError):
    pass


class DrmOnly(DownloadError):
    pass


def now_local() -> datetime:
    return datetime.now().astimezone()


def iso_now() -> str:
    return now_local().isoformat(timespec="seconds")


def log(message: str) -> None:
    now = now_local()
    try:
        LOGS.mkdir(parents=True, exist_ok=True)
        with (LOGS / now.strftime("%Y-%m-%d.log")).open("a", encoding="utf-8") as fp:
            fp.write(now.strftime("%H:%M:%S") + "  " + message + "\n")
    except OSError:
        pass


def clean_logs() -> None:
    try:
        cutoff = (now_local() - timedelta(days=30)).strftime("%Y-%m-%d.log")
        for path in LOGS.glob("????-??-??.log"):
            if path.name <= cutoff and re.fullmatch(r"\d{4}-\d{2}-\d{2}\.log", path.name):
                path.unlink(missing_ok=True)
    except OSError:
        pass


def say(message: str) -> None:
    if sys.stdout is not None:
        try:
            print(message, flush=True)
        except (OSError, UnicodeError):
            pass


def read_json(path: Path, default):
    if not path.exists():
        return default
    last = None
    for _ in range(5):
        try:
            return json.loads(path.read_text(encoding="utf-8-sig"))
        except (PermissionError, json.JSONDecodeError) as exc:
            last = exc
            time.sleep(0.25)
    raise last


def write_text(path: Path, text: str) -> bool:
    if path.exists():
        try:
            if path.read_bytes() == text.encode("utf-8"):
                return False
        except OSError:
            pass
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".tmp")
    try:
        temp.write_text(text, encoding="utf-8", newline="")
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)
    return True


def write_json(path: Path, data) -> bool:
    return write_text(path, json.dumps(data, ensure_ascii=False, indent=2))


@contextmanager
def file_lock(path: Path):
    """Неблокирующая блокировка файла; False, если его уже держит другой процесс."""
    path.parent.mkdir(parents=True, exist_ok=True)
    handle = path.open("a+b")
    acquired = False
    try:
        handle.seek(0)
        try:
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            acquired = True
        except OSError:
            pass
        yield acquired
    finally:
        if acquired:
            try:
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            except OSError:
                pass
        handle.close()


def signature() -> str:
    digest = hashlib.sha256()
    for path in (CHOICES, EXTERNAL_CHOICES, SPOTIFY, FALLBACKS):
        digest.update(path.name.encode("utf-8"))
        try:
            digest.update(path.read_bytes())
        except OSError:
            digest.update(b"<missing>")
        digest.update(b"\0")
    return digest.hexdigest()


def parts(name: str) -> tuple[str, str]:
    artist, sep, title = name.partition(" — ")
    return (artist, title) if sep else ("", name)


def confirmed_tracks(choices: dict) -> list[tuple[str, dict]]:
    return [
        (name, choice)
        for name, choice in choices.items()
        if isinstance(choice, dict)
        and choice.get("kind") == "confirmed"
        and isinstance(choice.get("url"), str)
        and URL_RE.fullmatch(choice["url"])
    ]


def confirmed_external(data: dict) -> list[tuple[str, dict]]:
    """Подтверждённые пользователем треки из внешних источников (YouTube)."""
    if not isinstance(data, dict):
        return []
    tracks = data.get("tracks")
    if not isinstance(tracks, dict):
        return []
    result = []
    for name, item in tracks.items():
        if not isinstance(item, dict) or item.get("kind") != "confirmed":
            continue
        if str(item.get("source") or "youtube").lower() != "youtube":
            continue
        video_id = str(item.get("video_id") or "")
        if not VIDEO_RE.fullmatch(video_id):
            continue
        choice = dict(item)
        choice["url"] = "https://www.youtube.com/watch?v=" + video_id
        result.append((name, choice))
    return result


def safe_component(value: str, limit: int = 90) -> str:
    text = unicodedata.normalize("NFC", str(value or ""))
    text = INVALID_NAME.sub(" ", text)
    text = " ".join(text.split()).strip(" .")
    if len(text) > limit:
        text = text[:limit].rstrip(" .")
    if not text:
        text = "Без названия"
    if re.fullmatch(r"(?i)CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]", text):
        text = "_" + text
    return text


def stem_for(name: str) -> str:
    artist, title = parts(name)
    artist = safe_component(artist, 80)
    title = safe_component(title, 110)
    stem = (artist + " - " + title) if artist else title
    return stem[:180].rstrip(" .") or "Трек"


def file_is_valid(entry: dict) -> bool:
    filename = entry.get("file")
    if not isinstance(filename, str) or Path(filename).name != filename:
        return False
    path = OUTPUT / filename
    try:
        return (
            entry.get("status") == "downloaded"
            and path.is_file()
            and path.stat().st_size == int(entry.get("size") or -1)
            and path.stat().st_size > 1024
        )
    except (OSError, ValueError):
        return False


def entry_is_current(entry: object, url: str) -> bool:
    return (
        isinstance(entry, dict)
        and isinstance(url, str)
        and (entry.get("confirmed_url") or entry.get("url")) == url
        and file_is_valid(entry)
    )


def short_error(value: object, limit: int = 240) -> str:
    text = URL_IN_TEXT.sub("<адрес>", str(value or ""))
    text = " ".join(text.split())
    return text[-limit:]


def tool_path(name: str) -> str | None:
    found = shutil.which(name)
    if found:
        return found
    local = Path(os.environ.get("LOCALAPPDATA", str(Path.home() / "AppData/Local")))
    candidates = [
        ROOT.parent / "Tools" / "ffmpeg" / (name + ".exe"),
        local / "Microsoft" / "WinGet" / "Links" / (name + ".exe"),
        Path(r"C:\ffmpeg\bin") / (name + ".exe"),
        Path(r"C:\ProgramData\chocolatey\bin") / (name + ".exe"),
    ]
    return next((str(path) for path in candidates if path.exists()), None)


def no_window() -> int:
    return getattr(subprocess, "CREATE_NO_WINDOW", 0)


def load_client_id() -> str:
    data = read_json(CONFIG, {})
    value = data.get("client_id") if isinstance(data, dict) else None
    if isinstance(value, str) and CLIENT_RE.fullmatch(value):
        return value
    if CLIENT_RE.fullmatch(DEFAULT_CLIENT_ID):
        write_json(CONFIG, {"client_id": DEFAULT_CLIENT_ID, "updated_at": iso_now()})
        return DEFAULT_CLIENT_ID
    raise DownloadError("Не настроен client_id SoundCloud.")


def load_fallbacks() -> tuple[dict, list[str]]:
    data = read_json(FALLBACKS, {})
    if not isinstance(data, dict):
        return {}, []
    sources = data.get("sources")
    if not isinstance(sources, dict):
        sources = {}
    instances = []
    for item in data.get("instances") or []:
        if isinstance(item, str) and item.startswith("https://"):
            value = item.rstrip("/")
            if value not in instances:
                instances.append(value)
    return sources, instances


def _client_ids(driver) -> list[str]:
    texts = [driver.page_source]
    try:
        resources = driver.execute_script(
            "return performance.getEntriesByType('resource').map(function (e) { return e.name; });"
        )
        texts.extend(resources or [])
    except Exception:
        pass
    found: list[str] = []
    for text in texts:
        if "client_id" not in text:
            continue
        for match in re.findall(r"client_id(?:=|%3D|\\u003d)([0-9a-zA-Z]{32})", text):
            if match not in found:
                found.append(match)
        for match in re.findall(r'client_id["\']?\s*[:=]\s*["\']([0-9a-zA-Z]{32})["\']', text):
            if match not in found:
                found.append(match)
    return found


def _try_client_id(session, client_id: str, reference_url: str | None) -> bool:
    url = None
    if reference_url and URL_RE.fullmatch(reference_url):
        url = reference_url
    else:
        choices = read_json(CHOICES, {})
        items = confirmed_tracks(choices if isinstance(choices, dict) else {})
        url = items[0][1]["url"] if items else None
    if not url:
        return False
    try:
        response = session.get(
            API + "/resolve",
            params={"url": url, "client_id": client_id},
            timeout=REQUEST_TIMEOUT,
        )
        return response.status_code == 200
    except Exception:
        return False


def refresh_client_id(session=None, reference_url: str | None = None) -> str:
    """Берёт свежий client_id из страницы SoundCloud после прохождения WAF."""
    try:
        from selenium import webdriver
        from selenium.webdriver.chrome.options import Options as ChromeOptions
        from selenium.webdriver.edge.options import Options as EdgeOptions
    except ImportError as exc:
        raise DownloadError("Для обновления токена SoundCloud не установлен Selenium.") from exc

    browsers = [
        ("chrome", r"C:\Program Files\Google\Chrome\Application\chrome.exe", webdriver.Chrome, ChromeOptions),
        ("chrome", r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe", webdriver.Chrome, ChromeOptions),
        ("edge", r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", webdriver.Edge, EdgeOptions),
        ("edge", r"C:\Program Files\Microsoft\Edge\Application\msedge.exe", webdriver.Edge, EdgeOptions),
    ]
    existing = [b for b in browsers if Path(b[1]).exists()]
    if not existing:
        raise DownloadError("Не найден Chrome или Edge для обновления токена SoundCloud.")
    session = session or requests.Session(impersonate="chrome")
    reference_url = reference_url if reference_url and URL_RE.fullmatch(reference_url) else None
    target = reference_url or "https://soundcloud.com/"
    last_error = None
    for _browser, binary, driver_class, options_class in existing:
        profile = tempfile.mkdtemp(prefix="soundcloud-auth-")
        driver = None
        try:
            options = options_class()
            options.binary_location = binary
            options.add_argument("--headless=new")
            options.add_argument("--disable-gpu")
            options.add_argument("--no-first-run")
            options.add_argument("--no-default-browser-check")
            options.add_argument("--disable-blink-features=AutomationControlled")
            options.add_argument("--window-size=1366,900")
            options.add_argument("--lang=en-US")
            options.add_argument("--user-data-dir=" + profile)
            options.set_capability("goog:loggingPrefs", {"performance": "ALL"})
            driver = driver_class(options=options)
            driver.set_page_load_timeout(45)
            driver.get(target)
            deadline = time.time() + 80
            candidates: list[str] = []
            while time.time() < deadline:
                time.sleep(1)
                try:
                    source = driver.page_source
                except Exception:
                    continue
                if len(source) < 40000 or "challenge.js" in source:
                    continue
                candidates = _client_ids(driver)
                if candidates:
                    break
            if not candidates:
                raise DownloadError("Страница SoundCloud не выдала client_id после проверки браузера.")
            for client_id in candidates:
                if _try_client_id(session, client_id, reference_url):
                    write_json(CONFIG, {"client_id": client_id, "updated_at": iso_now()})
                    log("Токен SoundCloud обновлён через браузер.")
                    return client_id
            raise DownloadError("Найденный client_id SoundCloud не принят API.")
        except Exception as exc:
            last_error = exc
            continue
        finally:
            if driver is not None:
                try:
                    driver.quit()
                except Exception:
                    pass
            shutil.rmtree(profile, ignore_errors=True)
    raise DownloadError("Не удалось обновить токен SoundCloud: " + short_error(last_error))


class TrackDownloader:
    def __init__(self, client_id: str, meta: dict, state: dict, force: bool = False):
        self.session = requests.Session(impersonate="chrome")
        self.client_id = client_id
        self.meta = meta
        self.state = state
        self.force = force
        self.refreshed = False
        self.ffmpeg = tool_path("ffmpeg")
        self.ffprobe = tool_path("ffprobe")
        if not self.ffmpeg or not self.ffprobe:
            raise DownloadError("Не найдены ffmpeg и ffprobe.")

    def refresh_auth(self, reference_url: str | None = None) -> bool:
        if self.refreshed:
            return False
        self.refreshed = True
        try:
            self.client_id = refresh_client_id(self.session, reference_url)
            return True
        except Exception as exc:
            log("Автообновление токена SoundCloud не удалось: " + short_error(exc))
            return False

    def api_json(self, url: str, params: dict | None, *, refresh_on_403: bool) -> dict:
        query = dict(params or {})
        for attempt in range(2):
            query["client_id"] = self.client_id
            try:
                response = self.session.get(url, params=query, timeout=REQUEST_TIMEOUT)
            except Exception as exc:
                raise DownloadError("Сеть недоступна: " + short_error(exc)) from exc
            if response.status_code == 200:
                try:
                    data = response.json()
                except Exception as exc:
                    raise DownloadError("SoundCloud вернул некорректный ответ.") from exc
                if not isinstance(data, dict):
                    raise DownloadError("SoundCloud вернул неожиданный ответ.")
                return data
            if response.status_code == 401 or (response.status_code == 403 and refresh_on_403):
                if attempt == 0 and self.refresh_auth():
                    continue
                raise AuthExpired("API SoundCloud отклонил токен.")
            if response.status_code == 404:
                raise FormatUnavailable("Публикация или поток не найдены.")
            if response.status_code in (429, 500, 502, 503, 504):
                raise DownloadError(f"SoundCloud временно недоступен (HTTP {response.status_code}).")
            raise DownloadError(f"SoundCloud вернул HTTP {response.status_code}.")
        raise AuthExpired("API SoundCloud отклонил токен.")

    @staticmethod
    def _url(info: dict, key: str, default: str = "") -> str:
        value = info.get(key)
        if not isinstance(value, str):
            return default
        value = value.strip()
        if not re.match(r"^https?://", value, re.IGNORECASE):
            return default
        return value

    @staticmethod
    def _album(name: str, info: dict) -> str:
        album = info.get("album") if isinstance(info, dict) else ""
        return str(album).strip() if album else ""

    def _target(self, name: str, url: str, ext: str) -> Path:
        entry = self.state["tracks"].get(name, {})
        if entry.get("url") == url and isinstance(entry.get("file"), str):
            old = Path(entry["file"]).name
            if old == entry["file"] and Path(old).suffix.lower() == "." + ext:
                return OUTPUT / old
        stem = stem_for(name)
        used = {
            str(other.get("file", "")).casefold()
            for other_name, other in self.state["tracks"].items()
            if other_name != name and isinstance(other, dict)
        }
        candidate = stem + "." + ext
        number = 2
        while candidate.casefold() in used or (OUTPUT / candidate).exists():
            candidate = f"{stem} [{number}].{ext}"
            number += 1
        return OUTPUT / candidate

    def _resolve_track(self, url: str) -> dict:
        track = self.api_json(API + "/resolve", {"url": url}, refresh_on_403=True)
        if track.get("kind") != "track":
            raise DownloadError("Ссылка ведёт не на отдельный трек SoundCloud.")
        if track.get("streamable") is False:
            raise DownloadError("Публикация запрещает потоковое воспроизведение.")
        return track

    def _resolve_stream(self, transcoding: dict, track: dict) -> str:
        data = self.api_json(
            transcoding["url"],
            {"track_authorization": track.get("track_authorization", "")},
            refresh_on_403=False,
        )
        stream_url = self._url(data, "url")
        if not stream_url:
            raise FormatUnavailable("Поток не содержит адрес аудио.")
        return stream_url

    @staticmethod
    def _candidates(track: dict) -> list[dict]:
        values = (track.get("media") or {}).get("transcodings") or []
        items = [
            item
            for item in values
            if isinstance(item, dict)
            and isinstance(item.get("url"), str)
            and not item.get("snipped")
            and not str((item.get("format") or {}).get("protocol") or "").lower().startswith(("cbc-", "ctr-"))
        ]
        return sorted(
            enumerate(items),
            key=lambda pair: (FORMAT_ORDER.get(pair[1].get("preset"), 9), pair[0]),
        )

    @staticmethod
    def _drm_only(track: dict) -> bool:
        values = (track.get("media") or {}).get("transcodings") or []
        protocols = [
            str((item.get("format") or {}).get("protocol") or "").lower()
            for item in values
            if isinstance(item, dict) and not item.get("snipped")
        ]
        return bool(protocols) and all(
            protocol.startswith(("cbc-", "ctr-")) or protocol == "encrypted-hls"
            for protocol in protocols
        )

    @staticmethod
    def _extension(transcoding: dict) -> str:
        mime = str((transcoding.get("format") or {}).get("mime_type") or "").lower()
        preset = str(transcoding.get("preset") or "").lower()
        if "mpeg" in mime or preset.startswith("mp3"):
            return "mp3"
        return "m4a"

    def _ffmpeg(self, stream_url: str, target: Path, name: str, info: dict, source_url: str) -> None:
        artist, title = parts(name)
        album = self._album(name, info)
        metadata = {
            "title": title,
            "artist": artist,
            "album": album,
            "album_artist": artist,
            "comment": "Источник: " + source_url,
        }
        command = [
            self.ffmpeg,
            "-hide_banner",
            "-nostdin",
            "-y",
            "-loglevel",
            "error",
            "-i",
            stream_url,
            "-vn",
            "-map_metadata",
            "-1",
            "-c:a",
            "copy",
        ]
        if target.suffix.lower() == ".m4a":
            command += ["-movflags", "+faststart"]
        elif target.suffix.lower() == ".mp3":
            command += ["-id3v2_version", "3"]
        for key, value in metadata.items():
            if value:
                command += ["-metadata", f"{key}={value}"]
        command.append(str(target))
        try:
            result = subprocess.run(
                command,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=DOWNLOAD_TIMEOUT,
                creationflags=no_window(),
            )
        except subprocess.TimeoutExpired as exc:
            raise DownloadError("Загрузка потока превысила лимит времени.") from exc
        except OSError as exc:
            raise DownloadError("Не удалось запустить ffmpeg: " + short_error(exc)) from exc
        if result.returncode != 0:
            detail = " ".join((result.stderr or "").split())[-220:]
            raise DownloadError("ffmpeg не сохранил поток." + (": " + short_error(detail) if detail else ""))

    def _probe(
        self, path: Path, name: str, expected_ms: int, *, require_tags: bool = True
    ) -> tuple[dict, dict]:
        try:
            result = subprocess.run(
                [
                    self.ffprobe,
                    "-v",
                    "error",
                    "-show_streams",
                    "-show_format",
                    "-of",
                    "json",
                    str(path),
                ],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=40,
                creationflags=no_window(),
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise DownloadError("Не удалось проверить скачанный файл.") from exc
        if result.returncode != 0:
            raise DownloadError("Скачанный файл не открывается ffprobe.")
        try:
            data = json.loads(result.stdout)
        except json.JSONDecodeError as exc:
            raise DownloadError("ffprobe вернул некорректные данные.") from exc
        streams = [s for s in data.get("streams", []) if s.get("codec_type") == "audio"]
        if not streams:
            raise DownloadError("В скачанном файле нет аудиодорожки.")
        fmt = data.get("format") or {}
        try:
            duration = float(fmt.get("duration") or 0)
        except (TypeError, ValueError):
            duration = 0.0
        if duration <= 0:
            raise DownloadError("Не определена длительность скачанного файла.")
        if expected_ms > 0:
            expected = expected_ms / 1000.0
            tolerance = max(4.0, expected * 0.02)
            if abs(duration - expected) > tolerance or duration < expected * 0.85:
                raise DownloadError(
                    f"Длительность файла {duration:.1f} с не совпадает с публикацией {expected:.1f} с."
                )
        raw_tags = fmt.get("tags") or {}
        tags = {str(k).lower(): str(v) for k, v in raw_tags.items()}
        codec = str(streams[0].get("codec_name") or "")
        stats = {"duration": duration, "size": path.stat().st_size, "codec": codec}
        if not require_tags:
            return stats, tags
        artist, title = parts(name)
        actual_title = tags.get("title", "")
        actual_artist = tags.get("artist", "")
        if title and actual_title and actual_title != title:
            raise DownloadError("Тег названия не совпал после сохранения.")
        if artist and actual_artist and actual_artist != artist:
            raise DownloadError("Тег исполнителя не совпал после сохранения.")
        if not actual_title or not actual_artist:
            raise DownloadError("В файле не сохранились основные теги.")
        return stats, tags

    def download(
        self,
        name: str,
        url: str,
        *,
        confirmed_url: str | None = None,
        replacement: bool = False,
        note: str = "",
    ) -> dict:
        """Скачивает трек, перебирая доступные форматы. Возвращает запись состояния."""
        confirmed_url = confirmed_url or url
        info = self.meta.get(name) if isinstance(self.meta.get(name), dict) else {}
        track = self._resolve_track(url)
        title = str(track.get("title") or "")
        user = track.get("user") or {}
        artist_sc = str(user.get("username") or "") if isinstance(user, dict) else ""
        expected_ms = int(track.get("full_duration") or track.get("duration") or info.get("ms") or 0)
        candidates = self._candidates(track)
        if not candidates:
            if self._drm_only(track):
                raise DrmOnly(
                    "Публикация SoundCloud доступна только через DRM-поток; обход DRM не выполняется."
                )
            raise DownloadError("У публикации нет доступных аудиопотоков.")
        OUTPUT.mkdir(parents=True, exist_ok=True)
        errors: list[str] = []
        for _, transcoding in candidates:
            preset = str(transcoding.get("preset") or "audio")
            ext = self._extension(transcoding)
            target = self._target(name, url, ext)
            temp = target.with_name(target.stem + ".part." + ext)
            try:
                stream_url = self._resolve_stream(transcoding, track)
                self._ffmpeg(stream_url, temp, name, info, url)
                stats, _tags = self._probe(temp, name, expected_ms)
                os.replace(temp, target)
                previous = self.state["tracks"].get(name, {})
                old_file = previous.get("file") if isinstance(previous, dict) else None
                if (
                    isinstance(old_file, str)
                    and old_file != target.name
                    and (previous.get("confirmed_url") or previous.get("url")) == confirmed_url
                ):
                    try:
                        (OUTPUT / old_file).unlink(missing_ok=True)
                    except OSError:
                        pass
                previous_matches = isinstance(previous, dict) and (
                    previous.get("url") == url
                    or (previous.get("confirmed_url") or previous.get("url")) == confirmed_url
                )
                previous_attempts = int(previous.get("attempts") or 0) if previous_matches else 0
                entry = {
                    "url": url,
                    "confirmed_url": confirmed_url,
                    "source": "soundcloud",
                    "replacement": bool(replacement),
                    "replacement_note": str(note or ""),
                    "file": target.name,
                    "title": title or parts(name)[1],
                    "artist": artist_sc or parts(name)[0],
                    "user": artist_sc,
                    "source_title": title,
                    "source_author": artist_sc,
                    "album": self._album(name, info),
                    "status": "downloaded",
                    "format": preset,
                    "codec": stats["codec"],
                    "duration_ms": int(round(stats["duration"] * 1000)),
                    "expected_ms": expected_ms,
                    "size": stats["size"],
                    "attempts": previous_attempts + 1,
                    "error": "",
                    "downloaded_at": iso_now(),
                    "updated_at": iso_now(),
                }
                self.state["tracks"][name] = entry
                self.state["updated_at"] = iso_now()
                write_json(STATE, self.state)
                log(
                    f"Скачано{' (резервный источник)' if replacement else ''}: {target.name} · {preset} · "
                    f"{stats['size'] / (1024 * 1024):.1f} МБ · {stats['duration']:.1f} с."
                )
                return entry
            except Exception as exc:
                try:
                    temp.unlink(missing_ok=True)
                except OSError:
                    pass
                errors.append(f"{preset}: {short_error(exc, 140)}")
        message = " | ".join(errors)[-500:] or "Ни один поток не удалось загрузить."
        raise DownloadError(message)

    def _fetch_audio(self, url: str, path: Path) -> int:
        response = None
        total = 0
        try:
            response = self.session.get(url, stream=True, timeout=REQUEST_TIMEOUT)
            if response.status_code not in (200, 206):
                raise DownloadError(f"Внешний источник вернул HTTP {response.status_code}.")
            kind = str(response.headers.get("content-type") or "").lower()
            if kind.startswith("text/") or "json" in kind:
                raise DownloadError("Внешний источник вернул не аудио.")
            with path.open("wb") as fp:
                for chunk in response.iter_content(64 * 1024):
                    if not chunk:
                        continue
                    total += len(chunk)
                    if total > 150 * 1024 * 1024:
                        raise DownloadError("Внешний файл неожиданно большой.")
                    fp.write(chunk)
            if total < 1024:
                raise DownloadError("Внешний источник вернул пустой файл.")
            return total
        except DownloadError:
            raise
        except Exception as exc:
            raise DownloadError("Не удалось получить внешний поток: " + short_error(exc)) from exc
        finally:
            if response is not None:
                try:
                    response.close()
                except Exception:
                    pass

    def download_external(
        self,
        name: str,
        confirmed_url: str,
        source: dict,
        instances: list[str],
        *,
        replacement: bool = True,
        note: str | None = None,
    ) -> dict:
        """Загрузка подтверждённой или резервной аудиодорожки YouTube через Invidious."""
        video_id = str(source.get("video_id") or "")
        if not VIDEO_RE.fullmatch(video_id):
            raise DownloadError("Не указан корректный идентификатор внешнего видео.")
        if not instances:
            raise DownloadError("Не настроен публичный Invidious для внешнего источника.")
        info = self.meta.get(name) if isinstance(self.meta.get(name), dict) else {}
        expected_ms = int(source.get("duration_ms") or info.get("ms") or 0)
        source_url = "https://www.youtube.com/watch?v=" + video_id
        OUTPUT.mkdir(parents=True, exist_ok=True)
        errors: list[str] = []
        for instance in instances:
            target = self._target(name, source_url, "m4a")
            raw = target.with_name(target.stem + ".source.part.m4a")
            temp = target.with_name(target.stem + ".part.m4a")
            try:
                local_url = (
                    instance
                    + "/latest_version?id="
                    + quote(video_id, safe="")
                    + "&itag=140&local=true"
                )
                self._fetch_audio(local_url, raw)
                self._probe(raw, name, expected_ms, require_tags=False)
                self._ffmpeg(str(raw), temp, name, info, source_url)
                stats, _tags = self._probe(temp, name, expected_ms)
                os.replace(temp, target)
                raw.unlink(missing_ok=True)
                previous = self.state["tracks"].get(name, {})
                old_file = previous.get("file") if isinstance(previous, dict) else None
                if (
                    isinstance(old_file, str)
                    and old_file != target.name
                    and (previous.get("confirmed_url") or previous.get("url")) == confirmed_url
                ):
                    try:
                        (OUTPUT / old_file).unlink(missing_ok=True)
                    except OSError:
                        pass
                previous_matches = isinstance(previous, dict) and (
                    previous.get("url") == source_url
                    or (previous.get("confirmed_url") or previous.get("url")) == confirmed_url
                )
                previous_attempts = int(previous.get("attempts") or 0) if previous_matches else 0
                entry = {
                    "url": source_url,
                    "confirmed_url": confirmed_url,
                    "source": "youtube",
                    "video_id": video_id,
                    "replacement": bool(replacement),
                    "replacement_note": str(note if note is not None else source.get("note") or ""),
                    "file": target.name,
                    "title": str(source.get("title") or parts(name)[1]),
                    "artist": str(source.get("channel") or parts(name)[0]),
                    "user": str(source.get("channel") or ""),
                    "source_title": str(source.get("title") or ""),
                    "source_author": str(source.get("channel") or ""),
                    "album": self._album(name, info),
                    "status": "downloaded",
                    "format": "youtube-aac-140",
                    "codec": stats["codec"],
                    "duration_ms": int(round(stats["duration"] * 1000)),
                    "expected_ms": expected_ms,
                    "size": stats["size"],
                    "attempts": previous_attempts + 1,
                    "error": "",
                    "downloaded_at": iso_now(),
                    "updated_at": iso_now(),
                }
                self.state["tracks"][name] = entry
                self.state["updated_at"] = iso_now()
                write_json(STATE, self.state)
                log(
                    f"Скачано ({'резервный источник' if replacement else 'внешний подтверждённый источник'}): "
                    f"{target.name} · youtube-aac-140 · "
                    f"{stats['size'] / (1024 * 1024):.1f} МБ · {stats['duration']:.1f} с."
                )
                return entry
            except Exception as exc:
                for path in (raw, temp):
                    try:
                        path.unlink(missing_ok=True)
                    except OSError:
                        pass
                errors.append(short_error(exc, 180))
        raise DownloadError("Внешний источник недоступен. " + " | ".join(errors)[-400:])


def _record_failure(state: dict, name: str, url: str, error: str) -> None:
    previous = state["tracks"].get(name)
    entry = dict(previous) if isinstance(previous, dict) else {}
    confirmed = entry.get("confirmed_url") or entry.get("url")
    was_downloaded = entry.get("status") == "downloaded" and confirmed == url and bool(entry.get("file"))
    attempts = int(entry.get("attempts") or 0) if confirmed == url else 0
    entry.update(
        {
            "url": url,
            "confirmed_url": url,
            "status": "failed",
            "attempts": attempts + 1,
            "error": short_error(error, 300),
            "last_attempt": iso_now(),
        }
    )
    if was_downloaded and entry.get("file") and (OUTPUT / str(entry["file"])).exists():
        # Не затираем сведения об уже имеющемся файле, если не удалась только
        # повторная загрузка (например, после ручного удаления другого файла).
        entry["status"] = "downloaded"
        entry["warning"] = short_error(error, 300)
    state["tracks"][name] = entry
    state["updated_at"] = iso_now()


def build_playlist(confirmed: list[tuple[str, dict]], state: dict) -> None:
    lines = ["#EXTM3U"]
    for name, _choice in confirmed:
        entry = state["tracks"].get(name)
        if not isinstance(entry, dict) or not file_is_valid(entry):
            continue
        artist, title = parts(name)
        try:
            seconds = max(0, round(int(entry.get("duration_ms") or 0) / 1000))
        except (TypeError, ValueError):
            seconds = 0
        lines.append(f"#EXTINF:{seconds},{artist} - {title}")
        lines.append(str(entry["file"]))
    write_text(PLAYLIST, "\ufeff" + "\r\n".join(lines) + "\r\n")


def build_report(confirmed: list[tuple[str, dict]], state: dict, meta: dict) -> None:
    counts = {"downloaded": 0, "pending": 0, "failed": 0}
    replaced = 0
    rows = []
    for name, choice in confirmed:
        entry = state["tracks"].get(name)
        if isinstance(entry, dict) and file_is_valid(entry):
            status = "downloaded"
        elif isinstance(entry, dict) and entry.get("status") == "failed":
            status = "failed"
        else:
            status = "pending"
        counts[status] += 1
        artist, title = parts(name)
        info = meta.get(name) if isinstance(meta.get(name), dict) else {}
        album_text = str(
            info.get("album")
            or (entry.get("album") if isinstance(entry, dict) else "")
            or ""
        )
        album = html.escape(album_text)
        source_url = html.escape(choice["url"], quote=True)
        status_label = {"downloaded": "Скачано", "pending": "Ожидает", "failed": "Ошибка"}[status]
        details = []
        source_links = (
            f'<small><a href="{source_url}" target="_blank" rel="noopener noreferrer">'
            "Источник на SoundCloud ↗</a></small>"
        )
        if status == "downloaded" and entry:
            if entry.get("replacement"):
                replaced += 1
                actual_url = html.escape(str(entry.get("url") or choice["url"]), quote=True)
                source_links = (
                    f'<small><a href="{actual_url}" target="_blank" rel="noopener noreferrer">'
                    'Сохранено из резервного источника ↗</a> · '
                    f'<a href="{source_url}" target="_blank" rel="noopener noreferrer">'
                    "Подтверждённый SoundCloud ↗</a></small>"
                )
                details.append(
                    '<small class="replace">Источник заменён: '
                    + html.escape(str(entry.get("replacement_note") or "публикация недоступна для прямой загрузки"))
                    + "</small>"
                )
            elif entry.get("source") == "youtube":
                actual_url = html.escape(str(entry.get("url") or choice["url"]), quote=True)
                source_links = (
                    f'<small><a href="{actual_url}" target="_blank" rel="noopener noreferrer">'
                    "Источник на YouTube ↗</a></small>"
                )
            try:
                file_path = OUTPUT / entry["file"]
                href = html.escape(file_path.resolve().as_uri(), quote=True)
                details.append(
                    f'<a class="file" href="{href}">{html.escape(entry["file"])}</a>'
                )
                size = int(entry.get("size") or 0) / (1024 * 1024)
                duration = int(entry.get("duration_ms") or 0) / 1000
                minutes, seconds = divmod(round(duration), 60)
                details.append(
                    f'<small>{minutes}:{seconds:02} · {size:.1f} МБ · '
                    f'{html.escape(str(entry.get("format") or ""))}</small>'
                )
            except (OSError, ValueError, KeyError):
                pass
        elif status == "failed" and entry:
            details.append(f'<small class="error">{html.escape(str(entry.get("error") or "Не удалось скачать"))}</small>')
        else:
            details.append('<small>Ожидает автоматической загрузки</small>')
        if status == "downloaded" and entry and entry.get("warning"):
            details.append(f'<small class="error">Повторная проверка: {html.escape(str(entry["warning"]))}</small>')
        rows.append(
            f'<article data-status="{status}">'
            f'<div><strong>{html.escape(title)}</strong><span>{html.escape(artist)}</span>'
            f'<small>{album or "Без альбома"}</small></div>'
            f'<div>{ "".join(details) }{source_links}</div>'
            f'<div class="status">{status_label}</div></article>'
        )
    total = len(confirmed)
    done = counts["downloaded"]
    percent = 0 if not total else round(done * 100 / total)
    updated = state.get("updated_at") or iso_now()
    refresh = "" if done == total and total else '<meta http-equiv="refresh" content="15">'
    stamp = ""
    try:
        stamp = datetime.fromisoformat(str(updated)).strftime("%d.%m.%Y в %H:%M")
    except ValueError:
        stamp = str(updated)
    rows_html = "\n".join(rows) if rows else (
        '<p class="empty">Подтверждённых треков пока нет. После подтверждения ссылки '
        "загрузка начнётся автоматически.</p>"
    )
    document = f"""<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
{refresh}
<meta name="referrer" content="no-referrer">
<title>Скачанные треки · SoundCloud</title>
<style>
*{{box-sizing:border-box}}
:root{{color-scheme:dark;--dim:#a7afb8;--line:#30353c;--orange:#ff9968;--green:#8ad9a5;--red:#ff8c8c}}
body{{margin:0 auto;padding:44px 4vw 60px;max-width:1300px;background:#111316;color:#f6f7fa;font:15px/1.5 "Segoe UI",sans-serif}}
a{{color:#c6cfd8;text-underline-offset:4px;text-decoration:none}} a:hover{{text-decoration:underline}}
header,section.tools{{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}}
.brand{{font-size:13px;font-weight:700;letter-spacing:.13em;text-transform:uppercase;color:var(--orange)}}
.brand b{{color:var(--green)}} h1{{font-size:clamp(28px,4vw,46px);letter-spacing:-.04em;line-height:1.15;margin:22px 0 10px}}
p{{color:var(--dim);max-width:900px}} .bar{{height:8px;background:#252a30;border-radius:99px;overflow:hidden;margin:24px 0 8px}}
.bar span{{display:block;height:100%;background:var(--green);width:{percent}%}}
.summary{{display:flex;gap:18px;flex-wrap:wrap;color:var(--dim);margin-bottom:24px;font-variant-numeric:tabular-nums}}
section.tools{{margin:17px 0}} nav{{display:flex;gap:8px;flex-wrap:wrap}}
button{{color:inherit;font:inherit;font-size:14px;padding:8px 13px;border:1px solid #373d44;border-radius:9px;background:#1a1e22;cursor:pointer}}
button b{{margin-left:7px;color:#c3cdd5}} button[aria-pressed=true]{{background:#e8eef2;color:#15191f;border-color:#e8eef2}}
button[aria-pressed=true] b{{color:inherit}}
article{{display:grid;grid-template-columns:1.15fr 1.3fr 100px;gap:26px;align-items:center;border-top:1px solid var(--line);padding:18px 6px}}
article:hover{{background:#171a1e}} article[hidden]{{display:none}}
article div{{min-width:0;overflow-wrap:anywhere}} strong,span,small{{display:block}}
strong{{font-size:16px;line-height:1.35;margin-bottom:3px}} span{{color:#c2c8ce}} small{{font-size:13px;color:var(--dim);margin-top:5px;font-variant-numeric:tabular-nums}}
.file{{display:block;font-size:14px;color:#e4e9ee;margin-bottom:2px}} .status{{font-weight:600;font-size:13px;color:var(--dim)}}
.status:before{{content:"";display:inline-block;border-radius:50%;height:7px;width:7px;margin:0 7px 2px 0;background:currentColor}}
[data-status=downloaded] .status{{color:var(--green)}} [data-status=failed] .status{{color:var(--red)}}
[data-status=pending] .status{{color:#f3cb83}} .error{{color:#ffb3b3}} .replace{{color:#f3cb83}} .empty{{padding:25px 0}}
footer{{margin-top:24px;padding-top:18px;border-top:1px solid var(--line);font-size:13px;color:var(--dim)}}
@media(max-width:780px){{article{{grid-template-columns:1fr;gap:10px}} .status{{grid-row:1}} body{{padding:25px 5vw}}}}
</style></head><body><main>
<div class="brand"><b>Spotify</b> &nbsp; / &nbsp; SoundCloud &nbsp; / &nbsp; Загрузки</div>
<header><h1>Скачанные треки</h1><nav><a href="Треки.html">К списку треков ↗</a></nav></header>
<p>Подтверждённые вами публикации SoundCloud и выбранные внешние источники сохраняются автоматически. Если публикация SoundCloud отдаёт только DRM-поток, используется проверенный резервный источник из fallbacks.json; такая строка помечена ниже. Кнопка «Скачать» на SoundCloud не требуется. Файлы лежат в <b>{html.escape(str(OUTPUT))}</b>.</p>
<div class="summary"><span>Готово: {done} из {total}</span><span>Заменено источников: {replaced}</span><span>Ожидает: {counts["pending"]}</span><span>Ошибок: {counts["failed"]}</span><span>Обновлено: {html.escape(stamp)}</span></div>
<div class="bar" aria-label="Готово {done} из {total}"><span></span></div>
<section class="tools"><nav aria-label="Фильтр">
<button data-filter="all" aria-pressed="true">Все<b>{total}</b></button>
<button data-filter="downloaded" aria-pressed="false">Скачано<b>{counts["downloaded"]}</b></button>
<button data-filter="pending" aria-pressed="false">Ожидает<b>{counts["pending"]}</b></button>
<button data-filter="failed" aria-pressed="false">Ошибки<b>{counts["failed"]}</b></button>
</nav></section>
<div id="count" class="summary">Показано {total} из {total}</div>
<section id="rows">
{rows_html}
</section>
<footer>Список обновляется после каждого запуска загрузчика. Открытая страница сама перезагрузится, пока загрузка не завершится. Плейлист для локальных плееров: SoundCloud.m3u8 в папке загрузок.</footer>
</main><script>
const buttons=[...document.querySelectorAll('button[data-filter]')], rows=[...document.querySelectorAll('article')];
let filter='all';
function redraw(){{let total=0;for(const row of rows){{row.hidden=!(filter==='all'||row.dataset.status===filter);if(!row.hidden)total++;}}
document.getElementById('count').textContent='Показано '+total+' из '+rows.length;}}
for(const button of buttons)button.addEventListener('click',()=>{{filter=button.dataset.filter;
for(const other of buttons)other.setAttribute('aria-pressed',String(other===button));redraw();}});
</script></body></html>
"""
    write_text(REPORT, document)


def sync(force: bool = False) -> dict:
    clean_logs()
    with file_lock(RUN_LOCK) as locked:
        if not locked:
            return {"busy": True, "downloaded": 0, "failed": 0, "skipped": 0, "total": 0}
        choices = read_json(CHOICES, {})
        meta = read_json(SPOTIFY, {})
        if not isinstance(choices, dict):
            raise DownloadError("choices.json должен содержать объект.")
        if not isinstance(meta, dict):
            meta = {}
        state = read_json(STATE, {})
        if not isinstance(state, dict) or not isinstance(state.get("tracks"), dict):
            state = {"version": 1, "tracks": {}}
        state_sanitized = False
        for stored in state["tracks"].values():
            if not isinstance(stored, dict):
                continue
            if stored.get("error"):
                cleaned = short_error(stored["error"], 300)
                if cleaned != stored["error"]:
                    stored["error"] = cleaned
                    state_sanitized = True
            if stored.get("status") == "downloaded":
                if stored.get("url") and not stored.get("confirmed_url"):
                    stored["confirmed_url"] = stored["url"]
                    state_sanitized = True
                if not stored.get("source"):
                    stored["source"] = "soundcloud"
                    state_sanitized = True
                if "replacement" not in stored:
                    stored["replacement"] = False
                    state_sanitized = True
        if state_sanitized:
            write_json(STATE, state)
        soundcloud_confirmed = confirmed_tracks(choices)
        soundcloud_names = {name for name, _ in soundcloud_confirmed}
        external_tracks = [
            (name, choice)
            for name, choice in confirmed_external(read_json(EXTERNAL_CHOICES, {}))
            if name not in soundcloud_names
        ]
        confirmed = soundcloud_confirmed + external_tracks
        fallback_sources, instances = load_fallbacks()
        downloaded = skipped = failed = 0
        downloader = None
        if force or any(
            not entry_is_current(state["tracks"].get(name), choice["url"])
            for name, choice in confirmed
        ):
            downloader = TrackDownloader(load_client_id(), meta, state, force)
        for index, (name, choice) in enumerate(confirmed):
            url = choice["url"]
            entry = state["tracks"].get(name)
            if not force and entry_is_current(entry, url):
                skipped += 1
                continue
            failure: Exception
            if name not in soundcloud_names:
                try:
                    if index:
                        time.sleep(0.7)
                    downloader.download_external(
                        name,
                        url,
                        choice,
                        instances,
                        replacement=False,
                        note=str(choice.get("note") or ""),
                    )
                    downloaded += 1
                    continue
                except Exception as exc:
                    failure = exc
                _record_failure(state, name, url, str(failure))
                write_json(STATE, state)
                log("Ошибка загрузки внешнего источника: " + short_error(failure, 220))
                failed += 1
                continue
            try:
                if index:
                    time.sleep(0.7)
                downloader.download(name, url)
                downloaded += 1
                continue
            except Exception as primary_exc:
                failure = primary_exc
                fallback = fallback_sources.get(name)
                if isinstance(fallback, dict):
                    try:
                        kind = str(fallback.get("kind") or "").lower()
                        if kind == "soundcloud":
                            fallback_url = str(fallback.get("url") or "")
                            if not URL_RE.fullmatch(fallback_url):
                                raise DownloadError("Некорректная ссылка резервной копии SoundCloud.")
                            downloader.download(
                                name,
                                fallback_url,
                                confirmed_url=url,
                                replacement=True,
                                note=str(fallback.get("note") or ""),
                            )
                        elif kind == "youtube":
                            downloader.download_external(name, url, fallback, instances)
                        else:
                            raise DownloadError("Неизвестный тип резервного источника.")
                        downloaded += 1
                        continue
                    except Exception as fallback_exc:
                        failure = DownloadError(
                            "Основной источник: "
                            + short_error(primary_exc, 160)
                            + ". Резервный: "
                            + short_error(fallback_exc, 160)
                        )
            _record_failure(state, name, url, str(failure))
            write_json(STATE, state)
            log("Ошибка загрузки: " + short_error(failure, 220))
            failed += 1
        build_playlist(confirmed, state)
        build_report(confirmed, state, meta)
        log(
            f"Загрузка: подтверждено {len(confirmed)}, скачано {downloaded}, "
            f"уже было {skipped}, ошибок {failed}."
        )
        return {
            "busy": False,
            "total": len(confirmed),
            "downloaded": downloaded,
            "skipped": skipped,
            "failed": failed,
            "complete": downloaded + skipped == len(confirmed),
        }


def watch() -> int:
    clean_logs()
    with file_lock(WATCH_LOCK) as locked:
        if not locked:
            return 0
        log("Автоматическая загрузка SoundCloud запущена в фоне.")
        previous = None
        next_periodic = 0.0
        while True:
            current = signature()
            if current != previous or time.time() >= next_periodic:
                try:
                    result = sync()
                    if result.get("busy"):
                        next_periodic = time.time() + 5
                    else:
                        failed = int(result.get("failed") or 0)
                        next_periodic = time.time() + (RETRY_DELAY if failed else WATCH_PERIOD)
                except Exception as exc:
                    log(
                        "Цикл загрузки SoundCloud: ошибка "
                        + type(exc).__name__
                        + ", строка "
                        + str(getattr(exc.__traceback__, "tb_lineno", "?"))
                        + ". Повтор через минуту."
                    )
                    next_periodic = time.time() + 60
                previous = current
            time.sleep(2)


def main() -> int:
    parser = argparse.ArgumentParser(description="Автоматическая загрузка подтверждённых треков SoundCloud")
    parser.add_argument("--watch", action="store_true", help="работать в фоне и следить за подтверждениями")
    parser.add_argument("--force", action="store_true", help="перекачать файлы, даже если они уже сохранены")
    parser.add_argument("--refresh-client-id", action="store_true", help="обновить токен через браузер и выйти")
    args = parser.parse_args()
    try:
        if args.refresh_client_id:
            session = requests.Session(impersonate="chrome")
            refresh_client_id(session)
            say("Токен SoundCloud обновлён.")
            return 0
        if args.watch:
            return watch()
        result = sync(force=args.force)
        if result.get("busy"):
            say("Загрузка уже выполняется другим процессом.")
            return 0
        say(
            f"Подтверждено: {result['total']}; скачано: {result['downloaded']}; "
            f"уже было: {result['skipped']}; ошибок: {result['failed']}."
        )
        return 0 if result["failed"] == 0 else 1
    except Exception as exc:
        log(
            "Загрузчик SoundCloud остановлен: "
            + type(exc).__name__
            + ", строка "
            + str(getattr(exc.__traceback__, "tb_lineno", "?"))
            + ". "
            + short_error(exc, 180)
        )
        say("Ошибка загрузчика: " + str(exc))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
