"""Проверки модуля замен: живой реестр, выбор версии и выдача аудио."""
import contextlib
import json
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import registry  # noqa: E402
import reference_audio  # noqa: E402
import service  # noqa: E402


def catalog(bucket, track_id=111, version='7', title='Тестовый трек', artist='Тестовый Исполнитель'):
    return {
        'sources': [{
            'tracks': {str(track_id): {
                'title': title, 'artists': [{'name': artist}], 'durationMs': 180000,
            }},
            'tracksStorages': [{
                'urlTemplate': 'raw.githubusercontent.com/fcensor-data/' + bucket + '/refs/heads/main/tracks/%%',
                'trackIds': [{'id': track_id, 'durationMs': 180000, 'v': version}],
            }],
        }],
    }


class RegistryTests(unittest.TestCase):
    def test_changed_secondary_storage_refreshes_catalog(self):
        old = {
            'checked': 1,
            'repos': {'FkCensorData': 'same', 'FkCensorData_01': 'old'},
            'rows': {'111': {'title': 'Тестовый трек', 'artist': 'Тестовый Исполнитель',
                             'ms': 180000, 'v': '7', 'bucket': 'FkCensorData_01'}},
            'etags': {'repos': 'R', 'list': 'L', 'table': 'T'},
        }
        calls = []

        def fake_fetch(url, etag=None):
            calls.append((url, etag))
            if 'api.github.com' in url:
                return json.dumps([
                    {'name': 'FkCensorData', 'pushed_at': 'same'},
                    {'name': 'FkCensorData_01', 'pushed_at': 'new'},
                ]), 'R2'
            if url.endswith('list_v2.json'):
                return json.dumps(catalog('FkCensorData_01', version='8')), 'L2'
            if 'spotify-matches.json' in url:
                return json.dumps([{'spotify_id': 'A' * 22, 'yandex_id': '111',
                                    'status': 'verified_review'}]), 'M1'
            return '# table', 'T2'

        with tempfile.TemporaryDirectory() as temp:
            index = Path(temp) / 'registry.json'
            with mock.patch.object(registry, 'fetch', side_effect=fake_fetch), \
                    mock.patch.object(registry, 'INDEX', index):
                result = registry.refresh(old, lambda _: None)
            self.assertEqual(result['rows']['111']['v'], '8')
            self.assertEqual(result['repos']['FkCensorData_01'], 'new')
            list_call = next(c for c in calls if c[0].endswith('list_v2.json'))
            table_call = next(c for c in calls if c[0].endswith('README.md'))
            self.assertIsNone(list_call[1], 'Изменение вторичного хранилища должно сбросить ETag')
            self.assertIsNone(table_call[1])
            self.assertEqual(json.loads(index.read_text(encoding='utf-8'))['rows']['111']['v'], '8')
            self.assertEqual(json.loads(index.read_text(encoding='utf-8'))['exact']['A' * 22]['yandex_id'], '111')

    def test_match_uses_artists_duration_and_storage(self):
        data = {
            'repos': {'FkCensorData_22': '2026-12-09T18:15:36Z'},
            'rows': {'103739720': {
                'title': 'В такт', 'artist': 'danchainz, MAYOT, blago white',
                'ms': 176483, 'v': '1796668502', 'bucket': 'FkCensorData_22',
            }},
        }
        match = registry.Registry(data).match(
            {'title': 'В такт', 'artist': 'danchainz, MAYOT, blago white', 'ms': 176000})
        self.assertEqual(match, {
            'id': '103739720', 'v': '1796668502', 'ms': 176483,
            'bucket': 'FkCensorData_22', 'updated': '2026-12-09T18:15:36Z',
        })
        self.assertIsNone(registry.Registry(data).match(
            {'title': 'В такт', 'artist': 'Другой Исполнитель', 'ms': 176000}))

    def test_exact_spotify_id_is_prioritized_and_negative_is_blocked(self):
        data = {
            'rows': {'222': {
                'title': 'Точный трек', 'artist': 'Точный Исполнитель',
                'ms': 180000, 'v': '3', 'bucket': 'FkCensorData_01',
            }},
            'repos': {'FkCensorData_01': '2026-12-28T10:00:00Z'},
            'exact': {
                'A' * 22: {'yandex_id': '222', 'status': 'verified_review'},
                'B' * 22: {'yandex_id': '222', 'status': 'Не совпадает'},
            },
        }
        idx = registry.Registry(data)
        exact = idx.match({'uri': 'spotify:track:' + 'A' * 22,
                           'title': 'Совсем другое название', 'artist': 'Другой', 'ms': 1})
        self.assertEqual(exact['id'], '222')
        self.assertTrue(exact['exact'])
        self.assertIsNone(idx.match({'uri': 'spotify:track:' + 'B' * 22,
                                     'title': 'Точный трек', 'artist': 'Точный Исполнитель', 'ms': 180000}))


class IndexUpdateTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.index=Path(tmp.name)/'registry.json'
        self.bucket='FkCensorData_01'
        self.date='2026-01-02T00:00:00Z'
        self.pushed='2026-01-03T00:00:00Z'
        self.matches=json.dumps([{'spotify_id':'A'*22,'yandex_id':'111'}])
        self.repo_down=False
        self.catalog=json.dumps(catalog(self.bucket))
        self.etag='M1'

    def fetch(self,url,etag=None):
        if url==registry.MATCHES:
            return self.matches,self.etag
        if url==registry.REPOS:
            if self.repo_down:
                raise TimeoutError()
            return json.dumps([dict(name='FkCensorData',pushed_at='base'),
                               dict(name=self.bucket,pushed_at=self.pushed)]),'R'
        if url.endswith('list_v2.json'):
            return self.catalog,'L'+self.etag
        if url.endswith('README.md'):
            return 'Таблица','T'+self.etag
        self.assertIn('commits?path=tracks%2F111',url)
        return json.dumps([{'commit':{'committer':{'date':self.date}}}]),'H'

    def update(self,previous):
        with mock.patch.object(registry,'INDEX',self.index),mock.patch.object(registry,'fetch',self.fetch):
            return registry.refresh(previous,lambda _:None,{'111'})

    def test_rejected_etags_and_partial_failure(self):
        old=self.update({})
        self.etag='M2'
        self.repo_down=True
        self.matches='{'
        self.catalog='{}'
        new=self.update(old)
        self.assertTrue(new['failed'])
        self.assertEqual(new['etags'],old['etags'])
        self.assertEqual(new['exact'],old['exact'])
        self.assertEqual(new['rows'],old['rows'])
        self.assertTrue(all(s['error'] for s in new['sources'].values()))
        self.assertEqual(registry.load(self.index,{}),new)

    def test_change_without_version_and_reinstall(self):
        first=self.update({})
        self.pushed='2026-01-04T00:00:00Z'
        second=self.update(first)
        self.assertFalse(second['history']['111']['change'])
        self.date=self.pushed='2026-01-05T00:00:00Z'
        new=self.update(second)
        self.assertEqual(new['history']['111']['change'],self.date)
        import runpy
        deploy=runpy.run_path(str(HERE.parent/'deploy-replacements.py'))
        deploy['install_seed'](HERE/'registry.json', self.index)
        self.assertEqual(registry.load(self.index,{}),new)

class S3CatalogTests(unittest.TestCase):
    """Проверяем независимость каталогов на разных версиях одной записи."""
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        patch=mock.patch.object(registry,'INDEX',Path(tmp.name)/'registry.json')
        patch.start()
        self.addCleanup(patch.stop)
        self.github=catalog('FkCensorData_01',version='7')
        self.s3=catalog('ignored',version='9',title='Основная')
        src=self.s3['sources'][0]
        group=src['tracksStorages'][0]
        group['urlTemplate']=registry.S3+'metadata'
        group['trackIds'].extend([222,600000001000000])
        src['tracks']['600000001000000']=dict(title='Другой трек',artists=[dict(name='Другой')])
        self.table=r'| [Снежок](https://music.yandex.ru/track/222) | [\[виа\] гагарин](https://music.yandex.ru/artist/1) |'
        self.down=set()
        self.requests=[]
        self.s3_tag='s1'

    def fetch(self,url,etag=None):
        self.requests.append((url,etag))
        if url==registry.MATCHES:
            return json.dumps([dict(spotify_id='A'*22,yandex_id='111')]),'match'
        if url==registry.REPOS:
            return json.dumps([dict(name='FkCensorData',pushed_at='base')]),'repo'
        base=registry.S3 if url.startswith(registry.S3) else registry.BASE
        if base in self.down:
            raise TimeoutError()
        primary=base==registry.S3
        if url==base+'list_v2.json':
            data,tag=json.dumps(self.s3 if primary else self.github),self.s3_tag if primary else 'g1'
        elif url==base+'README.md':
            data,tag=(self.table,'s2') if primary else ('таблица','g2')
        else:
            raise AssertionError('Запрос вне каталога')
        return (None if etag==tag else data),tag

    def sync(self,old=None):
        with mock.patch.object(registry,'fetch',self.fetch):
            return registry.refresh(old or {},lambda message:None)

    def test_primary_and_tags(self):
        one=self.sync()
        self.assertEqual(one['catalogSource'],'s3')
        self.assertEqual(len(one['rows']),3)
        self.assertEqual(one['rows']['222']['artist'],'[виа] гагарин')
        self.assertEqual(one['rows']['111']['v'],'9')
        self.assertEqual(registry.github_rows(one)['111']['v'],'7')
        idx=registry.Registry(one)
        linked=idx.match(dict(uri='spotify:track:'+'A'*22))
        self.assertEqual(linked['catalogVersion'],'9')
        self.assertEqual(linked['v'],'7')
        self.assertFalse(idx.describe('222',one['rows']['222'],{})['bucket'])
        self.requests.clear()
        two=self.sync(one)
        self.assertEqual(one['rows'],two['rows'])
        self.assertIn((registry.S3+'list_v2.json','s1'),self.requests)
        self.assertIn((registry.BASE+'list_v2.json','g1'),self.requests)
        self.assertIn((registry.S3+'README.md','s2'),self.requests)
        self.assertIn((registry.BASE+'README.md','g2'),self.requests)

    def test_failover_and_recovery(self):
        one=self.sync()
        self.down={registry.S3}
        two=self.sync(one)
        self.assertEqual(two['catalogSource'],'github')
        self.assertEqual(two['rows'],one['githubRows'])
        self.assertFalse(two['failed'])
        self.assertTrue(two['sources']['s3']['error'])
        self.down={registry.BASE}
        three=self.sync(two)
        self.assertEqual(three['catalogSource'],'s3')
        self.assertEqual(three['rows'],one['rows'])
        self.assertEqual(three['githubRows'],two['rows'])
        self.assertFalse(three['failed'])

    def test_no_service_keeps_last_snapshot(self):
        one=self.sync()
        self.down={registry.S3,registry.BASE}
        two=self.sync(one)
        self.assertTrue(two['failed'])
        self.assertEqual(one['rows'],two['rows'])
        self.assertEqual(one['githubRows'],two['githubRows'])
        self.assertEqual(one['etags'],two['etags'])
        self.assertEqual(two,registry.load(registry.INDEX,{}))

    def test_partial_json_and_foreign_template_do_not_replace_snapshot(self):
        one=self.sync()
        group=self.s3['sources'][0]['tracksStorages'][0]
        self.s3_tag='invalid'
        group['trackIds']=[111]
        two=self.sync(one)
        self.assertEqual(two['catalogSource'],'github')
        self.assertEqual(two['etags']['s3List'],'s1')
        group['urlTemplate']='https://example.org/metadata'
        three=self.sync(two)
        self.assertEqual(three['catalogSource'],'github')
        self.assertEqual(three['etags']['s3List'],'s1')


class FakeResponse:
    def __init__(self, data):
        self.data = data

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self, size=-1):
        chunk, self.data = self.data[:size], self.data[size:]
        return chunk


class RemoteStorageTests(unittest.TestCase):
    def test_cached_version_is_requested_once_and_old_removed(self):
        with tempfile.TemporaryDirectory() as temp:
            cache = Path(temp) / 'fcensor'
            old = cache / 'FkCensorData_22' / '123-1.audio'
            old.parent.mkdir(parents=True)
            old.write_bytes(b'x' * 9000)
            calls = []

            def fake_urlopen(request, timeout=0):
                calls.append(request.full_url)
                return FakeResponse(b'y' * 9000)

            variant = {'bucket': 'FkCensorData_22', 'track_id': '123', 'version': '2'}
            with mock.patch.object(service, 'CACHE', cache), \
                    mock.patch.object(service.urllib.request, 'urlopen', side_effect=fake_urlopen):
                target = service.remote_file(variant)
                self.assertEqual(target, cache / 'FkCensorData_22' / '123-2.audio')
                self.assertEqual(target.read_bytes(), b'y' * 9000)
                self.assertFalse(old.exists())
                self.assertEqual(calls, [
                    'https://raw.githubusercontent.com/fcensor-data/FkCensorData_22/refs/heads/main/tracks/123?v=2'])
                self.assertEqual(service.remote_file(variant), target)
                self.assertEqual(len(calls), 1, 'Файл этой версии должен браться из кэша')

    def test_bad_bucket_version_and_network_error_are_rejected(self):
        with tempfile.TemporaryDirectory() as temp, mock.patch.object(service, 'CACHE', Path(temp)):
            for variant in [
                {'bucket': 'Other', 'track_id': '1', 'version': '1'},
                {'bucket': '../FkCensorData_22', 'track_id': '1', 'version': '1'},
                {'bucket': 'FkCensorData_22', 'track_id': 'abc', 'version': '1'},
                {'bucket': 'FkCensorData_22', 'track_id': '1', 'version': '../1'},
            ]:
                with self.assertRaises(ValueError):
                    service.remote_file(variant)
            with mock.patch.object(service.urllib.request, 'urlopen',
                                   side_effect=urllib.error.URLError('offline')):
                with self.assertRaises(ValueError):
                    service.remote_file({'bucket': 'FkCensorData_22', 'track_id': '1', 'version': '1'})
            self.assertFalse(list(Path(temp).rglob('*.audio')))

    def test_s3_audio_is_cached_by_version_and_replaces_old_copy(self):
        with tempfile.TemporaryDirectory() as temp:
            cache = Path(temp) / 'fcensor'
            old = cache / 's3' / '123-1.audio'
            old.parent.mkdir(parents=True)
            old.write_bytes(b'x' * 9000)
            calls = []

            def fake_urlopen(request, timeout=0):
                calls.append(request.full_url)
                return FakeResponse(b'y' * 9000)

            variant = dict(storage='s3', catalog='s3', track_id='123', version='2')
            with mock.patch.object(service, 'CACHE', cache), \
                    mock.patch.object(service.urllib.request, 'urlopen', side_effect=fake_urlopen):
                target = service.remote_file(variant)
                self.assertEqual(target, cache / 's3' / '123-2.audio')
                self.assertEqual(target.read_bytes(), b'y' * 9000)
                self.assertFalse(old.exists())
                self.assertEqual(calls, ['https://s3.spb.sprinthost.ru/s3-1030490/tracks/123?v=2'])
                self.assertEqual(service.remote_file(variant), target)
                self.assertEqual(len(calls), 1)

    def test_s3_failure_falls_back_to_github_version(self):
        with tempfile.TemporaryDirectory() as temp:
            cache = Path(temp) / 'fcensor'
            calls = []

            def fake_urlopen(request, timeout=0):
                calls.append(request.full_url)
                if '/s3-1030490/' in request.full_url:
                    raise urllib.error.URLError('offline')
                return FakeResponse(b'y' * 9000)

            variant = dict(storage='s3', catalog='s3', track_id='123', version='9',
                           fallback_bucket='FkCensorData_22', fallback_version='7')
            with mock.patch.object(service, 'CACHE', cache), \
                    mock.patch.object(service.urllib.request, 'urlopen', side_effect=fake_urlopen), \
                    mock.patch.object(service.time, 'sleep'):
                target = service.remote_file(variant)
                self.assertEqual(target, cache / 'FkCensorData_22' / '123-7.audio')
                self.assertEqual(target.read_bytes(), b'y' * 9000)
                self.assertEqual(calls, [
                    'https://s3.spb.sprinthost.ru/s3-1030490/tracks/123?v=9',
                    'https://s3.spb.sprinthost.ru/s3-1030490/tracks/123?v=9',
                    'https://raw.githubusercontent.com/fcensor-data/FkCensorData_22/refs/heads/main/tracks/123?v=7',
                ])
                before = len(calls)
                self.assertEqual(service.remote_file(variant), target)
                self.assertEqual(len(calls), before,
                                 'сохранённая резервная копия не должна заново ждать S3')

    def test_saved_replacement_finds_cached_github_fallback_for_s3_version(self):
        with tempfile.TemporaryDirectory() as temp:
            cache = Path(temp) / 'fcensor'
            path = cache / 'FkCensorData_22' / '123-7.audio'
            path.parent.mkdir(parents=True)
            path.write_bytes(b'y' * 9000)
            data = {'catalogSource': 's3', 'rows': {},
                    'githubRows': {'123': {'bucket': 'FkCensorData_22', 'v': '7'}}}
            variant = dict(storage='s3', track_id='123', version='9',
                           fallback_bucket='FkCensorData_22', fallback_version='7')
            with mock.patch.object(service, 'CACHE', cache):
                self.assertEqual(service.saved_replacement(data, variant), path)


URI1 = 'spotify:track:' + 'A' * 22
URI2 = 'spotify:track:' + 'B' * 22
URI3 = 'spotify:track:' + 'C' * 22


def library_track(uri, title, artist, playable):
    return {'uri': uri, 'title': title, 'artist': artist, 'album': '', 'img': '', 'ms': 180000,
            'playable': playable}


class LibraryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        self.music = root / 'music'
        self.music.mkdir()
        self.patches = [
            mock.patch.object(service, 'ROOT', root / 'Replacements'),
            mock.patch.object(service, 'MUSIC', self.music),
            mock.patch.object(service, 'STATE', root / 'marks.json'),
            mock.patch.object(service, 'LIB', root / 'library.json'),
            mock.patch.object(service, 'LOGS', root / 'Logs'),
            mock.patch.object(service, 'CACHE', root / 'cache' / 'fcensor'),
        ]
        for patch in self.patches:
            patch.start()
        self.root = root
        self.mp3 = root / 'tone.mp3'
        subprocess.run([
            service.FFMPEG, '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
            'sine=frequency=440:duration=12', '-codec:a', 'libmp3lame', '-b:a', '64k', str(self.mp3),
        ], check=True, timeout=30, creationflags=subprocess.CREATE_NO_WINDOW)
        self.lib = self.make_library()

    def tearDown(self):
        for patch in reversed(self.patches):
            patch.stop()
        self.temp.cleanup()

    def make_library(self):
        with mock.patch.object(registry, 'INDEX', self.root/'registry.json'):
            lib = service.Library()
        lib.idx = registry.Registry({
            'checked': 1,
            'repos': {'FkCensorData_22': '2026-12-09T18:15:36Z'},
            'rows': {
                '111': {'title': 'Тестовый трек', 'artist': 'Тестовый Исполнитель',
                        'ms': 180000, 'v': '7', 'bucket': 'FkCensorData_22'},
            },
        })
        lib.marks = {URI1: {'reason': 'Цензура', 'mark': 30000,
                            'track': library_track(URI1, 'Тестовый трек', 'Тестовый Исполнитель', True)}}
        lib.all = {
            URI1: library_track(URI1, 'Тестовый трек', 'Тестовый Исполнитель', True),
            URI2: library_track(URI2, 'Тестовый трек', 'Тестовый Исполнитель', False),
            URI3: library_track(URI3, 'Тестовый трек', 'Тестовый Исполнитель', True),
        }
        local_file = self.music / '111.mp3'
        local_file.write_bytes(b'local audio placeholder')
        lib.local = {local_file: {'id': 'file:test-local', 'title': 'Тестовый трек',
                                  'artist': 'Тестовый Исполнитель', 'album': '',
                                  'ms': 180000, 'sig': (1, 1)}}
        lib.legacy = {}
        lib.notices, lib.candidates, lib.catalog = {}, {}, {}
        lib.approving = set()
        lib.rows, lib.refreshed, lib.version, lib.failed, lib.active = [], 0, 0, False, ''
        lib.rebuild()
        return lib

    def row(self, uri):
        return next(r for r in self.lib.rows if r['uri'] == uri)

    def test_registry_variant_is_added_and_replaced_track_autoselected(self):
        marked = self.row(URI1)
        self.assertEqual(marked['status'], 'compare')
        self.assertEqual(marked['variants'][0]['kind'], 'fcensor')
        self.assertEqual(marked['variants'][0]['bucket'], 'FkCensorData_22')
        self.assertEqual(marked['variants'][0]['track_id'], '111')
        self.assertEqual(marked['variants'][0]['version'], '7')
        self.assertEqual(marked['variants'][0]['ms'], 180000)
        self.assertEqual(marked['chosen'], '')
        unavailable = self.row(URI2)
        self.assertEqual(unavailable['status'], 'done')
        self.assertEqual(unavailable['chosen'], 'fcensor:111@7|FkCensorData_22|')
        self.assertEqual(unavailable['variants'][0]['kind'], 'fcensor')
        self.assertIn('local', [v['kind'] for v in unavailable['variants']])
        kinds = {v['kind'] for v in unavailable['variants']}
        self.assertIn('reference', kinds)
        self.assertIn('fcensor', kinds)

    def test_select_latest_version_and_dynamic_registry_invalidation(self):
        self.lib.action('select', {'uri': URI1, 'id': 'fcensor:111@7|FkCensorData_22|'})
        self.assertEqual(self.row(URI1)['status'], 'done')
        self.lib.rebuild()
        self.assertEqual(self.row(URI1)['status'], 'done')
        service.command(self.lib,'playback',{'uri':URI1, 'key':self.row(URI1)['chosen']})
        self.assertEqual(self.row(URI1)['status'], 'done')
        self.assertEqual(self.row(URI1)['chosen'], 'fcensor:111@7|FkCensorData_22|')
        self.assertTrue((self.root / 'marks.json').exists())
        # Хранилище выпустило новую версию: прежний выбор больше не считается готовым.
        self.lib.idx = registry.Registry({
            'repos': {'FkCensorData_22': '2026-12-10T10:00:00Z'},
            'rows': {'111': {'title': 'Тестовый трек', 'artist': 'Тестовый Исполнитель',
                             'ms': 180000, 'v': '8', 'bucket': 'FkCensorData_22'}},
        })
        self.lib.rebuild()
        row = self.row(URI1)
        self.assertEqual(row['status'], 'compare')
        self.assertEqual(row['chosen'], '')
        self.assertTrue(row['stale'])
        self.assertIn('fcensor:111@8|FkCensorData_22|', [v['id'] for v in row['variants']])
        self.lib.action('select', {'uri': URI1, 'id': 'fcensor:111@8|FkCensorData_22|'})
        self.assertEqual(self.row(URI1)['chosen'], 'fcensor:111@8|FkCensorData_22|')

    def test_manual_local_wins_and_retry_keeps_it(self):
        self.lib.action('select', {'uri':URI1,'id':'file:test-local'})
        self.lib.idx.data['rows']['111']['v']='8'
        self.lib.rebuild()
        self.assertEqual(self.row(URI1)['chosen'],'file:test-local')
        self.assertFalse(self.row(URI1)['stale'])
        self.lib.action('retry',{'uri':URI1})
        self.assertEqual(self.lib.pending()[0], URI1)
        self.assertEqual(self.row(URI1)['chosen'],'file:test-local')
        self.lib.action('block',{'uri':URI1})
        self.assertEqual(self.row(URI1)['chosen'],'')
        self.lib.action('allow',{'uri':URI1})
        self.assertEqual(self.row(URI1)['chosen'],'file:test-local')

    def test_bind_unrelated_file_and_undo(self):
        path=self.music/'другая запись.mp3'
        path.write_bytes(b'placeholder')
        self.lib.local[path]=dict(id='file:alt',title='Без тегов',artist='Нет',ms=125000,
            sig=(path.stat().st_mtime_ns,path.stat().st_size))
        self.assertEqual(len(service.command(self.lib,'files',{})['files']),2)
        self.lib.action('bind',{'uri':URI1,'id':'file:alt'})
        self.assertEqual(self.row(URI1)['chosen'],'file:alt')
        self.lib.idx=registry.Registry({})
        self.lib.rebuild()
        self.assertEqual(self.row(URI1)['chosen'],'file:alt')
        self.lib.action('reset',{'uri':URI1})
        self.assertFalse(self.row(URI1)['chosen'])

    def test_storage_and_file_revisions(self):
        chosen=self.row(URI1)['variants'][0]['id']
        self.lib.action('select',{'uri':URI1,'id':chosen})
        data=self.lib.idx.data
        data['repos']['FkCensorData_22']='new'
        self.lib.rebuild()
        self.assertEqual(self.row(URI1)['chosen'],chosen)
        self.assertFalse(self.row(URI1)['record'].get('verifiedDate'))
        data['history']={'111':dict(bucket='FkCensorData_22',v='7',modified='first',pushed='new')}
        self.lib.rebuild()
        self.assertEqual(self.row(URI1)['chosen'],chosen)
        data['history']['111'].update(change='second',modified='second')
        self.lib.rebuild()
        self.assertTrue(self.row(URI1)['stale'])
        self.assertFalse(self.row(URI1)['chosen'])
        self.assertEqual(self.row(URI2)['chosen'],'file:test-local')
        with self.assertRaises(ValueError):
            self.lib.action('select',{'uri':URI1,'id':chosen})
        self.lib.action('select',{'uri':URI1,'id':self.row(URI1)['variants'][0]['id']})
        self.assertTrue(self.row(URI1)['chosen'])
        data['rows']['111']['bucket']='FkCensorData_21'
        self.lib.rebuild()
        self.assertTrue(self.row(URI1)['stale'])

    def test_diff_duration_requires_review_and_accepts_explicit_choice(self):
        self.lib.all[URI2]['ms']=130000
        self.lib.rebuild()
        row=self.row(URI2)
        self.assertTrue(row['record']['review'])
        self.assertEqual(row['status'],'compare')
        self.assertFalse(row['chosen'])
        self.lib.action('select',{'uri':URI2,'id':row['variants'][0]['id']})
        self.assertTrue(self.row(URI2)['chosen'])

    def test_flag_new_track_is_idempotent(self):
        uri='spotify:track:'+'Z'*22
        body={'uri':uri,'track':library_track(uri,'Не из каталога','Кто-то',True),'ms':97000}
        self.lib.action('mark',body)
        self.lib.action('mark',dict(body,ms=120000))
        self.assertEqual(self.row(uri)['mark'],97000)
        self.lib.action('mark',dict(body,wrong=True,changeReason=True,ms=None))
        self.assertEqual(self.row(uri)['reason'],'Другая запись')
        self.assertEqual(self.row(uri)['mark'],97000)
        self.lib.action('clear',body)
        self.assertNotIn(uri,self.lib.catalog)

    def test_refresh_throttle(self):
        service.SYNC.clear()
        try:
            self.assertTrue(service.command(self.lib,'refresh',{})['accepted'])
            self.assertTrue(service.command(self.lib,'refresh',{})['busy'])
            service.SYNC.clear()
            self.assertTrue(service.command(self.lib,'refresh',{})['wait'])
        finally:
            service.SYNC.clear()

    def test_reference_cannot_be_selected_or_played(self):
        ref = next(v for v in self.displayed_variants(URI1) if v['kind'] == 'reference')
        with self.assertRaises(ValueError):
            self.lib.action('select', {'uri': URI1, 'id': ref['id']})
        with self.assertRaises(ValueError):
            service.audio(self.lib, {'uri': URI1, 'id': ref['id'], 'clip': False, 'start': 0})
        with self.assertRaises(ValueError):
            service.audio(self.lib, {'uri': URI1, 'id': ref['id'], 'clip': True, 'start': 0})

    def add_full_reference(self, uri, url):
        self.lib.all[uri]['ms'] = 12000
        self.lib.marks[uri]['results'] = [{
            'source': 'SoundCloud' if 'soundcloud.com' in url else 'Яндекс Музыка',
            'title': 'Тестовый трек', 'artist': 'Тестовый Исполнитель', 'ms': 12000, 'url': url,
        }]
        self.lib.rebuild()
        return next(v for v in self.displayed_variants(uri) if v['id'] == url)

    def fake_download(self, variant, track, destination, **kwargs):
        destination.mkdir(parents=True, exist_ok=True)
        target = destination / 'full.mp3'
        shutil.copyfile(self.mp3, target)
        return target

    def test_reference_full_download_marks_approved_and_then_done(self):
        url = 'https://soundcloud.com/test/full'
        ref = self.add_full_reference(URI1, url)
        self.assertTrue(ref['full'])

        with mock.patch.object(service.reference_audio, 'download', side_effect=self.fake_download) as download:
            service.command(self.lib, 'approve', {'uri': URI1, 'id': url})
        download.assert_called_once()
        row = self.row(URI1)
        self.assertEqual(row['status'], 'approved')
        self.assertEqual(row['approved'], url)
        self.assertEqual(row['bookmark'], url)
        self.assertTrue(row['chosen'].startswith('file:'))
        self.assertEqual(row['variants'][0]['kind'], 'local')
        self.assertEqual(row['variants'][0]['ms'], 12000)
        self.assertIn(url, [v['id'] for v in row['variants']])
        mark = self.lib.marks[URI1]
        self.assertEqual(mark['approved'], url)
        self.assertIn('downloads', mark)
        self.assertTrue((self.music / 'Замены' / 'full.mp3').is_file())
        self.assertEqual(self.lib.approving, set())

        local = next(v for v in row['variants'] if v['id'] == row['chosen'])
        service.command(self.lib, 'playback', {'uri': URI1, 'key': local['key']})
        row = self.row(URI1)
        self.assertEqual(row['status'], 'done')
        self.assertEqual(row['approved'], url)
        self.assertEqual(row['bookmark'], url)
        self.assertEqual(self.lib.marks[URI1].get('verified'), local['key'])
        self.lib.rebuild()
        self.assertEqual(self.row(URI1)['status'], 'done')

    def test_reference_download_does_not_overwrite_other_saved_link(self):
        saved = 'https://music.yandex.ru/album/24309339/track/109739732'
        url = 'https://soundcloud.com/test/full'
        self.lib.all[URI1]['ms'] = 12000
        self.lib.marks[URI1]['bookmark'] = saved
        self.lib.marks[URI1]['results'] = [
            {'source': 'Яндекс Музыка', 'title': 'Тестовый трек', 'artist': 'Тестовый Исполнитель',
             'ms': 12000, 'url': saved},
            {'source': 'SoundCloud', 'title': 'Тестовый трек', 'artist': 'Тестовый Исполнитель',
             'ms': 12000, 'url': url},
        ]
        self.lib.rebuild()
        with mock.patch.object(service.reference_audio, 'download', side_effect=self.fake_download):
            service.command(self.lib, 'approve', {'uri': URI1, 'id': url})
        row = self.row(URI1)
        self.assertEqual(row['status'], 'approved')
        self.assertEqual(row['approved'], url)
        self.assertEqual(row['bookmark'], saved)
        self.assertIn(saved, [v['id'] for v in row['variants']])
        self.assertIn(url, [v['id'] for v in row['variants']])

    def test_reference_preview_failure_does_not_change_status(self):
        url = 'https://music.yandex.ru/album/24309339/track/109739732'
        self.add_full_reference(URI1, url)
        before = json.loads(json.dumps(self.lib.marks[URI1], ensure_ascii=False))
        with mock.patch.object(
            service.reference_audio, 'download',
            side_effect=reference_audio.ReferenceError(reference_audio.PREVIEW_ERROR),
        ):
            with self.assertRaises(reference_audio.ReferenceError) as caught:
                service.command(self.lib, 'approve', {'uri': URI1, 'id': url})
        self.assertEqual(str(caught.exception), reference_audio.PREVIEW_ERROR)
        self.assertEqual(self.lib.marks[URI1], before)
        row = self.row(URI1)
        self.assertEqual(row['status'], 'compare')
        self.assertEqual(row['chosen'], '')
        self.assertEqual(row['approved'], '')
        self.assertFalse((self.music / 'Замены').exists())
        self.assertEqual(self.lib.approving, set())

    def test_rejected_reference_keeps_saved_link(self):
        url = 'https://music.yandex.ru/album/1/track/109739732'
        self.add_full_reference(URI1, url)
        self.lib.action('remember', {'uri': URI1, 'id': url})
        self.assertEqual(self.row(URI1)['bookmark'], url)
        self.lib.action('reject', {'uri': URI1, 'id': url})
        row = self.row(URI1)
        self.assertEqual(row['bookmark'], url)
        self.assertNotIn(url, [v['id'] for v in row['variants']])
        self.assertEqual(self.lib.marks[URI1]['bookmark'], url)

    def test_database_record_is_default_playback_without_status_change(self):
        row = self.row(URI3)
        self.assertEqual(row['status'], 'warn')
        self.assertFalse(row['chosen'])
        self.assertEqual(row['auto'], 'fcensor:111@7|FkCensorData_22|')
        with mock.patch.object(service, 'remote_file', return_value=self.mp3) as remote:
            data = service.audio(self.lib, {'uri': URI3, 'id': row['auto'], 'clip': False, 'start': 0})
        remote.assert_called_once()
        self.assertGreater(len(data), 50000)
        self.assertEqual(self.row(URI3)['status'], 'warn')
        self.assertFalse(self.row(URI3)['chosen'])
        self.assertNotIn(URI3, self.lib.marks)
        service.command(self.lib, 'playback', {'uri': URI3, 'key': row['auto']})
        self.assertEqual(self.row(URI3)['status'], 'warn')
        self.assertNotIn(URI3, self.lib.marks)

    def test_rejected_database_record_is_not_auto_played(self):
        auto = self.row(URI1)['auto']
        self.lib.action('reject', {'uri': URI1, 'id': auto})
        row = self.row(URI1)
        self.assertEqual(row['auto'], '')
        self.assertFalse(row['chosen'])
        self.assertEqual(row['status'], 'compare')

    def test_playback_error_marks_only_failed_choice_for_review(self):
        fcensor = self.row(URI1)['auto']
        self.lib.action('select', {'uri': URI1, 'id': fcensor})
        self.assertEqual(self.row(URI1)['status'], 'done')
        service.command(self.lib, 'playback', {'uri': URI1, 'key': fcensor,
                                               'error': 'Не удалось декодировать запись'})
        row = self.row(URI1)
        self.assertEqual(row['status'], 'unverified')
        self.assertEqual(row['error'], 'Не удалось декодировать запись')
        service.command(self.lib, 'playback', {'uri': URI1, 'key': fcensor})
        row = self.row(URI1)
        self.assertEqual(row['status'], 'done')
        self.assertEqual(row['error'], '')

    def test_s3_only_record_builds_a_playable_variant(self):
        self.lib.idx = registry.Registry({
            'catalogSource': 's3',
            'githubRows': {},
            'repos': {},
            'rows': {
                '222': {'title': 'Тестовый трек', 'artist': 'Тестовый Исполнитель',
                        'ms': 180000, 'v': '9', 'bucket': '', 'versioned': True},
            },
        })
        self.lib.rebuild()
        row = self.row(URI3)
        self.assertEqual(row['status'], 'warn')
        self.assertEqual(row['record']['catalog'], 's3')
        self.assertFalse(row['chosen'])
        variant = next(v for v in row['variants'] if v['kind'] == 'fcensor')
        self.assertEqual(variant['storage'], 's3')
        self.assertEqual(variant['bucket'], '')
        self.assertEqual(variant['version'], '9')
        self.assertEqual(row['auto'], variant['id'])
        with mock.patch.object(service, 'remote_file', return_value=self.mp3) as remote:
            data = service.audio(self.lib, {'uri': URI3, 'id': variant['id'],
                                            'clip': False, 'start': 0})
        remote.assert_called_once()
        self.assertGreater(len(data), 50000)

    def test_s3_catalog_uses_s3_for_github_overlap(self):
        github = {'title': 'Тестовый трек', 'artist': 'Тестовый Исполнитель',
                  'ms': 180000, 'v': '7', 'bucket': 'FkCensorData_22', 'versioned': True}
        s3 = {'title': 'Тестовый трек', 'artist': 'Тестовый Исполнитель',
              'ms': 180000, 'v': '9', 'bucket': '', 'versioned': True}
        self.lib.idx = registry.Registry({
            'catalogSource': 's3',
            'githubRows': {'111': github},
            'repos': {'FkCensorData_22': '2026-12-09T18:15:36Z'},
            'rows': {'111': s3},
        })
        self.lib.rebuild()
        variant = next(v for v in self.row(URI1)['variants'] if v['kind'] == 'fcensor')
        self.assertEqual(variant['storage'], 's3')
        self.assertEqual(variant['catalog'], 's3')
        self.assertEqual(variant['version'], '9')
        self.assertEqual(variant['bucket'], '')
        self.assertEqual(variant['fallback_bucket'], 'FkCensorData_22')
        self.assertEqual(variant['fallback_version'], '7')

    def test_full_kind_excludes_cards_without_full_audio(self):
        self.assertEqual(reference_audio.full_kind('https://music.yandex.ru/album/1/track/2'), 'yandex')
        self.assertEqual(reference_audio.full_kind('https://soundcloud.com/test/full'), 'soundcloud')
        self.assertEqual(reference_audio.full_kind('https://music.apple.com/us/song/x/1'), '')
        self.assertEqual(reference_audio.full_kind('https://musicbrainz.org/recording/1'), '')

    def test_yandex_preview_is_rejected_without_downloading_audio(self):
        destination = self.root / 'references'
        payload = {'result': [{
            'codec': 'mp3', 'preview': True, 'bitrateInKbps': 128,
            'downloadInfoUrl': 'https://api.music.yandex.net/get-mp3/test',
        }]}
        track = {'artist': 'Исполнитель', 'title': 'Трек', 'ms': 180000}
        with mock.patch.object(
            reference_audio, '_fetch',
            return_value=(json.dumps(payload).encode(), 'application/json'),
        ) as fetch:
            with self.assertRaises(reference_audio.ReferenceError) as caught:
                reference_audio.download(
                    {'url': 'https://music.yandex.ru/track/109739732'}, track, destination,
                    ffmpeg=service.FFMPEG, ffprobe=service.FFPROBE,
                )
        self.assertEqual(str(caught.exception), reference_audio.PREVIEW_ERROR)
        self.assertEqual(fetch.call_count, 1)
        self.assertFalse(destination.exists())

    def test_yandex_full_public_download_is_tagged_and_checked(self):
        destination = self.root / 'references'
        payload = {'result': [{
            'codec': 'mp3', 'preview': False, 'bitrateInKbps': 320,
            'downloadInfoUrl': 'https://api.music.yandex.net/get-mp3/test?sign=ok',
        }]}
        xml = (
            '<download-info><host>api.music.yandex.net</host>'
            '<path>/U2FsdGVk</path><ts>123</ts><region>-1</region><s>sig</s>'
            '</download-info>'
        )
        responses = [
            (json.dumps(payload).encode(), 'application/json'),
            (xml.encode(), 'application/xml'),
            (self.mp3.read_bytes(), 'audio/mpeg'),
        ]
        track = {'artist': 'Исполнитель', 'title': 'Трек', 'album': 'Альбом', 'ms': 12000}
        with mock.patch.object(reference_audio, '_fetch', side_effect=responses) as fetch:
            path = reference_audio.download(
                {'url': 'https://music.yandex.ru/track/109739732'}, track, destination,
                ffmpeg=service.FFMPEG, ffprobe=service.FFPROBE,
            )
        self.assertTrue(path.is_file())
        self.assertIn('Яндекс Музыка 109739732', path.name)
        self.assertEqual(fetch.call_count, 3)
        self.assertIn('track-id=109739732', fetch.call_args_list[2].args[0])
        info = service.probe(path)
        self.assertEqual(info['title'], 'Трек')
        self.assertEqual(info['artist'], 'Исполнитель')
        self.assertEqual(info['ms'], 12000)

    def displayed_variants(self, uri):
        return self.lib.catalog[uri]['variants']

    def test_listen_before_selection(self):
        path=self.music/'111.mp3'
        path.write_bytes(self.mp3.read_bytes())
        self.lib.local[path]['sig']=(path.stat().st_mtime_ns,path.stat().st_size)
        self.lib.rebuild()
        row=self.row(URI1)
        before=json.dumps(self.lib.marks,sort_keys=True)
        local=next(v for v in row['variants'] if v['kind']=='local')
        req=dict(uri=URI1,id=local['id'],key=local['key'])
        with mock.patch.object(service,'remote_file',side_effect=AssertionError):
            self.assertGreater(len(service.listen_audio(self.lib,req)),50000)
            self.assertEqual(json.dumps(self.lib.marks,sort_keys=True),before)
            self.assertFalse(row['chosen'])
            with self.assertRaises(ValueError):
                service.listen_audio(self.lib,dict(req,key='другой'))
            path.write_bytes(b'changed')
            with self.assertRaises(ValueError):
                service.listen_audio(self.lib,req)
            self.lib.action('block',{'uri':URI1})
            with self.assertRaises(ValueError):
                service.listen_audio(self.lib,req)

    def test_listen_saved_version_falls_back_to_active_storage(self):
        folder=service.CACHE/'FkCensorData_22'
        folder.mkdir(parents=True)
        path=folder/'111-7.audio'
        path.write_bytes(self.mp3.read_bytes())
        self.lib.rebuild()
        v=next(v for v in self.row(URI1)['variants'] if v['kind']=='fcensor')
        self.assertTrue(v['stored'])
        req=dict(uri=URI1,id=v['id'],key=v['key'],version=v['version'])
        with mock.patch.object(service,'remote_file',side_effect=AssertionError), \
             mock.patch.object(service,'render_audio',return_value=b'fixture') as render:
            self.assertEqual(service.listen_audio(self.lib,req),b'fixture')
            render.assert_called_once_with(path,{},0)
            with self.assertRaises(ValueError):
                service.listen_audio(self.lib,dict(req,version='8'))
            path.rename(folder/'111-8.audio')
            self.lib.rebuild()
            self.assertFalse(next(v for v in self.row(URI1)['variants'] if v['kind']=='fcensor')['stored'])
        with mock.patch.object(service,'remote_file',return_value=self.mp3) as remote, \
             mock.patch.object(service,'render_audio',return_value=b'fixture') as render:
            self.assertEqual(service.listen_audio(self.lib,req),b'fixture')
        remote.assert_called_once()
        variant=remote.call_args.args[0]
        self.assertEqual(variant['storage'],'github')
        self.assertEqual(variant['track_id'],'111')
        self.assertEqual(variant['version'],'7')
        render.assert_called_once_with(self.mp3,{},0)

    def test_listen_unsaved_s3_version_is_fetched_on_demand(self):
        self.lib.idx = registry.Registry({
            'catalogSource': 's3',
            'rows': {
                '222': {'title': 'Тестовый трек', 'artist': 'Тестовый Исполнитель',
                        'ms': 180000, 'v': '9', 'bucket': '', 'versioned': True},
            },
        })
        self.lib.rebuild()
        row = self.row(URI3)
        v = next(v for v in row['variants'] if v['kind'] == 'fcensor')
        self.assertFalse(v['stored'])
        before = json.dumps(self.lib.marks, sort_keys=True)
        req = dict(uri=URI3, id=v['id'], key=v['key'], version=v['version'])
        with mock.patch.object(service, 'remote_file', return_value=self.mp3) as remote, \
             mock.patch.object(service, 'render_audio', return_value=b'fixture') as render:
            self.assertEqual(service.listen_audio(self.lib, req), b'fixture')
        remote.assert_called_once()
        variant = remote.call_args.args[0]
        self.assertEqual(variant['storage'], 's3')
        self.assertEqual(variant['track_id'], '222')
        self.assertEqual(variant['version'], '9')
        render.assert_called_once_with(self.mp3, {}, 0)
        self.assertEqual(json.dumps(self.lib.marks, sort_keys=True), before)
        self.assertFalse(self.row(URI3)['chosen'])

    def test_audio_returns_mp3_for_clip_and_chosen_variant(self):
        with mock.patch.object(service, 'remote_file', return_value=self.mp3) as remote:
            clip = service.audio(self.lib, {'uri': URI1, 'id': 'fcensor:111@7|FkCensorData_22|', 'clip': True, 'start': 3000})
            self.assertTrue(clip.startswith((b'ID3', b'\xff\xfb', b'\xff\xf3')))
            self.assertGreater(len(clip), 1000)
            self.lib.action('select', {'uri': URI1, 'id': 'file:test-local'})
            with self.assertRaises(ValueError):
                service.audio(self.lib, {'uri': URI1, 'id': 'fcensor:111@7|FkCensorData_22|', 'clip': False, 'start': 0})
            self.lib.action('select', {'uri': URI1, 'id': 'fcensor:111@7|FkCensorData_22|'})
            full = service.audio(self.lib, {'uri': URI1, 'id': 'fcensor:111@7|FkCensorData_22|', 'clip': False, 'start': 0})
        self.assertEqual(remote.call_count, 2)
        self.assertTrue(full.startswith((b'ID3', b'\xff\xfb', b'\xff\xf3')))
        self.assertGreater(len(full), 50000)

    def test_loudness_is_normalized_to_streaming_target(self):
        loud = self.root / 'loud.mp3'
        subprocess.run([
            service.FFMPEG, '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
            'sine=frequency=440:duration=12', '-af', 'volume=12dB',
            '-codec:a', 'libmp3lame', '-b:a', '128k', str(loud),
        ], check=True, timeout=30, creationflags=subprocess.CREATE_NO_WINDOW)
        source_lufs = service.measure_lufs(loud)
        self.assertGreater(source_lufs, -12.0, 'Тестовый файл должен быть громким')
        gain = service.loudness_gain(loud)
        self.assertLess(gain, -2.0)
        self.assertGreaterEqual(gain, -12.0)
        self.lib.action('select', {'uri': URI1, 'id': 'fcensor:111@7|FkCensorData_22|'})
        with mock.patch.object(service, 'remote_file', return_value=loud):
            data = service.audio(self.lib, {'uri': URI1, 'id': 'fcensor:111@7|FkCensorData_22|', 'clip': False, 'start': 0})
        output = self.root / 'normalized.mp3'
        output.write_bytes(data)
        out_lufs = service.measure_lufs(output)
        self.assertAlmostEqual(out_lufs, -14.0, delta=1.2)
        self.assertLess(out_lufs, source_lufs - 2.0)

    def test_http_auth_select_and_audio_content_type(self):
        service.TOKEN = 'a' * 32
        old_origin = service.ORIGIN
        server = ThreadingHTTPServer(('127.0.0.1', 0), service.Handler)
        server.lib = self.lib
        service.PORT = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = 'http://127.0.0.1:' + str(service.PORT) + '/' + service.TOKEN + '/'

        def call(path, body, origin=service.ORIGIN, token=None):
            headers = {'Content-Type': 'application/json'}
            if origin:
                headers['Origin'] = origin
            url = base.replace(service.TOKEN, token or service.TOKEN) + path
            request = urllib.request.Request(url, data=json.dumps(body).encode(), headers=headers)
            return urllib.request.urlopen(request, timeout=10)

        try:
            with self.assertRaises(urllib.error.HTTPError) as caught:
                call('status', {'version': 0}, origin=None)
            self.assertEqual(caught.exception.code, 403)
            caught.exception.close()
            with self.assertRaises(urllib.error.HTTPError) as caught:
                call('status', {'version': 0}, token='b' * 32)
            self.assertEqual(caught.exception.code, 403)
            caught.exception.close()
            with call('status', {'version': self.lib.version}) as response:
                self.assertEqual(json.loads(response.read()), {'same': True})
            with call('select', {'uri': URI1, 'id': 'fcensor:111@7|FkCensorData_22|'}) as response:
                snapshot = json.loads(response.read())
            self.assertEqual(next(r for r in snapshot['rows'] if r['uri'] == URI1)['status'], 'done')
            with mock.patch.object(service, 'remote_file', return_value=self.mp3):
                with call('audio', {'uri': URI1, 'id': 'fcensor:111@7|FkCensorData_22|', 'clip': True, 'start': 0}) as response:
                    self.assertEqual(response.headers['Content-Type'], 'audio/mpeg')
                    self.assertGreater(len(response.read()), 1000)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(5)
            service.ORIGIN = old_origin


if __name__ == '__main__':
    unittest.main()
