# -*- coding: utf-8 -*-
"""生成可通过 HTTPS 安装、离线使用的手机版，部署目录为 ios-study-site/dist。"""
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'ios-study-site' / 'dist'


def main():
    spec = importlib.util.spec_from_file_location('mobile_generator', ROOT / '生成手机版.py')
    mobile = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mobile)
    mobile.main()
    html = (ROOT / '六级生词本-手机版.html').read_text(encoding='utf-8')
    html = html.replace('<head>', '''<head>
<link rel="manifest" href="./manifest.webmanifest">
<link rel="apple-touch-icon" href="./icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="六级生词本">
<meta name="theme-color" content="#3a7d5f">''', 1)
    html = html.replace('<main>', '''<main>
<div class="card" id="install-help">
  <b>iPhone 随身生词本</b>
  <p class="tip">首次联网打开后，在 Safari 点分享按钮，再选择「添加到主屏幕」。
  从新图标打开一次，等下面显示「离线已准备好」，出门就能断网复习。</p>
  <p class="tip">进度保存在当前设备。添加到主屏幕后，请从同一个图标进入。
  背完可导出进度备份，或把进度码发回电脑合并。</p>
  <p id="offline-status" role="status" style="margin-top:8px">正在准备离线内容…</p>
</div>''', 1)
    html = html.replace(
        '想实时同步：手机和电脑连同一 Wi-Fi，运行电脑上的 start-手机局域网.bat，手机浏览器打开提示的网址即可。',
        '本页面可在联网准备后离线复习。进度在设备本地保存，使用进度码或文件与电脑交换记录。')
    html = html.replace(
        '使用说明：本文件是词库的<b>离线快照</b>，手机复习进度保存在本机浏览器里；电脑上新收的词需要重新生成发送。',
        '使用说明：本站包含词库的<b>离线快照</b>。电脑新增单词后需重新生成并更新网站，手机联网打开新版即可。')
    html = html.replace(
        '<textarea id="imp" ',
        '<label class="btn g" style="display:block;margin:10px 0">选择进度 JSON 文件'
        '<input id="progress-file" type="file" accept=".json,application/json" style="display:block;margin-top:8px"></label>'
        '<textarea id="imp" ', 1)
    extra = r'''
<script>
/* ios-offline-wordbook */
const offlineStatus = document.getElementById('offline-status');
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('./sw.js').then(() => navigator.serviceWorker.ready).then(reg => {
    const channel = new MessageChannel();
    channel.port1.onmessage = event => {
      offlineStatus.textContent = event.data.ready
        ? '✓ 离线已准备好，断网也能复习。发音需要联网。'
        : '离线内容尚未完整保存，请保持联网后重新打开。';
      channel.port1.close();
    };
    reg.active.postMessage({ type: 'CHECK_CACHE' }, [channel.port2]);
  }).catch(() => {
    offlineStatus.textContent = '离线准备失败，请在 Safari 联网重新打开此页面。';
  });
} else {
  offlineStatus.textContent = '当前浏览器无法准备离线内容，请通过 Safari 打开本站网址。';
}
document.getElementById('progress-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    if (file.size > 20 * 1024 * 1024) throw new Error('文件超过 20 MB');
    const text = await file.text();
    JSON.parse(text);
    document.getElementById('imp').value = text;
    document.getElementById('impbtn').click();
  } catch (error) {
    document.getElementById('impmsg').textContent = '文件读取失败：' + error.message;
  }
  event.target.value = '';
});
</script>
'''
    html = html.replace('</body>', extra + '\n</body>')
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / 'index.html').write_text(html, encoding='utf-8')
    manifest = {
        'id': './', 'name': '六级随身生词本', 'short_name': '六级生词本',
        'start_url': './', 'scope': './', 'display': 'standalone',
        'background_color': '#f6f4ef', 'theme_color': '#3a7d5f',
        'icons': [{'src': './icon.png', 'sizes': '128x128', 'type': 'image/png'}],
    }
    (OUT / 'manifest.webmanifest').write_text(json.dumps(manifest, ensure_ascii=False), encoding='utf-8')
    shutil.copyfile(ROOT / 'extension' / 'icons' / 'icon128.png', OUT / 'icon.png')
    version = hashlib.sha256(html.encode('utf-8')).hexdigest()[:16]
    worker = r'''
const CACHE = 'cet6-pocket-__VERSION__';
const root = new URL('./', self.location.href).href;
const assets = [root, new URL('./manifest.webmanifest', root).href, new URL('./icon.png', root).href];

async function validPage(response) {
  return response.ok && response.headers.get('content-type')?.includes('text/html') &&
    (await response.clone().text()).includes('ios-offline-wordbook');
}
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    for (const url of assets) {
      const response = await fetch(url, { cache: 'reload', credentials: 'same-origin' });
      if (!response.ok || (url === root && !await validPage(response))) {
        throw new Error('Offline content unavailable');
      }
      await cache.put(url, response);
    }
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('cet6-pocket-') && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('message', event => {
  if (event.data?.type !== 'CHECK_CACHE' || !event.ports[0]) return;
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const ready = (await Promise.all(assets.map(url => cache.match(url)))).every(Boolean);
    event.ports[0].postMessage({ ready });
  })());
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (event.request.mode === 'navigate' && (url.pathname === new URL(root).pathname ||
      url.pathname === new URL('index.html', root).pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const response = await fetch(event.request);
        if (await validPage(response)) {
          await cache.put(root, response.clone());
          return response;
        }
        return await cache.match(root) || response;
      } catch (error) {
        const cached = await cache.match(root);
        if (cached) return cached;
        throw error;
      }
    })());
  } else if (assets.includes(url.href)) {
    event.respondWith((async () => await (await caches.open(CACHE)).match(url.href) || fetch(event.request))());
  }
});
'''
    (OUT / 'sw.js').write_text(worker.replace('__VERSION__', version), encoding='utf-8')
    print('iOS 网页版已生成', OUT)


if __name__ == '__main__':
    main()
