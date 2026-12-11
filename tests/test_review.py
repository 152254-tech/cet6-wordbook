import concurrent.futures
import json
import os
import tempfile
import threading
import unittest
import urllib.request
from unittest.mock import patch

import server


class ReviewTests(unittest.TestCase):
    def test_translation_fallback_and_long_sentence(self):
        response = unittest.mock.MagicMock()
        response.__enter__.return_value.read.return_value = json.dumps(
            [[['作者如何回应？', 'How did he respond?']]]).encode()
        with patch.object(server, 'translate_transmart', side_effect=OSError('certificate expired')):
            with patch.object(server.OPENER, 'open', return_value=response):
                self.assertEqual(server.translate_text('How did he respond?'), '作者如何回应？')
        with patch.object(server, 'translate_text', return_value='长句译文') as translate:
            result = server.lookup('This is a long sentence. ' * 45, 'sentence')
            self.assertTrue(result['found'])
            translate.assert_called_once()
        with patch.object(server, 'translate_text', side_effect=OSError('offline')):
            result = server.lookup('Why did they do this?', 'sentence')
            self.assertIn('translation_error', result)

    def test_option_layout(self):
        formatted = server.fix_option_layout('End. 51.\n\nHow did he respond?A)He clicked. B)He waited.')
        self.assertIn('51. How did he respond?\n\nA) He clicked.\n\nB) He waited.', formatted)

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        db_path = patch.object(server, 'DB_PATH', os.path.join(directory.name, 'test.sqlite'))
        db_path.start()
        self.addCleanup(db_path.stop)
        server.init_db()
        with server.db() as db:
            db.execute("INSERT INTO words(id, word, interval_days) VALUES (1, 'sample', 16)")
            db.execute("INSERT INTO words(id, word) VALUES (2, 'another')")

    def test_parallel_retries_count_once(self):
        body = {'id': 1, 'result': 0, 'request_id': 'first-attempt'}
        with concurrent.futures.ThreadPoolExecutor() as pool:
            replies = list(pool.map(server.do_review, [body] * 4))
        for reply in replies:
            review = reply['review']
            self.assertEqual(review['wrong_count'], 1)
            self.assertEqual(review['interval_days'], 0)
            self.assertEqual(review['due'] - review['last_review'], 86400)
        self.assertIn('err', server.do_review({**body, 'result': 2}))
        self.assertIn('err', server.do_review({'id': 1, 'result': 3}))
        with server.db() as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM learning_events').fetchone()[0], 1)

    def test_parallel_word_collection_creates_one_entry(self):
        body = {'word': 'collected', 'meanings': ['adj. 镇定的'], 'sentence': 'She stayed collected.'}
        with concurrent.futures.ThreadPoolExecutor() as pool:
            replies = list(pool.map(server.add_word, [body] * 4))
        self.assertTrue(all(reply['ok'] for reply in replies))
        self.assertEqual(sum(bool(reply.get('exists')) for reply in replies), 3)
        self.assertEqual(len({reply['id'] for reply in replies}), 1)
        with server.db() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM words WHERE word='collected'").fetchone()[0], 1)

    def test_history_import_deduplicates_and_rejects_conflicts_atomically(self):
        event = {'id': 'mobile-1', 'word': 'sample', 'result': 2,
                 'reviewed_at': 200000, 'previous_review': 100000, 'mode': 'context'}
        self.assertEqual(server.import_progress({}, [event])['events_added'], 1)
        self.assertEqual(server.import_progress({}, [event])['events_added'], 0)
        new_event = {**event, 'id': 'mobile-2'}
        self.assertIn('err', server.import_progress({}, [new_event, {**event, 'result': 0}]))
        with server.db() as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM learning_events').fetchone()[0], 1)
        self.assertIn('err', server.import_progress({}, [{**event, 'reviewed_at': float('nan')}]))
        self.assertIn('err', server.import_progress({'sample': None}, [new_event]))
        with server.db() as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM learning_events').fetchone()[0], 1)

    def test_fuzzy_then_success_uses_short_interval(self):
        fuzzy = server.do_review({'id': 1, 'result': 1})['review']
        self.assertEqual(fuzzy['interval_days'], 1)
        self.assertEqual(fuzzy['due'] - fuzzy['last_review'], 86400)
        good = server.do_review({'id': 1, 'result': 2})['review']
        self.assertEqual(good['interval_days'], 2)

    def test_progress_import_rolls_back_invalid_batch_and_preserves_counts(self):
        first = server.do_review({'id': 1, 'result': 0})['review']
        newer = {**first, 'last_review': first['last_review'] + 1, 'wrong_count': 0}
        self.assertIn('err', server.import_progress({'sample': newer, 'another': None}))
        with server.db() as db:
            self.assertEqual(db.execute('SELECT last_review FROM words WHERE id=1').fetchone()[0],
                             first['last_review'])
        self.assertEqual(server.import_progress({'sample': newer})['merged'], 1)
        self.assertEqual(server.import_progress({'sample': newer})['merged'], 0)
        with server.db() as db:
            self.assertEqual(db.execute('SELECT wrong_count FROM words WHERE id=1').fetchone()[0], 1)

    def test_spread_is_available_through_post(self):
        with server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler) as http:
            worker = threading.Thread(target=http.serve_forever)
            worker.start()
            try:
                request = urllib.request.Request(
                    f'http://127.0.0.1:{http.server_port}/api/spread',
                    data=b'{"per_day": 5}', headers={'Content-Type': 'application/json'},
                )
                with urllib.request.urlopen(request, timeout=5) as response:
                    self.assertEqual(json.load(response)['spread'], 2)
            finally:
                http.shutdown()
                worker.join()


if __name__ == '__main__':
    unittest.main()
