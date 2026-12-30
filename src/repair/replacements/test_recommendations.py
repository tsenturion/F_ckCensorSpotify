"""Проверки ранжирования и состояния без Spotify, загрузки музыки и внешних запросов."""
import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import service
import fill_local_s3


class RecommendationsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        for owner, name in [(service.registry, 'INDEX'), (service, 'LIB'), (service, 'STATE'),
                            (service, 'HIDDEN_MIX'), (service, 'CACHE'),
                            (service, 'MUSIC'), (service, 'LOGS'), (service, 'CATALOG_ADDED'),
                            (service.local_s3, 'ROOT'), (service.local_s3, 'BUCKET')]:
            change = patch.object(owner, name, root / name)
            change.start()
            self.addCleanup(change.stop)
        self.tracks = [
            dict(uri='spotify:track:' + chr(65+i)*22, artist=artist, title=title)
            for i, (artist, title) in enumerate([('А, Б', 'Вместе'), ('А', 'Дома'),
                                                ('Б, А', 'Вместе'), ('В', 'Песня')])
        ]
        self.catalog = {
            str(i): dict(title=title, artist=artist, bucket='FkCensorData_01', ms=121000, v='1')
            for i, (artist, title) in enumerate([('А', 'Дома'), ('А', 'Соло'), ('Б, А', 'Ещё дуэт'),
                                                ('Б', 'Потом'), ('Г', 'Новое имя'), ('А, Б', 'Ещё дуэт'),
                                                ('А', 'Дома (Remix)'), ('В', 'Скачано')])
        }
        service.store(service.registry.INDEX, {'rows':self.catalog})
        self.lib = service.Library()
        self.lib.publish(self.tracks)

    def feed(self):
        return service.command(self.lib, 'recommendations', {})

    def test_ranking(self):
        path=service.MUSIC/'песня.mp3'
        path.parent.mkdir()
        path.touch()
        self.lib.local = {path:dict(artist='В', title='Скачано')}
        self.lib.rebuild()
        data = self.feed()
        self.assertEqual(data['total'], 8)
        self.assertEqual({r['id'] for r in data['rows']}, set(self.catalog))
        self.assertEqual(data['available'], sorted(self.catalog))
        self.assertTrue(all('uri' not in r for r in data['rows']))
        self.assertEqual((data['rows'][0]['n'], data['rows'][0]['common']), (2,1))
        self.assertEqual(data['rows'][-1]['n'], 0)

    def test_hide(self):
        before = self.lib.snapshot()
        service.command(self.lib, 'mixHide', {'id':'2','hide':True})
        self.assertEqual(before, self.lib.snapshot())
        self.lib = service.Library()
        self.assertEqual(self.feed()['hidden'], ['2'])
        service.command(self.lib, 'mixHide', {'id':'2','hide':False})
        self.assertEqual(self.feed()['hidden'], [])

    def test_hide_removes_local_s3_audio_and_lyrics(self):
        bucket = service.local_s3.BUCKET
        (bucket / 'tracks').mkdir(parents=True)
        (bucket / 'lyrics').mkdir()
        (bucket / 'tracks' / '2').write_bytes(b'x' * 5000)
        (bucket / 'lyrics' / '2.lrc').write_bytes(b'text')
        service.command(self.lib, 'mixHide', {'id': '2', 'hide': True})
        self.assertFalse((bucket / 'tracks' / '2').exists())
        self.assertFalse((bucket / 'lyrics' / '2.lrc').exists())
        service.command(self.lib, 'mixHide', {'id': '2', 'hide': False})
        self.assertFalse((bucket / 'tracks' / '2').exists())

    def test_refresh(self):
        first = self.feed()
        self.lib.publish(self.tracks + [dict(uri='spotify:track:'+'G'*22, artist='А', title='Соло')])
        self.assertEqual(next(r['n'] for r in self.feed()['rows'] if r['id']=='1'), 3)
        data = dict(rows={**self.catalog,'8':dict(self.catalog['3'], title='Из обновления')})
        self.lib.idx = service.registry.Registry(data)
        self.lib.rebuild()
        self.assertIn('8', [r['id'] for r in self.feed()['rows']])
        self.assertGreater(self.feed()['version'], first['version'])

    def test_catalog_dates_use_version_and_local_snapshots(self):
        rows = self.lib.idx.data['rows']
        rows['1']['v'] = '1790000000'
        dates = service.catalog_dates(self.lib, now=1900000000)
        self.assertEqual(dates['1'], 1790000000)
        self.assertEqual(dates['2'], 0)
        rows = dict(rows)
        rows['8'] = dict(self.catalog['3'], title='Из обновления')
        self.lib.idx = service.registry.Registry(dict(rows=rows))
        self.lib.rebuild()
        dates = service.catalog_dates(self.lib, now=1900000001)
        self.assertEqual(dates['8'], 1900000001)
        self.assertEqual(dates['1'], 1790000000)
        fresh = next(r for r in self.feed()['rows'] if r['id'] == '8')
        self.assertEqual(fresh['added'], 1900000001)
        del rows['8']
        self.lib.idx = service.registry.Registry(dict(rows=rows))
        self.lib.rebuild()
        self.assertNotIn('8', service.catalog_dates(self.lib, now=1900000002))
        rows['8'] = dict(self.catalog['3'], title='Вернулась')
        self.lib.idx = service.registry.Registry(dict(rows=rows))
        self.lib.rebuild()
        self.assertEqual(service.catalog_dates(self.lib, now=1900000003)['8'], 1900000003)

    def test_catalog_dates_survive_github_fallback(self):
        primary={'1':dict(self.catalog['1'],v='1790000000'),'2':self.catalog['2']}
        service.store(service.CATALOG_ADDED,dict(version=1,rows={'1':1790000000,'2':0}))
        self.lib.idx=service.registry.Registry(dict(rows=primary,catalogSource='s3'))
        self.assertEqual(service.catalog_dates(self.lib,1800000000),{'1':1790000000,'2':0})
        self.lib.idx=service.registry.Registry(dict(rows={'3':self.catalog['3']},catalogSource='github'))
        self.assertEqual(service.catalog_dates(self.lib,1800000001),{'3':0})
        primary['4']=self.catalog['4']
        self.lib.idx=service.registry.Registry(dict(rows=primary,catalogSource='s3'))
        dates,observed=service.catalog_snapshot(self.lib,1800000002)
        self.assertEqual(dates,{'1':1790000000,'2':0,'4':1800000002})
        self.assertEqual(observed,{'4'})
        primary['4']=dict(self.catalog['4'],v='1791200000')
        self.assertEqual(service.catalog_snapshot(self.lib,1800000003),(dates,observed))

    def test_cover_ids(self):
        with self.assertRaises(ValueError):
            service.command(self.lib,'mixCovers',{'ids':['999']})
        with self.assertRaises(ValueError):
            service.command(self.lib,'mixCovers',{'ids':['1']*33})

    def test_local_playback(self):
        folder=service.CACHE/'FkCensorData_01'
        folder.mkdir(parents=True)
        path=folder/'1-1.audio'
        path.write_bytes(bytes(5000))
        (folder/'2-0.audio').write_bytes(bytes(5000))
        with patch.object(service,'remote_file',side_effect=AssertionError), \
             patch.object(service,'render_audio',return_value=b'ok') as render:
            self.assertEqual(service.mix_audio(self.lib,dict(id='1')),b'ok')
            render.assert_called_once_with(path,{},0)
        for key in ('../1','11','999'):
            with self.assertRaises(ValueError):
                service.mix_audio(self.lib,dict(id=key))
        with patch.object(service,'remote_file',return_value=path) as remote, \
             patch.object(service,'render_audio',return_value=b'ok'):
            self.assertEqual(service.mix_audio(self.lib,dict(id='2')),b'ok')
        remote.assert_called_once()
        self.assertEqual(remote.call_args.args[0]['storage'],'github')

    def test_s3_audio_is_fetched_on_demand(self):
        data = dict(catalogSource='s3', rows={
            '10': dict(title='С трека S3', artist='Автор', bucket='', v='5', ms=121000,
                       versioned=True),
        }, githubRows={})
        self.lib.idx = service.registry.Registry(data)
        self.lib.rebuild()
        self.assertEqual(self.feed()['available'], ['10'])
        with patch.object(service,'remote_file',return_value=Path('/tmp/s3-audio')) as remote, \
             patch.object(service,'render_audio',return_value=b'ok'):
            self.assertEqual(service.mix_audio(self.lib,dict(id='10')),b'ok')
        variant=remote.call_args.args[0]
        self.assertEqual(variant['storage'],'s3')
        self.assertEqual(variant['track_id'],'10')
        self.assertEqual(variant['version'],'5')

    def test_s3_recommendation_keeps_github_fallback(self):
        data = dict(catalogSource='s3', rows={
            '10': dict(title='С трека S3', artist='Автор', bucket='', v='5', ms=121000,
                       versioned=True),
        }, githubRows={'10': dict(bucket='FkCensorData_22', v='7')})
        self.lib.idx = service.registry.Registry(data)
        self.lib.rebuild()
        with patch.object(service, 'remote_file', return_value=Path('/tmp/s3-audio')) as remote, \
                patch.object(service, 'render_audio', return_value=b'ok'):
            self.assertEqual(service.mix_audio(self.lib, dict(id='10')), b'ok')
        variant = remote.call_args.args[0]
        self.assertEqual(variant['storage'], 's3')
        self.assertEqual(variant['fallback_bucket'], 'FkCensorData_22')
        self.assertEqual(variant['fallback_version'], '7')

    def test_local_import(self):
        bucket=service.local_s3.BUCKET
        (bucket/'tracks').mkdir(parents=True)
        path=bucket/'tracks'/'123'
        path.write_bytes(b'0'*5000)
        service.store(bucket/'list_v2.json',{'sources':[{
            'tracksStorages':[{'urlTemplate':'локальный','trackIds':[{'id':'123','v':'3'}]}],
            'tracks':{'123':{'title':'Личная запись','artists':[{'name':'А'}]}}
        }]})
        self.assertTrue(self.lib.check_import())
        self.lib.rebuild()
        self.assertEqual(self.feed()['total'],9)
        self.assertIsNone(service.local_s3.track('../123'))
        self.assertEqual(service.saved_replacement({},dict(track_id='123',version='3')),path)
        t=dict(uri='spotify:track:'+'x'*22, title='Личная запись',artist='А',playable=False)
        self.lib.publish([t])
        v=self.lib.catalog[t['uri']]['variants'][0]
        self.assertTrue(v['stored'])
        req=dict(uri=t['uri'],key=v['key'],id=v['id'],version=v['version'])
        with patch.object(service,'remote_file',side_effect=AssertionError('Сетевой запрос')), \
             patch.object(service,'render_audio',side_effect=lambda target,*args:target):
            self.assertEqual(service.mix_audio(self.lib,dict(id='123')),path)
            self.assertEqual(service.listen_audio(self.lib,req),path)
            self.assertEqual(service.audio(self.lib,req),path)
        (bucket/'list_v2.json').write_text('{',encoding='utf-8')
        self.assertFalse(self.lib.check_import())
        self.assertIn('123',self.lib.idx.data['rows'])

    def test_no_local_s3_flag(self):
        bucket=service.local_s3.BUCKET
        (bucket/'tracks').mkdir(parents=True)
        path=bucket/'tracks'/'123'
        path.write_bytes(b'0'*5000)
        service.store(bucket/'list_v2.json',{'sources':[{
            'tracksStorages':[{'urlTemplate':'локальный','trackIds':[{'id':'123','v':'3'}]}],
            'tracks':{'123':{'title':'Личная запись','artists':[{'name':'А'}]}}
        }]})
        self.assertTrue(self.lib.check_import())
        self.assertEqual(service.local_s3.track('123'),path)
        self.assertTrue(self.lib.snapshot()['localS3'])
        service.local_s3.ROOT.mkdir(parents=True,exist_ok=True)
        (service.local_s3.ROOT/service.local_s3.DISABLED_FILE).write_text('',encoding='utf-8')
        self.assertFalse(service.local_s3.enabled())
        self.assertFalse(self.lib.snapshot()['localS3'])
        self.assertEqual(service.local_s3.catalog_stamp(),(None,None))
        self.assertIsNone(service.local_s3.track('123'))
        self.assertTrue(self.lib.check_import())
        self.lib.rebuild()
        self.assertEqual(self.feed()['total'],8)
        self.assertTrue(all(row['id']!='123' for row in self.feed()['rows']))

    def test_favorite_links(self):
        def linked():
            return {row['id']:row['spotifyUri'] for row in self.feed()['rows'] if row.get('spotifyUri')}
        self.assertEqual(linked(),{'0':self.tracks[1]['uri']})
        other=dict(self.tracks[1],uri='spotify:track:'+'G'*22)
        self.lib.publish(self.tracks+[other])
        self.assertNotIn('0',linked())
        self.assertNotIn('saved',self.feed())


class LocalS3FillTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.bucket = self.root / 'bucket'
        self.hidden = self.root / 'recommendations-hidden.json'
        self.state = self.root / 'fill-state.json'
        self.source = 'https://s3.spb.sprinthost.ru/s3-1030490/'
        self.catalog = {
            'sources': [{
                'tracksStorages': [{'urlTemplate': 'https://s3.spb.sprinthost.ru/s3-1030490/tracks/%%',
                                    'trackIds': [{'id': '1', 'v': '11'}, {'id': '2', 'v': '22'}]}],
                'tracks': {
                    '1': {'__fckCensor': {'lyrics': 's3.spb.sprinthost.ru/s3-1030490/lyrics/1.lrc?v=11'}},
                    '2': {'__fckCensor': {'lyrics': 's3.spb.sprinthost.ru/s3-1030490/lyrics/2.lrc?v=22'}},
                },
                'albums': {'10': {'coverUri': 's3.spb.sprinthost.ru/s3-1030490/covers/10.jpg?v=1'}},
            }],
        }
        self.list_bytes = json.dumps(self.catalog, ensure_ascii=False).encode('utf-8')
        self.readme = b'# table\n'

    def fake_fetch(self, url, etag=None, timeout=60):
        if url.endswith('/README.md'):
            data, current = self.readme, 'readme-1'
        elif url.endswith('/list_v2.json'):
            data, current = self.list_bytes, 'list-1'
        else:
            raise AssertionError(url)
        if etag == current:
            return None, etag, 0
        return data, current, len(data)

    def setUpSync(self, hidden):
        self.hidden.write_text(json.dumps(hidden), encoding='utf-8')
        (self.bucket / 'tracks').mkdir(parents=True, exist_ok=True)
        (self.bucket / 'lyrics').mkdir(parents=True, exist_ok=True)
        calls = []

        def fake_download(url, target, timeout=90, attempts=4, min_size=1):
            calls.append(url)
            target.parent.mkdir(parents=True, exist_ok=True)
            data = b'x' * 5000 if '/tracks/' in url else b'text'
            target.write_bytes(data)
            return len(data), 'etag-' + url

        return calls, fake_download

    def run_sync(self, fake_download):
        with patch.object(fill_local_s3, 'fetch_bytes', side_effect=self.fake_fetch), \
                patch.object(fill_local_s3, 'download_file', side_effect=fake_download):
            return fill_local_s3.sync_once(
                self.bucket, self.hidden, self.state, source=self.source,
                workers=2, retries=1, log=lambda *_: None)

    def test_collects_tracks_lyrics_and_covers(self):
        objects = fill_local_s3.collect_objects(self.list_bytes, self.readme.decode('utf-8'), self.source)
        self.assertEqual(set(objects), {
            'tracks/1', 'tracks/2', 'lyrics/1.lrc', 'lyrics/2.lrc', 'covers/10.jpg'})
        self.assertEqual(objects['tracks/1'], self.source + 'tracks/1?v=11')
        self.assertEqual(objects['lyrics/2.lrc'], self.source + 'lyrics/2.lrc?v=22')
        self.assertIsNone(fill_local_s3.safe_rel('../evil'))
        self.assertFalse(fill_local_s3.is_hidden_rel('covers/2.jpg', frozenset({'2'})))

    def test_hidden_tracks_are_deleted_and_not_downloaded_until_unhidden(self):
        calls, fake_download = self.setUpSync(['2'])
        (self.bucket / 'tracks' / '2').write_bytes(b'old')
        (self.bucket / 'lyrics' / '2.lrc').write_bytes(b'old')
        first = self.run_sync(fake_download)
        self.assertEqual(first['objects'], 5)
        self.assertEqual(first['downloaded'], 3)
        self.assertEqual(first['hidden'], 2)
        self.assertEqual(first['removed'], 2)
        self.assertTrue((self.bucket / 'tracks' / '1').is_file())
        self.assertTrue((self.bucket / 'lyrics' / '1.lrc').is_file())
        self.assertTrue((self.bucket / 'covers' / '10.jpg').is_file())
        self.assertFalse((self.bucket / 'tracks' / '2').exists())
        self.assertFalse((self.bucket / 'lyrics' / '2.lrc').exists())
        self.assertFalse(any('/tracks/2' in url or '/lyrics/2.lrc' in url for url in calls))
        self.assertTrue((self.bucket / 'list_v2.json').is_file())
        self.assertTrue((self.bucket / 'README.md').is_file())

        calls.clear()
        second = self.run_sync(fake_download)
        self.assertEqual(second['downloaded'], 0)
        self.assertEqual(calls, [])

        self.hidden.write_text('[]', encoding='utf-8')
        calls.clear()
        third = self.run_sync(fake_download)
        self.assertEqual(third['downloaded'], 2)
        self.assertTrue(any('/tracks/2' in url for url in calls))
        self.assertTrue((self.bucket / 'tracks' / '2').is_file())
        self.assertTrue((self.bucket / 'lyrics' / '2.lrc').is_file())

    def test_background_fill_runs_and_stops(self):
        calls = []
        with patch.object(fill_local_s3, 'sync_once',
                          side_effect=lambda *args, **kwargs: calls.append(args) or {'failed': 0}):
            thread = fill_local_s3.start_background(
                lambda _text: None, self.bucket, self.hidden, self.state, interval=0.05)
            for _ in range(100):
                if calls:
                    break
                time.sleep(0.02)
            thread.stop_event.set()
            thread.join(3)
        self.assertTrue(calls)
        self.assertFalse(thread.is_alive())

if __name__ == '__main__':
    unittest.main()
