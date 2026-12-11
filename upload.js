// 上传体验版：node upload.js <appid> <私钥路径>
// 前提：mp.weixin.qq.com -> 开发 -> 开发设置 -> 小程序代码上传密钥 已下载
const path = require('node:path');
const ci = require(path.join(__dirname, 'mpci', 'node_modules', 'miniprogram-ci'));

const appid = process.argv[2];
const keyPath = process.argv[3];
if (!appid || !keyPath) {
  console.error('usage: node upload.js <appid> <私钥文件路径>');
  process.exit(1);
}

(async () => {
  const project = new ci.Project({
    appid,
    type: 'miniProgram',
    projectPath: path.join(__dirname, 'miniprogram'),
    privateKeyPath: keyPath,
    ignores: ['node_modules/**/*'],
  });
  const result = await ci.upload({
    project,
    version: '1.0.0',
    desc: '六级生词本 体验版',
    setting: { es6: true, minify: true, autoPrefixWXSS: true },
    onProgressUpdate: t => {
      if (t._status === 'done' || t._msg) console.log(t._msg || t._status);
    },
  });
  console.log('UPLOAD_OK 体积:', result.subPackageInfo || JSON.stringify(result).slice(0, 300));
})().catch(e => {
  console.error('UPLOAD_FAIL:', e.message || e);
  process.exit(1);
});
