import json
import asyncio
import sqlite3
import subprocess
import tempfile
import unittest
import io
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from .maintenance import DAY, MaintenanceCoordinator, MaintenanceStore, SourceObservations, asset_identity, content_identity, edition_on_or_after
from .publisher import catalog_rows, document, language, refresh_rejected_language
from .media import Media
from .maintenance_package import checked_input, cumulative_works, select_rows, write_package
from .maintenance_vectors import EmbeddingCache, fill
from .store import Store, digest


class MaintenanceTests(unittest.TestCase):
    def test_viewer_verification_compares_bytes_without_claiming_extraction(self):
        day = '2026-12-18-verification'
        viewer = 'https://lex.uz/pdfs/-10'
        url = 'https://lex.uz/pdffile/-10'
        context = {'source': '-10', 'edition': None}
        with (tempfile.TemporaryDirectory() as temporary, MaintenanceStore(Path(temporary) / day) as store,
              sqlite3.connect(':memory:') as db):
            observations = SourceObservations(db)
            parent = store.enqueue('document', viewer, context)
            asset = store.enqueue('asset', url, context, parent)
            body = {'source': '-10', 'units': [], 'chunks_deferred': True}
            store.prepared(parent, body, 'config', 0)
            sha = digest('original')
            store.receipt(asset, sha, 'stored', 8, {'status': 200})
            key = asset_identity({'kind': 'asset', 'url': url, 'context': context})
            db.execute('INSERT INTO attachments VALUES (?,?)', (key, sha))
            db.execute('INSERT INTO observations VALUES (?,?,NULL,1,?,?,NULL,NULL,?)',
                       (viewer, '-10', 'old', 'previous', content_identity(body)))
            runner = MaintenanceCoordinator(store, None, observations, day, True)
            row = dict(store.get(asset))
            proof = asyncio.run(runner.parse_cached(row))
            self.assertEqual(proof['unchanged_viewer_file']['sha256'], sha)
            store.prepared(asset, proof, 'config', 0)
            self.assertEqual(select_rows(store, [parent]), ({}, [parent]))
            for different in [{**row, 'repeats': 1}, {**row, 'url': url.replace('-10', '10')},
                              {**row, 'receipt': '{"status":404}'},
                              {**row, 'raw_hash': 'new', 'receipt': '{"status":200,"sha256":"new"}'}]:
                with patch('scripts.lexuz_acquisition.runner.Coordinator.parse_cached', return_value={'ocr': True}):
                    self.assertEqual(asyncio.run(runner.parse_cached(different)), {'ocr': True})
            runner.repairing = True
            with patch('scripts.lexuz_acquisition.runner.Coordinator.parse_cached', return_value={'ocr': True}):
                self.assertEqual(asyncio.run(runner.parse_cached(row)), {'ocr': True})
            store.prepared(parent, {**body, 'title': 'changed'}, 'config', 0)
            self.assertIsNone(asyncio.run(runner.unchanged_viewer_file(row)))

    def test_math_variables_do_not_exclude_engineering_provisions(self):
        items = ['Δγ — quvurning vertikal siljishi oʻlchami', '𝑅=𝛿/𝜆 (1)', 'Δδut ning kamayishi',
                 'qalinligi 𝜎 𝑠𝑝 va (9πν)', 'burchak 1ʺ; 2ʺ; 5ʺ.', '𝛥𝜎 𝑠𝑝𝑖 va 𝛼𝜇 𝑠 𝜌 1', '(2)']
        result = {'language': {'language': 'unsupported'}, 'units': [
            {'text': text, 'language': 'unsupported', 'locator': str(i)} for i, text in enumerate(items)]}
        refresh_rejected_language(result)
        self.assertEqual([unit['text'] for unit in result['units']], items)
        self.assertEqual([unit['locator'] for unit in result['units']], [str(i) for i in range(len(items))])
        self.assertTrue(all(unit['language'] == 'uz-Latn' for unit in result['units']))
        self.assertEqual(language('Δδут нинг камайиши', 'uz-Cyrl')['language'], 'uz-Cyrl')
        self.assertEqual(language('ступени Δσ 1 = Δσ 2 и μσ, ω1; μσ — параметр')['language'], 'ru')
        for prose in ('Διάταξη', 'κριτήριο', '𝛿𝜆', 'المادة'):
            self.assertEqual(language(prose, 'uz-Latn')['language'], 'unsupported')

    def test_orientation_uses_the_provisioned_tesseract_data(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary)
            image = io.BytesIO()
            Image.new('RGB', (20, 20), 'white').save(image, format='PNG')
            media = Media(path, tessdata=path / 'tessdata')
            with patch('scripts.lexuz_acquisition.media.subprocess.run',
                       return_value=SimpleNamespace(stdout=b'', stderr=b'fixture')) as probe:
                with self.assertRaisesRegex(ValueError, 'orientation_unresolved'):
                    media.transcribe(image.getvalue(), 'en')
            self.assertIn('--tessdata-dir', probe.call_args.args[0])
            self.assertIn(str(path / 'tessdata'), probe.call_args.args[0])

    def test_archive_references_reopen_and_fail_without_the_anchor(self):
        with tempfile.TemporaryDirectory() as temporary, Store(Path(temporary) / 'capture') as store:
            raw = io.BytesIO()
            contents = b'Official PDF content' * 2048
            with zipfile.ZipFile(raw, 'w') as archive:
                archive.writestr('attachment.pdf', contents)
            anchor = store.put(raw.getvalue())
            [member] = Media(store.root).prepare(raw.getvalue(), {})['members']
            path = store.root / member['object_key']
            self.assertFalse(path.exists())
            self.assertEqual(store.put(contents), member['object_key'])
            self.assertEqual(store.read_object(member['object_key']), contents)
            (store.root / anchor).unlink()
            with self.assertRaisesRegex(ValueError, 'parent_not_independent'):
                store.read_object(member['object_key'])

    def test_daily_checkpoints_share_objects(self):
        with tempfile.TemporaryDirectory() as temporary:
            pool = Path(temporary)
            with MaintenanceStore(pool / '2026-11-24') as first:
                key = first.put(b'Original publisher bytes')
            with MaintenanceStore(pool / '2026-11-25') as second:
                self.assertEqual(second.put(b'Original publisher bytes'), key)
                self.assertEqual(second.read_object(key), b'Original publisher bytes')
                self.assertTrue((second.root / key).samefile(pool / key))

    def test_only_known_identical_editions_defer_chunking(self):
        with tempfile.TemporaryDirectory() as temporary, Store(Path(temporary) / 'day') as store:
            observations = SourceObservations(sqlite3.connect(':memory:'))
            url = 'https://lex.uz/docs/10'
            prior = {'source': '10', 'title': 'Earlier law'}
            observations.db.execute('INSERT INTO observations VALUES (?,?,?,?,?,?,?,?,?)',
                                    (url, '10', None, 1, 'raw', 'work', None, None, content_identity(prior)))
            coordinator = MaintenanceCoordinator(store, None, observations, '2026-11-24', True)
            self.assertTrue(coordinator.defer_document_chunks({'url': url}, prior))
            self.assertFalse(coordinator.defer_document_chunks({'url': url}, {**prior, 'title': 'Updated law'}))
            self.assertFalse(coordinator.defer_document_chunks({'url': url}, {**prior, 'gaps': ['unresolved']}))

    def test_embedding_reuses_exact_baseline_and_completed_provider_coordinates(self):
        class Identities:
            def lookup(self, keys):
                return [0 if key == b'existing' else None for key in keys]

        class Base:
            def read(self, ordinals):
                self.requested = ordinals
                return [[0.25] * 3072 for _ in ordinals]

        cache = EmbeddingCache(sqlite3.connect(':memory:'))
        requests = []

        def embed(inputs):
            requests.extend(inputs)
            return {'vectors': [[0.75] * 3072 for _ in inputs]}

        rows = [(0, b'existing', 'Already embedded', 2), (1, b'new', 'New law', 2)]
        initial = list(fill(rows, Base(), Identities(), cache, embed, 2))
        resumed = list(fill(rows, Base(), Identities(), cache, embed, 2))
        self.assertEqual(requests, ['New law'])
        self.assertEqual(initial, resumed)
        self.assertNotEqual(initial[0][1], initial[1][1])

    def test_embedding_batches_only_missing_inputs_and_preserves_order_on_resume(self):
        identities = SimpleNamespace(lookup=lambda keys: [0 if key[0] % 2 == 0 else None for key in keys])
        base = SimpleNamespace(read=lambda ordinals: [[0.25] * 3072 for _ in ordinals])
        rows = [(i, bytes([i]), str(i), 1) for i in range(80)]
        cache = EmbeddingCache(sqlite3.connect(':memory:'))
        groups = []

        def embed(inputs):
            groups.append(inputs)
            return {'vectors': [[float(i)] * 3072 for i in inputs]}

        with self.assertRaisesRegex(ValueError, 'maintenance_embedding_daily_budget'):
            list(fill(rows, base, identities, cache, embed, 32))
        result = list(fill(rows, base, identities, cache, embed, 40))
        self.assertEqual(groups, [[str(i) for i in range(1, 64, 2)], [str(i) for i in range(65, 80, 2)]])
        import struct
        self.assertEqual([(key, struct.unpack_from('<f', raw)[0]) for key, raw in result],
                         [(bytes([i]), float(i) if i % 2 else 0.25) for i in range(80)])

    def test_uncapped_embedding_leaves_unconfirmed_requests_fenced(self):
        with sqlite3.connect(':memory:') as db:
            cache = EmbeddingCache(db)
            requests = []

            def embed(inputs):
                requests.append(inputs)
                return {'unresolved': True}

            for key in (b'first', b'second'):
                with self.assertRaisesRegex(ValueError, 'maintenance_embedding_outcome_unresolved'):
                    cache.request([(key, 'Legal text', 2)], embed, None)
            self.assertEqual(requests, [['Legal text']])

    def test_daily_checks_are_oldest_first_and_a_stalled_day_does_not_block_the_next(self):
        db = sqlite3.connect(':memory:')
        maintenance = SourceObservations(db)
        for identifier in range(14):
            maintenance.observe_baseline({
                'kind': 'document', 'state': 'done', 'receipt': {'status': 200, 'observed': identifier + 1},
                'url': f'https://lex.uz/docs/{identifier + 1}', 'raw_hash': 'a' * 64, 'id': str(identifier),
            })
        self.assertEqual(maintenance.planned(), {'https://lex.uz/docs/1', 'https://lex.uz/docs/2'})
        db.execute("INSERT INTO attempted_sources VALUES ('https://lex.uz/docs/1', ?)", (10 * DAY,))
        with patch('scripts.lexuz_acquisition.maintenance.time.time', return_value=10 * DAY + 1):
            self.assertEqual(maintenance.planned(), {'https://lex.uz/docs/2', 'https://lex.uz/docs/3'})
        with patch('scripts.lexuz_acquisition.maintenance.time.time', return_value=11 * DAY):
            self.assertIn('https://lex.uz/docs/1', maintenance.planned())
        first = maintenance.begin(1795449600)
        self.assertEqual(maintenance.begin(1795449600), first)
        following = maintenance.begin(1795449600 + DAY)
        self.assertNotEqual(following[0], first[0])
        verification = maintenance.begin(1795449600 + DAY, verification=True)
        self.assertNotEqual(verification[0], following[0])
        self.assertTrue(verification[2])
        self.assertTrue(first[2])
        self.assertTrue(edition_on_or_after('24.11.2026 12', 1795449600))

    def test_catalogue_ignores_export_position_and_preserves_document_numbers(self):
        def item(position, number):
            return catalog_rows(f'<table><tr><td>{position}</td><td>{number}</td><td>Act title</td>'
                                '<td>Today</td><td><a href="/docs/-11">URL</a></td></tr></table>'.encode())[0]
        self.assertEqual(item(1, 22), item(400, 22))
        self.assertNotEqual(item(1, 22)['metadata'], item(1, 23)['metadata'])
        self.assertEqual(item(1, 22)['title'], 'Act title')

    def test_daily_catalogue_updates_and_rotates_attempts_even_without_changes(self):
        day = '2026-11-24'
        with tempfile.TemporaryDirectory() as temporary, Store(Path(temporary) / day) as store, sqlite3.connect(':memory:') as db:
            observations = SourceObservations(db)
            db.execute('INSERT INTO runs(day,started,catchup) VALUES (?,0,0)', (day,))
            current = store.enqueue('document', 'https://lex.uz/docs/10')
            historical = store.enqueue('document', 'https://lex.uz/docs/10?ONDATE=24.11.2026')
            store.db.execute('UPDATE work SET attempts=1 WHERE id IN (?,?)', (current, historical))
            store.db.executemany('INSERT INTO partitions(phase,language,reported,count) VALUES (?,?,1,1)',
                                 [(phase, language) for phase in ('initial', 'final') for language in range(1, 5)])
            coordinator = MaintenanceCoordinator(store, None, observations, day, False)
            coordinator._catalogue_update({'url': 'https://lex.uz/docs/11', 'source': '11', 'edition': None},
                                          'signature', None, False)
            coordinator._catalogue_update(document('/pdfs/11'), 'signature', None, False)
            self.assertEqual(db.execute('SELECT kind FROM updates').fetchall(), [('new_act',)])
            self.assertEqual(coordinator.export_result(True)['unresolved_material'], 2)
            self.assertEqual(coordinator.finish({'state': 'observed', 'unresolved_count': 0,
                                                 'unresolved_material': 0})['state'], 'observed')
            self.assertEqual(db.execute('SELECT url FROM attempted_sources').fetchall(), [('https://lex.uz/docs/10',)])

    def test_publications_and_verification_schedule_different_work(self):
        with (tempfile.TemporaryDirectory() as temporary, sqlite3.connect(':memory:') as db,
              Store(Path(temporary) / 'daily') as daily, Store(Path(temporary) / 'verification') as verification):
            observations = SourceObservations(db)
            old = document('/docs/10')['url']
            recent = document('/docs/-11')
            observations.observe_baseline({'kind': 'document', 'state': 'done', 'url': old,
                                          'receipt': {'status': 200, 'observed': 1}, 'raw_hash': 'raw', 'id': 'old'})
            with patch('scripts.lexuz_acquisition.maintenance.recent_publications', return_value=[(recent, 2)]):
                MaintenanceCoordinator(daily, None, observations, '2026-12-10', True).schedule()
            verifier = MaintenanceCoordinator(verification, None, observations, '2026-12-10-verification', True)
            verifier.schedule()
            self.assertEqual(daily.db.execute("SELECT url FROM work WHERE kind='document'").fetchall()[0][0], recent['url'])
            self.assertEqual(verification.db.execute("SELECT url FROM work WHERE kind='document'").fetchall()[0][0], old)
            self.assertEqual(verification.db.execute("SELECT count(*) FROM work WHERE kind='catalog_search'").fetchone()[0], 4)
            items = [{'kind':'document', 'context': ref, 'url': ref['url'], 'locator':'test'}
                     for ref in (document('/docs/10?ONDATE=01.12.2026'), recent)]
            self.assertEqual(list(verifier.discoveries_for({'kind': 'document', 'url': old}, {'discoveries': items})), items[:1])
            same_url = {**document(old), 'metadata': 'First complete catalogue', 'publisher_url': old}
            asyncio.run(verifier.record_catalog({'id': 'catalog'}, {'language': 1, 'phase': 'initial'}, [same_url]))
            self.assertEqual(db.execute('SELECT count(*) FROM updates').fetchone()[0], 0)

    def test_selected_edition_round_trips_through_the_production_package_reader(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            day = '2026-11-24'
            with Store(root / day) as store:
                url = 'https://lex.uz/docs/123'
                work = store.enqueue('document', url, {'source': '123'})
                raw = b'<html>test legal text</html>'
                store.commit_raw(work, raw, {'status': 200, 'sha256': digest(raw), 'observed': 1795449600})
                unit = {'ordinal': 0, 'locator': '10', 'language': 'ru', 'script': 'Cyrl', 'hierarchy': [],
                        'method': 'html', 'text': 'Проверенный текст нормы.'}
                source = {'snapshotProvisionId': work + ':0', 'sourceDocumentTitle': 'Кодекс',
                          'documentType': 'Кодекс', 'articleNumber': '10', 'articleTitle': None,
                          'hierarchy': [], 'language': 'ru', 'script': 'Cyrl', 'officialText': unit['text']}
                platform = Path(__file__).resolve().parents[2] / 'apps/platform'
                output = subprocess.run(['node', '--import', 'tsx', 'scripts/lexuz-embedding-inputs.mts'],
                                        input=json.dumps(source), encoding='utf8', capture_output=True,
                                        cwd=platform, check=True)
                entry, = json.loads(output.stdout)['chunks']
                compact, _ = checked_input(entry)
                store.prepared(work, {'source': '123', 'title': 'Кодекс', 'units': [unit], 'gaps': [],
                                      'document_form': 'Кодекс', 'chunks_deferred': True}, 'config', 0)
                selected, waiting = select_rows(store, [work, 'unavailable'])
                self.assertEqual(waiting, ['unavailable'])
                with patch('scripts.lexuz_acquisition.maintenance_package.PROJECTION_BATCH_SIZE', 1):
                    pin = write_package(store, selected, waiting, root / 'addon')
            from package import PreparedPackage
            package = PreparedPackage(root / 'addon', pin)
            _, candidate, text, tokens = next(iter(package.input_rows(0)))
            self.assertEqual(candidate, compact)
            self.assertEqual(json.loads(text)['officialText'], unit['text'])
            self.assertGreater(tokens, 0)
            _, chunk, original, member = next(iter(package.membership_rows(0)))
            self.assertEqual(chunk.hex(), entry['chunk']['id'].split(':')[1])
            self.assertEqual(original.hex(), entry['inputHash'])
            self.assertEqual(member, work)
            with Store(root / day) as store:
                attachment = store.enqueue('asset', 'https://lex.uz/pdffile/123', {'source': '123'}, parent=work)
                raw = b'test scanned annex'
                store.commit_raw(attachment, raw, {'status': 200, 'sha256': digest(raw), 'observed': 1795449601})
                store.fail(attachment, 'ocr_runtime_unavailable')
                corpus, waiting = select_rows(store, [work])
                self.assertEqual(waiting, [work])
                self.assertEqual(corpus[work][1]['units'], [unit])
                self.assertEqual(corpus[work][1]['gaps'], [f'attachment:{attachment}:preparation_unavailable'])
                store.retry([attachment], 'OCR runtime restored')
                ocr = {'units': [dict(unit, method='ocr')], 'chunks': [
                    {**entry, 'method': 'ocr', 'locator': unit['locator'],
                     'chunk': {**entry['chunk'], 'snapshotProvisionId': attachment + ':0'}},
                ]}
                store.prepared(attachment, {**ocr, 'gaps': ['page:2:ocr_unavailable']}, 'config', 0)
                self.assertEqual(store.get(attachment)['state'], 'blocked')
                partial, waiting = select_rows(store, [work])
                self.assertEqual(waiting, [work])
                self.assertEqual(partial[work][1]['units'][1]['text'], unit['text'])
                self.assertEqual(partial[work][1]['gaps'], [f'attachment:{attachment}:page:2:ocr_unavailable'])
            journal = sqlite3.connect(':memory:')
            self.addCleanup(journal.close)
            SourceObservations(journal)
            journal.execute('INSERT INTO runs(day,started,catchup,completed) VALUES (?,?,?,?)', (day, 1, 1, 2))
            journal.execute('INSERT INTO changed_works VALUES (?,?)', (day, work))
            unresolved = []
            candidate = dict(cumulative_works(root, journal, unresolved))
            partial_pin = write_package(None, candidate, unresolved, root / 'partial', {'build_id': 'partial'})
            partial_package = PreparedPackage(root / 'partial', partial_pin)
            for kind in ('inventory', 'prepared', 'chunks'):
                for number, source in enumerate(partial_package.handoff['shards'][kind]):
                    original = partial_package.root/'corpus'/source['path']
                    projected = partial_package.root/'source-records'/f'{kind}-{number:06d}'/'records.zst'
                    self.assertTrue(original.samefile(projected))
            self.assertEqual(partial_package.handoff['unresolved_works'], [work])
            documents = [record for _, record in partial_package.records('prepared', 0) if record['work'] == work]
            self.assertEqual(documents[0]['units'][1]['text'], unit['text'])
            self.assertEqual(documents[0]['gaps'], partial[work][1]['gaps'])
            self.assertEqual(len(list(partial_package.membership_rows(0))), 2)
            with Store(root / day) as store:
                store.retry([attachment], 'OCR coverage restored')
                store.prepared(attachment, ocr, 'config', 0)
                corpus, waiting = select_rows(store, [work])
                self.assertFalse(waiting)
                projected = corpus[work][1]
                self.assertEqual(projected['units'][1]['attachmentOrigin']['sha256'], digest(raw))
                self.assertEqual(checked_input(projected['chunks'][1])[0], compact)
                self.assertEqual(projected['chunks'][1]['chunk']['snapshotProvisionId'], work + ':1')
                self.assertEqual(corpus[attachment][1]['chunks'], [])
