"""Локальный указатель замен. Из внешней базы читаются только описания и версии."""
import html
import json
import re
import time
import unicodedata
import urllib.request
from urllib.error import HTTPError
from pathlib import Path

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
                    v=str(info.get('v') or '1')[:32],bucket=bucket[1] if bucket else '')
    if not tracks:
        raise ValueError('Не найдены названия записей')
    return tracks

def refresh(old, log):
    revisions = dict(old.get('repos',{}))
    etags = dict(old.get('etags',{}))
    exact = dict(old.get('exact',{}))
    try:
        payload, etags['repos'] = fetch(REPOS,etags.get('repos'))
        if payload:
            revisions = {r['name']:r['pushed_at'] for r in json.loads(payload)
                         if r['name'].lower().startswith('fkcensordata')}
    except Exception as e:
        log('Нет дат изменений хранилищ, проверяю основной список. '+type(e).__name__)
    old_repos = old.get('repos', {})
    changed = any(
        revisions.get(name) != old_repos.get(name)
        for name in set(revisions) | set(old_repos)
        if name.startswith('FkCensorData')
    )
    # Обе таблицы обрабатываются совместно. При неполном ответе прежний индекс остаётся рабочим.
    data, etags['list'] = fetch(BASE+'list_v2.json', None if changed else etags.get('list'))
    table, etags['table'] = fetch(BASE+'README.md', None if changed else etags.get('table'))
    rows = old.get('rows',{})
    if data or table or not rows:
        if not data:
            data, etags['list'] = fetch(BASE+'list_v2.json')
        if not table:
            table, etags['table'] = fetch(BASE+'README.md')
        rows = parse(json.loads(data), table)
        if len(rows)<len(old.get('rows',{}))*0.6:
            raise ValueError('Подозрительно короткая таблица')
    delta = sum(1 for k,v in rows.items() if old.get('rows',{}).get(k)!=v)
    stores = {v['bucket'] for v in rows.values() if v['bucket']}
    # Проверенные людьми/метаданными соответствия Spotify ID → трек базы.
    # Они точнее поиска по названию и исполнителю, но не заменяют его при отсутствии ID.
    try:
        raw_matches, etags['matches'] = fetch(MATCHES, etags.get('matches'))
        if raw_matches:
            table = json.loads(raw_matches)
            if not isinstance(table, list) or len(table) > 100000:
                raise ValueError('Таблица точных соответствий')
            parsed = {}
            for item in table:
                sid = str(item.get('spotify_id', ''))
                yid = str(item.get('yandex_id', ''))
                if re.fullmatch(r'[A-Za-z0-9]{22}', sid) and yid.isdecimal():
                    parsed[sid] = dict(yandex_id=yid, status=str(item.get('status') or '')[:100])
            if parsed and (not exact or len(parsed) >= len(exact) * 0.5):
                exact = parsed
            elif parsed:
                log('Таблица точных соответствий подозрительно короткая, оставлена предыдущая.')
    except Exception as e:
        log('Таблица точных соответствий временно недоступна. ' + type(e).__name__)
    result = dict(checked=int(time.time()),repos=revisions,rows=rows,etags=etags,exact=exact)
    store(INDEX,result)
    log(f'База замен проверена. Записей {len(rows)}, хранилищ {len(stores)}, точных ID {len(exact)}, новых или изменённых {delta}.')
    return result

class Registry:
    def __init__(self,data):
        self.data = data
        self.exact = data.get('exact',{})
        self.titles = {}
        for k,r in data.get('rows',{}).items():
            self.titles.setdefault(song(r['title']),[]).append((k,r,credits(r['artist'])))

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
                return dict(id=key,v=item['v'],ms=item['ms'],bucket=item['bucket'],
                            updated=self.data.get('repos',{}).get(item['bucket'],''),exact=True)
        options = self.titles.get(song(track['title']),[])
        if not options:
            return None
        who = credits(track['artist'])
        matches = []
        for k,r,artists in options:
            if not (who & artists):
                continue
            delta = abs(track['ms'] - r['ms']) if track.get('ms') and r['ms'] else None
            if artists!=who and (not (artists<=who or who<=artists) or (delta or 0)>4500):
                continue
            score = (artists==who, delta is not None, -(delta or 0))
            matches.append((score,k,r))
        if not matches:
            return None
        _,key,item=max(matches,key=lambda x:x[0])
        return dict(id=key,v=item['v'],ms=item['ms'],bucket=item['bucket'],
                    updated=self.data.get('repos',{}).get(item['bucket'],''))

if __name__=='__main__':
    data=refresh(load(INDEX,{}),print)
    print('Проверка сопоставления',Registry(data).match(dict(title='В такт',artist='danchainz, MAYOT, blago white',ms=176000)))
