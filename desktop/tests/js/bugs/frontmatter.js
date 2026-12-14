/* frontmatter（Obsidian 属性面板）边界回归（jsdom，真跑 preview.js）
 *
 * 目的：把 YAML 头 / 属性面板"预想会出错"的地方全钉成用例。
 *   1 正常面板        3 键、折叠、summary 文案、行数与正文隔离
 *   2 界定符边界      空 fm / 缺结束 / 结束符带空格 / CRLF / BOM / 正文里的 --- / 只开头 ---
 *   3 值原样          引号 / 冒号 / # / 中文 / 日期 / 布尔 / 数字 / null / 空值 / 超长 / 重复键
 *   4 列表与嵌套      [a, b] / 块级 - item / 嵌套 map / 多行标量 / 列表项含冒号
 *   5 tags / aliases  字符串 / 数组 / 中文键「标签」/ 大小写 / 空值
 *   6 值里的 wikilink 可点、别名正确
 *   7 解析失败兜底    自由文本按原文块显示，一个字不丢
 *   8 面板折叠+计数    open===false 且 summary 数字 === 行数（多组 fixture）
 *
 * 与 tests/js/verify-dom.js 的分工：那边用 5 键样例测"能出面板、tags chip、值里链接可点"，
 * 这里换成 3 键样例并只测边界（空 fm、正文里的 ---、CRLF/BOM、块标量、长键……），不重复它的 fixture。
 *
 * 跑：
 *   $env:NODE_PATH='D:\temp\mdv\node_modules'
 *   $env:MDREADER_ROOT='D:\temp\mdreader-snapshot-pre'   # 可选，默认就是这个
 *   node tests\js\bugs\frontmatter.js
 *
 * 结果语义同 links.js：PASS/FAIL 是契约断言；KNOWN OK 是「预想会错且确实错了」的已知缺陷；
 * KNOWN BAD 表示缺陷行为变了（多半已修）→ exit 1 提醒更新断言与 BUGS.md。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = process.env.MDREADER_ROOT || 'D:/temp/mdreader-snapshot-pre';
const VENDOR = path.join(ROOT, 'assets/vendor');
const LIBS = ['markdown-it.min.js', 'markdown-it-task-lists.min.js', 'markdown-it-anchor.umd.js',
  'highlight.min.js', 'katex.min.js'];

let fail = 0, knownBad = 0, passN = 0, knownN = 0, skipN = 0;
const chk = (cond, name, extra) => {
  console.log((cond ? '  PASS  ' : '  FAIL  ') + name + (extra ? '   ' + extra : ''));
  if (cond) passN++; else fail++;
};
const known = (cond, name, bugId, extra) => {
  if (!cond) {
    console.log('  KNOWN OK   ' + name + '   [' + bugId + ' 未修]' + (extra ? '   ' + extra : ''));
    knownN++;
  } else {
    console.log('  KNOWN BAD  ' + name + '   [' + bugId + ' 疑似已修 → 改成普通断言]' + (extra ? '   ' + extra : ''));
    knownBad++;
  }
};

const skip = (name, why) => { console.log('  SKIP       ' + name + '   [' + why + ']'); skipN++; };

function makeEnv() {
  const dom = new JSDOM('<!doctype html><body><div id="h"></div>', {
    runScripts: 'dangerously', pretendToBeVisual: true,
    url: 'https://mdreader.local/index.html'
  });
  const w = dom.window;
  for (const f of LIBS) w.eval(fs.readFileSync(path.join(VENDOR, f), 'utf8'));
  w.eval(fs.readFileSync(path.join(ROOT, 'assets/preview.js'), 'utf8'));
  const head = w.document.head;
  const orig = head.appendChild.bind(head);
  head.appendChild = (node) => {
    const r = orig(node);
    if (node.tagName === 'SCRIPT') setTimeout(() => node.onerror && node.onerror(), 0);
    else if (node.tagName === 'LINK') setTimeout(() => node.onload && node.onload(), 0);
    return r;
  };
  return { w, host: w.document.getElementById('h') };
}

(async () => {
  const t0 = Date.now();
  const { w, host } = makeEnv();
  w.Preview.mount(host, { vaultHost: 'https://vault.local/', basePath: 'x.md' });

  const det = () => host.querySelector('details.frontmatter');
  const rows = () => {
    const d = det();
    return d ? [...d.querySelectorAll('.fm-table tr')] : [];
  };
  const th = (i) => (rows()[i] ? rows()[i].querySelector('th').textContent : null);
  const td = (i) => (rows()[i] ? rows()[i].querySelector('td') : null);
  const tdText = (i) => (td(i) ? td(i).textContent : null);
  const tdHtml = (i) => (td(i) ? td(i).innerHTML : null);
  const rowByKey = (k) => rows().filter((tr) => tr.querySelector('th').textContent === k)[0] || null;
  const cellOf = (k) => {
    const tr = rowByKey(k);
    return tr ? tr.querySelector('td') : null;
  };
  const render = (md) => w.Preview.render(md);

  /* ============ 1. 正常面板 ============ */
  console.log('=== 1. 正常 3 键面板 ===');
  await render('---\ncreated: 2026-12-14\ntype: 工作日志\nweight: 3\n---\n\ntext\n\n# 正文标题');
  const d1 = det();
  chk(!!d1, '生成 <details class="frontmatter">');
  chk(d1 && d1.open === false, '默认折叠（details.open === false）', d1 ? 'open=' + d1.open : '无');
  chk(d1 && d1.querySelector('summary').textContent === '属性（3）', 'summary 文案 = 属性（3）',
    JSON.stringify(d1 && d1.querySelector('summary').textContent));
  chk(rows().length === 3, '行数 = 3', '实际=' + rows().length);
  chk(th(0) === 'created' && th(1) === 'type' && th(2) === 'weight', '键顺序保持原顺序（created/type/weight）',
    JSON.stringify([th(0), th(1), th(2)]));
  chk(tdText(0) === '2026-12-14' && tdText(1) === '工作日志' && tdText(2) === '3', '值原样');
  chk(!/created:/.test(host.textContent.replace(d1.textContent, '')), 'frontmatter 不再重复出现在正文里');
  chk(!!host.querySelector('.md-body h1') && /正文标题/.test(host.textContent), '正文照常渲染');

  /* ============ 2. 界定符边界 ============ */
  console.log('\n=== 2. 界定符 / 编码边界 ===');
  await render('---   \nkey: v\n---   \n\n正文');
  chk(!!det() && rows().length === 1 && tdText(0) === 'v', '起始与结束 --- 后带空格/制表符仍识别');
  chk(/正文/.test(host.textContent), '结束符带空格时正文不受影响');

  await render('---\r\nkey: v\r\nsecond: w\r\n---\r\n\r\n正文');
  chk(!!det() && rows().length === 2, 'CRLF 换行正确解析');
  chk(tdText(0) === 'v' && tdText(1) === 'w', 'CRLF 的值不带 \\r', JSON.stringify([tdText(0), tdText(1)]));

  await render('\uFEFF---\nkey: v\n---\n\n正文');
  chk(!!det() && rows().length === 1, 'BOM 开头的 frontmatter 正确识别');
  chk(!/\uFEFF/.test(host.textContent), 'BOM 不出现在渲染结果里');

  await render('---\nkey: v\n没有闭合栅栏\n\n# 后面是正文');
  chk(!det(), '缺结束 --- → 不当 frontmatter');
  chk(host.querySelectorAll('hr').length >= 1, '缺结束 --- 按 hr 渲染');
  chk(/key: v\n没有闭合栅栏/.test(host.textContent), '缺结束时内容一字不丢');

  await render('---\nkey: v\n--- trailing\ntext');
  chk(!det(), '结束行 `--- trailing` 不当作结束符');
  chk(/--- trailing/.test(host.textContent), '`--- trailing` 原文保留');

  await render('---x\nkey: v\n---\n\n正文');
  chk(!det(), '开头是 `---x` → 不当作 frontmatter');
  chk(/---x/.test(host.textContent), '`---x` 原文保留');

  await render('# 标题\n\n正文\n\n---\n\n- 列表\n- 项目');
  chk(!det() && !host.querySelector('.md-frontmatter'), '正文里单个 --- 不会被误判');
  chk(host.querySelectorAll('hr').length === 1, '正文里的单个 --- 渲染成 hr');
  chk(/标题/.test(host.textContent) && /列表/.test(host.textContent), '单个 --- 前后内容都在');

  await render('---');
  chk(!det() && !host.querySelector('.md-frontmatter'), '只有 `---` 一行 → 什么面板都不出');
  chk(host.querySelectorAll('hr').length === 1, '只有 `---` 一行 → 渲染成 hr');

  /* F-001（已修）：frontmatter 只认文件开头，body 从结束行末尾切 */
  await render('正文\n\n---\n\n表格\n---');
  const f001a = /正文/.test(host.textContent) && !det() && !host.querySelector('.md-frontmatter');
  chk(f001a, '正文里的 `---`…`---` 对不许被当成 frontmatter（前缀正文必须保留）',
    '实际 text=' + JSON.stringify(host.textContent));
  await render('标题\n---\n副标题\n---\n正文');
  const setextHead = host.querySelector('h1,h2');
  const f001b = !!setextHead && setextHead.textContent === '标题' && /正文/.test(host.textContent);
  chk(f001b, 'setext 标题 + 分隔线的 `---` 对不许吞掉前文',
    '实际 text=' + JSON.stringify(host.textContent));
  await render('```\n---\nx: y\n---\n```');
  const f001c = host.querySelectorAll('a[data-wikilink]').length === 0
    && !!host.querySelector('.code-block code') && !det();
  chk(f001c, '首块代码块内含 `---` 对 → 仍按代码块渲染，不许被当成 frontmatter',
    '实际 html=' + JSON.stringify(host.innerHTML.slice(0, 140)));

  /* ============ 3. 值原样 ============ */
  console.log('\n=== 3. 值类型 ===');
  await render('---\ntitle: "带引号"\ndesc: 键: 值\nhash: #标签\ncn: 中文值\nwhen: 2026-12-14 20:45:42\nflag: true\nnum: 42\nnil: null\n---\n\n正文');
  chk(rows().length === 8, '8 个键全部进面板', '实际=' + rows().length);
  chk(tdText(1) === '键: 值', '值里的冒号不切断（只按第一个冒号切 key）', JSON.stringify(tdText(1)));
  chk(tdText(2) === '#标签', '值以 # 开头不被当注释整行丢掉', JSON.stringify(tdText(2)));
  chk(tdText(3) === '中文值', '中文值原样');
  chk(tdText(4) === '2026-12-14 20:45:42', '日期时间原样（不转 Date）');
  chk(tdText(5) === 'true' && tdText(6) === '42', '布尔 / 数字按原文字符串显示');
  known(tdText(0) === '带引号', '双引号值应去掉外层引号（Obsidian 行为）', 'F-007',
    '实际=' + JSON.stringify(tdText(0)));
  known(tdText(7) === 'null' ? false : true, 'null 值应显示为空（Obsidian 行为），不该显示字面 null', 'F-008',
    '实际=' + JSON.stringify(tdText(7)));

  await render('---\nempty:\nempty2:   \n---\n\n正文');
  chk(rows().length === 2, '两个空值键都保留成行');
  chk(!!cellOf('empty') && !!cellOf('empty').querySelector('.fm-empty'), '空值显示占位 .fm-empty');
  chk(cellOf('empty').textContent.trim() === '—', '空值占位是 —', JSON.stringify(cellOf('empty').textContent));

  await render('---\ndup: 1\ndup: 2\n---\n\n正文');
  chk(rows().length === 2, '重复键保留两行（不静默丢弃）', '实际=' + rows().length);
  chk(det().querySelector('summary').textContent === '属性（2）', '重复键时 summary 计数与行数一致');
  skip('重复键语义（YAML 后者覆盖前者，面板是否应合并）', '行为不一致只记 S4，见报告 F-010');

  await render('---\nnote: value # 这是注释\n---\n\n正文');
  known(tdText(0) === 'value', '值里的行内注释 ` # …` 应被去掉（YAML 行为）', 'F-006',
    '实际=' + JSON.stringify(tdText(0)));

  const longKey = 'k'.repeat(90);
  await render('---\na: 1\n' + longKey + ': v\nb: 2\n---\n\n正文');
  const lkRow = rows()[1];
  const longKeyOk = rows().length === 3 && rowByKey('a') && rowByKey('a').querySelector('td').textContent === '1'
    && lkRow && lkRow.querySelector('th').getAttribute('title') === longKey
    && lkRow.querySelector('td').textContent === 'v'
    && rowByKey('b') && rowByKey('b').querySelector('td').textContent === '2';
  chk(longKeyOk, '90 字符长键单独成行、值 v 归位（长键截断显示但 title 保留完整键）',
    '实际 keys=' + JSON.stringify(rows().map((tr) => tr.querySelector('th').textContent))
    + ' a的值=' + JSON.stringify(rowByKey('a') && rowByKey('a').querySelector('td').textContent));

  const longVal = 'x'.repeat(400);  await render('---\nlong: ' + longVal + '\n---\n\n正文');
  chk(tdText(0) === longVal, '400 字符的值完整保留（不截断）', '长度=' + (tdText(0) || '').length);
  chk(!!(td(0) && td(0).closest('.table-wrap')), '超长值的表格仍在 .table-wrap 里（可横向滚动）');

  /* ============ 4. 列表 / 嵌套 / 多行 ============ */
  console.log('\n=== 4. 列表、嵌套、多行标量 ===');
  await render('---\nlist: [a, b]\naliases:\n  - 别名甲\n  - 别名乙\n---\n\n正文');
  chk(cellOf('list').querySelectorAll('.fm-chip').length === 2, '行内数组 [a, b] → 2 个 chip');
  chk(cellOf('aliases').querySelectorAll('.fm-chip').length === 2, '块级 - item → 2 个 chip');

  await render('---\nnested:\n  k: v\n  k2: v2\nafter: tail\n---\n\n正文');
  chk(rows().length === 2, '嵌套 map 合并成 1 行（不撑出假键）', '实际=' + rows().length + ' keys=' + JSON.stringify(rows().map((tr) => tr.querySelector('th').textContent)));
  chk(cellOf('nested') && cellOf('nested').querySelector('.fm-raw'), '嵌套 map 落成 .fm-raw（等宽 + pre-wrap）');
  chk(/k: v/.test(cellOf('nested').textContent) && /k2: v2/.test(cellOf('nested').textContent),
    '嵌套 map 内容都在', JSON.stringify(cellOf('nested').textContent));
  chk(tdText(1) === 'tail', '嵌套 map 后面的键回到正常解析');

  await render('---\nmulti: |\n  第一行\n  第二行\nnext: x\n---\n\n正文');
  const multiTd = cellOf('multi');
  known(multiTd && multiTd.textContent.indexOf('|') < 0 && /\n/.test(multiTd.textContent),
    '块标量 `|` 的标记不该出现在值里，换行应保留', 'F-003',
    '实际=' + JSON.stringify(multiTd && multiTd.textContent));
  chk(tdText(1) === 'x', '块标量之后的键仍正确解析');

  await render('---\nkey: v\n- https://example.com\n---\n\n正文');
  known(rows().length === 1, '跟在标量值后面的列表项不该被解析成假键', 'F-009',
    '实际 keys=' + JSON.stringify(rows().map((tr) => tr.querySelector('th').textContent)));

  /* ============ 5. tags / aliases ============ */
  console.log('\n=== 5. tags / aliases → chip ===');
  await render('---\ntags: 单个标签\n---\n\n正文');
  chk(cellOf('tags').querySelectorAll('.fm-chip').length === 1, 'tags 写字符串 → 1 个 chip');
  chk(cellOf('tags').textContent === '单个标签', 'chip 文案 = 标签本身');

  await render('---\ntags: ["a", "b"]\n---\n\n正文');
  const chips = [...cellOf('tags').querySelectorAll('.fm-chip')].map((c) => c.textContent);
  known(chips.length === 2 && chips[0] === 'a' && chips[1] === 'b',
    '带引号的数组 ["a", "b"] 应出 2 个裸 chip（不带引号）', 'F-005', '实际=' + JSON.stringify(chips));

  await render('---\ntags: [工程管理, 学习, 笔记]\n---\n\n正文');
  chk(cellOf('tags').querySelectorAll('.fm-chip').length === 3, 'tags 数组 → 3 个 chip');

  await render('---\n标签: 学习笔记\n---\n\n正文');
  chk(cellOf('标签').querySelectorAll('.fm-chip').length === 1, '中文键「标签」同样出 chip');

  await render('---\nTags: [X]\n---\n\n正文');
  chk(cellOf('Tags').querySelectorAll('.fm-chip').length === 1, '大写 Tags 同样出 chip');

  await render('---\naliases: [日志, 备忘]\n---\n\n正文');
  chk(cellOf('aliases').querySelectorAll('.fm-chip').length === 2, 'aliases 数组 → 2 个 chip');

  await render('---\ntags:\n---\n\n正文');
  chk(!!cellOf('tags').querySelector('.fm-empty'), 'tags 空值 → 占位而不是空 chip');

  await render('---\ntags: [ ]\n---\n\n正文');
  known(!(cellOf('tags').querySelectorAll('.fm-chip').length === 1 && !cellOf('tags').textContent.trim()),
    '空数组 [ ] 不该产出一个空白 chip', 'F-011', '实际=' + JSON.stringify(tdHtml(0)));

  /* ============ 6. 值里的 wikilink ============ */
  console.log('\n=== 6. 值里的 [[链接]] 可点 ===');
  await render('---\nsource: "[[记忆库]]"\nup: "[[目录/父页|上一级]]"\n---\n\n正文');
  const lk = cellOf('source').querySelector('a[data-wikilink]');
  chk(!!lk && lk.getAttribute('data-wikilink') === '记忆库', '值里的 [[记忆库]] 渲染成可点链接');
  chk(!!lk && lk.classList.contains('wikilink'), '链接带 .wikilink 类（可被断链灰显逻辑接管）');
  const lk2 = cellOf('up').querySelector('a[data-wikilink]');
  chk(!!lk2 && lk2.getAttribute('data-wikilink') === '目录/父页' && lk2.textContent === '上一级',
    '带路径 + 别名的 wikilink 目标/别名都正确');

  /* ============ 7. 解析失败兜底 ============ */
  console.log('\n=== 7. 解析失败兜底 ===');
  await render('---\n就是一段没有冒号的自由文本\n第二行\n---\n\n正文');
  chk(!!host.querySelector('.md-frontmatter'), '解析不出键值时落到 .md-frontmatter 原文块');
  chk(!det(), '解析不出键值时不生成属性面板（不显示 0 个属性）');
  chk(/自由文本/.test(host.textContent) && /第二行/.test(host.textContent), '兜底块内容一字不丢');
  chk(/正文/.test(host.textContent), '兜底时正文照常渲染');

  await render('---\n列表开头\n- a\n- b\n---\n\n正文');
  chk(!!host.querySelector('.md-frontmatter'), 'fm 内是纯列表（无 key）→ 原文块兜底');

  /* F-002（已修）：空 frontmatter 不渲染任何可见块 */
  await render('---\n---\n\n正文');
  const emptyFm = host.querySelector('.md-frontmatter');
  chk(!emptyFm, '空 frontmatter 不该生成可见的空原文块（应什么都不渲染）',
    '实际=' + JSON.stringify(host.innerHTML.slice(0, 120)));
  chk(!det(), '空 frontmatter 不生成属性面板');
  chk(/正文/.test(host.textContent), '空 frontmatter 之后的正文正常');

  /* ============ 8. 折叠 / 计数一致性 ============ */
  console.log('\n=== 8. 折叠状态与 summary 计数 ===');
  const fixtures = [
    ['---\na: 1\n---\n\n正文', 1],
    ['---\na: 1\nb: 2\nc: 3\nd: 4\n---\n\n正文', 4],
    ['---\ntags: [x, y]\naliases:\n  - z\nnested:\n  k: v\n---\n\n正文', 3]
  ];
  for (const [md, n] of fixtures) {
    await render(md);
    const dd = det();
    chk(!!dd && dd.open === false, n + ' 键：仍默认折叠', dd ? 'open=' + dd.open : '无面板');
    chk(dd && dd.querySelector('summary').textContent === '属性（' + n + '）',
      n + ' 键：summary 文案 = 属性（' + n + '）', JSON.stringify(dd && dd.querySelector('summary').textContent));
    chk(rows().length === n, n + ' 键：行数 = ' + n, '实际=' + rows().length);
  }

  /* 展开后内容可见（原生 details 行为，不另建 DOM） */
  await render('---\na: 1\n---\n\n正文');
  det().open = true;
  chk(det().open === true && !!det().querySelector('.fm-body .fm-table'), '展开后表格仍在 fm-body 内');

  console.log('\n总计 ' + (passN + fail + knownN + knownBad) + ' 条：PASS ' + passN +
    ' / FAIL ' + fail + ' / KNOWN OK ' + knownN + ' / KNOWN BAD ' + knownBad + ' / SKIP ' + skipN +
    '，总耗时 ' + (Date.now() - t0) + 'ms');
  const bad = fail + knownBad;
  console.log(bad === 0 ? 'FRONTMATTER ALL PASS' : bad + ' 条需要处理（FAIL/KNOWN BAD）');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('异常:', e && e.stack || e); process.exit(2); });
