"""Локальная служба замены версий для Spotify. Работает до выхода SpotifyModRepair."""
import ctypes
import json
import logging
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from collections import Counter
from itertools import combinations
from datetime import datetime, timedelta
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from urllib.parse import quote, urlparse
sys.path.insert(0,str(Path(__file__).resolve().parent))
import registry
import local_s3
import fill_local_s3
import reference_audio
from registry import ROOT,load,store,norm,identity,credits,song
from metadata_search import search

SC=ROOT.parent/'SoundCloud'
MUSIC=Path.home()/'Desktop'/'music'
STATE=ROOT/'marks.json'
LIB=ROOT/'library.json'
HIDDEN_MIX=ROOT/'recommendations-hidden.json'
CATALOG_ADDED=ROOT/'catalog-added.json'
LOGS=ROOT/'Logs'
ORIGIN='https://xpui.app.spotify.com'
PORT=49838
LOCK=threading.RLock()
WAKE=threading.Event()
SYNC=threading.Event()
LOCAL=threading.Event()
TOKEN=''
AUDIO={'.mp3','.m4a','.opus','.ogg','.flac','.wav','.aac','.wma','.mp4'}
def find_tool(name):
    found=shutil.which(name)
    if found:
        return found
    local=Path(os.environ.get('LOCALAPPDATA',str(Path.home()/'AppData/Local')))
    candidates=[
        ROOT.parent/'Tools'/'ffmpeg'/(name+'.exe'),
        local/'Microsoft'/'WinGet'/'Links'/(name+'.exe'),
        Path(r'C:\ffmpeg\bin')/(name+'.exe'),
        Path(r'C:\ProgramData\chocolatey\bin')/(name+'.exe'),
    ]
    for path in candidates:
        if path.is_file():
            return str(path)
    return str(candidates[0])

FFMPEG=find_tool('ffmpeg')
FFPROBE=find_tool('ffprobe')
MUTES={'Михаил Максуров — Следопыты','Тема — Радиация'}
URI=re.compile(r'spotify:track:[A-Za-z0-9]{22}')
MEDIA=threading.BoundedSemaphore(2)
ANALYZE=threading.BoundedSemaphore(1)
CACHE=ROOT/'cache'/'fcensor'
REMOTE_LOCKS={}
REMOTE_GUARD=threading.Lock()
FC_BUCKET=re.compile(r'^FkCensorData(?:_\d+)?$')
TARGET_LUFS=-14.0
LOUDNESS={}
LOUDNESS_LOCK=threading.Lock()

def log(text):
    LOGS.mkdir(exist_ok=True)
    now=datetime.now()
    with (LOGS/now.strftime('%Y-%m-%d.log')).open('a',encoding='utf-8') as f:
        print(now.strftime('%H:%M:%S'),text,file=f)
    cutoff=(now-timedelta(days=30)).strftime('%Y-%m-%d.log')
    for p in LOGS.glob('????-??-??.log'):
        if p.name<=cutoff:
            p.unlink(missing_ok=True)

def clean(value,n=300):
    return ' '.join(str(value or '').split())[:n]

def track(raw):
    uri=clean(raw['uri'])
    if not URI.fullmatch(uri):
        raise ValueError('Адрес Spotify')
    t={k:clean(raw.get(k),500) for k in ('artist','title','album','img')}
    if not (t['title'] and t['artist']):
        raise ValueError('Данные песни')
    t.update(uri=uri,playable=bool(raw.get('playable',True)),ms=max(0,min(int(raw.get('ms') or 0),86400000)))
    return t

def label(t):
    return t['artist']+' — '+t['title']

def safe_file(p):
    try:
        return p.is_file() and p.suffix.lower() in AUDIO and p.resolve().is_relative_to(MUSIC.resolve())
    except OSError:
        return False

def probe(path):
    cmd=[FFPROBE,'-v','error','-protocol_whitelist','file,pipe','-show_entries',
        'format=duration:format_tags=artist,title,album','-of','json','-i',str(path)]
    data=json.loads(subprocess.check_output(cmd,stderr=subprocess.DEVNULL,timeout=10,
        creationflags=subprocess.CREATE_NO_WINDOW))['format']
    tags={k.lower():v for k,v in data.get('tags',{}).items()}
    fallback=re.split(r'\s+[-—–]\s+',path.stem,maxsplit=1)
    return dict(artist=clean(tags.get('artist') or (fallback[0] if len(fallback)>1 else path.parent.name)),
        title=clean(tags.get('title') or fallback[-1]),album=clean(tags.get('album')),
        ms=round(float(data.get('duration') or 0)*1000))

def files(previous):
    found={}
    for folder,dirs,items in os.walk(MUSIC,followlinks=False):
        dirs[:]=[d for d in dirs if not (Path(folder)/d).is_junction() and not (Path(folder)/d).is_symlink()]
        for name in items:
            p=Path(folder)/name
            if not safe_file(p):
                continue
            try:
                info=p.stat()
                suffix=(info.st_mtime_ns,info.st_size)
                if p in previous and previous[p]['sig']==suffix:
                    found[p]=previous[p]
                else:
                    recent=max(info.st_mtime,getattr(info,'st_birthtime',info.st_ctime))
                    found[p]=dict(probe(p),sig=suffix,id='file:'+secrets.token_hex(12),recent=recent)
            except Exception as exc:
                log('Файл не прочитан. '+type(exc).__name__)
    return found

def valid_link(url):
    h=urlparse(url)
    return h.scheme=='https' and h.hostname in {'soundcloud.com','music.apple.com','musicbrainz.org','music.yandex.ru','music.youtube.com','www.youtube.com','youtu.be','open.spotify.com'}

def remote_file(variant):
    """Аудио из активного источника; при сбое S3 используем копию из GitHub."""
    track=str(variant.get('track_id') or '')
    version=str(variant.get('version') or '')
    if not track.isdecimal() or not re.fullmatch(r'[A-Za-z0-9._-]{1,32}',version):
        raise ValueError()
    storage=str(variant.get('storage') or '')
    if storage not in ('github','s3'):
        storage='s3' if variant.get('catalog')=='s3' and not variant.get('bucket') else 'github'
    candidates=[]
    if storage=='s3':
        candidates.append(('s3','',version))
        fallback_bucket=str(variant.get('fallback_bucket') or '')
        fallback_version=str(variant.get('fallback_version') or '')
        if FC_BUCKET.fullmatch(fallback_bucket) and re.fullmatch(
                r'[A-Za-z0-9._-]{1,32}',fallback_version):
            candidates.append(('github',fallback_bucket,fallback_version))
    else:
        bucket=str(variant.get('bucket') or '')
        if not FC_BUCKET.fullmatch(bucket):
            raise ValueError()
        candidates.append(('github',bucket,version))
    last=None
    prepared=[]
    for storage,bucket,target_version in candidates:
        if storage=='s3':
            folder=CACHE/'s3'
            key=('s3',track,target_version)
            url=registry.S3+'tracks/'+track+'?v='+quote(target_version)
            timeout=25
            label='S3'
        else:
            if not FC_BUCKET.fullmatch(bucket) or not re.fullmatch(
                    r'[A-Za-z0-9._-]{1,32}',target_version):
                continue
            folder=CACHE/bucket
            key=(bucket,track,target_version)
            url=f'https://raw.githubusercontent.com/fcensor-data/{bucket}/refs/heads/main/tracks/{track}?v={quote(target_version)}'
            timeout=20
            label='хранилища F_ckCensor'
        target=folder/(track+'-'+target_version+'.audio')
        prepared.append((storage,bucket,target_version,folder,key,url,timeout,label,target))
    # Сначала ищем любую готовую копию: локальный кэш S3 важнее резервной,
    # а сохранённая резервная копия не должна снова ждать недоступный S3.
    for storage,bucket,target_version,folder,key,url,timeout,label,target in prepared:
        if target.is_file() and target.stat().st_size>4096:
            return target
    for storage,bucket,target_version,folder,key,url,timeout,label,target in prepared:
        with REMOTE_GUARD:
            lock=REMOTE_LOCKS.setdefault(key,threading.Lock())
        with lock:
            if target.is_file() and target.stat().st_size>4096:
                return target
            folder.mkdir(parents=True,exist_ok=True)
            for attempt in range(2):
                temp=folder/('.'+track+'-'+target_version+'-'+secrets.token_hex(4)+'.part')
                total=0
                try:
                    request=urllib.request.Request(url,headers={
                        'User-Agent':'SpotifyModRepair/1.6 (local audio replacement)',
                        'Cache-Control':'no-cache, max-age=0',
                    })
                    with urllib.request.urlopen(request,timeout=timeout) as response, temp.open('wb') as output:
                        while True:
                            chunk=response.read(128*1024)
                            if not chunk:
                                break
                            total+=len(chunk)
                            if total>120*1024*1024:
                                raise ValueError()
                            output.write(chunk)
                    if total<=4096:
                        raise ValueError()
                    temp.replace(target)
                    for old in folder.glob(track+'-*.audio'):
                        if old!=target:
                            try:
                                old.unlink()
                            except OSError:
                                pass
                    log('Аудио замены получено из '+label+'.')
                    return target
                except Exception as exc:
                    last=exc
                    temp.unlink(missing_ok=True)
                    if attempt==0:
                        time.sleep(0.35)
                finally:
                    temp.unlink(missing_ok=True)
            log(label+' не отдал файл. '+type(last).__name__)
    raise ValueError() from last

def measure_lufs(path):
    """Интегральная громкость файла по ITU-R BS.1770; результат кэшируется по версии файла."""
    try:
        info=path.stat()
    except OSError:
        return None
    key=(str(path.resolve()),info.st_mtime_ns,info.st_size)
    with LOUDNESS_LOCK:
        if key in LOUDNESS:
            return LOUDNESS[key]
    with ANALYZE:
        with LOUDNESS_LOCK:
            if key in LOUDNESS:
                return LOUDNESS[key]
        lufs=None
        try:
            result=subprocess.run([
                FFMPEG,'-hide_banner','-nostdin','-nostats','-protocol_whitelist','file,pipe',
                '-i',str(path),'-af','ebur128','-f','null','-',
            ],stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,text=True,encoding='utf-8',errors='replace',
                timeout=45,creationflags=subprocess.CREATE_NO_WINDOW)
            matches=re.findall(r'I:\s+(-?\d+(?:\.\d+)?)\s+LUFS',result.stderr)
            if matches:
                lufs=float(matches[-1])
        except Exception as exc:
            log('Не удалось измерить громкость. '+type(exc).__name__)
        with LOUDNESS_LOCK:
            if len(LOUDNESS)>500:
                LOUDNESS.clear()
            LOUDNESS[key]=lufs
        return lufs

def loudness_gain(path):
    """Линейная поправка к цели Spotify; усиление ограничено, чтобы не перегружать тихие записи."""
    lufs=measure_lufs(path)
    if lufs is None or lufs<=-70:
        return 0.0
    return max(-12.0,min(6.0,TARGET_LUFS-lufs))

def recommendations(lib):
    """Частота артиста, затем знакомые пары и остальные участники записи."""
    counts,pairs=Counter(),Counter()
    dates,observed=catalog_snapshot(lib)
    examples={}
    existing=set()
    for t in lib.all.values():
        key=identity(t)
        if key in existing:
            continue
        existing.add(key)
        artists=key[1]
        counts.update(artists)
        pairs.update(combinations(artists,2))
        for artist in artists:
            sample=examples.setdefault(artist,[])
            if len(sample)<2:
                sample.append({name:t.get(name,'') for name in ('artist','title','img')})
    records=lib.idx.data.get('rows',{})
    results=[]
    links={}
    for sid,match in lib.idx.data.get('exact',{}).items():
        if re.fullmatch('[a-zA-Z0-9]{22}',sid) and 'не совпадает' not in match.get('status','').casefold():
            links.setdefault(str(match.get('yandex_id')),[]).append('spotify:track:'+sid)
    for item in lib.all.values():
        mapped=lib.idx.match(item)
        if mapped and item.get('uri') and item['uri'] not in links.get(mapped['id'],()):
            links.setdefault(mapped['id'],[]).append(item['uri'])
    # Идентификатор записи F_ckCensor уникален даже у одноимённых изданий.
    for rid,t in records.items():
        key=identity(t)
        artists=key[1]
        lead=max(artists,key=counts.__getitem__,default='')
        common=max((pairs[p] for p in combinations(artists,2)),default=0)
        total=sum(counts[a] for a in artists)
        row=dict(id=rid,artist=t['artist'],title=t['title'],ms=t.get('ms',0),
                 lead=lead,n=counts[lead],common=common,added=dates.get(rid,0),
                 observed=rid in observed)
        choices=links.get(rid,[])
        if len(choices)==1:
            row['spotifyUri']=choices[0]
            row['album']=lib.all.get(choices[0],{}).get('album','')
        results.append(((-counts[lead],-common,-total,lead,key[0],rid),row))
    results.sort(key=lambda x:x[0])
    source=lib.idx.data.get('catalogSource','github')
    log(f'Рекомендации. Каталог {source}, записей {len(results)}.')
    return dict(rows=[r for _,r in results],total=len(records),examples=examples,catalogSource=source)


def mix_files(lib):
    """Только уже имеющиеся файлы. Ни имён, ни путей из запроса не принимаем."""
    records=lib.idx.data.get('rows',{})
    result={}
    # Имена в папке music могут состоять из ID записи либо из исполнителя и названия.
    matches={}
    for path,info in lib.local.items():
        if path.stem in records:
            result[path.stem]=path
        elif info.get('artist') and info.get('title'):
            matches.setdefault(identity(info),path)
    if matches:
        keys={key:[] for key in matches}
        for rid,t in records.items():
            token=identity(t)
            if token in keys:
                keys[token].append(rid)
        for token,ids in keys.items():
            if len(ids)==1:
                result.setdefault(ids[0],matches[token])
    # Сохранённые версии сверяем с актуальным номером и датой исправления.
    github=registry.github_rows(lib.idx.data)
    for bucket in {t.get('bucket','') for t in github.values()}:
        if not FC_BUCKET.fullmatch(bucket):
            continue
        folder=CACHE/bucket
        if not folder.is_dir() or not folder.resolve().is_relative_to(CACHE.resolve()):
            continue
        for path in folder.glob('*.audio'):
            rid,_,version=path.stem.partition('-')
            t=github.get(rid) if rid in records else None
            if not t or t['bucket']!=bucket or str(t['v'])!=version or path.is_symlink():
                continue
            try:
                info=path.stat()
                changed=lib.idx.describe(rid,records[rid],{}).get('change')
                if changed and info.st_mtime<datetime.fromisoformat(changed.replace('Z','+00:00')).timestamp():
                    continue
                if path.is_file() and info.st_size>4096:
                    result.setdefault(rid,path)
            except (OSError,ValueError):
                continue
    return result


def mix_available(lib):
    """Все записи активного каталога с пригодным для загрузки аудио."""
    data=lib.idx.data
    rows=data.get('rows',{})
    if data.get('catalogSource')=='s3':
        return set(rows)
    return {key for key,item in rows.items()
            if FC_BUCKET.fullmatch(str((item or {}).get('bucket') or ''))}


def catalog_snapshot(lib, now=None):
    """Храним последний успешный снимок каждого каталога и происхождение дат."""
    data=lib.idx.data
    source=data.get('catalogSource','github')
    records=data.get('rows',{})
    if not records:
        return {},set()
    try:
        saved=load(CATALOG_ADDED,{})
    except (OSError,ValueError,TypeError):
        log('Не удалось прочитать даты каталога. Восстанавливаем снимок по версиям записей.')
        saved={}
    if not isinstance(saved,dict):
        saved={}
    previous=saved.get('rows')
    previous=previous if isinstance(previous,dict) else {}
    other=saved.get('other')
    other=other if isinstance(other,dict) else {}
    # В первом формате источник не сохранялся. Большой снимок при отказе S3
    # относится к S3, даже если на диске уже опубликована резервная таблица.
    prior_source=saved.get('source')
    if not prior_source:
        prior_source='s3' if len(previous)>len(records) and source=='github' and data.get('sources',{}).get('s3',{}).get('error') else source
    if prior_source!=source:
        previous,other=other,previous
    markers=saved.get('observed')
    observed={x for x in markers if isinstance(x,str)} if isinstance(markers,list) else set()
    stamp=int(now if now is not None else time.time())
    fresh={}
    additions=0
    for rid,record in records.items():
        try:
            known=int(previous.get(rid) or other.get(rid) or 0)
        except (TypeError,ValueError,OverflowError):
            known=0
        # Коррекция системных часов не должна стирать уже сохранённые даты.
        if 946684800<=known<=4102444800:
            fresh[rid]=known
            continue
        if previous and rid not in previous and rid not in other:
            fresh[rid]=stamp
            observed.add(rid)
            additions+=1
            continue
        version=str((record or {}).get('v') or '') if isinstance(record,dict) else ''
        date=int(version) if len(version)==10 and version.isdecimal() else 0
        fresh[rid]=date if 946684800<=date<=stamp else 0
    observed.intersection_update(fresh.keys() | other.keys())
    snapshot=dict(version=2,source=source,rows=fresh,other=other,observed=sorted(observed))
    if snapshot!=saved:
        try:
            store(CATALOG_ADDED,snapshot)
            log(f'Снимок {source}: записей {len(fresh)}, новых {additions}, без даты {sum(v==0 for v in fresh.values())}.')
        except OSError as exc:
            log(f'Не удалось сохранить даты каталога: {exc}')
    return fresh,observed


def catalog_dates(lib, now=None):
    return catalog_snapshot(lib,now)[0]


def mix_variant(lib,rid):
    """Вариант для загрузки рекомендации из активного каталога."""
    if not isinstance(rid,str) or not re.fullmatch(r'[0-9]{1,18}',rid):
        raise ValueError()
    data=lib.idx.data
    item=data.get('rows',{}).get(rid)
    if not item:
        raise ValueError()
    version=str(item.get('v') or '1')
    if not re.fullmatch(r'[A-Za-z0-9._-]{1,32}',version):
        raise ValueError()
    if data.get('catalogSource')=='s3':
        result=dict(kind='fcensor',storage='s3',catalog='s3',track_id=rid,version=version)
        github=registry.github_rows(data).get(rid,{})
        fallback_bucket=str(github.get('bucket') or '')
        fallback_version=str(github.get('v') or '')
        if FC_BUCKET.fullmatch(fallback_bucket) and re.fullmatch(
                r'[A-Za-z0-9._-]{1,32}',fallback_version):
            result.update(fallback_bucket=fallback_bucket,fallback_version=fallback_version)
        return result
    bucket=str(item.get('bucket') or '')
    if not FC_BUCKET.fullmatch(bucket):
        raise ValueError()
    return dict(kind='fcensor',storage='github',bucket=bucket,track_id=rid,version=version)


def checked_local(lib,target):
    """Повторно проверяем привязку файла к медиатеке перед чтением."""
    if not target or target not in lib.local or not safe_file(target):
        raise ValueError('Файл недоступен')
    info=target.stat()
    if (info.st_mtime_ns,info.st_size)!=lib.local[target]['sig']:
        LOCAL.set()
        raise ValueError('Файл изменился')
    return target


def saved_replacement(data,variant):
    """Ищем уже сохранённую версию записи. Адреса и пути из запроса не используются."""
    rid,version=variant['track_id'],variant['version']
    if not re.fullmatch(r'[0-9]{1,18}',rid) or not re.fullmatch(r'[A-Za-z0-9._-]{1,32}',version):
        return None
    imported=local_s3.track(rid)
    if imported:
        return imported
    folders=[]
    if variant.get('storage')=='s3':
        folders.append(('s3',version))
    record=registry.github_rows(data).get(rid,{})
    fallback_bucket=str(variant.get('fallback_bucket') or '')
    fallback_version=str(variant.get('fallback_version') or '')
    if not fallback_bucket:
        bucket=str(variant.get('bucket') or record.get('bucket') or '')
        candidate_version=str(record.get('v') or version)
        if FC_BUCKET.fullmatch(bucket) and (
                variant.get('storage')=='github' or candidate_version==version):
            fallback_bucket=bucket
            fallback_version=candidate_version
    if FC_BUCKET.fullmatch(fallback_bucket) and re.fullmatch(
            r'[A-Za-z0-9._-]{1,32}',fallback_version):
        folders.append((fallback_bucket,fallback_version))
    for folder,file_version in folders:
        path=CACHE/folder/(rid+'-'+file_version+'.audio')
        try:
            if not path.is_file() or path.is_symlink() or not path.resolve().is_relative_to(CACHE.resolve()):
                continue
            info=path.stat()
            changed=variant.get('changed')
            if changed and info.st_mtime<datetime.fromisoformat(changed.replace('Z','+00:00')).timestamp():
                continue
            if info.st_size>4096:
                return path
        except (OSError,ValueError):
            continue
    return None


def listen_audio(lib,body):
    """Полное прослушивание без подтверждения и изменения статуса.

    Сохранённые копии и локальные файлы читаем сразу, а недостающую версию
    активного каталога получаем из S3 или резервного GitHub-хранилища.
    """
    target=None
    remote=None
    with LOCK:
        row=lib.catalog.get(body.get('uri'),{})
        v=next((v for v in row.get('variants',()) if v['id']==body.get('id')
                and v['key']==body.get('key') and v.get('version')==body.get('version')),None)
        if not v or row.get('blocked') or v['kind'] not in ('local','fcensor'):
            raise ValueError('Вариант изменился')
        if v['kind']=='local':
            target=checked_local(lib,next((p for p,f in lib.local.items() if f['id']==v['id']),None))
        else:
            target=saved_replacement(lib.idx.data,v)
            if target is None:
                # Не доверяем адресам или путям из запроса: берём только поля
                # проверенного варианта активного каталога.
                remote={key:v.get(key) for key in (
                    'kind','storage','catalog','bucket','track_id','version')}
    if target is None:
        target=remote_file(remote)
    return render_audio(target,{},0)


def mix_audio(lib,body):
    rid=body.get('id')
    if not isinstance(rid,str) or not re.fullmatch(r'[0-9]{1,18}',rid):
        raise ValueError()
    target=None
    with LOCK:
        if rid not in lib.idx.data.get('rows',{}):
            raise ValueError('Неизвестная запись')
        target=local_s3.track(rid) or mix_files(lib).get(rid)
        if target is not None and target in lib.local:
            checked_local(lib,target)
        if target is None:
            variant=mix_variant(lib,rid)
    if target is None:
        target=remote_file(variant)
    return render_audio(target,{},0)



def mix_covers(lib,body):
    # Справочные метаданные только для видимой страницы. Медиатеку не передаём.
    ids=body.get('ids')
    if not isinstance(ids,list) or not 1<=len(ids)<=32:
        raise ValueError('Размер страницы')
    with LOCK:
        records=lib.idx.data.get('rows',{})
        if not all(isinstance(k,str) and re.fullmatch(r'[0-9]{1,18}',k) and k in records for k in ids):
            raise ValueError('Неизвестный номер записи')
    # Внутренние ID каталога не являются номерами треков Яндекс Музыки.
    ids=[k for k in ids if len(k)<=14]
    if not ids:
        return {}
    url='https://api.music.yandex.net/tracks?track-ids='+','.join(ids)
    result={}
    try:
        with urllib.request.urlopen(url,timeout=6) as response:
            items=json.loads(response.read(2_000_000)).get('result',[])
        for item in items:
            if not isinstance(item,dict):
                continue
            k=str(item.get('id',''))
            cover=item.get('coverUri') or ''
            if k in ids and re.fullmatch(r'avatars\.yandex\.net/get-music-content/[\w./-]+/%%',cover):
                albums=item.get('albums') or [{}]
                result[k]=dict(cover='https://'+cover[:-2],ms=int(item.get('durationMs') or 0),
                               album=clean(albums[0].get('title')))
    except (OSError,ValueError,TypeError) as e:
        log('Рекомендации без обложек. '+type(e).__name__)
    return result


class Library:
    def __init__(self):
        self.upstream=load(registry.INDEX,{})
        self.imported={}
        self.import_stamp=None
        self.idx=registry.Registry(self.upstream)
        self.check_import()
        self.marks=load(STATE,{})
        self.mix_hidden=set(load(HIDDEN_MIX,[]))
        self.mix_sources=None
        self.mix_version=0
        self.all=load(LIB,{})
        self.local={}
        self.rows=[]
        self.refreshed=0
        self.version=int(time.time()*1000)
        self.failed=self.idx.data.get('failed',False)
        self.refreshing=False
        self.completed=0
        self.refresh_error=''
        self.approving=set()
        self.errors={}
        self.active=''
        self.rebuild()

    def check_import(self):
        stamp=local_s3.catalog_stamp()
        if stamp==self.import_stamp:
            return False
        try:
            rows=local_s3.catalog(stamp,self.idx.data.get('rows',{}))
        except (ValueError,TypeError,OSError,KeyError,AttributeError) as e:
            log('Локальный каталог не принят, сохранён предыдущий. '+type(e).__name__)
            self.import_stamp=stamp
            return False
        self.import_stamp=stamp
        if rows==self.imported:
            return False
        self.imported=rows
        self.idx=registry.Registry(local_s3.merged(self.upstream,rows))
        log('Локальный каталог S3 обновлён. Записей '+str(len(rows)))
        return True

    def save(self):
        store(STATE,self.marks)

    def publish(self,tracks):
        if not isinstance(tracks,list) or len(tracks)>30000:
            raise ValueError()
        data={}
        for raw in tracks:
            try:
                item=track(raw)
                data[item['uri']]=item
            except (ValueError,TypeError,KeyError):
                continue
        if not data:
            raise ValueError('Пустой список')
        if self.all!=data:
            store(LIB,data)
            self.all=data
            self.rebuild()
        log(f'Проверена медиатека. Уникальных записей {len(self.all)}, совпадений с базой {len(self.notices)}.')

    def rebuild(self):
        sources=(self.idx,self.all,self.local)
        if self.mix_sources is None or any(a is not b for a,b in zip(sources,self.mix_sources)):
            self.mix_sources=sources
            self.mix_version=self.version+1
            self.mix=None
        skip=ROOT.parent/'ignored-tracks.txt'
        ignored=MUTES | (set(skip.read_text(encoding='utf-8-sig').splitlines()) if skip.exists() else set())
        rows=[]
        index={}
        local={}
        keys={}
        for p,f in self.local.items():
            local.setdefault(song(f['title']),[]).append((p,f))
            if p.stem.isdecimal():
                keys[p.stem]=(p,f)
        for t in self.all.values():
            if t['playable']:
                index.setdefault(identity(t),[]).append(t)
        self.notices={}
        self.candidates={}
        self.catalog={}
        seen=set()
        inputs=dict(self.all)
        for uid,m in self.marks.items():
            if m.get('track') and uid not in inputs:
                inputs[uid]=m['track']
        for uid,t in inputs.items():
            if label(t) in ignored:
                continue
            m=self.marks.get(uid,{})
            record=self.idx.match(t)
            rid=registry.revision(record)
            marked=bool(m.get('reason'))
            blocked=bool(m.get('blocked'))
            dismissed=m.get('ignore')==rid and bool(rid)
            if blocked:
                rows.append(dict(t,marked=marked,mark=m.get('mark'),reason='Только Spotify',status='blocked',
                                 record=None,variants=[],chosen='',auto='',updated=m.get('at',0),stale=False,
                                 checked=m.get('checked',0),blocked=True))
                self.catalog[uid]=rows[-1]
                self.candidates[uid]=[]
                continue
            if record and not dismissed:
                self.notices[uid]=record
            if not marked and t['playable'] and (not record or dismissed):
                continue
            if not marked and not t['playable']:
                if identity(t) in seen:
                    continue
                seen.add(identity(t))
            variants=[]
            # Для сравнения подходят только записи самой медиатеки и локальные файлы.
            pairs=list(local.get(song(t['title']),[]))
            if record and record['id'] in keys and keys[record['id']] not in pairs:
                pairs.insert(0,keys[record['id']])
            # Явная привязка переживает изменение названия, тегов и внешнего указателя.
            preferred=m.get('chosen','') if marked or not t['playable'] else ''
            linked=m.get('bound','')
            if linked or preferred.startswith('local:'):
                for path,entry in self.local.items():
                    rel=path.relative_to(MUSIC).as_posix()
                    if (rel==linked or preferred.rpartition('#')[0]=='local:'+rel) and (path,entry) not in pairs:
                        pairs.insert(0,(path,entry))
            for p,f in pairs:
                relative=p.relative_to(MUSIC).as_posix()
                manual=relative==linked or preferred.rpartition('#')[0]=='local:'+relative
                by_id=record and p.stem==record['id']
                if not manual and not by_id and not (credits(f['artist']) & credits(t['artist'])):
                    continue
                review=bool(f['ms'] and t['ms'] and abs(f['ms']-t['ms'])>4500)
                if not manual and not by_id and identity(t)!=identity(f) and review:
                    continue
                # Решение привязано к конкретной версии файла. Перезапись требует повторной проверки.
                key='local:'+relative+'#'+str(f['sig'][0])
                variants.append(dict(source='Локальный файл',kind='local',title=f['title'],artist=f['artist'],
                    ms=f['ms'],id=f['id'],key=key,note=relative,repo=bool(by_id),review=review))
            if record and (record.get('bucket') or record.get('catalog')=='s3'):
                details=self.idx.data.get('rows',{}).get(record['id'],{})
                fid='fcensor:'+rid
                catalog=record.get('catalog','')
                storage='s3' if catalog=='s3' else 'github'
                bucket='' if storage=='s3' else record.get('bucket','')
                version=str(record.get('catalogVersion') if storage=='s3' and record.get('catalogVersion') else record['v'])
                fallback_bucket,fallback_version='',''
                if storage=='s3':
                    candidate_bucket=str(record.get('bucket') or '')
                    candidate_version=str(record.get('v') or '')
                    if FC_BUCKET.fullmatch(candidate_bucket) and re.fullmatch(
                            r'[A-Za-z0-9._-]{1,32}',candidate_version):
                        fallback_bucket=candidate_bucket
                        fallback_version=candidate_version
                variants.append(dict(source='F_ckCensor',kind='fcensor',
                    title=details.get('title') or t['title'],artist=details.get('artist') or t['artist'],
                    ms=int(record.get('ms') or details.get('ms') or t['ms'] or 0),id=fid,key=fid,
                    review=bool(record.get('review') or record.get('change')),
                    note='Запись из каталога F_ckCensor',repo=True,bucket=bucket,
                    catalog=catalog,storage=storage,
                    changed=record.get('change',''),
                    fallback_bucket=fallback_bucket,fallback_version=fallback_version,
                    track_id=str(record['id']),version=version))
            for other in index.get(identity(t),[]):
                if uid!=other['uri']:
                    link='https://open.spotify.com/track/'+other['uri'].split(':')[-1]
                    variants.append(dict(source='Spotify',kind='reference',title=other['title'],artist=other['artist'],
                        id=link,key=link,ms=other['ms'],note='Другая запись Spotify'+((' · '+other['album']) if other['album'] else '')))
            cards=list(m.get('results',[]))
            if not t['playable']:
                cards+=self.legacy.get(label(t),[]) if hasattr(self,'legacy') else []
            used=set()
            for item in cards:
                url=item.get('url','')
                if url in used or not valid_link(url):
                    continue
                used.add(url)
                variants.append(dict(item,id=url,key=url,kind='reference'))
            for variant in variants:
                if variant.get('kind')=='reference':
                    variant['full']=bool(reference_audio.full_kind(variant.get('id')))
                elif variant.get('kind')=='fcensor':
                    variant['stored']=saved_replacement(self.idx.data,variant) is not None
            variants.sort(key=lambda v: 0 if v['kind']=='fcensor' else 1 if v['kind']=='local' else 2)
            variants=[v for v in variants if v['key'] not in m.get('rejected',[])]
            chosen=next((v for v in variants if v['key']==preferred),None)
            stale=bool(preferred and not chosen)
            if not chosen and not marked and not t['playable'] and not stale:
                chosen=next((v for v in variants if v['kind'] in ('fcensor','local') and not v.get('review')),None)
            auto_variant=None
            if not chosen and record:
                auto_variant=next((v for v in variants if v['kind']=='fcensor'),None)
            error=''
            approved_ref=''
            if chosen:
                variants.remove(chosen)
                variants.insert(0,chosen)
                error=self.errors.get((uid,chosen['key']),'')
                approved=bool(m.get('approved') and chosen['kind']=='local'
                              and chosen['key']==m.get('chosen'))
                if approved:
                    approved_ref=m['approved']
                if error:
                    status='unverified'
                elif approved and m.get('verified')!=chosen['key']:
                    status='approved'
                else:
                    status='done'
            elif not marked and t['playable']:
                status='warn'
            elif variants:
                status='compare'
            else:
                status='pending'
            row=dict(t,marked=marked,mark=m.get('mark'),reason=m.get('reason') or ('Возможна цензура' if t['playable'] else 'Недоступен'),
                     status=status,record=record,variants=variants,chosen=chosen['id'] if chosen else '',
                     auto=auto_variant['id'] if auto_variant else '',
                     updated=m.get('at',0),stale=stale,bookmark=m.get('bookmark',''),checked=m.get('checked',0),
                     providers=m.get('providers',{}),retry=bool(m.get('retry')),error=error,rejected=bool(m.get('rejected')),
                     approved=approved_ref)
            rows.append(row)
            self.candidates[uid]=variants
            self.catalog[uid]=row
        order={'compare':0,'approved':1,'unverified':2,'pending':3,'warn':4,'done':5,'blocked':6}
        self.rows=sorted(rows,key=lambda x:(not x['marked'],order[x['status']],-x['updated'],x['artist'].casefold()))
        self.version+=1

    def watched_records(self):
        return {r['record']['id'] for r in self.rows if r.get('record') and
                (r.get('marked') or not r['playable']) and not r['chosen'].startswith('file:')}

    def snapshot(self):
        data=self.idx.data
        return dict(version=self.version,mixVersion=self.mix_version,rows=self.rows,checked=data.get('checked',0),failed=self.failed,
            catalogSource=data.get('catalogSource','github'),localCount=data.get('localCount',0),
            localS3=local_s3.enabled(),
            sources=data.get('sources',{}),refreshing=self.refreshing,
            completed=self.completed,refreshError=self.refresh_error,
            active=self.active,count=len(data.get('rows',{})),size=len(self.all),local=len(self.local),
            localReady=hasattr(self,'legacy'),
            stores=len({x['bucket'] for x in registry.github_rows(data).values() if x['bucket']}))

    def action(self,op,b):
        uid=b.get('uri','')
        if not URI.fullmatch(uid):
            raise ValueError()
        row=self.catalog.get(uid,{})
        item=self.all.get(uid) or (track(b['track']) if 'track' in b else self.marks.get(uid,{}).get('track'))
        if not item or item['uri']!=uid or label(item) in MUTES:
            raise ValueError()
        rec=self.idx.match(item)
        rev=registry.revision(rec)
        m=dict(self.marks.get(uid,{}))
        m.update(track=item,at=int(time.time()*1000))
        if op=='mark':
            if m.get('reason') and not b.get('changeReason') and not m.get('blocked'):
                return
            pos=None if b.get('ms') is None else max(0,min(int(b['ms']),item.get('ms') or 86400000))
            if m.get('mark') is not None:
                pos=m['mark']
            m.update(reason='Другая запись' if b.get('wrong') else 'Цензура', mark=pos,checked=0)
            m.pop('ignore',None)
            m.pop('blocked',None)
        elif op=='block':
            m['blocked']=True
        elif op=='allow':
            m.pop('blocked',None)
            if not any(k in m for k in ('reason','chosen','ignore','results')):
                m={}
        elif op=='bind':
            path=next((p for p,f in self.local.items() if f['id']==b.get('id')),None)
            if not path or not safe_file(path):
                raise ValueError('Файл недоступен')
            info=path.stat()
            if (info.st_mtime_ns,info.st_size)!=self.local[path]['sig']:
                LOCAL.set()
                raise ValueError('Файл изменился')
            rel=path.relative_to(MUSIC).as_posix()
            key='local:'+rel+'#'+str(info.st_mtime_ns)
            m.update(bound=rel,chosen=key,rejected=[x for x in m.get('rejected',[]) if x!=key])
            m.pop('approved',None)
            m.pop('verified',None)
            m.setdefault('reason','Другая запись')
            for k in ('revision','ignore','blocked'):
                m.pop(k,None)
        elif op=='clear':
            m={}
        elif op=='dismiss':
            m={'ignore':rev,'track':item}
        elif op=='retry':
            if self.active==uid or m.get('retry'):
                raise ValueError('Поиск уже запущен')
            m.update(checked=0,retry=True)
            if item['playable']:
                m.setdefault('reason','Цензура')
        elif op=='reset':
            for k in ('chosen','bound','revision'):
                m.pop(k,None)
            m.pop('approved',None)
            m.pop('verified',None)
            m.update(reason=m.get('reason') or row.get('reason') or 'Цензура',checked=0)
        elif op=='restore':
            m.update(rejected=[])
        elif op in ('select','reject','remember'):
            v=next((x for x in self.candidates.get(uid,[]) if x['id']==b.get('id')),None)
            if not v:
                raise ValueError('Вариант изменился')
            if op=='reject':
                m['rejected']=list(set(m.get('rejected',[])+[v['key']]))
                m['checked']=0
                if v['key']==m.get('chosen'):
                    m.pop('chosen',None)
                    m.pop('verified',None)
                if v['id']==m.get('approved'):
                    m.pop('approved',None)
                    m.pop('verified',None)
                    m.pop('chosen',None)
                    m.pop('bound',None)
            elif op=='select':
                if v['kind'] not in ('local','fcensor'):
                    raise ValueError()
                m.update(chosen=v['key'])
                m.pop('revision',None)
                m.pop('bound',None)
                m.pop('approved',None)
                m.pop('verified',None)
                if v['kind']=='local':
                    m['bound']=v['note']
            else:
                if v['kind']!='reference':
                    raise ValueError()
                m['bookmark']=v['id']
            m.setdefault('reason','Цензура' if item['playable'] else 'Недоступен')
        else:
            raise ValueError()
        if m:
            self.marks[uid]=m
        else:
            self.marks.pop(uid,None)
        self.save()
        self.rebuild()
        WAKE.set()

    def pending(self):
        now=time.time()
        for row in self.rows:
            if row.get('retry') and not row.get('blocked'):
                uid=row['uri']
                return uid,self.all.get(uid) or self.marks[uid]['track']
        for row in self.rows:
            if row.get('blocked') or (not row['marked'] and row['playable']):
                continue
            if row['status'] in ('done','unverified','approved'):
                continue
            uid=row['uri']
            if now-row['checked'] < (86400 if row['variants'] else 21600):
                continue
            return uid,self.all.get(uid) or self.marks[uid]['track']
        return None

def legacy():
    output={}
    for r in load(SC/'other-sources.json',{}).get('tracks',[]):
        if r.get('status') not in ('found','official_only'):
            continue
        for link in r.get('links',[]):
            if valid_link(link.get('url','')):
                output.setdefault(r['name'],[]).append(dict(source=link['label'].split(' · ')[0],url=link['url'],
                    title=r['name'].partition(' — ')[2],artist=r['name'].partition(' — ')[0],
                    ms=0,note=link['label']))
    return output


def refresh_index(lib):
    with LOCK:
        SYNC.clear()
        lib.refreshing=True
        lib.version+=1
        old=lib.upstream
        watched=lib.watched_records()
    try:
        fresh=registry.refresh(old,log,watched)
        with LOCK:
            lib.upstream=fresh
            lib.idx=registry.Registry(local_s3.merged(fresh,lib.imported))
            lib.failed=fresh['failed']
            lib.refresh_error=''
            lib.rebuild()
            catalog_dates(lib)
        WAKE.set()
    except Exception as e:
        error=registry.error_text(e)
        log('Сохранена предыдущая версия базы. Ошибка обновления '+error)
        with LOCK:
            lib.failed=True
            lib.refresh_error=error
    finally:
        with LOCK:
            lib.refreshing=False
            lib.completed+=1
            lib.version+=1


def watch_index(lib):
    while True:
        refresh_index(lib)
        retry=lib.failed or lib.idx.data.get('sources',{}).get('s3',{}).get('error')
        SYNC.wait(180 if retry else registry.INTERVAL)


def watch_local(lib):
    first=True
    while True:
        LOCAL.clear()
        try:
            found=files(lib.local)
            refs=legacy()
            with LOCK:
                imported=lib.check_import()
                saved_changed=any(v.get('stored')!=(saved_replacement(lib.idx.data,v) is not None)
                    for row in lib.rows for v in row['variants'] if v.get('kind')=='fcensor')
            if first or imported or found!=lib.local or refs!=lib.legacy or saved_changed:
                with LOCK:
                    lib.local=found
                    lib.legacy=refs
                    lib.rebuild()
                log(f'Локальная медиатека проверена. Записей {len(found)}.')
                first=False
                WAKE.set()
        except Exception as e:
            log('Ошибка локального поиска '+type(e).__name__)
        LOCAL.wait(25)

def watch_search(lib):
    while True:
        WAKE.wait(45)
        WAKE.clear()
        if lib.local=={} and not hasattr(lib,'legacy'):
            continue
        while True:
            with LOCK:
                query=lib.pending()
                if not query:
                    break
                uid,t=query
                lib.active=uid
                lib.version+=1
            try:
                diagnostics={}
                results=search(t,log,diagnostics)
                with LOCK:
                    row=lib.catalog.get(uid)
                    if row and not row.get('blocked') and (row['marked'] or not row['playable']):
                        m=lib.marks.setdefault(uid,{})
                        m['checked']=int(time.time())
                        m.pop('retry',None)
                        m['providers']=diagnostics
                        seen={r['url'] for r in results}
                        saved=[r for r in m.get('results',[]) if r.get('url') not in seen and
                               (diagnostics.get(r['source'],{}).get('error') or r['url']==m.get('bookmark'))]
                        m['results']=results+saved
                        lib.save()
                        log(f'Поиск карточек завершён. Найдено {len(results)}.')
                    lib.active=''
                    lib.rebuild()
            except Exception as e:
                log('Ошибка обработки карточек '+type(e).__name__)
                with LOCK:
                    lib.active=''
                    m=lib.marks.get(uid,{})
                    if m.pop('retry',None):
                        m.update(checked=int(time.time()),providers={'Поиск':dict(error=registry.error_text(e))})
                        lib.save()
                    lib.rebuild()
                break
            time.sleep(2)

def audio(lib,body):
    with LOCK:
        uri=body.get('uri')
        variant=next((x for x in lib.candidates.get(uri,[]) if x.get('id')==body.get('id')),None)
        if not variant or variant.get('kind') not in ('local','fcensor'):
            raise ValueError()
        if not body.get('clip'):
            row=lib.catalog.get(uri,{})
            if row.get('chosen')!=variant.get('id') and row.get('auto')!=variant.get('id'):
                raise ValueError()
        target=None
        if variant['kind']=='local':
            target=next((p for p,f in lib.local.items() if f['id']==variant['id']),None)
            checked_local(lib,target)
    pos=max(0,min(86400,int(body.get('start',0))/1000))
    if target is None:
        imported=local_s3.track(variant['track_id'])
        target=imported or remote_file(variant)
        if not imported and variant.get('changed'):
            # При неизменном номере нельзя выдавать старую локальную копию за новую.
            stamp=datetime.fromisoformat(variant['changed'].replace('Z','+00:00'))
            if target.stat().st_mtime < stamp.timestamp():
                raise ValueError('Локальная копия устарела. Выбери другой вариант или свой файл.')
    return render_audio(target,body,pos)

def render_audio(target,body,pos):
    gain=loudness_gain(target)
    cmd=[FFMPEG,'-nostdin','-v','error','-protocol_whitelist','file,pipe','-ss',str(pos),'-i',str(target),'-vn',
         '-af',f'volume={gain:.2f}dB,alimiter=limit=0.95:level=disabled']
    if body.get('clip'):
        cmd+=['-t','12','-ar','48000','-ac','2','-f','mp3','-b:a','128k','pipe:1']
    else:
        cmd+=['-t','1200','-ac','2','-f','mp3','-b:a','192k','pipe:1']
    with MEDIA:
        return subprocess.check_output(cmd,stderr=subprocess.DEVNULL,timeout=45,creationflags=subprocess.CREATE_NO_WINDOW)

def approve_reference(lib,body):
    """Скачивает полный файл по карточке-ссылке и только потом меняет решение."""
    uid=body.get('uri','')
    ref_id=body.get('id')
    if not URI.fullmatch(uid) or not isinstance(ref_id,str) or not ref_id:
        raise ValueError()
    with LOCK:
        row=lib.catalog.get(uid)
        variant=next((x for x in lib.candidates.get(uid,[]) if x.get('id')==ref_id
                      and x.get('kind')=='reference'),None)
        item=lib.all.get(uid) or (track(body['track']) if 'track' in body else
                                  lib.marks.get(uid,{}).get('track'))
        if not row or row.get('blocked') or not variant or not item or item['uri']!=uid or label(item) in MUTES:
            raise ValueError('Запись или вариант больше недоступны')
        if uid in lib.approving:
            raise reference_audio.ReferenceError('Полный файл уже скачивается. Подожди завершения.')
        existing=None
        downloads=lib.marks.get(uid,{}).get('downloads',{})
        if isinstance(downloads,dict) and isinstance(downloads.get(ref_id),str):
            candidate=MUSIC/downloads[ref_id]
            try:
                entry=lib.local.get(candidate)
                expected=int(item.get('ms') or 0)
                if (safe_file(candidate) and entry
                        and (not expected or abs(entry['ms']-expected)<=max(4500,int(expected*.02)))):
                    existing=candidate
            except OSError:
                pass
    if existing is None:
        with LOCK:
            if uid in lib.approving:
                raise reference_audio.ReferenceError('Полный файл уже скачивается. Подожди завершения.')
            lib.approving.add(uid)
        try:
            path=reference_audio.download(variant,item,MUSIC/'Замены',ffmpeg=FFMPEG,ffprobe=FFPROBE,
                                          soundcloud_dir=SC,notify=log)
        except reference_audio.ReferenceError as exc:
            with LOCK:
                lib.approving.discard(uid)
            log('Полный файл не скачан. '+str(exc))
            raise
        except Exception as exc:
            with LOCK:
                lib.approving.discard(uid)
            log('Полный файл не скачан. '+type(exc).__name__)
            raise reference_audio.ReferenceError('Не удалось скачать полный файл. Статус не изменён.') from exc
    else:
        path=existing
    with LOCK:
        lib.approving.discard(uid)
        row=lib.catalog.get(uid)
        current=next((x for x in lib.candidates.get(uid,[]) if x.get('id')==ref_id
                      and x.get('kind')=='reference'),None)
        mark=lib.marks.get(uid,{})
        if (not row or row.get('blocked') or not current or ref_id in mark.get('rejected',[])
                or label(item) in MUTES):
            log('Состояние трека изменилось во время загрузки полного файла.')
            raise reference_audio.ReferenceError(
                'Состояние трека изменилось во время загрузки. Файл сохранён в папке «Замены»; '
                'выбери его через «Свой файл». Статус не изменён.')
        try:
            resolved=Path(path).resolve()
            if not safe_file(resolved) or not resolved.is_relative_to(MUSIC.resolve()):
                raise reference_audio.ReferenceError('Полный файл сохранён вне папки music. Статус не изменён.')
            rel=resolved.relative_to(MUSIC.resolve()).as_posix()
            path=MUSIC/rel
            info=path.stat()
            sig=(info.st_mtime_ns,info.st_size)
            entry=lib.local.get(path)
            if not entry or entry.get('sig')!=sig:
                entry=dict(probe(path),sig=sig,id='file:'+secrets.token_hex(12),
                           recent=max(info.st_mtime,getattr(info,'st_birthtime',info.st_ctime)))
                lib.local[path]=entry
            expected=int(item.get('ms') or 0)
            if expected and abs(entry['ms']-expected)>max(4500,int(expected*.02)):
                raise reference_audio.ReferenceError(
                    'Длительность полного файла не совпала с треком. Статус не изменён.')
            key='local:'+rel+'#'+str(info.st_mtime_ns)
            m=dict(mark)
            m.update(track=item,at=int(time.time()*1000))
            m.pop('revision',None)
            m.pop('ignore',None)
            m.pop('verified',None)
            downloads=dict(m.get('downloads') or {}) if isinstance(m.get('downloads'),dict) else {}
            downloads[ref_id]=rel
            m.update(downloads=downloads,approved=ref_id,chosen=key,bound=rel)
            if not m.get('bookmark'):
                m['bookmark']=ref_id
            m['rejected']=[x for x in m.get('rejected',[]) if x!=ref_id]
            m.setdefault('reason',row.get('reason') or ('Цензура' if item['playable'] else 'Недоступен'))
            lib.marks[uid]=m
            lib.save()
            lib.rebuild()
            WAKE.set()
            return lib.snapshot()
        except reference_audio.ReferenceError:
            raise
        except Exception as exc:
            log('Не удалось зарегистрировать полный файл. '+type(exc).__name__)
            raise reference_audio.ReferenceError('Не удалось сохранить полный файл. Статус не изменён.') from exc

def command(lib,path,body):
    if path=='mixCovers':
        return mix_covers(lib,body)
    if path=='approve':
        return approve_reference(lib,body)
    with LOCK:
        if path=='recommendations':
            if lib.mix is None:
                lib.mix=recommendations(lib)
            return dict(lib.mix,hidden=sorted(lib.mix_hidden),
                        available=sorted(mix_available(lib)),version=lib.mix_version)
        if path=='mixHide':
            key=body['id']
            on=body.get('hide')
            if key not in lib.idx.data.get('rows',{}) or type(on) is not bool:
                raise ValueError('Нет такой рекомендации')
            updated=lib.mix_hidden.copy()
            (updated.add if on else updated.discard)(key)
            store(HIDDEN_MIX,sorted(updated))
            lib.mix_hidden=updated
            if on and local_s3.remove_track(key):
                log('Локальный S3. Скрытый трек '+key+' удалён.')
            log(f'Рекомендации. Скрытых {len(updated)}.')
            return {'hidden':sorted(updated)}
        if path=='library':
            lib.publish(body['tracks'])
            WAKE.set()
        elif path=='files':
            return {'files':[dict(id=f['id'],title=f['title'],artist=f['artist'],ms=f['ms'],
                                  recent=f.get('recent',0),name=p.relative_to(MUSIC).as_posix()) for p,f in lib.local.items()]}
        elif path=='playback':
            uid=body.get('uri')
            row=lib.catalog.get(uid,{})
            choice=next((v for v in row.get('variants',[]) if v['id']==row.get('chosen')
                         and v['key']==body.get('key')),None)
            if not choice:
                return {'same':True}
            key=choice['key']
            error=clean(body.get('error'),120)
            if error:
                lib.errors[uid,key]=error
                log('Ошибка воспроизведения '+choice['kind']+'. '+error)
            else:
                lib.errors.pop((uid,key),None)
                mark=lib.marks.get(uid)
                if mark and mark.get('chosen')==key and mark.get('verified')!=key:
                    mark=dict(mark)
                    mark['verified']=key
                    lib.marks[uid]=mark
                    lib.save()
            lib.rebuild()
        elif path=='refresh':
            now=time.monotonic()
            if lib.refreshing or SYNC.is_set():
                return {'busy':True}
            if lib.refreshed and now-lib.refreshed<30:
                return {'wait':max(1,int(31-(now-lib.refreshed)))}
            lib.refreshed=now
            SYNC.set()
            LOCAL.set()
            WAKE.set()
            return {'accepted':True,'completed':lib.completed}
        elif path=='status':
            if body.get('version')==lib.version:
                return {'same':True}
        elif path=='diagnostic':
            msg=re.sub(r'[^а-яА-ЯёЁa-zA-Z0-9 .,:#_+=-]','',clean(body.get('text'),420))
            log('Spotify. '+msg)
            return {'ok':True}
        elif path=='lookup':
            t=track(body['track'])
            record=lib.idx.match(t)
            mark=lib.marks.get(t['uri'],{})
            if mark.get('blocked') or mark.get('ignore')==registry.revision(record):
                record=None
            return {'record':record}
        else:
            lib.action(path,body)
        return lib.snapshot()

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass
    def allowed(self):
        return (self.headers.get('Origin')==ORIGIN and self.headers.get('Host')=='127.0.0.1:'+str(PORT)
            and self.path.startswith('/'+TOKEN+'/'))
    def respond(self,code,content=b'',typ='application/json; charset=utf-8'):
        self.send_response(code)
        self.send_header('Cache-Control','no-store')
        self.send_header('Access-Control-Allow-Origin',ORIGIN)
        self.send_header('Access-Control-Allow-Private-Network','true')
        self.send_header('Access-Control-Allow-Methods','POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers','Content-Type')
        self.send_header('Content-Type',typ)
        self.send_header('Content-Length',str(len(content)))
        self.end_headers()
        if content:
            self.wfile.write(content)
    def do_OPTIONS(self):
        self.respond(204 if self.allowed() else 403)
    def do_POST(self):
        if not self.allowed():
            try:
                size=min(max(0,int(self.headers.get('Content-Length','0'))),8_000_000)
                if size:
                    self.rfile.read(size)
            except (ValueError,OSError):
                pass
            return self.respond(403)
        try:
            size=int(self.headers.get('Content-Length','0'))
            if not 0<size<=8_000_000:
                raise ValueError()
            body=json.loads(self.rfile.read(size))
            op=self.path.rsplit('/',1)[1]
            if op=='listenAudio':
                return self.respond(200,listen_audio(self.server.lib,body),'audio/mpeg')
            if op=='mixAudio':
                return self.respond(200,mix_audio(self.server.lib,body),'audio/mpeg')
            if op=='audio':
                return self.respond(200,audio(self.server.lib,body),'audio/mpeg')
            data=command(self.server.lib,op,body)
            self.respond(200,json.dumps(data,ensure_ascii=False).encode())
        except (BrokenPipeError,ConnectionResetError):
            pass
        except Exception as e:
            cause=e.__cause__ or e
            if isinstance(e,reference_audio.ReferenceError):
                reason=str(e)
            elif isinstance(cause,subprocess.CalledProcessError):
                reason='Ошибка обработки звука FFmpeg'
            elif isinstance(cause,FileNotFoundError):
                reason='Файл или инструмент обработки недоступен'
            elif isinstance(cause,ValueError) and str(cause) in {
                    'Вариант изменился','Файл изменился','Файл недоступен','Поиск уже запущен',
                    'Локальная копия устарела. Выбери другой вариант или свой файл.'}:
                reason=str(cause)
            elif isinstance(cause,ValueError):
                reason='Запись или действие больше недоступны'
            else:
                reason=registry.error_text(cause)
            log('Запрос отклонён. '+reason)
            self.respond(400,json.dumps({'error':reason},ensure_ascii=False).encode())

def main(pid):
    global TOKEN
    TOKEN=(ROOT/'local.key').read_text(encoding='ascii').strip()
    if not re.fullmatch('[a-f0-9]{32}',TOKEN):
        raise ValueError()
    kernel=ctypes.WinDLL('kernel32',use_last_error=True)
    kernel.OpenProcess.restype=ctypes.c_void_p
    parent=kernel.OpenProcess(0x100000,False,pid)
    if not parent:
        return
    lib=Library()
    with ThreadingHTTPServer(('127.0.0.1',PORT),Handler) as server:
        server.lib=lib
        server.timeout=1
        log('Локальный модуль замен запущен.')
        catalog_snapshot(lib)
        for fn in (watch_index,watch_local,watch_search):
            threading.Thread(target=fn,args=(lib,),daemon=True).start()
        storage=filler=None
        if local_s3.enabled():
            storage=local_s3.Server(log)
            # Локальная копия каталога пополняется сама, пока работает Spotify.
            # Один поток не мешает воспроизведению и не блокирует HTTP-службу.
            filler=fill_local_s3.start_background(
                log, bucket=local_s3.BUCKET, hidden_path=HIDDEN_MIX,
                state_path=ROOT/'s3-fill-state.json', source=registry.S3,
                workers=1, retries=2, timeout=45, interval=60)
            log('Локальный S3. Фоновое наполнение запущено.')
        else:
            log('Локальный S3 отключён файлом-выключателем. Работаю с внешними источниками.')
        try:
            while kernel.WaitForSingleObject(ctypes.c_void_p(parent),0)==258:
                if storage:
                    storage.poll()
                server.handle_request()
        finally:
            if filler:
                filler.stop_event.set()
            if storage:
                storage.close()
        log('SpotifyModRepair завершился, работа остановлена.')

if __name__=='__main__':
    try:
        main(int(sys.argv[1]))
    except Exception as exc:
        log('Ошибка запуска '+type(exc).__name__)
        raise
