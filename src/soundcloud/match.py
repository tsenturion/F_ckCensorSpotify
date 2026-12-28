"""Автоматическая сверка списка Spotify с публичными карточками SoundCloud."""
import csv
import io
import json
import msvcrt
import re
import sys
import time
import unicodedata
from datetime import datetime, timedelta
from html import escape
from pathlib import Path
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))
from catalog import ROOT, LIBRARY, RESULTS, URL, read, write, query, lookup, card

INPUT = ROOT / 'spotify.json'
OUTPUT = LIBRARY / 'SoundCloud'
LOGS = ROOT / 'Logs'
TITLES = {'confirmed': 'Подтверждено вами', 'close': 'Близкие совпадения', 'maybe': 'Нужна проверка',
          'other': 'Другие версии', 'missing': 'Без совпадения'}
LABELS = {'confirmed': 'Подтверждено', 'close': 'Совпадают данные', 'maybe': 'Проверить',
          'other': 'Другая версия', 'missing': 'Не найдено'}
DAY = 86400

def log(message):
    now = datetime.now()
    LOGS.mkdir(exist_ok=True)
    with (LOGS / now.strftime('%Y-%m-%d.log')).open('a', encoding='utf-8') as fp:
        print(now.strftime('%H:%M:%S'), message, file=fp)

def clean_logs():
    cutoff = (datetime.now() - timedelta(days=30)).strftime('%Y-%m-%d.log')
    for path in LOGS.glob('????-??-??.log'):
        if path.name <= cutoff and re.fullmatch(r'\d{4}-\d{2}-\d{2}\.log', path.name):
            path.unlink(missing_ok=True)

def norm(value):
    value = unicodedata.normalize('NFKC', value).casefold().replace('ё', 'е')
    return ' '.join(re.findall(r'[^\W_]+', value))

def parts(name):
    artist, sep, title = name.partition(' — ')
    return (artist, title) if sep else ('', name)

def base(title):
    return re.sub(r'\s*(?:\((?:feat|prod|ft)\..*?\)|- Prod\..*|\.(?:mp3|wav|flac)$)', '', title, flags=re.I).strip()

def variants(name):
    artist, title = parts(name)
    requests = [query(name), (artist.split(', ')[0] + ' ' + base(title)).strip()]
    if len(norm(base(title))) >= 7:
        requests.append(base(title))
    return list(dict.fromkeys(q for q in requests if q and not q.startswith('spotify:')))

def auto_pick(name, info, items):
    """Строгий подбор для новых треков. Не подменяем запись по одной длительности."""
    artist, title = parts(name)
    primary = norm(artist.split(', ')[0])
    artists = sorted({norm(a) for a in artist.split(', ') if norm(a)}, key=len, reverse=True)
    key = norm(base(title))
    if not primary or not key or not info.get('ms'):
        return None
    valid = []
    for item in items:
        delta = abs(item['ms'] - info['ms'])
        if delta > 2000 or item.get('policy') in ('BLOCK', 'SNIP'):
            continue
        words = norm(base(item['title']))
        # Допускаем перестановку исполнителей, сохраняя все обозначения версии.
        padded = ' ' + words + ' '
        if ' ' + key + ' ' not in padded:
            continue
        rest = padded.replace(' ' + key + ' ', ' ', 1)
        if norm(item['user']) != primary and ' ' + primary + ' ' not in rest:
            continue
        for credit in artists:
            rest = rest.replace(' ' + credit + ' ', ' ')
        if any(word not in ('feat', 'ft', 'featuring', 'x') for word in rest.split()):
            continue
        valid.append(((item['download'], item['verified'], -delta, item.get('plays', 0)), item))
    return max(valid, key=lambda x: x[0])[1] if valid else None

def alternative(name, t):
    artist, title = parts(name)
    words = ' ' + norm(t['title']) + ' '
    version = r'\b(remix|ремикс|mash|mashup|slowed|slow|speed up|sped up|nightcore|edit)\b'
    return (t['download'] and t['policy'] not in ('BLOCK', 'SNIP') and
            ' ' + norm(artist.split(', ')[0]) + ' ' in words and
            ' ' + norm(base(title)) + ' ' in words and re.search(version, words)
            and not re.search(version, norm(title)))

def select(name, info, row, choices):
    choice = choices.get(name, {})
    rejected = set(choice.get('rejected', []))
    items = [t for t in row.get('items', []) if URL.fullmatch(t.get('url', ''))
             and t['url'].rstrip('/') not in rejected]
    manual = next((t for t in items if t['url'] == choice.get('url')), None)
    if manual and choice.get('kind') == 'confirmed':
        return 'confirmed', manual, choice.get('note', '')
    auto = auto_pick(name, info, items)
    if rejected:
        if auto:
            return 'maybe', auto, 'Новый вариант после отклонения предыдущей ссылки.'
        return 'missing', None, 'Неверная публикация исключена. Поиск нужной версии продолжится автоматически.'
    if auto:
        return 'close', auto, ''
    title = norm(base(parts(name)[1]))
    if len(title) >= 8 and info.get('ms'):
        for t in items:
            if (norm(t['title']) == title and abs(t['ms'] - info['ms']) <= 600
                    and t['policy'] not in ('SNIP', 'BLOCK')):
                return 'maybe', t, 'Название и длительность совпадают. Исполнитель не подтверждён.'
    return 'missing', None, (row.get('reason') or ('Подходящая публикация пока не найдена.'
                            if row.get('checked') else 'Ожидает проверки SoundCloud.'))

def update(meta, db, choices):
    now = int(time.time())
    api = None
    errors = 0
    total = 0
    for name, info in meta.items():
        old = db.get(name, {})
        kind, current, _ = select(name, info, old, choices)
        if now - old.get('checked', 0) < (14 if kind in ('confirmed', 'close') else 3) * DAY:
            continue
        if name.startswith('spotify:') or not variants(name):
            continue
        try:
            if api is None:
                from soundcloud import SoundCloud
                api = SoundCloud()
            items = {}
            queries = []
            fresh = None
            if current:
                # Сверяем только сведения открытой карточки, аудиопоток не нужен.
                try:
                    fresh = card(api.resolve(current['url']))
                except Exception as exc:
                    if getattr(getattr(exc, 'response', None), 'status_code', 0) != 404:
                        raise
                    fresh = None
                if fresh:
                    items[fresh['url']] = fresh
                time.sleep(1)
            rejected = set(choices.get(name, {}).get('rejected', []))
            if not fresh or (kind != 'confirmed' and (kind != 'close' or not fresh['download'])):
                for words in variants(name):
                    for item in lookup(api, words, limit=50):
                        if item['url'].rstrip('/') in rejected:
                            continue
                        items[item['url']] = item
                    queries.append(words)
                    time.sleep(1)
                    if auto_pick(name, info, items.values()) or (kind == 'close' and fresh):
                        break
            row = dict(items=list(items.values()), queries=queries, checked=now)
            _, best, _ = select(name, info, row, choices)
            extras = {}
            for extra in ([] if rejected else old.get('extras', [])):
                url = extra['url']
                if not URL.fullmatch(url):
                    continue
                if url in items:
                    check = items[url]
                else:
                    try:
                        check = card(api.resolve(url))
                    except Exception as exc:
                        if getattr(getattr(exc, 'response', None), 'status_code', 0) != 404:
                            raise
                        check = None
                    time.sleep(1)
                if check and check['download'] and check['policy'] not in ('BLOCK', 'SNIP'):
                    extras[check['url']] = check
            for item in items.values():
                if not rejected and alternative(name, item):
                    extras[item['url']] = item
            row['extras'] = [t for t in extras.values() if t != best][:4]
            chosen = choices.get(name, {}).get('url')
            row['items'] = [t for t in items.values() if t == best or t['url'] == chosen]
            db[name] = row
            total += 1
            errors = 0
            write(RESULTS, json.dumps(db, ensure_ascii=False))
        except Exception as exc:
            # Не записываем в журнал адрес запроса, данные сеанса и имена песен.
            status = getattr(getattr(exc, 'response', None), 'status_code', None)
            log(f'Ошибка запроса {type(exc).__name__}, код {status}. Сохранён предыдущий результат.')
            errors += 1
            if errors >= 3 or status in (401, 403, 429):
                break
    if total:
        log(f'Повторно или впервые проверено треков {total}.')

def duration(ms):
    if not ms:
        return '—'
    minutes, seconds = divmod(round(ms / 1000), 60)
    return f'{minutes}:{seconds:02}'

def search(name):
    return 'https://soundcloud.com/search/sounds?q=' + quote(query(name), safe='')

def link(url, label, style=''):
    return (f'<a class="{style}" href="{escape(url)}" target="_blank" '
            f'rel="noopener noreferrer">{escape(label)}</a>')

def render_row(name, info, kind, t, note, checked):
    artist, title = parts(name)
    title_box = (f'<div><strong>{escape(title)}</strong><span>{escape(artist)}</span>'
                 f'<small>Spotify · {duration(info["ms"])} · {escape(info.get("album") or "Без альбома")}</small></div>')
    result = ''
    action = link(search(name), 'Поиск ↗')
    flag = ''
    if t:
        verified = ' · аккаунт подтверждён' if t['verified'] else ''
        if t['policy'] in ('BLOCK', 'SNIP'):
            flag = 'Воспроизведение ограничено'
        else:
            flag = 'Скачивание включено' if t['download'] else 'Скачивание недоступно'
        result = (f'<strong>{escape(t["title"])}</strong><span>{escape(t["user"])}{verified}</span>'
                  f'<small>SoundCloud · {duration(t["ms"])} · {flag}</small>')
        action = link(t['url'], 'Открыть ↗', 'go') + action
    if checked and time.time() - checked > DAY * (14 if kind in ('confirmed', 'close') else 3):
        note = (note + ' Данные требуют обновления.').strip()
    if note:
        result += f'<span class="note">{escape(note)}</span>'
    return (f'<article data-kind="{kind}" data-download="{int(bool(t and t["download"]))}">'
            f'{title_box}<div>{result}</div><div class="status">{LABELS[kind]}</div>'
            f'<div class="actions">{action}</div></article>')

def csv_cell(text):
    if isinstance(text, str) and text.lstrip().startswith(('=', '+', '-', '@')):
        return "'" + text
    return text

def render(meta, db, choices):
    rows = []
    links = []
    sources = {}
    extras = []
    buf = io.StringIO(newline='')
    csvout = csv.writer(buf, quoting=csv.QUOTE_ALL)
    csvout.writerow(['title', 'artist', 'album', 'duration (ms)'])
    counts = dict.fromkeys(TITLES, 0)
    dates = []
    downloads = 0
    for name, info in meta.items():
        artist, title = parts(name)
        csvout.writerow([csv_cell(field) for field in (title, artist, info.get('album'), info['ms'] or '')])
        record = db.get(name, {})
        kind, item, note = select(name, info, record, choices)
        for extra in ([] if choices.get(name, {}).get('rejected') else record.get('extras', [])):
            if extra.get('download') and URL.fullmatch(extra['url']) and item != extra:
                extras.append((name, extra))
        counts[kind] += 1
        checked = record.get('checked', 0)
        if checked:
            dates.append(checked)
        rows.append(render_row(name, info, kind, item, note, checked))
        if item and item['download']:
            downloads += 1
        sources[name] = 'SoundCloud · ' + LABELS[kind] + (' · ' + item['url'] if item else '')
        links.append((kind, name, item, note))
    plain = []
    for group, text in TITLES.items():
        if not counts[group]:
            continue
        plain.extend([f'{text.upper()} · {counts[group]}', ''])
        for kind, name, item, note in links:
            if kind != group:
                continue
            fields = [name, sources[name]]
            if item:
                status = 'скачивание включено' if item['download'] else 'скачивание недоступно'
                fields.extend([item['title'], item['user'], duration(item['ms']), status])
            else:
                fields.append('Поиск · ' + search(name))
            if note:
                fields.append(note)
            plain.append(' | '.join(' '.join(s.split()) for s in fields))
        plain.append('')
    additional = ''
    if extras:
        heading = f'Обработки с включённым скачиванием · {len(extras)}'
        plain.extend([heading.upper(), 'Эти публикации отличаются от запрошенных записей.', ''])
        additional = (f'<details><summary>{heading}</summary>'
                      '<p>Другие версии. Не учитываются в совпадениях и счётчике скачивания основного списка.</p>')
        for name, extra in extras:
            title = extra['title']
            ms = duration(extra['ms'])
            additional += (f'<div class="extra"><strong>{escape(name)}</strong>'
                           + link(extra['url'], title + ' · ' + ms + ' ↗') + '</div>')
            plain.append(f'{name} | SoundCloud · обработка · {extra["url"]} | {" ".join(title.split())} · {ms}')
        additional += '</details>'
    template = (ROOT / 'report.html').read_text(encoding='utf-8')
    fields = dict(counts, all=len(meta), download=downloads, rows='\n'.join(rows), extras=additional,
                  date=datetime.fromtimestamp(max(dates)).strftime('%d.%m.%Y в %H:%M') if dates else 'ожидается')
    html = re.sub(r'\{\{(\w+)\}\}', lambda m: str(fields[m[1]]), template)
    OUTPUT.mkdir(parents=True, exist_ok=True)
    write(RESULTS.with_name('sources.json'), json.dumps(sources, ensure_ascii=False))
    write(OUTPUT / 'Треки.html', html)
    write(OUTPUT / 'Ссылки.txt', '\ufeff' + '\r\n'.join(plain))
    write(OUTPUT / 'Soundiiz.csv', '\ufeff' + buf.getvalue())
    return counts, downloads

def run():
    clean_logs()
    with (ROOT / 'match.lock').open('a+b') as handle:
        handle.seek(0)
        try:
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            return
        db = read(RESULTS, {})
        choices = read(ROOT / 'choices.json', {})
        while True:
            meta = read(INPUT, None)
            if not isinstance(meta, dict):
                raise ValueError('Нет отчёта Spotify')
            render(meta, db, choices)
            update(meta, db, choices)
            if read(INPUT, None) != meta:
                continue
            counts, downloads = render(meta, db, choices)
            log(f'Список {len(meta)}, подтверждено {counts["confirmed"]}, совпадений {counts["close"]}, на проверку {counts["maybe"]}, '
                f'других версий {counts["other"]}, без совпадений {counts["missing"]}, '
                f'с разрешённым скачиванием {downloads}.')
            if read(INPUT, None) == meta:
                break

if __name__ == '__main__':
    try:
        run()
    except Exception as exc:
        log(f'Ошибка сверки {type(exc).__name__}, строка {exc.__traceback__.tb_lineno}.')
        raise
