"""Локальный указатель замен. Внешний каталог даёт описания, версии и адреса аудио."""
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
S3 = 'https://s3.spb.sprinthost.ru/s3-1030490/'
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
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers),
                                    timeout=7 if url.startswith(S3) else 14) as r:
            data = r.read(4_000_001)
            if len(data)>4_000_000:
                raise ValueError('Ответ слишком большой')
            return data.decode('utf-8-sig'), r.headers.get('ETag')
    except HTTPError as e:
        if e.code == 304 and etag:
            return None, etag
        raise

def parse(raw, table, *, s3=False):
    names = {}
    for row in table.split('## Подменяемые альбомы',1)[0].splitlines():
        item = re.search(r'\[((?:\\.|[^\]\\])+)\]\(https://music\.yandex\.ru/track/(\d+)\)',row)
        if not item:
            continue
        artists = re.findall(r'\[((?:\\.|[^\]\\])+)\]\(https://music\.yandex\.ru/artist/\d+\)',row)
        if artists:
            names[item[2]] = (item[1], ', '.join(artists))
    tracks = {}
    for source in raw['sources']:
        details = source.get('tracks',{})
        for group in source.get('tracksStorages',[]):
            template = group.get('urlTemplate','')
            if s3 and not template.startswith(S3):
                raise ValueError('Неполный каталог S3 или постороннее хранилище')
            bucket = None if s3 else re.search(r'fcensor-data/([a-zA-Z0-9._-]+)/',template)
            for slot in group.get('trackIds',[]):
                info = slot if isinstance(slot,dict) else {'id':slot}
                key = str(info.get('id',''))
                if not re.fullmatch(r'[0-9]{1,18}',key) or key in tracks:
                    raise ValueError('Неполный каталог или повтор ID')
                meta = details.get(key,{})
                title, artist = names.get(key,('',''))
                title = title or meta.get('title','')
                artist = artist or ', '.join(a.get('name','') for a in meta.get('artists',[]))
                if not title.strip() or not artist.strip():
                    continue
                version = str(info.get('v') or '1')
                if not re.fullmatch(r'[A-Za-z0-9._-]{1,32}',version):
                    raise ValueError('Неполный каталог версий')
                tracks[key] = dict(title=html.unescape(title.replace('\\',''))[:300],
                    artist=html.unescape(artist.replace('\\',''))[:500],
                    ms=int(info.get('durationMs') or meta.get('durationMs') or 0),
                    v=version,bucket=bucket[1] if bucket else '',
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


def github_rows(data):
    """Версии и привязки GitHub не зависят от того, чей каталог показан сейчас."""
    if data.get('catalogSource') == 's3':
        return data.get('githubRows', {})
    return data.get('rows', {})


def read_catalog(base, previous, etags, force=False, prior_count=0):
    """Два файла одного источника принимаются вместе, со своими ETag."""
    s3 = base == S3
    names = ('s3List','s3Table') if s3 else ('list','table')
    tags = {} if force or not previous else etags
    data, tag_list = fetch(base+'list_v2.json', tags.get(names[0]))
    table, tag_table = fetch(base+'README.md', tags.get(names[1]))
    if data is None and table is None and previous and all(tags.get(k) for k in names):
        return previous
    if data is None:
        data, tag_list = fetch(base+'list_v2.json')
    if table is None:
        table, tag_table = fetch(base+'README.md')
    proposed = parse(json.loads(data), table, s3=s3)
    if len(proposed) < max(len(previous),prior_count)*.8:
        raise ValueError('Подозрительно короткая таблица')
    if any((not s3 and not re.fullmatch(r'FkCensorData(?:_\d+)?', x['bucket']))
           or not 0 <= x['ms'] <= 86400000 for x in proposed.values()):
        raise ValueError('Неполный каталог версий')
    etags[names[0]],etags[names[1]] = tag_list,tag_table
    return proposed


def refresh(old, log, watched=()):
    """Публикуем только проверенные снимки. Список и таблица названий образуют одну пару."""
    now = int(time.time())
    etags = dict(old.get('etags', {}))
    sources = {}
    rows = old.get('rows', {})
    previous_source = old.get('catalogSource','github')
    github = github_rows(old)
    prior_s3 = rows if previous_source == 's3' else {}
    exact = old.get('exact', {})
    repos = old.get('repos', {})
    def report(name, error='', **stats):
        previous = old.get('sources', {}).get(name, {})
        sources[name] = dict(checked=previous.get('checked', 0) if error else now,
                             error=error, **stats)
        if error:
            names={'catalog':'Каталог GitHub','s3':'Каталог S3','repos':'Хранилища','matches':'Точные ID','history':'Даты записей'}
            log(f'{names[name]}. {error}.')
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
    # Не сравниваем размер резервной таблицы с размером основного каталога.
    last_s3_count = old.get('sources',{}).get('s3',{}).get('count',len(prior_s3))
    try:
        primary = read_catalog(S3,prior_s3,etags,prior_count=last_s3_count or len(github))
        report('s3',count=len(primary),**changes(prior_s3,primary))
    except Exception as e:
        primary = None
        report('s3',error_text(e),count=last_s3_count)
    repos = independent('repos', REPOS, repos, parse_repos)
    changed = repos != old.get('repos', {})
    force = changed or not github or 'catalog' not in old.get('sources', {}) or bool(
        old.get('sources', {}).get('catalog', {}).get('error'))
    try:
        proposed = read_catalog(BASE,github,etags,force)
        previous = {k:dict(r, versioned=r.get('versioned', r.get('v')!='1'))
                    for k,r in github.items()}
        github = proposed
        report('catalog', count=len(github), **changes(previous, github))
    except Exception as e:
        report('catalog', error_text(e), count=len(github))
    if primary is not None:
        active,rows='s3',primary
    elif not sources['catalog']['error']:
        active,rows='github',github
    else:
        active=previous_source
        log('Оба каталога недоступны. Оставлен последний проверенный список.')
    exact = independent('matches', MATCHES, exact, parse_matches)
    # Запрашиваем только даты правок конкретных записей. Общая дата репозитория
    # определяет необходимость проверки, но не отменяет выбор всей коллекции.
    history = dict(old.get('history', {}))
    changed_files = pending = calls = 0
    problem = ''
    keys = sorted(set(watched) & github.keys(),key=lambda k:(history.get(k,{}).get('attempt',0),k))
    for key in keys:
        item = github[key]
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
    failed = bool(sources['s3']['error'] and sources['catalog']['error']) or any(
        s['error'] for k,s in sources.items() if k not in ('catalog','s3'))
    result = dict(checked=old.get('checked', 0) if failed else now,
                  attempted=now, sources=sources, repos=repos, rows=rows, etags=etags, exact=exact,
                  history=history, failed=failed,catalogSource=active)
    if active == 's3':
        result['githubRows']=github
    store(INDEX, result)
    note = 'Неполная проверка' if failed else 'База замен проверена'
    name = 'S3' if active=='s3' else 'GitHub'
    log(f'{note}. Каталог {name}. Записей {len(rows)}, точных ID {len(exact)}, '
        f'изменений записей GitHub {changed_files}.')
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
        # У совпадающих ID сохраняем исходный ключ выбранного варианта GitHub.
        storage = github_rows(self.data).get(key,item)
        bucket = storage['bucket']
        pushed = self.data.get('repos', {}).get(bucket, '')
        result = dict(id=key, v=storage['v'], ms=item['ms'] or storage['ms'], bucket=bucket, updated=pushed)
        if self.data.get('catalogSource')=='s3':
            result.update(catalog='s3',catalogVersion=item['v'],catalogVersioned=item.get('versioned',False))
        if exact:
            result['exact'] = True
        if track.get('ms') and item['ms'] and abs(track['ms']-item['ms']) > 4500:
            result['review'] = True
        if not storage.get('versioned', storage['v'] != '1'):
            result['unversioned'] = True
        hist = self.data.get('history', {}).get(key, {})
        if hist.get('modified') and hist.get('bucket') == bucket and hist.get('v') == storage['v']:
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
