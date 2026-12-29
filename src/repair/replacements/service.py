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
from datetime import datetime, timedelta
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from urllib.parse import quote, urlparse
sys.path.insert(0,str(Path(__file__).resolve().parent))
import registry
import reference_audio
from registry import ROOT,load,store,norm,identity,credits,song
from metadata_search import search

SC=ROOT.parent/'SoundCloud'
MUSIC=Path.home()/'Desktop'/'music'
STATE=ROOT/'marks.json'
LIB=ROOT/'library.json'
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
                    found[p]=dict(probe(p),sig=suffix,id='file:'+secrets.token_hex(12))
            except Exception as exc:
                log('Файл не прочитан. '+type(exc).__name__)
    return found

def valid_link(url):
    h=urlparse(url)
    return h.scheme=='https' and h.hostname in {'soundcloud.com','music.apple.com','musicbrainz.org','music.yandex.ru','music.youtube.com','www.youtube.com','youtu.be','open.spotify.com'}

def remote_file(variant):
    """Аудио из хранилища F_ckCensor; ключ кэша включает версию файла."""
    bucket=str(variant.get('bucket') or '')
    track=str(variant.get('track_id') or '')
    version=str(variant.get('version') or '')
    if not FC_BUCKET.fullmatch(bucket) or not track.isdecimal() or not re.fullmatch(r'[A-Za-z0-9._-]{1,32}',version):
        raise ValueError()
    folder=CACHE/bucket
    target=folder/(track+'-'+version+'.audio')
    if target.is_file() and target.stat().st_size>4096:
        return target
    key=(bucket,track,version)
    with REMOTE_GUARD:
        lock=REMOTE_LOCKS.setdefault(key,threading.Lock())
    with lock:
        if target.is_file() and target.stat().st_size>4096:
            return target
        folder.mkdir(parents=True,exist_ok=True)
        temp=folder/('.'+track+'-'+version+'-'+secrets.token_hex(4)+'.part')
        url=f'https://raw.githubusercontent.com/fcensor-data/{bucket}/refs/heads/main/tracks/{track}?v={quote(version)}'
        total=0
        try:
            request=urllib.request.Request(url,headers={
                'User-Agent':'SpotifyModRepair/1.6 (local audio replacement)',
                'Cache-Control':'no-cache, max-age=0',
            })
            with urllib.request.urlopen(request,timeout=45) as response, temp.open('wb') as output:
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
            log('Аудио замены получено из хранилища F_ckCensor.')
            return target
        except Exception as exc:
            log('Хранилище F_ckCensor не отдало файл. '+type(exc).__name__)
            raise ValueError() from exc
        finally:
            temp.unlink(missing_ok=True)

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

class Library:
    def __init__(self):
        self.idx=registry.Registry(load(registry.INDEX,{}))
        self.marks=load(STATE,{})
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
            if record and record.get('bucket'):
                details=self.idx.data.get('rows',{}).get(record['id'],{})
                fid='fcensor:'+rid
                variants.append(dict(source='F_ckCensor',kind='fcensor',
                    title=details.get('title') or t['title'],artist=details.get('artist') or t['artist'],
                    ms=int(record.get('ms') or details.get('ms') or t['ms'] or 0),id=fid,key=fid,
                    review=bool(record.get('review') or record.get('change')),
                    note='Запись из каталога F_ckCensor',repo=True,bucket=record['bucket'],
                    changed=record.get('change',''),
                    track_id=str(record['id']),version=str(record['v'])))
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
        return dict(version=self.version,rows=self.rows,checked=data.get('checked',0),failed=self.failed,
            sources=data.get('sources',{}),refreshing=self.refreshing,
            completed=self.completed,refreshError=self.refresh_error,
            active=self.active,count=len(data.get('rows',{})),size=len(self.all),local=len(self.local),
            stores=len({x['bucket'] for x in data.get('rows',{}).values() if x['bucket']}))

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
        old=lib.idx.data
        watched=lib.watched_records()
    try:
        fresh=registry.refresh(old,log,watched)
        with LOCK:
            lib.idx=registry.Registry(fresh)
            lib.failed=fresh['failed']
            lib.refresh_error=''
            lib.rebuild()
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
        SYNC.wait(180 if lib.failed else registry.INTERVAL)


def watch_local(lib):
    first=True
    while True:
        LOCAL.clear()
        try:
            found=files(lib.local)
            refs=legacy()
            if first or found!=lib.local or refs!=lib.legacy:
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
            if not target or not safe_file(target):
                raise ValueError('Файл недоступен')
            info=target.stat()
            if (info.st_mtime_ns,info.st_size)!=lib.local[target]['sig']:
                LOCAL.set()
                raise ValueError('Файл изменился')
    pos=max(0,min(86400,int(body.get('start',0))/1000))
    if target is None:
        target=remote_file(variant)
        if variant.get('changed'):
            # При неизменном номере нельзя выдавать старую локальную копию за новую.
            stamp=datetime.fromisoformat(variant['changed'].replace('Z','+00:00'))
            if target.stat().st_mtime < stamp.timestamp():
                raise ValueError('Локальная копия устарела. Выбери другой вариант или свой файл.')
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
                entry=dict(probe(path),sig=sig,id='file:'+secrets.token_hex(12))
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
    if path=='approve':
        return approve_reference(lib,body)
    with LOCK:
        if path=='library':
            lib.publish(body['tracks'])
            WAKE.set()
        elif path=='files':
            return {'files':[dict(id=f['id'],title=f['title'],artist=f['artist'],ms=f['ms'],
                                  name=p.relative_to(MUSIC).as_posix()) for p,f in lib.local.items()]}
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
        for fn in (watch_index,watch_local,watch_search):
            threading.Thread(target=fn,args=(lib,),daemon=True).start()
        while kernel.WaitForSingleObject(ctypes.c_void_p(parent),0)==258:
            server.handle_request()
        log('SpotifyModRepair завершился, работа остановлена.')

if __name__=='__main__':
    try:
        main(int(sys.argv[1]))
    except Exception as exc:
        log('Ошибка запуска '+type(exc).__name__)
        raise
