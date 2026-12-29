"""Локальный указатель замен. Из внешней базы читаются только описания и версии."""
import html
import json
import re
import time
import unicodedata
import urllib.request
from urllib.error import HTTPError
from pathlib import Path
from datetime import datetime

ROOT = Path(__file__).resolve().parent
INDEX = ROOT / 'registry.json'
BASE = 'https://raw.githubusercontent.com/fcensor-data/FkCensorData/main/'
REPOS = 'https://api.github.com/users/fcensor-data/repos?per_page=100&sort=pushed'
MATCHES = 'https://raw.githubusercontent.com/Kochan29k/spotify-anticensor-addons/main/data/spotify-matches.json'
INTERVAL = 600

def load(path, default):
    return json.loads(path.read_text(encoding='utf-8-sig')) if path.exists() else default

def store(path, value):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    tmp.replace(path)

def norm(s):
    s = unicodedata.normalize('NFKC', s or '').casefold().replace('ё','е')
    return ' '.join(re.findall(r'[^\W_]+', s))

def song(s):
    return norm(re.sub(r'\s*[\[(](?:feat\.?|ft\.?|prod\.?)\s[^)\]]+[\])]', '', s, flags=re.I))

def credits(s):
    return set(filter(None, (norm(x) for x in re.split(r', | & | feat\.? | ft\.? | × ', s, flags=re.I))))

def identity(t):
    return song(t['title']), tuple(sorted(credits(t['artist'])))

def fetch(url, etag=None):
    headers = {'User-Agent':'SpotifyModRepair-Metadata/1.0', 'Cache-Control':'no-cache'}
    if etag:
        headers['If-None-Match'] = etag
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers),timeout=14) as r:
            data = r.read(4_000_001)
            if len(data)>4_000_000:
                raise ValueError('Ответ слишком большой')
            return data.decode('utf-8-sig'), r.headers.get('ETag')
    except HTTPError as e:
        if e.code == 304 and etag:
            return None, etag
        raise

def parse(raw, table):
    names = {}
    for row in table.split('## Подменяемые альбомы',1)[0].splitlines():
        item = re.search(r'\[((?:\\.|[^\]\\])+)\]\(https://music\.yandex\.ru/track/(\d+)\)',row)
        if not item:
            continue
        artists = re.findall(r'\[([^\]]+)\]\(https://music\.yandex\.ru/artist/\d+\)',row)
        if artists:
            names[item[2]] = (item[1], ', '.join(artists))
    tracks = {}
    for source in raw['sources']:
        details = source.get('tracks',{})
        for group in source.get('tracksStorages',[]):
            bucket = re.search(r'fcensor-data/([a-zA-Z0-9._-]+)/',group.get('urlTemplate',''))
            for slot in group.get('trackIds',[]):
                info = slot if isinstance(slot,dict) else {'id':slot}
                key = str(info.get('id',''))
                if not key.isdecimal():
                    continue
                meta = details.get(key,{})
                title, artist = names.get(key,('',''))
                title = title or meta.get('title','')
                artist = artist or ', '.join(a.get('name','') for a in meta.get('artists',[]))
                if not title or not artist:
                    continue
                tracks[key] = dict(title=html.unescape(title.replace('\\',''))[:300],
                    artist=html.unescape(artist.replace('\\',''))[:500],
                    ms=int(info.get('durationMs') or meta.get('durationMs') or 0),
                    v=str(info.get('v') or '1')[:32],bucket=bucket[1] if bucket else '',
                    versioned=bool(info.get('v')))
    if not tracks:
        raise ValueError('Не найдены названия записей')
    ids={str(i.get('id') if isinstance(i,dict) else i) for src in raw['sources']
         for group in src.get('tracksStorages',[]) for i in group.get('trackIds',[])}
    if tracks.keys()!=ids:
        raise ValueError('Неполный список названий')
    return tracks

def error_text(exc):
    if isinstance(exc, HTTPError):
        return f'HTTP {exc.code}'
    if isinstance(exc, (TimeoutError, urllib.error.URLError)):
        return 'Нет соединения или истекло время ожидания'
    if isinstance(exc, json.JSONDecodeError):
        return 'Некорректный JSON'
    if isinstance(exc, ValueError) and str(exc).startswith(('Неполный', 'Подозрительно', 'Не найдены')):
        return str(exc)
    return 'Ошибка проверки (' + type(exc).__name__ + ')'


def parse_repos(payload, previous):
    repos = {r['name']: r['pushed_at'] for r in json.loads(payload)
             if re.fullmatch(r'FkCensorData(?:_\d+)?', r['name'])}
    if 'FkCensorData' not in repos or len(repos) < len(previous)*.8 or not all(
            isinstance(stamp, str) and stamp for stamp in repos.values()):
        raise ValueError('Неполный список хранилищ')
    return repos


def parse_matches(payload, previous):
    data = json.loads(payload)
    if not isinstance(data, list) or not 0 < len(data) <= 100000:
        raise ValueError('Неполный список соответствий')
    result = {}
    for item in data:
        sid, yid = str(item.get('spotify_id', '')), str(item.get('yandex_id', ''))
        if not re.fullmatch(r'[A-Za-z0-9]{22}', sid) or not yid.isdecimal() or sid in result:
            raise ValueError('Неполный или неоднозначный список соответствий')
        result[sid] = dict(yandex_id=yid, status=str(item.get('status') or '')[:100])
    if len(result) < len(previous)*.8:
        raise ValueError('Подозрительно мало соответствий')
    return result


def changes(before, after):
    return dict(added=len(after.keys()-before.keys()), removed=len(before.keys()-after.keys()),
                changed=sum(before[k] != after[k] for k in before.keys() & after.keys()))


def refresh(old, log, watched=()):
    """Публикуем только проверенные снимки. Список и таблица названий образуют одну пару."""
    now = int(time.time())
    etags = dict(old.get('etags', {}))
    sources = {}
    rows = old.get('rows', {})
    exact = old.get('exact', {})
    repos = old.get('repos', {})
    def report(name, error='', **stats):
        previous = old.get('sources', {}).get(name, {})
        sources[name] = dict(checked=previous.get('checked', 0) if error else now,
                             error=error, **stats)
        if error:
            names={'catalog':'Каталог','repos':'Хранилища','matches':'Точные ID','history':'Даты записей'}
            log(f'{names[name]}. {error}. Сохранены предыдущие данные.')
    def independent(name, url, previous, parser):
        try:
            # При первом переходе на проверяемые снимки старый ETag мог относиться к бракованным данным.
            tag = etags.get(name) if previous and name in old.get('sources', {}) else None
            raw, candidate_tag = fetch(url, tag)
            value = previous if raw is None and tag else parser(raw, previous)
            report(name, count=len(value), **changes(previous, value))
            etags[name] = candidate_tag
            return value
        except Exception as e:
            report(name, error_text(e), count=len(previous))
            return previous
    repos = independent('repos', REPOS, repos, parse_repos)
    changed = repos != old.get('repos', {})
    force = changed or not rows or 'catalog' not in old.get('sources', {}) or bool(
        old.get('sources', {}).get('catalog', {}).get('error'))
    try:
        data, tag_list = fetch(BASE+'list_v2.json', None if force else etags.get('list'))
        table, tag_table = fetch(BASE+'README.md', None if force else etags.get('table'))
        if data is not None or table is not None or force:
            if data is None:
                data, tag_list = fetch(BASE+'list_v2.json')
            if table is None:
                table, tag_table = fetch(BASE+'README.md')
            proposed = parse(json.loads(data), table)
            if len(proposed) < len(rows)*.8:
                raise ValueError('Подозрительно короткая таблица')
            if any(not re.fullmatch(r'FkCensorData(?:_\d+)?', x['bucket'])
                   or not re.fullmatch(r'[A-Za-z0-9._-]{1,32}', x['v'])
                   or not 0 <= x['ms'] <= 86400000 for x in proposed.values()):
                raise ValueError('Неполный каталог версий')
            rows = proposed
        previous = {k:dict(r, versioned=r.get('versioned', r.get('v')!='1'))
                    for k,r in old.get('rows', {}).items()}
        report('catalog', count=len(rows), **changes(previous, rows))
        etags.update(list=tag_list, table=tag_table)
    except Exception as e:
        report('catalog', error_text(e), count=len(rows))
    exact = independent('matches', MATCHES, exact, parse_matches)
    # Запрашиваем только даты правок конкретных записей. Общая дата репозитория
    # определяет необходимость проверки, но не отменяет выбор всей коллекции.
    history = dict(old.get('history', {}))
    changed_files = pending = calls = 0
    problem = ''
    keys = sorted(set(watched) & rows.keys(),key=lambda k:(history.get(k,{}).get('attempt',0),k))
    for key in keys:
        item = rows[key]
        bucket = item['bucket']
        pushed = repos.get(bucket)
        prev = history.get(key, {})
        if not pushed or sources['repos']['error'] or sources['catalog']['error']:
            pending += 1
            continue
        if prev.get('pushed') == pushed and prev.get('bucket') == bucket and prev.get('v') == item['v']:
            continue
        if calls >= 2 or problem:
            pending += 1
            continue
        try:
            if not key.isdecimal() or not re.fullmatch(r'FkCensorData(?:_\d+)?', bucket):
                raise ValueError('Неполный адрес записи')
            calls += 1
            url = f'https://api.github.com/repos/fcensor-data/{bucket}/commits?path=tracks%2F{key}&per_page=1'
            raw, _ = fetch(url)
            stamp = json.loads(raw)[0]['commit']['committer']['date']
            datetime.strptime(stamp, '%Y-%m-%dT%H:%M:%SZ')
            updated = bool(prev.get('modified') and prev['modified'] != stamp)
            changed_files += int(updated)
            same_release = prev.get('bucket') == bucket and prev.get('v') == item['v']
            history[key] = dict(modified=stamp, pushed=pushed, bucket=bucket, v=item['v'],
                                change=(stamp if updated else prev.get('change', '')) if same_release else '')
        except Exception as e:
            history[key]=dict(prev,attempt=now)
            problem = error_text(e)
            pending += 1
    if keys:
        report('history', problem or (f'Ожидают проверки {pending}' if pending else ''),
               count=len(keys)-pending, pending=pending, changed=changed_files)
    failed = any(src['error'] for src in sources.values())
    result = dict(checked=old.get('checked', 0) if failed else now,
                  attempted=now, sources=sources, repos=repos, rows=rows, etags=etags, exact=exact,
                  history=history, failed=failed)
    store(INDEX, result)
    note = 'Неполная проверка' if failed else 'База замен проверена'
    log(f'{note}. Записей {len(rows)}, точных ID {len(exact)}, изменений каталога '
        f'{sources["catalog"].get("changed", 0)}, изменений записей {changed_files}.')
    return result


def revision(record):
    if not record:
        return ''
    return f"{record['id']}@{record['v']}|{record['bucket']}|{record.get('change', '')}"


class Registry:
    def __init__(self,data):
        self.data = data
        self.exact = data.get('exact',{})
        self.titles = {}
        for k,r in data.get('rows',{}).items():
            self.titles.setdefault(song(r['title']),[]).append((k,r,credits(r['artist'])))

    def describe(self, key, item, track, exact=False):
        bucket = item['bucket']
        pushed = self.data.get('repos', {}).get(bucket, '')
        result = dict(id=key, v=item['v'], ms=item['ms'], bucket=bucket, updated=pushed)
        if exact:
            result['exact'] = True
        if track.get('ms') and item['ms'] and abs(track['ms']-item['ms']) > 4500:
            result['review'] = True
        if not item.get('versioned', item['v'] != '1'):
            result['unversioned'] = True
        hist = self.data.get('history', {}).get(key, {})
        if hist.get('modified') and hist.get('bucket') == bucket and hist.get('v') == item['v']:
            result['modified'] = hist['modified']
            if hist.get('change'):
                result['change'] = hist['change']
            if pushed and hist.get('pushed') == pushed and not any(
                    self.data.get('sources', {}).get(n, {}).get('error') for n in ('repos','catalog')):
                result['verifiedDate'] = True
        return result

    def match(self,track):
        uid = str(track.get('uri') or '')
        sid = uid.rsplit(':',1)[-1] if uid.startswith('spotify:track:') else ''
        mapped = self.exact.get(sid) if re.fullmatch(r'[A-Za-z0-9]{22}',sid) else None
        if mapped and 'не совпадает' in str(mapped.get('status','')).casefold():
            return None
        if mapped:
            key = str(mapped.get('yandex_id',''))
            item = self.data.get('rows',{}).get(key)
            if item:
                return self.describe(key, item, track, True)
        options = self.titles.get(song(track['title']),[])
        if not options:
            return None
        who = credits(track['artist'])
        matches = []
        for k,r,artists in options:
            if not (who & artists):
                continue
            delta = abs(track['ms'] - r['ms']) if track.get('ms') and r['ms'] else None
            if not (artists<=who or who<=artists):
                continue
            score = (artists==who, delta is not None, -(delta or 0))
            matches.append((score,k,r))
        if not matches:
            return None
        _,key,item=max(matches,key=lambda x:x[0])
        return self.describe(key, item, track)

if __name__=='__main__':
    data=refresh(load(INDEX,{}),print)
    print('Проверка сопоставления',Registry(data).match(dict(title='В такт',artist='danchainz, MAYOT, blago white',ms=176000)))
