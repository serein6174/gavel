// 在隐藏窗口里打开一个本地网页，按给定的步骤填几条数据，然后截图。用来给演示场景做出来的成品拍照。
// electron test/demo/shot-page.cjs <index.html> <输出.png> <宽> <高>
const { app, BrowserWindow } = require('electron');
const [file, out, w, h] = process.argv.slice(2);
if (app.dock) app.dock.hide();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: Number(w), height: Number(h), show: false });
  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) errors.push(msg); });
  await win.loadFile(file);
  // 记几笔，让页面有内容。页面是模型写的，表单长什么样事先不知道，所以按常见写法去找
  const filled = await win.webContents.executeJavaScript(`(async () => {
    const set = (el, v) => { if (!el) return; el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    const rows = [['38.5', '餐饮', '午饭'], ['6', '交通', '地铁'], ['129', '购物', '耳机线'], ['2600', '居住', '十二月房租'], ['45', '娱乐', '电影'], ['22', '餐饮', '咖啡']];
    const form = document.querySelector('form');
    if (!form) return 0;
    let n = 0;
    for (const [amount, category, note] of rows) {
      set(form.querySelector('input[type=number], input[inputmode=decimal], input[name*=amount i], input[id*=amount i]'), amount);
      set(form.querySelector('select'), category);
      set(form.querySelector('input[name*=note i], input[id*=note i], textarea'), note);
      form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      n += 1;
      await new Promise((r) => setTimeout(r, 100));
    }
    return n;
  })()`).catch((e) => { errors.push('填表脚本：' + e.message); return 0; });
  await new Promise((r) => setTimeout(r, 600));
  require('fs').writeFileSync(out, (await win.webContents.capturePage()).toPNG());
  console.log(`提交了 ${filled} 笔；控制台报错：${errors.length ? errors.slice(0, 3).join(' | ') : '无'}`);
  app.quit();
});
