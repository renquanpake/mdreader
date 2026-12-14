/* bugs/ime.js — 中文输入法（IME）边界
 *
 * 三层：
 *   1. 源码级断言：editor.js 里 CM 路径与 textarea 降级路径都存在 composition 保护
 *   2. 行为级模拟：降级 textarea 路径用 jsdom 真派发 compositionstart/input/compositionend，
 *      断言「组合期 onChange 不触发、compositionend 后只补发一次、值为最终值」
 *   3. 无法模拟的部分标 manual（CodeMirror 的 view.composing / undo 分组），写清手工步骤
 */
const fs = require('fs');
const { JSDOM } = require('jsdom');

const EDITOR_PATH = 'D:/mdreader/assets/editor.js';
const SRC = fs.readFileSync(EDITOR_PATH, 'utf8');

let fail = 0;
const chk = (c, n, extra) => {
  console.log((c ? '  PASS  ' : '  FAIL  ') + n + (extra ? '  ' + extra : ''));
  if (!c) fail++;
};
const pick = (re) => { const m = SRC.match(re); return m ? m[0].replace(/\s+/g, ' ') : null; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  /* ---------- 1. 源码级断言 ---------- */
  console.log('=== 1. 源码级：composition 路径存在 ===');

  const cmGuard = pick(/if\s*\(\s*u\.view\.composing\s*\)\s*\{[^}]*pendingChange\s*=\s*true;[^}]*return;[^}]*\}/);
  chk(!!cmGuard, 'CM updateListener：view.composing 时不发 onChange，只置 pendingChange',
    cmGuard ? JSON.stringify(cmGuard) : '未找到');

  const cmEnd = pick(/compositionend\s*:\s*function\s*\([^)]*\)\s*\{/);
  chk(!!cmEnd, 'CM domEventHandlers 里有 compositionend 处理器', cmEnd ? JSON.stringify(cmEnd) : '未找到');

  const cmDefer = pick(/setTimeout\(function\s*\(\)\s*\{[^}]*pendingChange\s*&&\s*view\s*&&\s*!view\.composing[^}]*\}/);
  chk(!!cmDefer, 'compositionend 后 setTimeout 兜底补发（Chromium 事务晚到）',
    cmDefer ? JSON.stringify(cmDefer) : '未找到');

  const taStart = pick(/ta\.addEventListener\(\s*'compositionstart'[^)]*\)/);
  chk(!!taStart, 'textarea 路径有 compositionstart 监听', taStart ? JSON.stringify(taStart) : '未找到');

  const taEnd = pick(/ta\.addEventListener\(\s*'compositionend'[^)]*\)/);
  chk(!!taEnd, 'textarea 路径有 compositionend 监听', taEnd ? JSON.stringify(taEnd) : '未找到');

  const taGuard = pick(/if\s*\(\s*ta\.__composing\s*\)\s*\{[^}]*pendingChange\s*=\s*true;[^}]*return;[^}]*\}/);
  chk(!!taGuard, 'textarea input：__composing 时不发 onChange', taGuard ? JSON.stringify(taGuard) : '未找到');

  const taFlagOn = /ta\.__composing\s*=\s*true/.test(SRC);
  const taFlagOff = /ta\.__composing\s*=\s*false/.test(SRC);
  chk(taFlagOn && taFlagOff, 'textarea 组合标志位有置 true / 复 false 两处');

  const endCount = (SRC.match(/compositionend/g) || []).length;
  chk(endCount >= 2, 'CM 与 textarea 两条路径都覆盖 compositionend', '出现 ' + endCount + ' 次');

  chk(!/onChange\(.*\).*compositionstart/.test(SRC), '没有把 onChange 挂在 compositionstart 上');

  /* ---------- 2. 行为级模拟（降级 textarea 路径） ---------- */
  console.log('\n=== 2. 行为级：jsdom 真派发 composition 事件（textarea 降级路径） ===');

  const dom = new JSDOM('<!doctype html><body><div id="host"></div>', {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://mdreader.local/index.html'
  });
  const w = dom.window;
  const errors = [];
  w.addEventListener('error', e => errors.push(String(e.message || e)));
  // 不注入 cm.js → Editor 走 textarea 降级路径（editor.js 顶部 var CM = window.CM || null）
  w.eval(SRC);
  const host = w.document.getElementById('host');

  const calls = [];
  w.Editor.mount(host, { onChange: t => calls.push(t) });
  const ta = host.querySelector('textarea');
  chk(!!ta, '降级 textarea 已挂载');
  chk(w.Editor.isFallback === true, '确认在降级路径（CM 缺失）');

  const ev = (name, init) => ta.dispatchEvent(new w.Event(name, init || {}));

  w.Editor.load('ime/测试.md', '初始文本');
  ta.value = '初始文本';

  /* 2.1 组合期：input 事件不触发 onChange */
  calls.length = 0;
  ev('compositionstart');
  ta.value = '初始文本你';
  ev('input');
  ta.value = '初始文本你好';
  ev('input');
  ta.value = '初始文本你好世';
  ev('input');
  chk(calls.length === 0, '组合期三次 input 都没有触发 onChange', '次数=' + calls.length);
  chk(!calls.includes('初始文本你'), '没有把中间态「初始文本你」报上去');

  /* 2.2 compositionend 后补发一次，值是最终值 */
  ev('compositionend');
  chk(calls.length === 0, 'compositionend 同步阶段仍不立即回调（setTimeout 兜底）', '次数=' + calls.length);
  await sleep(30);
  chk(calls.length === 1, 'compositionend 后只补发 1 次 onChange', '实际=' + calls.length);
  chk(calls[0] === '初始文本你好世', '补发的值是最终值', JSON.stringify(calls[0]));

  /* 2.3 组合结束后普通输入立即上报 */
  calls.length = 0;
  ta.value = '初始文本你好世界';
  ev('input');
  chk(calls.length === 1 && calls[0] === '初始文本你好世界', '组合结束后的普通 input 立即上报', JSON.stringify(calls));

  /* 2.4 只有 compositionstart/end、没有 input（比如候选取消）→ 不许发任何 onChange */
  calls.length = 0;
  ev('compositionstart');
  ev('compositionend');
  await sleep(30);
  chk(calls.length === 0, '空组合（无 docChanged）不产生多余 onChange', '次数=' + calls.length);

  /* 2.5 连续两轮组合：每轮各补发一次 */
  calls.length = 0;
  ev('compositionstart');
  ta.value = '第一轮';
  ev('input');
  ev('compositionend');
  await sleep(20);
  ev('compositionstart');
  ta.value = '第一轮第二轮';
  ev('input');
  ev('compositionend');
  await sleep(30);
  chk(calls.length === 2, '连续两次组合 = 两次 onChange', '实际=' + calls.length + ' ' + JSON.stringify(calls));
  chk(calls[1] === '第一轮第二轮', '第二次补发值是最终值', JSON.stringify(calls[1]));

  /* 2.6 顺序变体：compositionend 之后迟到的 input */
  calls.length = 0;
  ev('compositionstart');
  ta.value = '顺序变体';
  ev('input');
  ev('compositionend');
  ta.value = '顺序变体！';
  ev('input');
  await sleep(30);
  chk(calls.length >= 1 && calls[calls.length - 1] === '顺序变体！',
    'compositionend 之后迟到的 input 仍会上报，值是最终值', JSON.stringify(calls));

  chk(errors.length === 0, '全程无未捕获异常', errors.slice(0, 2).join(' | '));

  /* ---------- 3. manual ---------- */
  console.log('\n=== 3. 无法在 jsdom 模拟（manual） ===');
  console.log('  [manual-1] CM 路径 view.composing 判定：需真 Chromium + 真输入法');
  console.log('    步骤：dist\\mdreader.exe 打开一篇笔记 → 顶栏切「编辑中」→ 微软拼音输入 "nihao"');
  console.log('    观察：候选框未上屏时状态栏不出现"已保存"跳动；上屏后 800ms 防抖只写一次盘');
  console.log('    判定：MDREADER_DEBUG_LOG 里 file.write 次数 = 上屏次数（不是按键次数）');
  console.log('  [manual-2] 撤销分组不被切碎：真 Chromium 输入 "你好世界"（一次组合）→ Ctrl+Z 一次应整体撤回');
  console.log('    若一次 Ctrl+Z 只退一个字 = undo 被组合事件切碎（记为 S3）');

  console.log(fail === 0 ? '\nIME ALL PASS（模拟部分）+ 2 项 manual' : `\n${fail} FAILED`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('异常:', e && e.stack || e); process.exit(2); });
