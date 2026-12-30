"""Наполняет локальный S3 объектами внешнего каталога F_ckCensor.

Переносит README.md, list_v2.json и все объекты, на которые ссылается каталог:
треки, тексты и обложки. Файлы пишутся атомарно и докачиваются после перерыва.

Скрытые рекомендации из recommendations-hidden.json не скачиваются: их треки
и тексты удаляются из локального S3. Если рекомендацию вернуть из скрытых,
следующий проход (или --watch) снова её скачает.

Примеры:
    python fill_local_s3.py
    python fill_local_s3.py --watch
    python fill_local_s3.py --dry-run
"""
from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path, PurePosixPath
from urllib.error import HTTPError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen

DEFAULT_SOURCE = 'https://s3.spb.sprinthost.ru/s3-1030490/'
USER_AGENT = 'F_ckCensorSpotify local S3 fill/1.0'
MAX_METADATA = 32 * 1024 * 1024
MAX_OBJECT = 160 * 1024 * 1024
TRACK_MIN_SIZE = 4097


def default_paths() -> tuple[Path, Path, Path]:
    local = os.environ.get('LOCALAPPDATA')
    root = Path(local) / 'SpotifyModRepair' if local else Path.home() / 'AppData' / 'Local' / 'SpotifyModRepair'
    return (root / 'Storage' / 's3-1030490',
            root / 'Replacements' / 'recommendations-hidden.json',
            root / 'Replacements' / 's3-fill-state.json')


def log_default(message: str) -> None:
    print(message, flush=True)


def _request(url: str, etag: str | None = None) -> Request:
    headers = {
        'User-Agent': USER_AGENT,
        'Accept-Encoding': 'identity',
        'Cache-Control': 'no-cache',
    }
    if etag:
        headers['If-None-Match'] = etag
    return Request(url, headers=headers)


def fetch_bytes(url: str, etag: str | None = None, timeout: float = 60) -> tuple[bytes | None, str | None, int]:
    """Получить небольшой объект; при совпадении ETag вернуть None."""
    last = None
    for attempt in range(5):
        try:
            with urlopen(_request(url, etag), timeout=timeout) as response:
                data = response.read(MAX_METADATA + 1)
                if len(data) > MAX_METADATA:
                    raise ValueError('слишком большой ответ')
                return data, response.headers.get('ETag'), len(data)
        except HTTPError as exc:
            if exc.code == 304:
                return None, etag, 0
            last = exc
            if exc.code in (400, 401, 403, 404):
                break
        except Exception as exc:  # сеть и таймауты повторяем
            last = exc
        if attempt < 4:
            time.sleep(min(8.0, 0.5 * (2 ** attempt)))
    raise last if last else RuntimeError('не удалось получить ' + url)


def download_file(url: str, target: Path, timeout: float = 90, attempts: int = 4,
                  min_size: int = 1) -> tuple[int, str | None]:
    """Скачать объект во временный файл и атомарно заменить целевой."""
    target.parent.mkdir(parents=True, exist_ok=True)
    last = None
    for attempt in range(max(1, attempts)):
        temp = target.with_name('.' + target.name + '.' + secrets.token_hex(4) + '.part')
        try:
            with urlopen(_request(url), timeout=timeout) as response, temp.open('wb') as output:
                etag = response.headers.get('ETag')
                total = 0
                while True:
                    chunk = response.read(256 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > MAX_OBJECT:
                        raise ValueError('объект больше допустимого размера')
                    output.write(chunk)
            if total < min_size:
                raise ValueError('объект слишком маленький')
            os.replace(temp, target)
            return total, etag
        except HTTPError as exc:
            last = exc
            if exc.code in (400, 401, 403, 404):
                break
        except Exception as exc:
            last = exc
        finally:
            temp.unlink(missing_ok=True)
        if attempt + 1 < attempts:
            time.sleep(min(10.0, 0.5 * (2 ** attempt)))
    raise last if last else RuntimeError('не удалось скачать ' + url)


def load_state(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError, TypeError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    objects = data.get('objects') if isinstance(data.get('objects'), dict) else {}
    metadata = data.get('metadata') if isinstance(data.get('metadata'), dict) else {}
    return {'version': 1, 'metadata': metadata, 'objects': objects}


def save_state(path: Path, state: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name('.' + path.name + '.' + secrets.token_hex(4) + '.part')
    try:
        temp.write_text(json.dumps(state, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


class HiddenState:
    """Список скрытых рекомендаций с перечитыванием при изменении файла."""

    def __init__(self, path: Path):
        self.path = path
        self.lock = threading.Lock()
        self.signature: tuple[int, int] | None | object = object()
        self.values: frozenset[str] | None = None

    def signature_now(self) -> tuple[int, int] | None:
        try:
            stat = self.path.stat()
            return stat.st_mtime_ns, stat.st_size
        except OSError:
            return None

    def ids(self) -> frozenset[str]:
        signature = self.signature_now()
        with self.lock:
            if signature == self.signature and self.values is not None:
                return self.values
            if signature is None:
                self.values = frozenset()
                self.signature = signature
                return self.values
            try:
                data = json.loads(self.path.read_text(encoding='utf-8-sig'))
                if not isinstance(data, list):
                    raise ValueError('ожидался список')
                values = frozenset(str(item) for item in data
                                   if isinstance(item, (str, int)) and re.fullmatch('[0-9]{1,18}', str(item)))
            except (OSError, ValueError, TypeError):
                if self.values is None:
                    raise
                return self.values
            self.values = values
            self.signature = signature
            return values


def safe_rel(rel: str) -> PurePosixPath | None:
    if not rel or len(rel) > 500 or '\\' in rel or '\x00' in rel or ':' in rel:
        return None
    try:
        path = PurePosixPath(rel)
    except (TypeError, ValueError):
        return None
    if path.is_absolute() or len(path.parts) > 8 or any(part in ('', '.', '..') for part in path.parts):
        return None
    return path


def local_path(bucket: Path, rel: str) -> Path | None:
    safe = safe_rel(rel)
    if safe is None:
        return None
    path = bucket.joinpath(*safe.parts)
    try:
        if not path.resolve().is_relative_to(bucket.resolve()):
            return None
    except (OSError, ValueError):
        return None
    return path


def is_hidden_rel(rel: str, hidden: frozenset[str]) -> bool:
    safe = safe_rel(rel)
    if safe is None or len(safe.parts) != 2:
        return False
    kind, name = safe.parts
    if kind == 'tracks':
        return name in hidden
    if kind == 'lyrics':
        return PurePosixPath(name).stem in hidden
    return False


def collect_objects(list_bytes: bytes, readme: str, source: str = DEFAULT_SOURCE) -> dict[str, str]:
    """Вернуть относительный путь -> URL для всех объектов каталога."""
    if isinstance(list_bytes, str):
        list_bytes = list_bytes.encode('utf-8')
    data = json.loads(list_bytes.decode('utf-8-sig'))
    if not isinstance(data, dict) or not isinstance(data.get('sources'), list):
        raise ValueError('list_v2.json не содержит sources')
    base = source.rstrip('/') + '/'
    parsed = urlsplit(base)
    bucket_path = parsed.path.strip('/').split('/')
    bucket = bucket_path[-1] if bucket_path else ''
    if not parsed.netloc or not bucket:
        raise ValueError('некорректный адрес источника')
    pattern = re.compile(
        r'(?:(?:https?:)?//)?' + re.escape(parsed.netloc) + r'/' + re.escape(bucket) +
        r'/([^?\s"\'<>]+)(\?[^#\s"\'<>]+)?')
    objects: dict[str, str] = {}
    for src in data['sources']:
        if not isinstance(src, dict):
            continue
        for group in src.get('tracksStorages', []):
            if not isinstance(group, dict):
                continue
            for slot in group.get('trackIds', []):
                if isinstance(slot, dict):
                    rid = str(slot.get('id', ''))
                    version = slot.get('v')
                else:
                    rid = str(slot)
                    version = None
                if not re.fullmatch('[0-9]{1,18}', rid):
                    continue
                rel = 'tracks/' + rid
                if rel not in objects:
                    query = ''
                    if version not in (None, ''):
                        version = str(version)
                        if re.fullmatch('[A-Za-z0-9._-]{1,32}', version):
                            query = '?v=' + quote(version)
                    objects[rel] = base + rel + query

    def scan(text: str) -> None:
        for match in pattern.finditer(text):
            rel = match.group(1)
            query = match.group(2) or ''
            if '%' in rel or '%' in query or safe_rel(rel) is None:
                continue
            objects.setdefault(rel, base + rel + query)

    scan(json.dumps(data, ensure_ascii=False))
    scan(readme)
    return objects


def remove_hidden_files(bucket: Path, hidden: frozenset[str]) -> int:
    removed = 0
    for rid in hidden:
        if not re.fullmatch('[0-9]{1,18}', rid):
            continue
        for folder, patterns in (
                (bucket / 'tracks', (rid, '.' + rid + '.*')),
                (bucket / 'lyrics', (rid + '.*', '.' + rid + '.*'))):
            try:
                if not folder.is_dir() or folder.is_symlink():
                    continue
                for pattern in patterns:
                    for path in folder.glob(pattern):
                        try:
                            if path.is_symlink() or not path.is_file():
                                continue
                            if not path.resolve().is_relative_to(bucket.resolve()):
                                continue
                            path.unlink()
                            removed += 1
                        except OSError:
                            pass
            except OSError:
                pass
    return removed


def _download_one(rel: str, url: str, bucket: Path, hidden: HiddenState,
                  timeout: float, attempts: int) -> tuple[str, str, int, str | None, str | None]:
    try:
        if is_hidden_rel(rel, hidden.ids()):
            return 'hidden', rel, 0, None, None
    except Exception as exc:
        return 'failed', rel, 0, None, 'не прочитан список скрытых: ' + str(exc)
    target = local_path(bucket, rel)
    if target is None:
        return 'failed', rel, 0, None, 'недопустимый путь'
    try:
        size, etag = download_file(url, target, timeout=timeout, attempts=attempts,
                                   min_size=TRACK_MIN_SIZE if rel.startswith('tracks/') else 1)
        try:
            now_hidden = is_hidden_rel(rel, hidden.ids())
        except Exception:
            now_hidden = False
        if now_hidden:
            target.unlink(missing_ok=True)
            return 'hidden', rel, size, etag, None
        return 'ok', rel, size, etag, None
    except Exception as exc:
        return 'failed', rel, 0, None, str(exc)


def _write_metadata(target: Path, data: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_name('.' + target.name + '.' + secrets.token_hex(4) + '.part')
    try:
        temp.write_bytes(data)
        os.replace(temp, target)
    finally:
        temp.unlink(missing_ok=True)


def sync_once(bucket: Path, hidden_path: Path, state_path: Path,
              source: str = DEFAULT_SOURCE, workers: int = 4, refresh: bool = False,
              dry_run: bool = False, limit: int = 0, retries: int = 4,
              timeout: float = 80, log=log_default) -> dict:
    bucket = Path(bucket)
    hidden_path = Path(hidden_path)
    state_path = Path(state_path)
    hidden = HiddenState(hidden_path)
    hidden_ids = hidden.ids()
    state = load_state(state_path)
    metadata_state = state['metadata']
    metadata: dict[str, bytes] = {}
    base = source.rstrip('/') + '/'
    for name in ('README.md', 'list_v2.json'):
        target = bucket / name
        old = metadata_state.get(name) if isinstance(metadata_state.get(name), dict) else {}
        etag = old.get('etag') if old and target.is_file() else None
        try:
            data, new_etag, _ = fetch_bytes(base + name, etag=etag, timeout=60)
        except Exception as exc:
            if target.is_file():
                log('Не удалось обновить ' + name + ': ' + str(exc) + '. Использую локальную копию.')
                data = target.read_bytes()
                new_etag = old.get('etag')
            else:
                raise
        if data is None:
            data = target.read_bytes()
        if name == 'list_v2.json':
            check = json.loads(data.decode('utf-8-sig'))
            if not isinstance(check, dict) or not isinstance(check.get('sources'), list):
                raise ValueError('list_v2.json повреждён')
        if not dry_run:
            if not target.is_file() or target.read_bytes() != data:
                _write_metadata(target, data)
            metadata_state[name] = {'etag': new_etag or '', 'size': len(data)}
        metadata[name] = data
    objects = collect_objects(
        metadata['list_v2.json'],
        metadata['README.md'].decode('utf-8-sig'),
        source=base)
    removed = 0 if dry_run else remove_hidden_files(bucket, hidden_ids)
    if removed:
        log('Удалено скрытых объектов: ' + str(removed))
    for rel in list(state['objects']):
        if is_hidden_rel(rel, hidden_ids):
            state['objects'].pop(rel, None)
    if not dry_run:
        save_state(state_path, state)
    tasks: list[tuple[str, str]] = []
    skipped = hidden_objects = unverified = 0
    order = {'tracks': 0, 'lyrics': 1, 'covers': 2}
    for rel in sorted(objects, key=lambda value: (order.get(value.split('/', 1)[0], 3), value)):
        if is_hidden_rel(rel, hidden_ids):
            hidden_objects += 1
            continue
        target = local_path(bucket, rel)
        if target is None:
            continue
        url = objects[rel]
        entry = state['objects'].get(rel) if isinstance(state['objects'].get(rel), dict) else None
        if not refresh and target.is_file() and not target.is_symlink():
            if entry and entry.get('url') == url:
                expected = entry.get('size')
                if not expected or target.stat().st_size == expected:
                    skipped += 1
                    continue
            if not entry:
                unverified += 1
                skipped += 1
                continue
        tasks.append((rel, url))
    if limit > 0:
        tasks = tasks[:limit]
    log(f'Объектов: {len(objects)}; скрытых: {hidden_objects}; уже есть: {skipped}; '
        f'к загрузке: {len(tasks)}; без записи в manifest: {unverified}')
    summary = {'objects': len(objects), 'downloaded': 0, 'skipped': skipped,
               'hidden': hidden_objects, 'removed': removed, 'failed': 0,
               'bytes': 0, 'errors': []}
    if dry_run:
        log('dry-run: файлы не изменяются')
        return summary
    if not tasks:
        save_state(state_path, state)
        log('Готово: новых объектов нет.')
        return summary
    completed = 0
    last_save = time.monotonic()
    with ThreadPoolExecutor(max_workers=max(1, min(32, workers))) as pool:
        futures = {
            pool.submit(_download_one, rel, url, bucket, hidden, timeout, retries): (rel, url)
            for rel, url in tasks
        }
        for future in as_completed(futures):
            rel, url = futures[future]
            status, name, size, etag, error = future.result()
            completed += 1
            if status == 'ok':
                state['objects'][name] = {'url': url, 'size': size, 'etag': etag or ''}
                summary['downloaded'] += 1
                summary['bytes'] += size
            elif status == 'hidden':
                state['objects'].pop(name, None)
                summary['hidden'] += 1
            else:
                summary['failed'] += 1
                if len(summary['errors']) < 50:
                    summary['errors'].append((name, error or 'ошибка'))
                log('Ошибка ' + name + ': ' + (error or 'неизвестно'))
            if completed % 25 == 0 or time.monotonic() - last_save >= 5:
                save_state(state_path, state)
                last_save = time.monotonic()
            if completed % 50 == 0 or completed == len(tasks):
                log(f'{completed}/{len(tasks)}; скачано {summary["downloaded"]}; '
                    f'ошибок {summary["failed"]}; {summary["bytes"] / 1024 ** 3:.2f} ГиБ')
    save_state(state_path, state)
    log(f'Готово: скачано {summary["downloaded"]}, пропущено {summary["skipped"]}, '
        f'скрыто {summary["hidden"]}, ошибок {summary["failed"]}.')
    if summary['errors']:
        log('Повторите запуск позже: ошибки скачаются заново.')
    return summary


def _wait_for_change(hidden: HiddenState, seconds: float,
                     stop: threading.Event | None = None) -> bool:
    before = hidden.signature_now()
    deadline = time.monotonic() + max(0, seconds)
    while time.monotonic() < deadline:
        if stop is not None and stop.is_set():
            return False
        time.sleep(min(1.0, max(0.05, deadline - time.monotonic())))
        if hidden.signature_now() != before:
            return True
    return hidden.signature_now() != before


def sync_forever(bucket: Path, hidden_path: Path, state_path: Path,
                 source: str = DEFAULT_SOURCE, workers: int = 1, refresh: bool = False,
                 limit: int = 0, retries: int = 2, timeout: float = 45,
                 interval: float = 60, stop: threading.Event | None = None,
                 log=log_default) -> None:
    """Постепенно зеркалировать каталог, пока служба работает.

    Полный проход выполняется в фоне: новые объекты, появившиеся в каталоге,
    подхватываются при следующем обходе, а возвращённые из скрытых треки
    скачиваются заново. ``stop`` позволяет штатно завершить фоновый поток.
    """
    hidden = HiddenState(hidden_path)
    while stop is None or not stop.is_set():
        before = hidden.signature_now()
        try:
            sync_once(bucket, hidden_path, state_path, source, workers=workers,
                      refresh=refresh, limit=limit, retries=retries,
                      timeout=timeout, log=log)
        except Exception as exc:
            log('Локальный S3. Проход не удался: ' + str(exc))
        if stop is not None and stop.is_set():
            break
        if hidden.signature_now() != before:
            continue
        if _wait_for_change(hidden, interval, stop):
            continue


def start_background(log, bucket: Path, hidden_path: Path, state_path: Path,
                     source: str = DEFAULT_SOURCE, **options) -> threading.Thread:
    """Запустить наполнение локального S3 в фоновом потоке службы."""
    stop = threading.Event()
    thread = threading.Thread(
        target=sync_forever, name='local-s3-fill', daemon=True,
        args=(bucket, hidden_path, state_path, source),
        kwargs={**options, 'stop': stop, 'log': log})
    thread.stop_event = stop
    thread.start()
    return thread


def main(argv: list[str] | None = None) -> int:
    default_bucket, default_hidden, default_state = default_paths()
    parser = argparse.ArgumentParser(
        description='Наполнить локальный S3 объектами внешнего каталога F_ckCensor.',
        formatter_class=argparse.ArgumentDefaultsHelpFormatter)
    parser.add_argument('--source', default=DEFAULT_SOURCE, help='адрес внешнего S3-каталога')
    parser.add_argument('--bucket', type=Path, default=default_bucket, help='папка локального бакета')
    parser.add_argument('--hidden', type=Path, default=default_hidden, help='recommendations-hidden.json')
    parser.add_argument('--state', type=Path, default=default_state, help='файл manifest этого скрипта')
    parser.add_argument('--workers', type=int, default=4, help='одновременных загрузок')
    parser.add_argument('--retries', type=int, default=4, help='попыток на один объект')
    parser.add_argument('--timeout', type=float, default=80, help='таймаут чтения, секунд')
    parser.add_argument('--interval', type=float, default=60, help='пауза между проходами в --watch')
    parser.add_argument('--watch', action='store_true', help='следить за новыми и возвращёнными объектами')
    parser.add_argument('--dry-run', action='store_true', help='только показать план, ничего не скачивать')
    parser.add_argument('--refresh', action='store_true', help='перекачать объекты даже при наличии в manifest')
    parser.add_argument('--limit', type=int, default=0, help='скачать не больше N объектов за проход')
    args = parser.parse_args(argv)
    if args.workers < 1 or args.retries < 1 or args.limit < 0:
        parser.error('workers и retries должны быть больше нуля; limit не может быть отрицательным')
    if not args.watch:
        summary = sync_once(args.bucket, args.hidden, args.state, args.source,
                            workers=args.workers, refresh=args.refresh, dry_run=args.dry_run,
                            limit=args.limit, retries=args.retries, timeout=args.timeout)
        return 1 if summary['failed'] else 0
    hidden = HiddenState(args.hidden)
    try:
        while True:
            before = hidden.signature_now()
            try:
                sync_once(args.bucket, args.hidden, args.state, args.source,
                          workers=args.workers, refresh=args.refresh, dry_run=args.dry_run,
                          limit=args.limit, retries=args.retries, timeout=args.timeout)
            except Exception as exc:
                print('Проход не удался: ' + str(exc), file=sys.stderr, flush=True)
            if hidden.signature_now() != before:
                continue
            if _wait_for_change(hidden, args.interval):
                continue
    except KeyboardInterrupt:
        print('Остановлено.', flush=True)
        return 0


if __name__ == '__main__':
    raise SystemExit(main())
