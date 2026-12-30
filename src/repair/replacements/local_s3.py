"""S3 для импорта в личную медиатеку. Служба читает объекты с диска."""
import json
import os
import re
import secrets
import subprocess
import time

import registry

ROOT = registry.ROOT
BASE = ROOT.parent / 'Storage'
BUCKET = BASE / 's3-1030490'
KEY = ROOT / 'storage.key'
EXE = ROOT.parent / 'Tools' / 'rclone.exe'
ADDRESS = '127.0.0.1:49839'
DISABLED_FILE = 'no-local-s3'


def enabled():
    """Локальный S3 можно выключить пустым файлом-выключателем в Replacements."""
    try:
        return not (ROOT / DISABLED_FILE).exists()
    except OSError:
        return True


def credentials():
    if not KEY.exists():
        with KEY.open('x', encoding='utf-8') as f:
            json.dump(dict(endpoint='http://' + ADDRESS, bucket=BUCKET.name,
                           region='us-east-1', accessKey='spotify-local',
                           secretKey=secrets.token_hex(24)), f, indent=2)
    config = json.loads(KEY.read_text(encoding='utf-8'))
    if config['accessKey'] != 'spotify-local' or not re.fullmatch('[a-f0-9]{48}', config['secretKey']):
        raise ValueError('Некорректный ключ локального S3')
    return config


class Server:
    """Процесс принадлежит службе замен и живёт вместе с ней."""
    def __init__(self, log):
        self.log = log
        self.proc = None
        self.retry = 0

    def poll(self):
        if self.proc is not None:
            if self.proc.poll() is None:
                return
            self.log('Локальный S3 остановлен. Код ' + str(self.proc.returncode))
            self.proc = None
            self.retry = time.monotonic() + 60
        if time.monotonic() < self.retry:
            return
        self.retry = time.monotonic() + 120
        try:
            (BUCKET / 'tracks').mkdir(parents=True, exist_ok=True)
            if not EXE.is_file():
                self.log('Нет rclone.exe. Папка локальной медиатеки доступна напрямую.')
                self.retry = time.monotonic() + 3600
                return
            cfg = credentials()
            env = {k:v for k,v in os.environ.items() if not k.upper().startswith('RCLONE_')}
            # Ключ не попадает в командную строку, клиент Spotify или журналы.
            env['RCLONE_AUTH_KEY'] = '"'+cfg['accessKey']+','+cfg['secretKey']+'"'
            self.proc = subprocess.Popen(
                [str(EXE), 'serve', 's3', str(BASE), '--config', 'NUL', '--addr', ADDRESS,
                 '--dir-cache-time', '3s', '--vfs-cache-mode', 'off', '--no-modtime'],
                env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW)
            self.log('Запуск локального S3 на '+ADDRESS)
        except (OSError, ValueError, KeyError) as e:
            self.log('Локальный S3 не запущен. '+type(e).__name__)

    def close(self):
        if self.proc is not None and self.proc.poll() is None:
            self.proc.terminate()
            self.proc.wait(timeout=5)


def regular(path):
    try:
        # Не следуем за ссылками и точками соединения при чтении личной библиотеки.
        return (path.is_file() and not path.is_symlink() and
                path.resolve() == ROOT.parent.resolve() / path.relative_to(ROOT.parent))
    except (OSError, ValueError, RuntimeError):
        return False


def track(rid):
    if not enabled():
        return None
    if not isinstance(rid, str) or not re.fullmatch('[0-9]{1,18}', rid):
        return None
    path = BUCKET / 'tracks' / rid
    try:
        if regular(path) and 4096 < path.stat().st_size <= 120*1024*1024:
            return path
    except OSError:
        pass
    return None


def remove_track(rid):
    """Удалить импорт трека и его текста из локального S3.

    Скрытая рекомендация не должна оставаться в зеркале. Обложки общие для
    альбомов, поэтому их не трогаем. Возвращает True, если что-то удалено.
    """
    if not isinstance(rid, str) or not re.fullmatch('[0-9]{1,18}', rid):
        return False
    removed = False
    for folder, patterns in (
            (BUCKET / 'tracks', (rid, '.' + rid + '.*')),
            (BUCKET / 'lyrics', (rid + '.*', '.' + rid + '.*'))):
        try:
            if not folder.is_dir() or folder.is_symlink():
                continue
            for pattern in patterns:
                for path in folder.glob(pattern):
                    try:
                        if regular(path) and path.is_file():
                            path.unlink()
                            removed = True
                    except OSError:
                        pass
        except OSError:
            pass
    return removed


def catalog_stamp():
    if not enabled():
        return (None, None)
    result = []
    for name in ('list_v2.json', 'README.md'):
        path = BUCKET / name
        try:
            st = path.stat() if regular(path) else None
            result.append((st.st_mtime_ns, st.st_size) if st else None)
        except OSError:
            result.append(None)
    return tuple(result)


def catalog(stamp, previous):
    if not stamp[0]:
        return {}
    if any(item and item[1] > 32*1024*1024 for item in stamp):
        raise ValueError('Слишком большой каталог')
    raw = json.loads((BUCKET / 'list_v2.json').read_text(encoding='utf-8-sig'))
    table = (BUCKET / 'README.md').read_text(encoding='utf-8-sig') if stamp[1] else ''
    # Шаблон URL из импортированного файла никогда не выполняется.
    for source in raw['sources']:
        details = source.setdefault('tracks', {})
        for group in source.get('tracksStorages', []):
            group['urlTemplate'] = registry.S3
            for slot in group.get('trackIds', []):
                key = str(slot.get('id') if isinstance(slot, dict) else slot)
                old = previous.get(key)
                if old and key not in details:
                    details[key] = dict(title=old['title'], artists=[{'name':old['artist']}],
                                        durationMs=old['ms'])
    rows = registry.parse(raw, table, s3=True)
    if any(not 0 <= t['ms'] <= 86400000 for t in rows.values()) or stamp != catalog_stamp():
        raise ValueError('Каталог ещё импортируется')
    return rows


def merged(upstream, local):
    if not local:
        return upstream
    return dict(upstream, catalogSource='s3', githubRows=registry.github_rows(upstream),
                rows={**upstream.get('rows', {}), **local}, localCount=len(local))
