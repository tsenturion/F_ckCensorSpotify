"""Поиск только по открытым карточкам треков SoundCloud."""
import itertools
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / 'packages'))

LIBRARY = Path.home() / 'Desktop' / 'music'
RESULTS = ROOT / 'catalog.json'
URL = re.compile(r'https://soundcloud\.com/[a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+/?')

def read(path, default):
    return json.loads(path.read_text(encoding='utf-8-sig')) if path.exists() else default

def write(path, text):
    if path.exists() and path.read_bytes() == text.encode('utf-8'):
        return
    temp = path.with_suffix(path.suffix + '.tmp')
    try:
        with temp.open('w', encoding='utf-8', newline='') as f:
            f.write(text)
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)

def query(line):
    artist, sep, title = line.partition(' — ')
    artist = ' '.join(artist.split(', ')[:2])
    title = re.sub(r'\s*(?:\((?:feat|prod)\..*?\)|- Prod\..*)', '', title, flags=re.I)
    return (artist + ' ' + title).strip()

def card(t):
    if (getattr(t, 'kind', '') != 'track' or not t.public or t.sharing != 'public'
            or not URL.fullmatch(t.permalink_url or '')):
        return None
    return dict(title=t.title, user=t.user.username,
                url=t.permalink_url, ms=t.full_duration or t.duration,
                verified=bool(getattr(t.user, 'verified', False)),
                download=bool(t.downloadable and t.has_downloads_left),
                policy=t.policy, label=t.label_name or '',
                plays=t.playback_count or 0)

def lookup(api, words, limit=14):
    found = []
    for t in itertools.islice(api.search_tracks(words, limit=limit), limit):
        item = card(t)
        if item:
            found.append(item)
    return found
