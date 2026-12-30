"""Подготовка файлов модуля замен для установленного SpotifyModRepair и Spicetify."""
import json
import os
import secrets
import shutil
import sys
from pathlib import Path

SOURCE = Path(__file__).resolve().parent
REPLACEMENTS = SOURCE / 'replacements'
LOCAL = Path(os.environ['LOCALAPPDATA']) / 'SpotifyModRepair'
INSTALLED = LOCAL / 'Replacements'
APPDATA = Path(os.environ['APPDATA'])
EXTENSIONS = APPDATA / 'spicetify' / 'Extensions'
APP = APPDATA / 'spicetify' / 'CustomApps' / 'replacements'
LIVE = APPDATA / 'Spotify' / 'Apps' / 'xpui' / 'extensions'
RUNTIME = ['registry.py', 'service.py', 'local_s3.py', 'fill_local_s3.py', 'metadata_search.py', 'reference_audio.py',
           'replacements.css', 'README.md']

def install_seed(source, target):
    """Поставка нужна только до первой успешной синхронизации."""
    if target.exists():
        return
    seed = json.loads(source.read_text(encoding='utf-8-sig'))
    if not seed.get('rows'):
        raise ValueError('Нет данных в начальном реестре')
    with target.open('x', encoding='utf-8') as out:
        json.dump(seed, out, ensure_ascii=False, separators=(',', ':'))


def main():
    INSTALLED.mkdir(parents=True, exist_ok=True)
    EXTENSIONS.mkdir(parents=True, exist_ok=True)
    APP.mkdir(parents=True, exist_ok=True)
    for name in ('index.js', 'manifest.json'):
        shutil.copy2(REPLACEMENTS / 'app' / name, APP / name)
    key_file = INSTALLED / 'local.key'
    if not key_file.exists():
        key_file.write_text(secrets.token_hex(16), encoding='ascii')
    key = key_file.read_text(encoding='ascii').strip()
    if len(key) != 32 or any(c not in '0123456789abcdef' for c in key):
        raise SystemExit('local.key: ожидается 32 шестнадцатеричных символа')

    install_seed(REPLACEMENTS / 'registry.json', INSTALLED / 'registry.json')
    for name in RUNTIME:
        shutil.copy2(REPLACEMENTS / name, INSTALLED / name)
        print('установлен', name)

    css = (REPLACEMENTS / 'replacements.css').read_text(encoding='utf-8')
    client = (REPLACEMENTS / 'replacements.js').read_text(encoding='utf-8')
    client = client.replace('__CSS__', json.dumps(css, ensure_ascii=False)).replace('__LOCAL_KEY__', key)
    if '__CSS__' in client or '__LOCAL_KEY__' in client:
        raise SystemExit('В replacements.js остались подстановочные метки')
    for target in (INSTALLED / 'replacements.js', EXTENSIONS / 'replacements.js'):
        target.write_text(client, encoding='utf-8')
        print('собран', target)

    # Отчёт о медиатеке принимает локальный мост SpotifyModRepair на 49837,
    # у него отдельный ключ export.key. У модуля замен на 49838 — local.key.
    export_key_file = LOCAL / 'export.key'
    if not export_key_file.exists():
        export_key_file.write_text(secrets.token_hex(16), encoding='ascii')
    export_key = export_key_file.read_text(encoding='ascii').strip()
    if len(export_key) != 32 or any(c not in '0123456789abcdef' for c in export_key):
        raise SystemExit('export.key: ожидается 32 шестнадцатеричных символа')
    tracker = (SOURCE / 'unavailable-tracks.js').read_text(encoding='utf-8')
    tracker = tracker.replace('__LOCAL_KEY__', export_key)
    if '__LOCAL_KEY__' in tracker:
        raise SystemExit('В unavailable-tracks.js осталась подстановочная метка')
    target = EXTENSIONS / 'unavailable-tracks.js'
    target.write_text(tracker, encoding='utf-8')
    print('собран', target)
    if LIVE.is_dir():
        for name, content in [('replacements.js', client), ('unavailable-tracks.js', tracker)]:
            (LIVE / name).write_text(content, encoding='utf-8')
            print('обновлён живой интерфейс', LIVE / name)

    exe = SOURCE / 'SpotifyModRepair.exe'
    installed_exe = LOCAL / 'SpotifyModRepair.exe'
    try:
        shutil.copy2(exe, installed_exe)
        print('установлен', installed_exe.name)
    except PermissionError:
        print('Исполняемый файл занят. Остановите старый SpotifyModRepair.')
        return 1
    return 0

if __name__ == '__main__':
    sys.exit(main())
