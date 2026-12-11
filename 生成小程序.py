# -*- coding: utf-8 -*-
"""生成小程序 data.js（词库/易混/构词 全量数据模块）"""
import json
import os
import sys
import time

sys.stdout.reconfigure(encoding='utf-8') if hasattr(sys.stdout, 'reconfigure') else None
ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ROOT)
import server as srv  # noqa: E402
import importlib.util  # noqa: E402
spec = importlib.util.spec_from_file_location('genmobile', os.path.join(ROOT, '生成手机版.py'))
gm = importlib.util.module_from_spec(spec)
sys.modules['genmobile'] = gm
spec.loader.exec_module(gm)

CACHE_PATH = os.path.join(ROOT, 'mobile_morph_cache.json')
OUT = os.path.join(ROOT, 'miniprogram', 'data.js')


def main():
    srv.init_db()
    with srv.db() as c:
        rows = c.execute(
            'SELECT w.*, a.title AS article_title FROM words w '
            'LEFT JOIN articles a ON a.id=w.article_id ORDER BY w.id').fetchall()
    words = []
    rows_by_word = {}
    for r in rows:
        rows_by_word[r['word']] = r
        words.append({
            'word': r['word'], 'phonetic': r['phonetic'] or '',
            'meanings': json.loads(r['meanings'] or '[]'),
            'sentence': r['sentence'] or '',
            'article': r['article_title'] or '',
            'level': r['level'] or 0, 'interval_days': r['interval_days'] or 0,
            'due': r['due'] or 0, 'known_count': r['known_count'] or 0,
            'wrong_count': r['wrong_count'] or 0, 'last_review': r['last_review'] or 0,
            'created': r['create_time'] or 0,
        })
    conf = srv.confusables()
    conf_map = {}
    for g in conf['groups']:
        names = [w['word'] for w in g['words']]
        for nm in names:
            conf_map[nm] = names

    cache = gm.load_json(CACHE_PATH, {})
    book = set(rows_by_word)
    morphs = {}
    long_words = [w['word'] for w in words if len(w['word']) >= 7]
    for i, w in enumerate(long_words):
        m = gm.morph_candidates(w, book)
        if not m:
            continue
        info = gm.resolve_deepest(m['steps'], cache) if m['steps'] else None
        txt = gm.build_morph_text(w, m, info, rows_by_word)
        if txt:
            morphs[w] = txt
        if (i + 1) % 30 == 0:
            print('  morph %d/%d' % (i + 1, len(long_words)))
    with open(CACHE_PATH, 'w', encoding='utf-8') as f:
        json.dump(cache, f, ensure_ascii=False)

    data = {
        'generated_at': time.strftime('%Y-%m-%d %H:%M'),
        'words': words,
        'conf': conf_map,
        'morph': morphs,
    }
    js = '// 自动生成：' + data['generated_at'] + ' · ' + str(len(words)) + ' 词\n' \
         + 'module.exports = ' + json.dumps(data, ensure_ascii=False).replace('</', '<\\/') + ';\n'
    with open(OUT, 'w', encoding='utf-8') as f:
        f.write(js)
    print('data.js: %d 词, %d 组易混, %d 条构词 -> %s (%.0f KB)' % (
        len(words), len(conf['groups']), len(morphs), OUT, os.path.getsize(OUT) / 1024))


if __name__ == '__main__':
    main()
