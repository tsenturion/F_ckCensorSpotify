"""Проверки ранжирования и состояния без Spotify, загрузки музыки и внешних запросов."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import service


class RecommendationsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        for owner, name in [(service.registry, 'INDEX'), (service, 'LIB'), (service, 'STATE'),
                            (service, 'HIDDEN_MIX'), (service, 'SAVED_MIX'), (service, 'CACHE'),
                            (service, 'MUSIC'), (service, 'LOGS'), (service, 'CATALOG_ADDED')]:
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

    def test_saved(self):
        service.command(self.lib,'mixSave',dict(id='4',save=True))
        service.command(self.lib,'mixHide',dict(id='4',hide=True))
        self.lib=service.Library()
        self.assertEqual(self.feed()['saved'],['4'])
        service.command(self.lib,'mixSave',dict(id='4',save=False))
        self.assertEqual(self.feed()['saved'],[])
        self.assertEqual(self.feed()['hidden'],['4'])


if __name__ == '__main__':
    unittest.main()
