/* 工具栏弹窗：显示服务状态、生词数、划词开关 */

async function init() {
  const dot = document.getElementById('dot');
  const status = document.getElementById('status');
  const count = document.getElementById('count');
  try {
    const res = await chrome.runtime.sendMessage({ type: 'ping' });
    dot.classList.add('on');
    status.textContent = '本地服务已连接';
    count.innerHTML = `生词本共 <b>${res.count}</b> 个词`;
  } catch (e) {
    status.textContent = '未连接——请先双击 start.bat 启动服务';
    return;
  }
  chrome.storage.sync.get(['enabled'], d => {
    document.getElementById('enabled').checked = d.enabled !== false;
  });
}

document.getElementById('enabled').addEventListener('change', e => {
  chrome.storage.sync.set({ enabled: e.target.checked });
});

init();
