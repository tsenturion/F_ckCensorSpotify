"""Проверки модуля замен: живой реестр, выбор версии и выдача аудио."""
import contextlib
import json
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
        lib = object.__new__(service.Library)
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
        self.assertEqual(unavailable['chosen'], 'fcensor:111@7')
        self.assertEqual(unavailable['variants'][0]['kind'], 'fcensor')
        self.assertIn('local', [v['kind'] for v in unavailable['variants']])
        kinds = {v['kind'] for v in unavailable['variants']}
        self.assertIn('reference', kinds)
        self.assertIn('fcensor', kinds)

    def test_select_latest_version_and_dynamic_registry_invalidation(self):
        self.lib.action('select', {'uri': URI1, 'id': 'fcensor:111@7'})
        self.assertEqual(self.row(URI1)['status'], 'done')
        self.assertEqual(self.row(URI1)['chosen'], 'fcensor:111@7')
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
        self.assertIn('fcensor:111@8', [v['id'] for v in row['variants']])
        self.lib.action('select', {'uri': URI1, 'id': 'fcensor:111@8'})
        self.assertEqual(self.row(URI1)['chosen'], 'fcensor:111@8')

    def test_reference_cannot_be_selected_or_played(self):
        ref = next(v for v in self.displayed_variants(URI1) if v['kind'] == 'reference')
        with self.assertRaises(ValueError):
            self.lib.action('select', {'uri': URI1, 'id': ref['id']})
        with self.assertRaises(ValueError):
            service.audio(self.lib, {'uri': URI1, 'id': ref['id'], 'clip': False, 'start': 0})
        with self.assertRaises(ValueError):
            service.audio(self.lib, {'uri': URI1, 'id': ref['id'], 'clip': True, 'start': 0})

    def displayed_variants(self, uri):
        return self.lib.catalog[uri]['variants']

    def test_audio_requires_selection_and_returns_mp3_for_clip_and_full(self):
        with mock.patch.object(service, 'remote_file', return_value=self.mp3) as remote:
            clip = service.audio(self.lib, {'uri': URI1, 'id': 'fcensor:111@7', 'clip': True, 'start': 3000})
            self.assertTrue(clip.startswith((b'ID3', b'\xff\xfb', b'\xff\xf3')))
            self.assertGreater(len(clip), 1000)
            with self.assertRaises(ValueError):
                service.audio(self.lib, {'uri': URI1, 'id': 'fcensor:111@7', 'clip': False, 'start': 0})
            self.lib.action('select', {'uri': URI1, 'id': 'fcensor:111@7'})
            full = service.audio(self.lib, {'uri': URI1, 'id': 'fcensor:111@7', 'clip': False, 'start': 0})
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
        self.lib.action('select', {'uri': URI1, 'id': 'fcensor:111@7'})
        with mock.patch.object(service, 'remote_file', return_value=loud):
            data = service.audio(self.lib, {'uri': URI1, 'id': 'fcensor:111@7', 'clip': False, 'start': 0})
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
            with call('select', {'uri': URI1, 'id': 'fcensor:111@7'}) as response:
                snapshot = json.loads(response.read())
            self.assertEqual(next(r for r in snapshot['rows'] if r['uri'] == URI1)['status'], 'done')
            with mock.patch.object(service, 'remote_file', return_value=self.mp3):
                with call('audio', {'uri': URI1, 'id': 'fcensor:111@7', 'clip': True, 'start': 0}) as response:
                    self.assertEqual(response.headers['Content-Type'], 'audio/mpeg')
                    self.assertGreater(len(response.read()), 1000)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(5)
            service.ORIGIN = old_origin


if __name__ == '__main__':
    unittest.main()
