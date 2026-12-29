"""Поиск карточек. Ссылки на медиапотоки здесь не запрашиваются и не сохраняются.

Полный публичный файл по явно подтверждённой карточке загружает service.py.
"""
import itertools
import json
import re
import sys
import urllib.parse
import urllib.request
from pathlib import Path
from registry import norm, song, credits, error_text

SC = Path(__file__).resolve().parents[1] / 'SoundCloud'
sys.path.insert(0,str(SC))
VERSIONS = re.compile(r'\b(remix|ремикс|cover|кавер|sped up|nightcore|slowed|speed up|clean|instrumental|radio edit|live|remaster|karaoke|mashup|минус|кавер|цензура)\b')

def evaluate(track,item):
    key, label = song(track['title']), song(item['title'])
    primary = norm(track['artist'].split(', ')[0])
    if not key or not primary or (' '+key+' ') not in (' '+label+' '):
        return None
    if set(VERSIONS.findall(label))-set(VERSIONS.findall(key)):
        return None
    if ' '+primary+' ' not in ' '+norm(item['artist']+' '+item['title'])+' ':
        return None
    if label!=key:
        extra = (' '+label+' ').replace(' '+key+' ',' ',1)
        for name in sorted(credits(track['artist']),key=len,reverse=True):
            extra = extra.replace(' '+name+' ',' ')
        if any(s not in ('feat','ft','x','mp3','official','audio','original','explicit','без','цензуры','uncensored') for s in extra.split()):
            return None
    delta = abs(track['ms']-item['ms']) if track.get('ms') and item.get('ms') else None
    if delta is not None and delta>12000:
        return None
    return dict(item,score=70+(12 if label==key else 6)+(10 if delta is not None and delta<=2000 else 0),
        note='Версия без цензуры не подтверждена' if delta is None or delta<=2000 else 'Другая длительность, проверь версию')

def soundcloud(q):
    from catalog import lookup
    from soundcloud import SoundCloud
    api=SoundCloud()
    for t in lookup(api,q,limit=28):
        if t['policy'] not in ('BLOCK','SNIP'):
            yield dict(source='SoundCloud',title=t['title'],artist=t['user'],ms=t['ms'],url=t['url'])

def query_json(url):
    req=urllib.request.Request(url,headers={'User-Agent':'SpotifyModRepair/1.5 (local music catalogue)'})
    with urllib.request.urlopen(req,timeout=10) as r:
        return json.loads(r.read(1_500_000))

def apple(q):
    data=query_json('https://itunes.apple.com/search?'+urllib.parse.urlencode(dict(term=q,entity='song',country='us',limit=15)))
    for t in data['results']:
        if t.get('trackExplicitness')!='cleaned' and t.get('trackViewUrl','').startswith('https://music.apple.com/'):
            yield dict(source='Apple Music',title=t['trackName'],artist=t['artistName'],ms=t.get('trackTimeMillis',0),url=t['trackViewUrl'])

def brainz(q):
    data=query_json('https://musicbrainz.org/ws/2/recording/?'+urllib.parse.urlencode(dict(query=q,fmt='json',limit=15)))
    for t in data['recordings']:
        if not re.fullmatch('[a-f0-9-]{36}',t['id']):
            continue
        artist=', '.join(x.get('name','') for x in t.get('artist-credit',[]))
        yield dict(source='MusicBrainz',title=t['title'],artist=artist,ms=t.get('length') or 0,url='https://musicbrainz.org/recording/'+t['id'])

def search(track,log,diagnostics=None):
    q=track['artist'].split(', ')[0]+' '+re.sub(r'\((feat|prod)\..*?\)','',track['title'],flags=re.I).strip()
    best={}
    for name, provider in [('SoundCloud', soundcloud), ('Apple Music', apple), ('MusicBrainz', brainz)]:
        try:
            hits=[]
            for item in provider(q):
                match=evaluate(track,item)
                if match:
                    hits.append(match)
            for x in sorted(hits,key=lambda t:-t['score'])[:3]:
                best[x['url']]=x
            if diagnostics is not None:
                diagnostics[name] = dict(count=len(hits), error='')
        except Exception as e:
            error=error_text(e)
            if diagnostics is not None:
                diagnostics[name] = dict(error=error)
            log(f'Поиск {name} временно недоступен. {error}')
    return sorted(best.values(),key=lambda x:-x['score'])[:8]
