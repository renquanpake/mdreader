/* mdreader 壳层（B） — 只依赖 CONTRACT.md 的 DOM 与 postMessage 契约，不引任何框架 */
(function () {
  'use strict';
  /* ================= 0. 工具 ================= */
  var D = document, W = window; var now = function () { return (W.performance && W.performance.now) ? W.performance.now() : Date.now(); };
  var $ = function (s, r) { return (r || D).querySelector(s); }; var $$ = function (s, r) { return Array.prototype.slice.call((r || D).querySelectorAll(s)); };
  /* B3：关键元素启动时缓存，运行期不再靠全局查询（笔记里的 <div id="palette-list"> 劫持不到） */
  var ELS = {}; var scrimEl = null;
  var KEY_IDS = ['app', 'sidebar', 'sidebar-tabs', 'sidebar-body', 'sidebar-resizer', 'main', 'topbar', 'vault-name', 'vault-meta',
    'status', 'large-badge', 'btn-writable', 'btn-sidebar', 'btn-theme', 'btn-more', 'tabbar', 'panes', 'editor-host', 'pane-resizer',
    'preview-host', 'backlinks', 'palette-layer', 'palette-input', 'palette-list', 'palette-close', 'settings-layer', 'settings-close',
    'settings-done', 'settings-reset', 'set-font', 'set-measure', 'set-sidebar', 'set-font-out', 'set-measure-out', 'modal-layer', 'drop-veil'];
  function cacheKeyEls() { for (var i = 0; i < KEY_IDS.length; i++) { var e = D.getElementById(KEY_IDS[i]); if (e) ELS[KEY_IDS[i]] = e; } }
  var $id = function (id) {
    var hit = ELS[id];
    if (hit && hit.isConnected) return hit;
    hit = D.getElementById(id); if (hit) ELS[id] = hit; return hit || null; };
  var each = function (a, fn) { Array.prototype.forEach.call(a, fn); }; var el = function (t, c, x) { var n = D.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
  var btn = function (c, x) { var b = el('button', c, x); b.type = 'button'; return b; }; var on = function (n, t, f, o) { if (n) n.addEventListener(t, f, o); };
  var off = function (n, t, f, o) { if (n) n.removeEventListener(t, f, o); }; var attr = function (n, k, v) { if (n) n.setAttribute(k, v); };
  var clamp = function (v, a, b) { return Math.min(b, Math.max(a, v)); }; var baseName = function (p) { return String(p || '').replace(/\\/g, '/').split('/').pop() || p; };
  var stripMd = function (s) { return String(s || '').replace(/\.md$/i, ''); };
  var parentOf = function (p) { var s = String(p || ''), i = s.lastIndexOf('/'); return i >= 0 ? s.slice(0, i) : ''; }; var NARROW = function () { return W.innerWidth <= 900; };   /* 与 style.css 的 max-width:900px 同一边界 */
  var debounce = function (fn, ms) {
    var t = 0; var d = function () { var a = arguments; clearTimeout(t); t = setTimeout(function () { fn.apply(null, a); }, ms); }; d.cancel = function () { clearTimeout(t); }; return d; };
  function cssEscape(s) {
    if (W.CSS && typeof W.CSS.escape === 'function') return W.CSS.escape(s); return String(s).replace(/["\\]/g, '\\$&'); }
  function fmtSize(n) {
    if (typeof n !== 'number' || !isFinite(n) || n <= 0) return ''; if (n < 1024) return n + ' B'; if (n < 1048576) return (n / 1024).toFixed(1) + ' KB'; return (n / 1048576).toFixed(1) + ' MB'; }
  /* 启动/编辑器加载耗时：[perf] 日志 + mdreaderShell.perf */
  var perfMarks = {};
  function perf(name, from) {
    var t = now(); perfMarks[name] = Math.round(t * 10) / 10;
    console.log('[perf] ' + name + ' @' + Math.round(t) + 'ms' + (from != null ? ' (+' + Math.round(t - from) + 'ms)' : '')); }
  function idle(fn) {
    try { if (typeof W.requestIdleCallback === 'function') { W.requestIdleCallback(fn, { timeout: 800 }); return; } } catch (e) { /* 忽略 */ }
    setTimeout(fn, 0); }
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = D.createElement('script'); s.src = src; s.onload = function () { resolve(); }; s.onerror = function () { reject(new Error('load-failed:' + src)); };
      (D.body || D.documentElement).appendChild(s); }); }
  /* 让出一帧再干重活（CM 注入前先给预览一次绘制机会） */
  function nextFrame() {
    return new Promise(function (r) {
      if (typeof W.requestAnimationFrame === 'function') W.requestAnimationFrame(function () { r(); });
      else setTimeout(r, 0);
    });
  }
  /* ================= 1. postMessage 封装：api(cmd,args) -> Promise<{ok,data,error}> ================= */
  var HOST = !!(W.chrome && W.chrome.webview && typeof W.chrome.webview.postMessage === 'function'); var TIMEOUT = 10000, pending = new Map(), seq = 0;
  /* 宿主回包统一形状校验：一处兜底，调用点不必各自防御（SEC-03/04）
     期望 'arr' = 数组（逐项要求是对象），'obj' = 非数组对象 */
  var REPLY_SHAPE = {
    'vault.tree': 'arr', 'search': 'arr', 'index.tags': 'arr', 'index.backlinks': 'arr',
    'vault.info': 'obj', 'app.config': 'obj', 'index.stats': 'obj',
    'file.read': 'obj', 'file.write': 'obj', 'file.create': 'obj', 'file.createFolder': 'obj', 'file.move': 'obj'
  };
  var REPLY_ITEM = {
    'vault.tree': function (x) { return typeof x.path === 'string' && x.path !== ''; },
    'search': function (x) { return typeof x.path === 'string' && x.path !== ''; },
    'index.tags': function (x) { return x.tag != null && x.tag !== ''; },
    'index.backlinks': function (x) { return typeof x.path === 'string' && x.path !== ''; }
  };
  function checkReply(cmd, res) {
    if (!res.ok) return res;
    var want = REPLY_SHAPE[cmd];
    if (!want) return res;
    var d = res.data;
    var good = (want === 'arr') ? Array.isArray(d) : (d && typeof d === 'object' && !Array.isArray(d));
    if (!good) {
      console.error('[mdreader] ' + cmd + ' 回包形状异常（期望' + (want === 'arr' ? '数组' : '对象') + '），不做渲染', d);
      return { ok: false, error: 'bad-data' };
    }
    if (want === 'arr') {
      var guard = REPLY_ITEM[cmd];
      var clean = d.filter(function (x) { return x && typeof x === 'object' && !Array.isArray(x) && (!guard || guard(x)); });
      if (clean.length !== d.length) {
        console.warn('[mdreader] ' + cmd + ' 回包含 ' + (d.length - clean.length) + ' 个非法条目，已忽略');
        res = { ok: res.ok, data: clean, error: res.error };
      }
    }
    return res;
  }
  function onHostMessage(ev) {
    var m = ev && ev.data; if (!m || typeof m !== 'object') return; if (m.event) { handleHostEvent(m); return; }        /* 宿主 push 事件 */
    if (typeof m.id !== 'number') return; var p = pending.get(m.id); if (!p) return; pending.delete(m.id); clearTimeout(p.timer); var ok = m.ok === true;
    p.resolve(checkReply(p.cmd, { ok: ok, data: m.data, error: ok ? undefined : (m.error || 'unknown') })); }
  if (HOST) { try { W.chrome.webview.addEventListener('message', onHostMessage); } catch (e) { /* 忽略 */ } }
  function api(cmd, args) {
    args = args || {}; if (!HOST) return Promise.resolve(demoApi(cmd, args)); return new Promise(function (resolve) {
      var id = ++seq; var timer = setTimeout(function () { pending.delete(id); resolve({ ok: false, error: 'timeout' }); }, TIMEOUT); pending.set(id, { resolve: resolve, timer: timer, cmd: cmd }); try {
        var msg = { id: id, cmd: cmd }; for (var k in args) { if (Object.prototype.hasOwnProperty.call(args, k)) msg[k] = args[k]; }
        W.chrome.webview.postMessage(msg);
      } catch (err) {
        pending.delete(id); clearTimeout(timer); resolve({ ok: false, error: 'post-failed' }); } }); }
  W.api = api;
  /* --- 无宿主时的假数据：纯浏览器打开也能看布局 --- */
  var demoStore = { config: {} }, DEMO_DIRS = ['工作日志']; var DEMO_FILES = {
    '记忆库.md': '# 记忆库\n\n- 用户：郭一岩（辽宁大学 25 级 工程管理）\n- 运行细则：[[工作日志/INDEX]]\n\n## 项目\n\n- mdreader：Obsidian 轻量替代\n\n#索引 #demo\n',
    '工作日志/INDEX.md': '# 工作日志索引\n\n| 日期 | 事项 |\n|---|---|\n| 12-14 | 壳层开工 |\n\n返回 [[记忆库]]\n\n```js\nvar a = 1;\n```\n\n#工作日志\n',
    '工作日志/技术踩坑.md': '# 技术踩坑\n\n- WebView2 虚拟主机不支持 `file://` 之外的跨域\n- 写文件必须 tmp + rename\n\n#踩坑\n' };
  function demoTree(dir) {
    var prefix = dir ? String(dir).replace(/\/$/, '') + '/' : '', seen = {}, out = [];
    Object.keys(DEMO_FILES).forEach(function (p) {
      if (p.indexOf(prefix) !== 0) return; var rest = p.slice(prefix.length), slash = rest.indexOf('/'); var name = slash < 0 ? rest : rest.slice(0, slash); if (seen[name]) return; seen[name] = 1;
      out.push(slash < 0
        ? { name: name, path: p, isDir: false, mtime: Date.now() }
        : { name: name, path: prefix + name, isDir: true, mtime: Date.now() }); }); return out; }
  function demoTreeDir(dir) {
    var items = demoTree(dir), d0 = dir || '';
    DEMO_DIRS.forEach(function (d) {
      if (parentOf(d) !== d0 || items.some(function (x) { return x.path === d; })) return; items.push({ name: d.split('/').pop(), path: d, isDir: true, mtime: Date.now() }); }); return items; }
  function demoApi(cmd, args) {
    var t = Date.now(); switch (cmd) {
      case 'vault.info':
        return { ok: true, data: { root: '(demo)', name: 'demo vault', fileCount: Object.keys(DEMO_FILES).length, writable: true } }; case 'vault.tree': return { ok: true, data: demoTreeDir(args.dir || '') };
      case 'file.read': {
        var c = DEMO_FILES[args.path]; return c == null ? { ok: false, error: 'not-found' } : { ok: true, data: { path: args.path, content: c, mtime: t, size: c.length } }; }
      case 'file.write': DEMO_FILES[args.path] = args.content; return { ok: true, data: { path: args.path, mtime: t } };
      case 'file.create': {
        var cp = String(args.path || '').replace(/\.md$/i, '') + '.md'; if (DEMO_FILES[cp] != null) return { ok: false, error: 'exists' };
        DEMO_FILES[cp] = args.content == null ? '' : String(args.content); return { ok: true, data: { path: cp } }; }
      case 'file.createFolder': {
        var fp = String(args.path || '').replace(/^\/+|\/+$/g, ''); if (!fp) return { ok: false, error: 'invalid' }; if (DEMO_DIRS.indexOf(fp) >= 0) return { ok: false, error: 'exists' };
        if (/(^|\/)锁定的/.test(fp)) return { ok: false, error: 'readonly' };   /* demo：演示 readonly 文案 */
        var par = parentOf(fp); var pOk = !par || DEMO_DIRS.indexOf(par) >= 0 || Object.keys(DEMO_FILES).some(function (p) { return p.indexOf(par + '/') === 0; });
        if (!pOk) return { ok: false, error: 'notfound' }; DEMO_DIRS.push(fp); return { ok: true, data: { path: fp } }; }
      case 'file.move': {
        var from = String(args.path || ''), to = String(args.newPath || '').replace(/\.md$/i, '') + '.md'; if (from === to) return { ok: false, error: 'invalid' };
        if (DEMO_FILES[to] != null) return { ok: false, error: 'exists' }; if (DEMO_FILES[from] == null) return { ok: false, error: 'notfound' };
        DEMO_FILES[to] = DEMO_FILES[from].replace(/\[\[([^\]|#]+)/g, function (m, x) {
          return '[[' + (stripMd(baseName(from)) === x.trim() ? stripMd(baseName(to)) : x); }); delete DEMO_FILES[from]; return { ok: true, data: { path: to, linksUpdated: 0 } }; }
      case 'index.rebuild': return { ok: true, data: {} };
      case 'search': {
        var q = String(args.query || '').replace(/^tag:/, '').toLowerCase(), res = [];
        Object.keys(DEMO_FILES).forEach(function (p) {
          var ms = []; DEMO_FILES[p].split('\n').forEach(function (line, i) { if (q && line.toLowerCase().indexOf(q) >= 0) ms.push({ line: i + 1, text: line }); });
          if (ms.length) res.push({ path: p, title: stripMd(baseName(p)), matches: ms }); }); return { ok: true, data: res }; }
      case 'index.backlinks': {
        var tgt = stripMd(baseName(args.path)), out = [];
        Object.keys(DEMO_FILES).forEach(function (p) {
          if (p === args.path) return;
          DEMO_FILES[p].split('\n').forEach(function (line, i) {
            if (line.indexOf('[[' + tgt) >= 0) out.push({ path: p, title: stripMd(baseName(p)), line: i + 1, text: line }); }); }); return { ok: true, data: out }; }
      case 'index.tags': {
        var map = {};
        Object.keys(DEMO_FILES).forEach(function (p) {
          var re = /(^|\s)#([\w\u4e00-\u9fa5-]+)/g, m; while ((m = re.exec(DEMO_FILES[p]))) {
            var tg = m[2]; map[tg] = map[tg] || { tag: tg, count: 0, paths: [] }; map[tg].count++; if (map[tg].paths.indexOf(p) < 0) map[tg].paths.push(p); } });
        return { ok: true, data: Object.keys(map).map(function (k) { return map[k]; }) }; }
      case 'index.stats': return { ok: true, data: { files: Object.keys(DEMO_FILES).length, links: 0, broken: [] } };
      case 'app.openExternal': console.log('[demo] openExternal', args.url); return { ok: true, data: {} }; case 'app.setWritable': return { ok: true, data: { writable: !!args.enabled } };
      case 'app.config': {
        if (args.key == null) return { ok: true, data: demoStore.config }; var k = String(args.key); if (args.value === undefined) return { ok: true, data: demoStore.config[k] };
        var ranges = { 'ui.fontSize': [14, 20], 'ui.lineWidth': [600, 1000], 'ui.sidebarW': [180, 480], 'ui.split': [0.2, 0.8] }; if (ranges[k]) {
          var r = ranges[k], v = Number(args.value); if (!isFinite(v)) return { ok: false, error: 'invalid' }; var cv = v < r[0] ? r[0] : (v > r[1] ? r[1] : v); demoStore.config[k] = cv;
          var o = { key: k, value: cv }; if (cv !== v) o.clamped = true; return { ok: true, data: o }; }
        demoStore.config[k] = args.value; return { ok: true, data: { key: k, value: args.value } }; }
      default: return { ok: false, error: 'unsupported-cmd' }; } }
  /* ================= 2. 状态 ================= */
  var MAX_TABS = 20; var state = {
    vault: null, writable: false, theme: 'auto', themeResolved: 'light',
    tabs: [], active: null, tabSeq: 0, sidebarTab: 'tree',
    userCollapsed: false, autoCollapsed: false, sidebarPref: null,
    previewCollapsed: false, sidebarWidth: 248, splitRatio: 0.5,
    fontSize: 16, measure: 720,
    editorReady: false, previewReady: false, loading: false,
    knownPaths: {}, broken: {}, searchQuery: '', searchSeq: 0, backlinksSeq: 0,
    tagsCache: null, renderSeq: 0, editorPath: '', singleFile: false, wanted: null }; var treeState = { cache: {}, expanded: {} }; var fallback = { editor: null, preview: null }; var searchUI = { input: null, meta: null, list: null };
  /* ================= 3. 顶栏状态 / 主题 ================= */
  var statusTimer = 0;
  function setStatus(msg, kind) {
    var s = $id('status'); if (!s) return; s.textContent = msg || ''; s.className = 'status' + (kind ? ' is-' + kind : ''); clearTimeout(statusTimer); if (msg) {
      statusTimer = setTimeout(function () { s.textContent = ''; s.className = 'status'; }, kind === 'err' ? 6000 : 2600); } }
  function resolveTheme() {
    if (state.theme === 'dark' || state.theme === 'light') return state.theme; try { return W.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch (e) { return 'light'; } }
  function callOptional(obj, fn) {
    if (!obj || typeof obj[fn] !== 'function') return; var args = Array.prototype.slice.call(arguments, 2); try { obj[fn].apply(obj, args); } catch (e) { console.warn('[mdreader] ' + fn + ' 失败', e); } }
  function applyTheme(persist) {
    var t = resolveTheme(); state.themeResolved = t; D.documentElement.dataset.theme = t; D.documentElement.style.colorScheme = t; try { localStorage.setItem('mdreader.theme', t); } catch (e) { /* 忽略 */ }
    var meta = D.getElementById('meta-theme-color'); if (meta) {
      var bgc = ''; try { bgc = getComputedStyle(D.documentElement).getPropertyValue('--bg').trim(); } catch (e) { bgc = ''; }
      if (bgc) meta.setAttribute('content', bgc); }
    callOptional(W.Preview, 'setTheme', t); callOptional(W.Editor, 'setTheme', t); var b = $id('btn-theme'); if (b) {
      b.textContent = t === 'dark' ? '☀' : '☾'; b.setAttribute('aria-label', t === 'dark' ? '切到亮色主题' : '切到暗色主题');
      b.title = (t === 'dark' ? '切到亮色' : '切到暗色') + '（双击 = 跟随系统）'; }
    if (persist) setUiPref('theme', state.theme); }
  function saveConfig(key, value) { api('app.config', { key: key, value: value }); }
  /* A 的 ui.* 配置键：写入可能被宿主夹紧，clamped 时把 UI 拉回合法值 */
  var UI_KEYS = { fontSize: 'ui.fontSize', lineWidth: 'ui.lineWidth', theme: 'ui.theme', sidebarW: 'ui.sidebarW', split: 'ui.split' };
  var UI_LEGACY = { theme: 'theme', sidebarW: 'sidebarWidth', split: 'splitRatio' };
  function setUiPref(short, value) {
    var key = UI_KEYS[short]; if (!key) return Promise.resolve(value); return api('app.config', { key: key, value: value }).then(function (res) {
      if (!res || !res.ok) {
        if (UI_LEGACY[short]) saveConfig(UI_LEGACY[short], value);   /* 宿主未实现 ui.* ：退回老键 */
        return value; }
      var data = res.data; var got = (data && typeof data === 'object' && data.value !== undefined) ? data.value : data; if (data && typeof data === 'object' && data.clamped === true) {
        applyUiValue(short, got);
        setStatus('设置超出范围，已夹到 ' + uiLabel(short, got), 'warn'); }
      return got; }); }
  function uiLabel(short, v) { return (short === 'split') ? String(v) : v + 'px'; }
  /* 宿主夹紧后回灌：状态 + 视觉一起改 */
  function applyUiValue(short, value) {
    if (short === 'fontSize') { state.fontSize = clamp(Math.round(value), 14, 20); applyReadingPrefs(); }
    else if (short === 'lineWidth') { state.measure = clamp(Math.round(value), 600, 1000); applyReadingPrefs(); }
    else if (short === 'theme') {
      if (value === 'auto' || value === 'dark' || value === 'light') { state.theme = value; applyTheme(false); syncSettingsUI(); }
    } else if (short === 'sidebarW') { state.sidebarWidth = clamp(Number(value) || state.sidebarWidth, 180, 480); syncCss(); }
    else if (short === 'split') { state.splitRatio = clamp(Number(value) || state.splitRatio, 0.2, 0.8); syncCss(); } }
  /* 只读 / 可写是同一个开关的两个状态，永远只有一个按钮、一句文案 */
  function applyWritable() {
    var b = $id('btn-writable'); if (b) {
      b.hidden = false; b.disabled = false; b.textContent = state.writable ? '编辑中' : '只读模式'; b.classList.toggle('is-writable', state.writable);
      b.setAttribute('aria-pressed', state.writable ? 'true' : 'false'); b.setAttribute('aria-label', state.writable ? '编辑中，点击切回只读' : '只读模式，点击开启编辑');
      b.title = state.writable ? '编辑中 · 点击切回只读' : '只读模式 · 点击开启编辑'; }
    D.body.classList.toggle('is-readonly', !state.writable);
    callOptional(W.Editor, 'setReadOnly', !state.writable); }
  /* 单一路径切换读写；切换中 disabled 防连点 */
  async function toggleWritable() {
    var b = $id('btn-writable'); if (b) b.disabled = true; var want = !state.writable; try {
      if (!want) {
        /* A4：先把未落盘的改动 await 写掉；写失败就中止切换，别让内容蒸发 */
        var flushed = await saveActive();
        if (flushed === false || flushed === 'conflict') { setStatus('有未保存改动，先处理保存冲突再切回只读', 'err'); return; }
        var r2 = await api('app.setWritable', { enabled: false }); if (r2 && r2.ok) state.writable = false; else { setStatus('切回只读失败：' + ((r2 && r2.error) || '未知错误'), 'err'); return; }
      } else {
        var res = await api('app.setWritable', { enabled: true }); if (!res || !res.ok) { setStatus('开启失败：' + ((res && res.error) || '未知错误'), 'err'); return; }
        state.writable = !!(res.data && res.data.writable !== false) || res.data === true; if (!state.writable) { setStatus('宿主仍未开启写权限', 'warn'); return; } }
      applyWritable(); await loadIntoEditor(state.active); setStatus(state.writable ? '编辑已开启，注意保存' : '已切回只读', state.writable ? 'ok' : 'warn');
    } finally {
      var b2 = $id('btn-writable'); if (b2) b2.disabled = false; } }
  /* ================= 4. 编辑器 / 预览（含降级） ================= */
  var editorLoading = null;
  /* cm.js 1.16MB 不再 eager：真正需要编辑器时才注入，且 editor.js 必须等 cm.js 就绪
     （editor.js 在脚本解析时就把 window.CM 存成局部变量，顺序反了就永远退化 textarea） */
  function ensureEditor() {
    if (state.editorReady || (W.Editor && typeof W.Editor.mount === 'function')) return Promise.resolve(true);
    if (editorLoading) return editorLoading; var t0 = now();
    editorLoading = loadScript('vendor/codemirror/cm.js')
      .then(function () { return loadScript('editor.js'); })
      .then(function () { perf('editor.scripts', t0); return !!(W.Editor && typeof W.Editor.mount === 'function'); },
        function (e) { console.warn('[mdreader] 编辑器脚本加载失败，降级纯文本', e); return false; }); return editorLoading; }
  function mountEditorFallback() {
    var host = $id('editor-host'); if (!host) return; var pre = (fallback.editor && fallback.editor.isConnected) ? fallback.editor : null; if (!pre) {
      pre = el('pre', 'fallback-doc'); pre.id = 'editor-fallback'; pre.spellcheck = false; host.textContent = ''; host.appendChild(pre);
      fallback.editor = pre; }
    state.editorReady = false; }
  async function mountEditor() {
    var host = $id('editor-host'); if (!host) return false; if (state.editorReady) return true; if (!(await ensureEditor()) || !W.Editor) return false; var t0 = now(); try {
      /* B1：重复挂载前先销毁，避免叠加实例/监听泄漏 */
      if (typeof W.Editor.destroy === 'function' && (host.querySelector('.cm-editor') || W.Editor.view)) {
        try { W.Editor.destroy(); } catch (e) { /* 忽略 */ } }
      host.textContent = '';
      W.Editor.mount(host, {
        onChange: onEditorChange,
        onSave: function () { saveActive(); },
        /* D 定义：{scrollTop, scrollHeight, clientHeight, ratio} */
        onScroll: function (info) {
          var tab = state.active; if (!tab || !info || typeof info !== 'object') return; if (typeof info.scrollTop === 'number') tab.scroll = info.scrollTop;
          if (typeof info.ratio === 'number') tab.scrollRatio = info.ratio; },
        /* D 的三个新回调：编辑器内 Ctrl+点击 wikilink / 拖入图片 / 大文件模式 */
        onWikilinkClick: handleEditorWikilink,
        onDropImage: handleEditorImageDrop,
        onLargeFile: setLargeFileBadge }); state.editorReady = true; perf('editor.mount', t0); callOptional(W.Editor, 'setTheme', state.themeResolved);
      callOptional(W.Editor, 'setReadOnly', !state.writable); return true;
    } catch (e) {
      console.warn('[mdreader] Editor.mount 失败，降级纯文本', e); mountEditorFallback(); return false; } }
  /* ---- D 的回调落地 ---- */
  /* 编辑器里 Ctrl+点击 [[目录/文件#锚点|别名]] → 复用整库 wikilink 打开路径 */
  function handleEditorWikilink(info) {
    if (!info) return; var target = String(info.target || '').trim(); var anchor = info.anchor ? String(info.anchor).trim() : '';
    if (!target) { if (anchor) jumpToHeading(anchor); return; }   /* [[#标题]]：本文件内跳转 */
    openWikilink(anchor ? target + '#' + anchor : target); }
  /* 拖图进编辑器：只在「图片与当前笔记同目录」时拼 ![](文件名)，否则不塞垃圾文本 */
  function handleEditorImageDrop(info) {
    if (!info || !info.path) return ''; var path = String(info.path); var dir = path.indexOf('/') >= 0 ? path.slice(0, path.lastIndexOf('/')) : ''; var files = info.files || [], out = [];
    for (var i = 0; i < files.length; i++) {
      var f = files[i], name = String((f && f.name) || ''); if (!name) continue; var rel = relFromDroppedFile(f); if (rel) {
        if (parentOf(rel) === dir) out.push('![](' + rel.split('/').pop() + ')');
        continue; }
      /* WebView2 不给绝对路径：查当前目录缓存里有没有同名文件 */
      var cached = treeState.cache[dir] || []; for (var j = 0; j < cached.length; j++) {
        if (!cached[j].isDir && cached[j].name === name) { out.push('![](' + name + ')'); break; } } }
    if (!out.length) { setStatus('图片不在当前文件夹内（需与笔记同目录）', 'warn'); return ''; }
    return out.join('\n'); }
  /* 大文件模式：顶部点亮，tooltip 用 D 给的 message + 体积 */
  function setLargeFileBadge(info) {
    var badge = $id('large-badge'); if (!badge) return; var active = !!(info && info.active); badge.hidden = !active; if (!active) { badge.removeAttribute('title'); return; }
    var size = (info && typeof info.size === 'number') ? fmtSize(info.size) : ''; var limit = (info && typeof info.limit === 'number') ? fmtSize(info.limit) : '';
    var msg = (info && info.message) || '大文件模式'; badge.textContent = msg; badge.title = msg + (size ? '：' + size : '') + (limit ? '（超过 ' + limit + '，已关闭语法高亮/自动换行）' : '');
    setStatus(msg + (size ? '：' + size : '') + '，编辑仍然可用', 'warn'); }
  /* 非大文件时兜底清角标（D 只在状态翻转时回调，切标签会漏发 false） */
  function syncLargeBadge() {
    var large = false; try { large = !!(W.Editor && typeof W.Editor.isLargeFile === 'function' && W.Editor.isLargeFile()); } catch (e) { large = false; }
    if (large) return; var b = $id('large-badge'); if (b && !b.hidden) { b.hidden = true; b.removeAttribute('title'); } }
  function setupPreview() {
    var host = $id('preview-host'); if (!host) return; if (W.Preview && typeof W.Preview.mount === 'function') {
      try {
        W.Preview.mount(host, {
          vaultRoot: (state.vault && state.vault.root) || '',
          theme: state.themeResolved }); state.previewReady = true;
      } catch (e) { console.warn('[mdreader] Preview.mount 失败，降级纯文本', e); } }
    if (!state.previewReady) ensurePreviewFallback();
    perf('preview.mount'); }
  function ensurePreviewFallback() {
    if (fallback.preview && fallback.preview.isConnected) return fallback.preview; var host = $id('preview-host'); if (!host) return null; var pre = el('pre', 'fallback-doc');
    pre.id = 'preview-fallback'; host.appendChild(pre); fallback.preview = pre; return pre; }
  function editorValue() {
    /* 编辑器里的内容必须属于当前标签；否则退回标签自身缓存，绝不把别人的正文写进本文件 */
    if (state.editorReady && state.editorPath && state.active && state.editorPath === state.active.path) {
      try { return W.Editor.getValue(); } catch (e) { /* 落到下面 */ } }
    return state.active ? state.active.content : ''; }
  /* 挂编辑器 → 载内容；token 变了（切走了）就丢弃，绝不把 A 的内容装进 B 的编辑器 */
  async function loadIntoEditor(tab, opts, token) {
    if (!tab) return; opts = opts || {}; var ok = await mountEditor();
    if (token != null && (token !== state.renderSeq || state.active !== tab)) return;
    if (ok) {
      if (state.active !== tab) return;
      try {
        var lo = {}; if (typeof opts.preserveScroll === 'number' && isFinite(opts.preserveScroll)) lo.preserveScroll = opts.preserveScroll;
        if (tab.cursor && typeof tab.cursor.anchor === 'number') lo.preserveCursor = { anchor: tab.cursor.anchor, head: (typeof tab.cursor.head === 'number' ? tab.cursor.head : tab.cursor.anchor) };
        W.Editor.load(tab.path, tab.content, lo);
        state.editorPath = tab.path;
        callOptional(W.Editor, 'setReadOnly', !state.writable); if (lo.preserveScroll == null) restoreScroll(tab);
        syncLargeBadge();   /* D 只在状态翻转时回调，切标签会漏发 false */
      } catch (e) { console.warn('[mdreader] Editor.load 失败', e); }
      return; }
    if (!fallback.editor) mountEditorFallback(); var fe = fallback.editor; if (fe) {
      fe.textContent = tab.content || ''; state.editorPath = tab.path;
      if (typeof opts.preserveScroll === 'number') fe.scrollTop = Math.max(0, opts.preserveScroll); else if (typeof tab.scroll === 'number') fe.scrollTop = tab.scroll; } }
  /* 当前编辑器滚动位置：CM 实例优先，退化 textarea，最后 0 */
  function currentScrollTop() {
    var sc = $('.cm-scroller', $id('editor-host')); if (sc) return sc.scrollTop || 0; if (fallback.editor) return fallback.editor.scrollTop || 0; return 0; }
  /* 当前编辑器光标位置（D 暴露 Editor.view）；不可用时返回 null */
  function readCursor() {
    try {
      var v = W.Editor && W.Editor.view; var sel = v && v.state && v.state.selection && v.state.selection.main;
      if (sel && typeof sel.anchor === 'number') return { anchor: sel.anchor, head: sel.head };
    } catch (e) { /* 忽略 */ }
    return null; }
  function restoreScroll(tab) {
    if (!tab || typeof tab.scroll !== 'number' || tab.scroll <= 0) return; var top = tab.scroll;
    requestAnimationFrame(function () {
      var sc = $('.cm-scroller', $id('editor-host')); if (sc) { sc.scrollTop = top; return; }
      if (fallback.editor) fallback.editor.scrollTop = top; if (typeof W.Editor.setScroll === 'function') callOptional(W.Editor, 'setScroll', top); }); }
  function renderPreview(content, token) {
    function fresh() { return token == null || (token === state.renderSeq && state.active && state.active.content === content); }
    if (state.previewReady) {
      try {
        var r = W.Preview.render(content || ''); return Promise.resolve(r)
          .catch(function (e) {
            console.warn('[mdreader] Preview.render 失败，降级纯文本', e); state.previewReady = false; var pre = ensurePreviewFallback(); if (pre) pre.textContent = content || ''; })
          .then(function () { if (fresh()) markBrokenLinks(); });
      } catch (e) {
        console.warn('[mdreader] Preview.render 抛错，降级纯文本', e);
        state.previewReady = false; } }
    var fb = ensurePreviewFallback(); if (fb) fb.textContent = content || ''; if (fresh()) markBrokenLinks(); return Promise.resolve(); }
  /* ================= 5. 标签页 ================= */
  function readScroll() {
    if (state.editorReady) {
      try {
        if (typeof W.Editor.getScroll === 'function') {
          var v = W.Editor.getScroll(); if (typeof v === 'number' && isFinite(v)) return v; if (v && typeof v.scrollTop === 'number') return v.scrollTop; }
      } catch (e) { /* 忽略 */ }
      return currentScrollTop(); }
    return fallback.editor ? fallback.editor.scrollTop : 0; }
  function renderTabs() {
    var bar = $id('tabbar'); if (!bar) return; bar.textContent = '';
    state.tabs.forEach(function (t) {
      var active = (t === state.active);
      /* A-02：role=tab 必须是 role=tablist 的直接子元素 → 标签本身就是 button；
         内部 .tab-hit 是给既有选择器/点击用的文本钩子（aria-hidden，名称走 aria-label） */
      var hit = btn('tab tab-hit' + (active ? ' is-active' : ''));
      hit.dataset.path = t.path;
      hit.setAttribute('role', 'tab');
      hit.setAttribute('aria-controls', 'preview-host');
      hit.setAttribute('aria-selected', active ? 'true' : 'false');
      hit.setAttribute('aria-label', t.title);
      hit.tabIndex = active ? 0 : -1; hit.title = t.path;
      var label = el('span', 'tab-title tab-hit', t.title);
      label.setAttribute('role', 'tab'); label.setAttribute('aria-hidden', 'true');
      hit.appendChild(label);
      if (t.dirty) {
        var dot = el('span', 'tab-dot', '•'); dot.setAttribute('aria-hidden', 'true'); dot.title = '未保存';
        hit.appendChild(dot); }
      var x = el('span', 'tab-close', '×');
      x.setAttribute('role', 'button'); x.tabIndex = -1;
      x.setAttribute('aria-label', '关闭 ' + t.title); x.title = '关闭（Ctrl+W）';
      on(x, 'click', function (ev) { ev.preventDefault(); ev.stopPropagation(); closeTab(t); });
      hit.appendChild(x);
      on(hit, 'click', function () { if (t !== state.active) activateTab(t); });
      on(hit, 'keydown', function (ev) { tabKeyNav(ev, t); });
      on(hit, 'mousedown', function (ev) { if (ev.button === 1) { ev.preventDefault(); closeTab(t); } });
      bar.appendChild(hit);
      if (active) { try { hit.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* 忽略 */ } } }); }
  function tabKeyNav(ev, tab) {
    var i = state.tabs.indexOf(tab); if (i < 0) return; var next = null; if (ev.key === 'ArrowRight') next = state.tabs[(i + 1) % state.tabs.length];
    else if (ev.key === 'ArrowLeft') next = state.tabs[(i - 1 + state.tabs.length) % state.tabs.length]; else if (ev.key === 'Home') next = state.tabs[0];
    else if (ev.key === 'End') next = state.tabs[state.tabs.length - 1]; else if (ev.key === 'Delete') { ev.preventDefault(); closeTab(tab); return; }
    if (!next) return; ev.preventDefault();
    Promise.resolve(activateTab(next)).then(function () {
      var b = $('.tab.is-active .tab-hit', $id('tabbar')); if (b) b.focus(); }); }
  function showEmpty() {
    state.renderSeq++; state.active = null; state.editorPath = ''; state.loading = true; setLargeFileBadge({ active: false }); var panes = $id('panes'); if (panes) panes.classList.add('is-empty');
    if (state.editorReady) { try { W.Editor.load('', ''); } catch (e) { /* 忽略 */ } }
    if (fallback.editor) fallback.editor.textContent = ''; renderPreview(''); setBacklinks(null, [], false); D.title = 'mdreader'; replaceHint();
    setTimeout(function () { state.loading = false; }, 0); }
  function replaceHint() {
    var old = $('.empty-hint'); if (old) old.remove(); var panes = $id('panes'); if (!panes || state.active) return; var hint = el('div', 'empty-hint');
    hint.appendChild(el('p', 'eh-brand', 'mdreader')); hint.appendChild(el('p', 'eh-lead', '还没有打开笔记 —— 点左侧树开始，或按：')); var keys = el('ul', 'eh-keys');
    [
      [['Ctrl', 'P'], '命令面板 · 打开任意笔记'],
      [['Ctrl', 'Shift', 'F'], '全库搜索'],
      [['Ctrl', 'W'], '关闭当前标签'],
      [['Ctrl', ','], '设置']
    ].forEach(function (row) {
      var li = el('li'); var k = el('span', 'eh-kbd'); row[0].forEach(function (key) { k.appendChild(el('kbd', null, key)); }); li.appendChild(k);
      li.appendChild(el('span', 'eh-desc', row[1])); keys.appendChild(li); }); hint.appendChild(keys); hint.appendChild(el('p', 'eh-tip', '也可以把 .md 文件从资源管理器拖进来。'));
    panes.appendChild(hint); }
  function clearHint() {
    var old = $('.empty-hint'); if (old) old.remove(); var panes = $id('panes'); if (panes) panes.classList.remove('is-empty'); }
  /* B-101/102：同一路径的并发打开只发一次 file.read；名额在 await 之前占位 */
  var opening = {};
  function settleWanted() {
    var want = state.wanted; if (!want) return;
    var t = findTab(want); if (!t) return;                 /* 还没读回来，等它的 openFile 落地后再收口 */
    if (state.active !== t) activateTab(t); }
  async function openFile(path, opts) {
    opts = opts || {}; if (!path) return null;
    state.wanted = path;                                  /* 最后一次点击优先（A→B→A 收敛到 A） */
    var exist = findTab(path); if (exist) { await activateTab(exist, opts); return exist; }
    if (opening[path]) return opening[path].then(function (t) { settleWanted(); return t; });
    if (state.tabs.length + Object.keys(opening).length >= MAX_TABS) { setStatus('最多同时打开 ' + MAX_TABS + ' 个标签，先关几个', 'warn'); return null; }
    var p = (async function () {
      try {
        setStatus('打开 ' + baseName(path) + '…'); var res = await api('file.read', { path: path }); if (!res || !res.ok) { setStatus('打开失败：' + ((res && res.error) || '未知错误'), 'err'); return null; }
        var data = res.data || {}; var tab = {
          path: path, title: baseName(path), content: data.content || '',
          mtime: data.mtime || 0, dirty: false, saving: false, pendingSave: false,
          conflictNotified: false, scroll: 0, cursor: null };
        state.tabs.push(tab); state.knownPaths[path] = true; await activateTab(tab, opts); settleWanted();
        if (NARROW()) toggleSidebar(true);   /* 窄屏打开文件后自动收侧栏，别挡正文 */
        return tab;
      } finally { delete opening[path]; }
    })();
    opening[path] = p;
    return p; }
  function findTab(path) {
    var hit = null; state.tabs.forEach(function (t) { if (t.path === path) hit = t; }); return hit; }
  async function activateTab(tab, opts) {
    opts = opts || {}; if (!tab) return; var prev = state.active; if (prev && prev !== tab) {
      prev.scroll = readScroll(); prev.cursor = readCursor(); if (prev.dirty) saveTab(prev);
      scheduleSave.cancel(); }
    state.active = tab; state.renderSeq++; var mySeq = state.renderSeq;
    clearHint(); renderTabs(); D.title = tab.title + ' — mdreader';
    /* 相对路径基准：切已有标签也要给，否则图片会按上一个文件解析 */
    if (W.Preview && typeof W.Preview.setBasePath === 'function') {
      try { W.Preview.setBasePath(tab.path); } catch (e) { /* 忽略 */ } }
    /* D：切标签页销毁旧实例，再重挂一个干净的，避免 undo 历史串味 */
    if (prev && prev !== tab && state.editorReady && W.Editor && typeof W.Editor.destroy === 'function') {
      try { W.Editor.destroy(); } catch (e) { /* 忽略 */ }
      state.editorReady = false; }
    /* A1：预览先发起但不 await；编辑器装载不依赖预览完成，只靠 token 守卫 */
    var pv = renderPreview(tab.content, mySeq);
    state.loading = true;
    if (!state.editorReady) await nextFrame();
    if (mySeq !== state.renderSeq || state.active !== tab) return;   /* 期间切走了：整段续体丢弃 */
    await loadIntoEditor(tab, null, mySeq);
    if (mySeq !== state.renderSeq || state.active !== tab) return;
    setTimeout(function () { if (mySeq === state.renderSeq) state.loading = false; }, 0);
    if (opts.line) jumpToLine(opts.line); else if (opts.heading) jumpToHeading(opts.heading);
    highlightTreeActive();
    Promise.resolve(pv).then(function () { idle(function () { if (mySeq === state.renderSeq && state.active === tab) loadBacklinks(tab); }); });
  }
  /* A3：关闭前先落盘（await），只读且有改动时必须确认，不许无声丢弃 */
  async function closeTab(tab) {
    if (!tab) return;
    if (tab.dirty && state.writable) { var saved = await saveTab(tab); if (saved === 'conflict') return; }
    else if (tab.dirty && !state.writable) {
      var ok = await confirmDiscard(tab); if (!ok) return; }
    var i = state.tabs.indexOf(tab); if (i < 0) return; if (tab === state.active) { tab.scroll = readScroll(); tab.cursor = readCursor(); }
    state.tabs.splice(i, 1); state.backlinksSeq++; if (tab === state.active) {
      state.renderSeq++;                        /* 取消尚未装载完的上一个标签 */
      var next = state.tabs[Math.min(i, state.tabs.length - 1)] || null; if (next) activateTab(next); else { renderTabs(); showEmpty(); }
    } else renderTabs(); }
  function confirmDiscard(tab) {
    return new Promise(function (resolve) {
      var settled = false;
      function done(v) { if (settled) return; settled = true; closeModal(); resolve(v); }
      modal('关闭「' + tab.title + '」？', [
        el('p', null, '这个标签有未保存的改动，但当前是只读模式，改动不会被写入磁盘。'),
        el('p', 'modal-note', '「仍然关闭」丢弃这些改动；「先开启编辑」回去把内容存下来。')
      ], [
        { label: '仍然关闭', onClick: function () { done(true); } },
        { label: '先开启编辑', cls: 'btn-accent', onClick: function () { done(false); enableWritable(); } }
      ]);
    }); }
  function closeActive() { if (state.active) closeTab(state.active); }
  /* ================= 6. 保存 / 冲突 ================= */
  var scheduleSave = debounce(function () { saveActive(); }, 800);
  function onEditorChange(text) {
    var tab = state.active; if (!tab || state.loading) return; tab.content = text; tab.dirty = true; tab.conflictNotified = false; renderTabs();
    if (!state.writable) { setStatus('只读模式，改动不会保存', 'warn'); return; }
    scheduleSave(); }
  /* A4：返回 Promise，让调用方（切只读 / 关标签 / 关窗口）能等到落盘完成 */
  function saveActive() { scheduleSave.cancel(); return state.active ? saveTab(state.active) : Promise.resolve(true); }
  /* 返回 true = 已落盘；'conflict' = 冲突已交给对话框；false/其他 = 失败 */
  async function saveTab(tab, opts) {
    if (!tab) return false; if (!state.writable) { setStatus('只读模式，未保存', 'warn'); return false; }
    if (tab.saving) { tab.pendingSave = true; return false; }
    var content = (tab === state.active) ? editorValue() : tab.content; var baseMtime = (opts && opts.diskMtime != null) ? opts.diskMtime : tab.mtime; tab.saving = true; var res = null;
    try { res = await api('file.write', { path: tab.path, content: content, baseMtime: baseMtime }); }
    finally { tab.saving = false; }
    var saved = true;
    if (res && res.ok) {
      tab.mtime = (res.data && res.data.mtime) || Date.now(); tab.content = content; var stillDirty = (tab === state.active) ? (editorValue() !== content) : false; tab.dirty = stillDirty;
      tab.conflictNotified = false; renderTabs(); setStatus('已保存 ' + tab.title, 'ok'); if (stillDirty) scheduleSave();
    } else if (res && res.error === 'conflict') {
      tab.dirty = true; renderTabs(); openConflict(tab, content, res.data && res.data.diskMtime); saved = 'conflict';
    } else {
      tab.dirty = true; renderTabs(); saved = false;
      setStatus('保存失败：' + ((res && res.error) || '未知错误'), 'err'); }
    if (tab.pendingSave) { tab.pendingSave = false; saveTab(tab); }
    return saved; }
  function openConflict(tab, localContent, diskMtime) {
    setStatus('保存冲突：磁盘版本已变', 'warn');
    modal('保存冲突 — ' + tab.title, [
      el('p', null, '这个文件在磁盘上被别的程序改过了，你的修改还没写进去。'),
      el('p', 'modal-note', '「保留我的」用当前编辑内容覆盖磁盘；「用磁盘的」丢弃你的改动；「看差异」左右对照。')
    ], [
      { label: '保留我的', cls: 'btn-accent', onClick: function () { closeModal(); if (diskMtime == null) forceAfterRead(tab); else saveTab(tab, { diskMtime: diskMtime }); } },
      { label: '用磁盘的', onClick: function () { closeModal(); adoptDisk(tab); } },
      { label: '看差异', onClick: function () { closeModal(); showConflictDiff(tab, localContent, diskMtime); } }
    ]); }
  /* 宿主事件：磁盘变了，但本地有未保存修改 */
  function diskChangedNotice(tab) {
    tab.conflictNotified = true; setStatus('磁盘已变：' + tab.title, 'warn');
    modal('磁盘已变 — ' + tab.title, [
      el('p', null, '这个文件在磁盘上被改过，你这里有未保存的修改。选一个：'),
      el('p', 'modal-note', '「保留我的」覆盖磁盘；「用磁盘的」丢弃你的改动；「看差异」左右对照后再决定。')
    ], [
      { label: '保留我的', cls: 'btn-accent', onClick: function () { closeModal(); forceAfterRead(tab); } },
      { label: '用磁盘的', onClick: function () { closeModal(); adoptDisk(tab); } },
      { label: '看差异', onClick: function () { closeModal(); showConflictDiff(tab, editorValue(), null); } }
    ]); }
  async function forceAfterRead(tab) {
    var res = await api('file.read', { path: tab.path }); if (!res || !res.ok) { setStatus('读取磁盘版本失败', 'err'); return; }
    saveTab(tab, { diskMtime: res.data.mtime }); }
  async function adoptDisk(tab) {
    var res = await api('file.read', { path: tab.path }); if (!res || !res.ok) { setStatus('读取失败：' + ((res && res.error) || ''), 'err'); return; }
    tab.content = res.data.content || ''; tab.mtime = res.data.mtime || 0; tab.dirty = false; tab.conflictNotified = false; if (tab === state.active) {
      state.loading = true; await loadIntoEditor(tab); setTimeout(function () { state.loading = false; }, 0);
      await renderPreview(tab.content); }
    renderTabs();
    setStatus('已采用磁盘版本', 'ok'); }
  async function showConflictDiff(tab, localContent, diskMtime) {
    var res = await api('file.read', { path: tab.path }); if (!res || !res.ok) { setStatus('读取磁盘版本失败', 'err'); return; }
    var disk = res.data.content || ''; var mark = diffLines(localContent, disk);
    function col(title, text, flags) {
      var c = el('div', 'diff-col'); c.appendChild(el('div', 'diff-col-head', title)); var pre = el('pre', 'diff-pre');
      String(text).split('\n').forEach(function (line, idx) {
        var row = el('div', 'diff-line' + (flags && flags[idx] ? ' is-chg' : '')); row.appendChild(el('span', 'diff-line-no', String(idx + 1)));
        row.appendChild(el('span', 'diff-code', line === '' ? ' ' : line)); pre.appendChild(row); }); c.appendChild(pre); return c; }
    var wrap = el('div', 'diff'); wrap.appendChild(col('我的版本（未保存）', localContent, mark && mark.a)); wrap.appendChild(col('磁盘版本', disk, mark && mark.b));
    modal('冲突差异 — ' + tab.title, [wrap], [
      { label: '保留我的（覆盖磁盘）', cls: 'btn-accent', onClick: function () { closeModal(); saveTab(tab, { diskMtime: res.data.mtime }); } },
      { label: '用磁盘的（丢弃我的）', onClick: function () { closeModal(); adoptDisk(tab); } },
      { label: '稍后再说', onClick: closeModal }
    ]); }
  /* 极简行级 LCS：只标记「不一样」的行，不做行内 diff */
  function diffLines(a, b) {
    var A = String(a).split('\n'), B = String(b).split('\n'); var n = A.length, m = B.length, i, j; var fa = new Array(n), fb = new Array(m); for (i = 0; i < n; i++) fa[i] = false;
    for (j = 0; j < m; j++) fb[j] = false; if (n * m > 1e6) return { a: fa, b: fb };   /* 太大就不比了，纯并列显示 */
    var Wd = m + 1, dp = new Int32Array((n + 1) * Wd); for (i = n - 1; i >= 0; i--) {
      for (j = m - 1; j >= 0; j--) {
        dp[i * Wd + j] = (A[i] === B[j]) ? dp[(i + 1) * Wd + j + 1] + 1 : Math.max(dp[(i + 1) * Wd + j], dp[i * Wd + j + 1]); } }
    i = 0; j = 0; while (i < n && j < m) {
      if (A[i] === B[j]) { i++; j++; }
      else if (dp[(i + 1) * Wd + j] >= dp[i * Wd + j + 1]) { fa[i] = true; i++; }
      else { fb[j] = true; j++; } }
    while (i < n) fa[i++] = true; while (j < m) fb[j++] = true; return { a: fa, b: fb }; }
  /* ================= 7. 模态框（焦点陷阱 / Esc / 焦点归位） ================= */
  var modalReturnFocus = null;
  function modalKeydown(ev) {
    if (ev.key === 'Escape') { ev.preventDefault(); closeModal(); return; }
    if (ev.key !== 'Tab') return; var box = $('.modal', $id('modal-layer')); if (!box) return;
    var items = box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'); if (!items.length) return;
    var first = items[0], last = items[items.length - 1]; if (ev.shiftKey && D.activeElement === first) { ev.preventDefault(); last.focus(); }
    else if (!ev.shiftKey && D.activeElement === last) { ev.preventDefault(); first.focus(); } }
  function closeModal() {
    var layer = $id('modal-layer'); if (layer) { layer.hidden = true; layer.textContent = ''; layer.onclick = null; }
    off(D, 'keydown', modalKeydown); if (modalReturnFocus && modalReturnFocus.isConnected && typeof modalReturnFocus.focus === 'function') {
      try { modalReturnFocus.focus(); } catch (e) { /* 忽略 */ } }
    modalReturnFocus = null; }
  function modal(title, bodyNodes, actions) {
    var layer = $id('modal-layer'); if (!layer) return null; if (layer.hidden) modalReturnFocus = D.activeElement; layer.hidden = false; layer.textContent = ''; var box = el('div', 'modal');
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); var titleId = 'modal-title-' + (++seq); box.setAttribute('aria-labelledby', titleId);
    var head = el('div', 'modal-head'); var t = el('span', 'modal-title', title); t.id = titleId; head.appendChild(t); var x = btn('modal-close', '×'); x.setAttribute('aria-label', '关闭对话框');
    on(x, 'click', closeModal); head.appendChild(x); var body = el('div', 'modal-body'); (bodyNodes || []).forEach(function (n) { if (n) body.appendChild(n); }); var foot = el('div', 'modal-actions');
    (actions || []).forEach(function (a) {
      var b = btn('btn ' + (a.cls || ''), a.label); on(b, 'click', function () { if (a.onClick) a.onClick(); }); foot.appendChild(b); }); box.appendChild(head); box.appendChild(body);
    if (actions && actions.length) box.appendChild(foot); layer.appendChild(box); layer.onclick = function (ev) { if (ev.target === layer) closeModal(); }; on(D, 'keydown', modalKeydown);
    setTimeout(function () {
      var first = foot.querySelector('.btn') || x; if (first) first.focus(); }, 20); return box; }
  /* ================= 8. vault 树（缓存 + 展开状态 + 增量刷新） ================= */
  function sortItems(items) {
    return items.sort(function (a, b) {
      if (!!b.isDir !== !!a.isDir) return b.isDir ? 1 : -1; return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'); }); }
  async function fetchDir(dir, force) {
    if (!force && treeState.cache[dir]) return treeState.cache[dir]; var res = await api('vault.tree', dir ? { dir: dir } : {});
    if (!res || !res.ok) { treeState.error = (res && res.error === 'bad-data') ? '数据格式异常' : ''; return null; }
    var items = sortItems((res.data || []).slice()); treeState.cache[dir] = items; return items; }
  function buildTreePanel() {
    var body = $id('sidebar-body'); if (!body) return; body.textContent = ''; var wrap = el('div', 'tree'); var root = el('ul', 'tree-list');
    root.dataset.dir = ''; root.setAttribute('role', 'tree'); root.setAttribute('aria-label', '文件树'); wrap.appendChild(root);
    body.appendChild(wrap); var foot = el('div', 'tree-foot'); body.appendChild(foot);
    fillDir(root, '', 0, foot); }
  async function fillDir(ul, dir, depth, foot) {
    var items = await fetchDir(dir, false); if (!items) {
      ul.textContent = ''; ul.appendChild(el('li', 'tree-err', (treeState.error || '加载失败') + '，稍后重试')); if (foot) foot.textContent = ''; return; }
    ul.textContent = ''; if (!items.length) ul.appendChild(el('li', 'tree-empty', '（空目录）')); items.forEach(function (it) { ul.appendChild(treeItem(it, depth)); }); highlightTreeActive();
    if (foot) foot.textContent = ''; }
  function treeItem(node, depth) {
    var isDir = !!node.isDir; var li = el('li', isDir ? 'tree-dir' : 'tree-file'); li.setAttribute('role', 'none');
    var row = btn('tree-row'); row.style.paddingLeft = (6 + depth * 14) + 'px'; row.dataset.path = node.path;
    row.setAttribute('role', 'treeitem'); row.setAttribute('aria-level', String(depth + 1));
    row.setAttribute('aria-label', isDir ? node.name : stripMd(node.name));
    row.title = node.path; var caret = el('span', 'tree-caret', isDir ? (treeState.expanded[node.path] ? '▾' : '▸') : ''); caret.setAttribute('aria-hidden', 'true');
    var name = el('span', 'tree-name', isDir ? node.name : stripMd(node.name)); row.appendChild(caret); row.appendChild(name); li.appendChild(row); if (isDir) {
      var sub = el('ul', 'tree-list'); sub.dataset.dir = node.path; sub.setAttribute('role', 'group'); li.appendChild(sub); var open = !!treeState.expanded[node.path];
      row.setAttribute('aria-expanded', open ? 'true' : 'false'); sub.hidden = !open; if (open) {
        li.classList.add('is-open');
        fillDir(sub, node.path, depth + 1, null); }
      on(row, 'click', function () {
        var nowOpen = !treeState.expanded[node.path]; if (nowOpen) {
          treeState.expanded[node.path] = true; li.classList.add('is-open'); sub.hidden = false; caret.textContent = '▾'; row.setAttribute('aria-expanded', 'true'); fillDir(sub, node.path, depth + 1, null);
        } else {
          delete treeState.expanded[node.path]; li.classList.remove('is-open'); sub.hidden = true; caret.textContent = '▸'; row.setAttribute('aria-expanded', 'false'); } });
    } else {
      state.knownPaths[node.path] = true;
      on(row, 'click', function () { openFile(node.path); }); }
    on(row, 'contextmenu', function (ev) { treeContextMenu(ev, node); }); return li; }
  function highlightTreeActive() {
    each($$('.tree-row[aria-current="page"]', $id('sidebar-body')), function (r) { r.removeAttribute('aria-current'); }); if (!state.active) return;
    var hit = $('.tree-row[data-path="' + cssEscape(state.active.path) + '"]', $id('sidebar-body')); if (hit) {
      hit.setAttribute('aria-current', 'page'); try { hit.scrollIntoView({ block: 'nearest' }); } catch (e) { /* 忽略 */ } } }
  /* 只重拉「变化文件的父目录」，其余展开状态原样保留 */
  async function refreshTreeAt(path) {
    var parent = parentOf(path); delete treeState.cache[parent]; var ul = $('.tree-list[data-dir="' + cssEscape(parent) + '"]', $id('sidebar-body')); if (!ul) return;
    await fillDir(ul, parent, parent ? parent.split('/').length : 0, null); }
  function forgetSubtree(path) {
    if (!path) return; var prefix = path + '/'; Object.keys(treeState.expanded).forEach(function (d) { if (d === path || d.indexOf(prefix) === 0) delete treeState.expanded[d]; });
    Object.keys(treeState.cache).forEach(function (d) { if (d === path || d.indexOf(prefix) === 0) delete treeState.cache[d]; }); }
  /* ================= 9. 宿主事件：vault.changed / open / 关闭握手 ================= */
  async function handleHostEvent(m) {
    var ev = m.event, d = m.data || {}; if (ev === 'vault.changed') { await onVaultChanged(d); return; }
    if (ev === 'root.before') { await flushAll(); postFire('app.rootReady', {}); return; }
    if (ev === 'root.changed') { onRootChanged(d); return; }
    if (ev === 'app.closing') { await flushAll(); postFire('app.flushed', {}); return; }   /* A2：关闭前落盘再回执 */
    if (ev === 'open' && d.path) openFile(d.path); }
  /* 不经过 pending 的单向消息（关闭握手用，不等回包） */
  function postFire(cmd, args) {
    if (!HOST) return; try {
      var msg = { id: ++seq, cmd: cmd }; if (args) for (var k in args) if (Object.prototype.hasOwnProperty.call(args, k)) msg[k] = args[k];
      W.chrome.webview.postMessage(msg);
    } catch (e) { console.warn('[mdreader] ' + cmd + ' 发送失败', e); } }
  /* 把所有未落盘的标签写出去；返回写入条数 */
  async function flushAll() {
    scheduleSave.cancel();
    if (!state.writable) return 0;
    var tabs = state.tabs.slice(), n = 0;
    for (var i = 0; i < tabs.length; i++) {
      var t = tabs[i];
      if (!t.dirty) continue;
      var r = await saveTab(t);
      if (r === true) n++; }
    return n; }
  async function onVaultChanged(d) {
    var kind = d.kind || 'changed', path = d.path || '', oldPath = d.oldPath || ''; invalidateFileIndex(); if (kind === 'changed') {
      var tab = findTab(path); if (!tab) return; if (!tab.dirty) await silentReload(tab); else if (!tab.conflictNotified) diskChangedNotice(tab); return; }
    if (kind === 'renamed' && oldPath) {
      var rt = findTab(oldPath); if (rt) {
        delete state.knownPaths[oldPath]; rt.path = path; rt.title = baseName(path); state.knownPaths[path] = true; renderTabs();
        if (rt === state.active) { D.title = rt.title + ' — mdreader'; loadBacklinks(rt); } }
      forgetSubtree(oldPath); forgetSubtree(path);
      await refreshTreeAt(oldPath); await refreshTreeAt(path);   /* B-104：新旧父目录都要失效重拉 */
      loadBroken(); return; }
    if (kind === 'deleted') {
      forgetSubtree(path); delete state.knownPaths[path]; var dt = findTab(path); if (dt) {
        dt.dirty = false;                 /* 别再去写一个已经不在的文件 */
        setStatus('文件已被删除，标签已关闭：' + dt.title, 'warn');
        closeTab(dt); }
      await refreshTreeAt(path); loadBroken(); return; }
    if (kind === 'created') { state.knownPaths[path] = true; await refreshTreeAt(path); loadBroken(); return; }
    await refreshTreeAt(path); }
  /* 宿主切根：旧相对路径全部失效，清空标签与树，重新按新根加载 */
  function onRootChanged(d) {
    state.tabs.forEach(function (t) { t.dirty = false; });
    state.tabs = []; state.active = null; state.editorPath = ''; state.knownPaths = {};
    treeState.cache = {}; treeState.expanded = {}; state.searchQuery = ''; state.broken = {};
    state.vault = { root: d.root || '', name: d.name || '', fileCount: d.fileCount || 0, writable: state.writable, singleFile: d.singleFile === true };
    state.singleFile = d.singleFile === true;
    renderTabs(); applyTopbar(); applySingleFileMode(); configurePreview(); showEmpty(); refreshTreeAt('');
    setStatus(state.singleFile ? ('单文件模式：' + (d.name || '当前文件夹')) : ('已切换到文件夹：' + (d.name || '')), 'ok'); }
  function applySingleFileMode() {
    var tabs = $$('.stab', $id('sidebar-tabs'));
    tabs.forEach(function (b) {
      var off = state.singleFile && (b.dataset.tab === 'search' || b.dataset.tab === 'tags');
      b.disabled = !!off; b.classList.toggle('is-disabled', !!off);
      if (off) b.title = '单文件模式：没有可搜索的库'; else b.removeAttribute('title'); });
    var app = $id('app'); if (app) app.classList.toggle('is-single-file', !!state.singleFile);
    if (state.singleFile && (state.sidebarTab === 'search' || state.sidebarTab === 'tags')) setSidebarTab('tree'); }
  async function silentReload(tab) {    /* A5：本地有改动或在编辑器里打字时不要覆盖读取窗口；延后重载并提示 */
    if (tab.dirty) { setStatus('磁盘已变，但本地有未保存改动，未自动同步：' + tab.title, 'warn'); return; }
    var host = $id('editor-host');
    if (tab === state.active && host && host.contains(D.activeElement)) { setStatus('正在编辑，稍后自动同步：' + tab.title, 'warn'); return; }
    var res = await api('file.read', { path: tab.path }); if (!res || !res.ok) return; var content = res.data.content == null ? '' : res.data.content;
    tab.mtime = res.data.mtime || tab.mtime; if (content === tab.content) return; tab.content = content; if (tab === state.active) {
      /* 静默同步不该把读者甩回文首：读走当前 scrollTop，交给 D 的 preserveScroll 还原 */
      var keep = currentScrollTop(); state.loading = true; await loadIntoEditor(tab, { preserveScroll: keep });
      setTimeout(function () { state.loading = false; }, 0); await renderPreview(content);
      loadBacklinks(tab); }
    setStatus('磁盘已更新，已自动同步：' + tab.title, 'ok'); }
  /* ================= 10. 搜索 ================= */
  function buildSearchPanel() {
    var body = $id('sidebar-body'); if (!body) return; body.textContent = ''; var panel = el('div', 'search-panel'); var input = el('input', 'search-input'); input.type = 'search';
    input.id = 'search-input'; input.setAttribute('aria-label', '全库搜索'); input.autocomplete = 'off'; input.spellcheck = false; input.placeholder = '搜索笔记…  支持 "短语" 和 tag:xxx';
    input.value = state.searchQuery || ''; on(input, 'input', function () { state.searchQuery = input.value; runSearchDebounced(); }); var meta = el('div', 'search-meta', '');
    meta.setAttribute('aria-live', 'polite'); var list = el('div', 'search-results'); panel.appendChild(input); panel.appendChild(meta); panel.appendChild(list); body.appendChild(panel);
    searchUI = { input: input, meta: meta, list: list }; if (state.searchQuery) runSearch(state.searchQuery, true); else setTimeout(function () { try { input.focus(); } catch (e) { /* 忽略 */ } }, 0); }
  var runSearchDebounced = debounce(function () { runSearch(state.searchQuery, false); }, 300);
  async function runSearch(query, immediate) {
    var mySeq = ++state.searchSeq; var q = String(query || '').trim(); if (!searchUI.list) return; if (!q) { searchUI.list.textContent = ''; searchUI.meta.textContent = ''; return; }
    if (!immediate) searchUI.meta.textContent = '搜索中…';
    try {
      var res = await api('search', { query: q, limit: 200 }); if (mySeq !== state.searchSeq) return; if (!res || !res.ok) {
        searchUI.meta.textContent = '搜索失败：' + ((res && res.error) || '未知错误'); searchUI.list.textContent = ''; return; }
      renderSearchResults(res.data || []);
    } catch (e) {
      console.error('[mdreader] 搜索结果渲染失败', e);
      if (mySeq === state.searchSeq) { searchUI.meta.textContent = '搜索失败：数据格式异常'; searchUI.list.textContent = ''; }
    } finally {
      /* 任何异常都必须退出 loading，别把 meta 卡在「搜索中…」 */
      if (mySeq === state.searchSeq && searchUI.meta && searchUI.meta.textContent === '搜索中…') searchUI.meta.textContent = '搜索失败：无响应';
    } }
  function renderSearchResults(groups) {
    var list = searchUI.list, meta = searchUI.meta; if (!list) return; list.textContent = ''; if (!groups.length) {
      meta.textContent = '没有匹配结果'; list.appendChild(el('div', 'search-empty', '换个词试试，或切到「标签」按标签筛。')); return; }
    var total = 0; groups.forEach(function (g) { total += (g.matches || []).length; }); meta.textContent = groups.length + ' 个文件 · ' + total + ' 处匹配';
    groups.forEach(function (g) {
      var box = el('div', 'sr-file'); var head = el('div', 'sr-file-head'); head.appendChild(el('span', 'sr-title', g.title || stripMd(baseName(g.path))));
      head.appendChild(el('span', 'sr-count', String((g.matches || []).length))); head.title = g.path; box.appendChild(head);
      (g.matches || []).forEach(function (m) {
        var row = btn('sr-match'); row.title = g.path + ':' + m.line; row.setAttribute('aria-label', (g.title || g.path) + ' 第 ' + m.line + ' 行：' + String(m.text || '').trim());
        row.appendChild(el('span', 'sr-line', String(m.line))); row.appendChild(el('span', 'sr-text', String(m.text == null ? '' : m.text).trim()));
        on(row, 'click', function () {
          state.knownPaths[g.path] = true; openFile(g.path, { line: m.line }); }); box.appendChild(row); });
      list.appendChild(box); }); }
  function focusSearch() {
    setSidebarTab('search');
    setTimeout(function () { if (searchUI.input) { searchUI.input.focus(); searchUI.input.select(); } }, 30); }
  /* ================= 11. 标签云 ================= */
  function sortTags(tags) {
    return tags.slice().sort(function (a, b) {
      return (b.count || 0) - (a.count || 0) || String(a.tag).localeCompare(String(b.tag)); }); }
  function renderTags(tags) {
    var body = $id('sidebar-body'); if (!body || state.sidebarTab !== 'tags') return; var cloud = $('.tag-cloud', body), meta = $('.search-meta', body); if (!cloud || !meta) return;
    cloud.textContent = ''; meta.textContent = tags.length ? tags.length + ' 个标签' : '还没有标签';
    tags.forEach(function (t) {
      var chip = btn('tag-chip'); chip.setAttribute('aria-label', '按标签 #' + t.tag + ' 搜索，' + (t.count || 0) + ' 处'); chip.appendChild(el('span', null, '#' + t.tag));
      chip.appendChild(el('span', 'tag-count', String(t.count || 0))); chip.title = (t.paths || []).slice(0, 8).join('\n') + ((t.paths || []).length > 8 ? '\n…' : '');
      on(chip, 'click', function () { searchTag(t.tag); });
      cloud.appendChild(chip); }); }
  async function buildTagsPanel() {
    var body = $id('sidebar-body'); if (!body) return; body.textContent = ''; var cloud = el('div', 'tag-cloud'); var meta = el('div', 'search-meta', '加载中…'); body.appendChild(cloud);
    body.appendChild(meta); if (state.tagsCache) { renderTags(sortTags(state.tagsCache)); return; }
    var res = await api('index.tags', {}); if (!res || !res.ok) { meta.textContent = '标签加载失败：' + ((res && res.error) || '未知错误'); return; }
    state.tagsCache = res.data || [];
    renderTags(sortTags(state.tagsCache)); }
  function searchTag(tag) {
    state.searchQuery = 'tag:' + tag; setSidebarTab('search');
    setTimeout(function () {
      if (searchUI.input) { searchUI.input.value = state.searchQuery; searchUI.input.focus(); }
      runSearch(state.searchQuery, true);
    }, 20); }
  /* ================= 12. 反链 / 断链 ================= */
  function setBacklinks(tab, items, loading) {
    var box = $id('backlinks'); if (!box) return; box.textContent = ''; var collapsed = box.dataset.collapsed === 'true'; var head = btn('bl-head');
    head.setAttribute('aria-expanded', collapsed ? 'false' : 'true'); if (tab) head.setAttribute('aria-label', '反向链接，' + (loading ? '加载中' : (items || []).length + ' 条'));
    var caret = el('span', 'bl-caret', collapsed ? '▸' : '▾'); caret.setAttribute('aria-hidden', 'true'); head.appendChild(caret); head.appendChild(el('span', 'bl-title', '反向链接'));
    head.appendChild(el('span', 'bl-count', loading ? '…' : String((items || []).length))); if (tab) head.title = tab.path;
    on(head, 'click', function () {
      var nowCollapsed = box.dataset.collapsed !== 'true'; box.dataset.collapsed = nowCollapsed ? 'true' : 'false'; caret.textContent = nowCollapsed ? '▸' : '▾';
      head.setAttribute('aria-expanded', nowCollapsed ? 'false' : 'true'); }); box.appendChild(head); var bodyEl = el('div', 'bl-body');
    if (loading) bodyEl.appendChild(el('div', 'bl-empty', '加载中…')); else if (!items || !items.length) bodyEl.appendChild(el('div', 'bl-empty', state.singleFile ? '单文件模式 · 没有全库反链' : '没有其他笔记链接到这里')); else {
      items.forEach(function (it) {
        var row = btn('bl-item'); row.title = it.path + (it.line ? ':' + it.line : '');
        row.setAttribute('aria-label', '打开 ' + (it.title || baseName(it.path)) + ' 第 ' + (it.line || 1) + ' 行'); row.appendChild(el('span', 'bl-src', stripMd(baseName(it.path))));
        if (it.text) row.appendChild(el('span', 'bl-text', String(it.text).trim().slice(0, 140))); on(row, 'click', function () { state.knownPaths[it.path] = true; openFile(it.path, { line: it.line }); });
        bodyEl.appendChild(row); }); }
    box.appendChild(bodyEl); }
  async function loadBacklinks(tab) {
    if (state.singleFile) { setBacklinks(tab, [], false); return; }
    var mySeq = ++state.backlinksSeq; setBacklinks(tab, [], true); var res = await api('index.backlinks', { path: tab.path }); if (mySeq !== state.backlinksSeq) return;
    if (!res || !res.ok) { setBacklinks(tab, [], false); return; }
    setBacklinks(tab, res.data || [], false); }
  function normTarget(s) {
    var t = String(s || ''); var h = t.indexOf('#'); if (h >= 0) t = t.slice(0, h); var p = t.indexOf('|'); if (p >= 0) t = t.slice(0, p); return stripMd(t.trim()).toLowerCase(); }
  /* index.stats.broken -> .wikilink.new（启动时的 stats 也走这里，不重复请求） */
  function applyStats(data) {
    if (!data) return; var map = {};
    (data.broken || []).forEach(function (b) {
      if (!b || !b.from) return; var key = normTarget(b.target); if (!key) return; var bucket = map[b.from] || (map[b.from] = {}); bucket[key] = true; bucket[baseName(key)] = true; }); state.broken = map;
    markBrokenLinks(); }
  async function loadBroken() {
    var res = await api('index.stats', {}); if (!res || !res.ok || !res.data) return;
    applyStats(res.data); }
  function hasKnownBasename(base) {
    if (!base) return false; var found = false; Object.keys(state.knownPaths).forEach(function (p) { if (!found && stripMd(baseName(p)).toLowerCase() === base) found = true; }); return found; }
  function markBrokenLinks() {
    var host = $id('preview-host'); var tab = state.active; if (!host || !tab) return; var bucket = state.broken[tab.path];
    each(host.querySelectorAll('a[data-wikilink]'), function (a) {
      var raw = a.getAttribute('data-wikilink') || a.getAttribute('data-file') || ''; var key = normTarget(raw); var base = baseName(key); var missing = false;
      if (bucket && key && (bucket[key] || bucket[base])) missing = !hasKnownBasename(base);   /* 树里见过同名文件就当它存在 */
      a.classList.toggle('new', missing); if (missing) a.setAttribute('aria-label', (a.textContent || '') + '（目标笔记不存在）'); else a.removeAttribute('aria-label'); }); }
  /* ================= 13. wikilink / 外链 ================= */
  function initPreviewClicks() {
    /* C 的预览自己接管 wikilink / 外链点击，这里只提供出口 */
    W.openWikilink = function (detail) {
      if (!detail) return; var t = detail.target || ''; if (!t && detail.file) t = detail.file + (detail.anchor ? '#' + detail.anchor : ''); openWikilink(t); };
    var host = $id('preview-host'); if (!host) return;
    /* B2：任何 a[href] 都不许把 WebView 导航走；C 已处理的（defaultPrevented）不再重复 */
    on(host, 'click', function (ev) {
      if (ev.defaultPrevented || (typeof ev.button === 'number' && ev.button !== 0)) return;
      var a = ev.target && ev.target.closest ? ev.target.closest('a') : null; if (!a) return;
      var wl = a.getAttribute('data-wikilink');
      if (wl) { if (!state.previewReady) { ev.preventDefault(); openWikilink(wl); } return; }
      if (a.hasAttribute('data-external')) return;             /* C 已接管 */
      var href = a.getAttribute('href') || ''; if (!href) return;
      if (href.charAt(0) === '#') return;                      /* 站内锚点放行 */
      if (/^(https?:|mailto:)/i.test(href)) { ev.preventDefault(); api('app.openExternal', { url: href }); return; }
      if (!/^javascript:/i.test(href) && !/^vbscript:/i.test(href)) { ev.preventDefault(); setStatus('不支持的链接：' + href, 'warn'); } }); }
  /* B5：粘贴超大内容先提示，交给 D 的大文件模式处理，不静默卡死 */
  var pasteWarned = false;
  function initPasteGuard() {
    on($id('editor-host'), 'paste', function (ev) {
      var dt = ev.clipboardData; if (!dt) return; var text = ''; try { text = dt.getData('text/plain') || ''; } catch (e) { return; }
      if (text.length < 2 * 1024 * 1024) return; if (pasteWarned) return;
      pasteWarned = true; setTimeout(function () { pasteWarned = false; }, 4000);
      setStatus('粘贴内容很大（' + fmtSize(text.length) + '），已按大文件处理，可能稍慢', 'warn'); }, true); }
  async function openWikilink(raw) {
    var target = String(raw || '').trim(); if (!target) return; var heading = '', hash = target.indexOf('#'); if (hash >= 0) { heading = target.slice(hash + 1).trim(); target = target.slice(0, hash); }
    var pipe = target.indexOf('|'); if (pipe >= 0) target = target.slice(0, pipe); target = target.trim(); if (target) {
      var tries = [target, target + '.md']; for (var i = 0; i < tries.length; i++) {
        var hit = await tryRead(tries[i]); if (hit) { await openFile(hit.path, { heading: heading }); return; } } }
    var base = stripMd(baseName(target)).toLowerCase(); if (base) {
      var cands = []; Object.keys(state.knownPaths).forEach(function (p) { if (stripMd(baseName(p)).toLowerCase() === base) cands.push(p); });
      if (cands.length === 1) { await openFile(cands[0], { heading: heading }); return; }
      if (cands.length > 1) { pickFile(cands, heading); return; } }
    if (base) {
      var res = await api('search', { query: baseName(target), limit: 30 }); if (res && res.ok && Array.isArray(res.data) && res.data.length) {
        var exact = null; res.data.forEach(function (r) { if (stripMd(baseName(r.path)).toLowerCase() === base) exact = r; }); if (exact) { await openFile(exact.path, { heading: heading }); return; }
        pickFile(res.data.map(function (r) { return r.path; }), heading); return; } }
    setStatus('找不到链接目标：' + target, 'err'); }
  async function tryRead(path) {
    if (!path) return null; var res = await api('file.read', { path: path }); if (res && res.ok && res.data) { state.knownPaths[path] = true; return res.data; }
    return null; }
  function pickFile(paths, heading) {
    var list = el('div', 'file-pick');
    paths.slice(0, 40).forEach(function (p) {
      var b = btn('file-pick-item', p); on(b, 'click', function () { closeModal(); openFile(p, { heading: heading }); }); list.appendChild(b); });
    modal('链接指向多个文件', [el('p', null, '这个链接能匹配到多个笔记，选一个打开：'), list], [
      { label: '取消', onClick: closeModal }
    ]); }
  function jumpToLine(line) {
    line = parseInt(line, 10); if (!line || line < 1) return; if (state.editorReady) {
      if (callOptionalSafe(W.Editor, 'gotoLine', line)) return; if (callOptionalSafe(W.Editor, 'scrollToLine', line)) return; }
    if (fallback.editor) {
      var lh = parseFloat(getComputedStyle(fallback.editor).lineHeight) || 24; fallback.editor.scrollTop = Math.max(0, (line - 6) * lh); return; }
    var host = $id('preview-host'); if (!host) return; var hit = host.querySelector('[data-line="' + line + '"], [data-source-line="' + line + '"]');
    if (hit && hit.scrollIntoView) { hit.scrollIntoView({ block: 'center' }); flash(hit); return; }
    var total = state.active && state.active.content ? state.active.content.split('\n').length : 1; var ratio = clamp((line - 1) / Math.max(1, total - 1), 0, 1);
    host.scrollTop = ratio * Math.max(0, host.scrollHeight - host.clientHeight); }
  function callOptionalSafe(obj, fn, arg) {
    if (!obj || typeof obj[fn] !== 'function') return false; try { obj[fn](arg); return true; } catch (e) { return false; } }
  function jumpToHeading(heading) {
    if (!heading) return; var host = $id('preview-host'); if (!host) return; var nodes = host.querySelectorAll('h1,h2,h3,h4,h5,h6'); var want = String(heading).trim().toLowerCase();
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].textContent.trim().toLowerCase().indexOf(want) >= 0) {
        nodes[i].scrollIntoView({ block: 'start' }); flash(nodes[i]); return; } } }
  function flash(node) {
    if (!node || !node.classList) return; node.classList.add('flash');
    setTimeout(function () { node.classList.remove('flash'); }, 950); }
  /* ================= 14. 侧栏 / 布局 / 拖拽 / 键盘调宽 ================= */
  function setSidebarTab(name) {
    if (state.singleFile && (name === 'search' || name === 'tags')) { setStatus('单文件模式：没有库可搜索', 'warn'); name = 'tree'; }
    state.sidebarTab = name;
    each($$('.stab', $id('sidebar-tabs')), function (b) {
      var active = b.dataset.tab === name; b.classList.toggle('is-active', active); b.setAttribute('aria-selected', active ? 'true' : 'false'); b.tabIndex = active ? 0 : -1; });
    if (name === 'search') buildSearchPanel(); else if (name === 'tags') buildTagsPanel(); else buildTreePanel(); }
  function ensureScrim() {
    var s = scrimEl || (scrimEl = $('.sidebar-scrim', D.body)); if (!s) {
      s = el('div', 'sidebar-scrim'); s.id = 'sidebar-scrim'; s.setAttribute('aria-hidden', 'true'); on(s, 'click', function () { toggleSidebar(true); });
      D.body.appendChild(s); scrimEl = s; }
    return s; }
  /* 侧栏可见性只由两个状态位决定，全部落到 CSS 类上 */
  function sidebarHidden() { return !!(state.userCollapsed || state.autoCollapsed); }
  function applySidebar() {
    var app = $id('app'); if (!app) return; var hidden = sidebarHidden(); app.classList.toggle('is-sidebar-collapsed', hidden); attr($id('btn-sidebar'), 'aria-expanded', hidden ? 'false' : 'true');
    ensureScrim().classList.toggle('is-on', !hidden && NARROW()); }
  function toggleSidebar(collapse, quiet) {
    /* 无参 = 真切换：隐藏时打开、可见时收起（窄屏浮层靠这个开合） */
    var next = (typeof collapse === 'boolean') ? collapse : !sidebarHidden();
    state.userCollapsed = next;
    if (!next) state.autoCollapsed = false;   /* 手动展开优先于窄屏默认收起 */
    applySidebar(); if (!next && !quiet) setSidebarTab(state.sidebarTab);   /* 展开时按当前档重建，避免空白 */ }
  function togglePreview() {
    state.previewCollapsed = !state.previewCollapsed; $id('panes').classList.toggle('is-preview-collapsed', state.previewCollapsed);
    setStatus(state.previewCollapsed ? '预览已折叠（Ctrl+\\ 展开）' : '预览已展开'); }
  function applyTopbar() {
    var name = $id('vault-name'), meta = $id('vault-meta'); if (!name || !meta) return; if (state.vault) {
      var label = state.vault.name || 'mdreader'; var text = name.querySelector('.vault-text'); if (text) text.textContent = label; else name.textContent = label;
      name.title = (state.vault.root || label) + '（点击打开命令面板）';
      meta.textContent = state.vault.fileCount != null ? (state.singleFile ? '单文件 · ' : '') + state.vault.fileCount + ' 篇' : (state.singleFile ? '单文件' : ''); } }
  /* 布局：只写 CSS 变量，宽度交给 flex / calc 计算。
     变量必须写在 #app 上——#app 自己声明了默认值，写 :root 会被它覆盖。 */
  function syncCss() {
    var app = $id('app'); if (!app) return; app.style.setProperty('--sidebar-w', Math.round(clamp(state.sidebarWidth, 180, 480)) + 'px');
    app.style.setProperty('--split', String(clamp(state.splitRatio, 0.2, 0.8))); }
  function applyLayout() { syncCss(); applySidebar(); }
  /* 视口变化：≥1100 展开，<900 收成浮层；100ms 防抖 */
  function syncViewportMode() {
    var w = W.innerWidth; if (w >= 1100) { state.autoCollapsed = false; state.userCollapsed = false; }
    else if (w <= 900) state.autoCollapsed = true; syncCss();
    applySidebar(); }
  function drag(handle, onMove, onEnd) {
    if (!handle) return;
    on(handle, 'pointerdown', function (ev) {
      ev.preventDefault(); handle.classList.add('is-dragging'); D.body.classList.add('is-dragging');
      function move(e2) { onMove(e2); }
      function up() {
        off(handle, 'pointermove', move); off(handle, 'pointerup', up); off(handle, 'pointercancel', up); handle.classList.remove('is-dragging'); D.body.classList.remove('is-dragging'); if (onEnd) onEnd(); }
      on(handle, 'pointermove', move); on(handle, 'pointerup', up); on(handle, 'pointercancel', up); try { handle.setPointerCapture(ev.pointerId); } catch (e) { /* 忽略 */ } }); }
  function initResizers() {
    drag($id('sidebar-resizer'), function (ev) {
      var left = $id('sidebar').getBoundingClientRect().left; state.sidebarWidth = clamp(ev.clientX - left, 180, 480);
      syncCss();                       /* 只改 --sidebar-w */
    }, function () { setUiPref('sidebarW', Math.round(state.sidebarWidth)); });
    drag($id('pane-resizer'), function (ev) {
      var box = $id('panes').getBoundingClientRect(); if (NARROW()) {
        if (!box.height) return; state.splitRatio = clamp((ev.clientY - box.top) / box.height, 0.25, 0.75);
      } else {
        if (!box.width) return;
        state.splitRatio = clamp((ev.clientX - box.left) / box.width, 0.2, 0.8); }
      syncCss();                       /* 只改 --split */
    }, function () { setUiPref('split', Number(state.splitRatio.toFixed(3))); });
    /* 键盘可调宽（role=separator + tabindex 的必要配套） */
    on($id('sidebar-resizer'), 'keydown', function (ev) {
      var step = ev.shiftKey ? 32 : 8; if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return; ev.preventDefault();
      state.sidebarWidth = clamp(state.sidebarWidth + (ev.key === 'ArrowLeft' ? -step : step), 180, 480); syncCss(); setUiPref('sidebarW', Math.round(state.sidebarWidth)); });
    on($id('pane-resizer'), 'keydown', function (ev) {
      var step = ev.shiftKey ? 0.05 : 0.02, d = 0; if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') d = -step; else if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') d = step;
      if (!d) return; ev.preventDefault(); state.splitRatio = clamp(state.splitRatio + d, 0.2, 0.8); syncCss();
      setUiPref('split', Number(state.splitRatio.toFixed(3))); }); }
  /* ================= 15. 快捷键 ================= */
  function initShortcuts() {
    on(D, 'keydown', function (ev) {
      /* B6：IME 组合期一律不劫持；输入框/文本域里的 Ctrl+W 交给系统（删词），别关标签 */
      if (ev.isComposing || ev.keyCode === 229) return;
      var tgt = ev.target || {}; var tag = String(tgt.tagName || '').toUpperCase();
      var inField = tag === 'INPUT' || tag === 'TEXTAREA';
      if (inField && String(ev.key || '').toLowerCase() === 'w') return;
      /* Ctrl+Tab / Ctrl+Shift+Tab：切标签（先判，别被下面的 mod 逻辑吃掉） */
      if (ev.ctrlKey && !ev.altKey && !ev.metaKey && ev.key === 'Tab') {
        ev.preventDefault(); cycleTab(ev.shiftKey ? -1 : 1); return; }
      var mod = ev.ctrlKey || ev.metaKey; if (!mod || ev.altKey) return; var k = String(ev.key || '').toLowerCase(); if (k === 's') { ev.preventDefault(); saveActive(); return; }
      if (k === 'w') { ev.preventDefault(); closeActive(); return; }
      if (k === 'p' && !ev.shiftKey) { ev.preventDefault(); openPalette(); return; }
      if (k === ',' || ev.key === '<') { ev.preventDefault(); openSettings(); return; }
      if (ev.key === '\\') { ev.preventDefault(); togglePreview(); return; }
      if (k === 'f' && ev.shiftKey) { ev.preventDefault(); focusSearch(); return; }
      if (k === 'b' && !ev.shiftKey) { ev.preventDefault(); toggleSidebar(); return; } }); }
  /* ================= 16. 文件索引（命令面板 / 拖入匹配共用） ================= */
  var fileIndex = { list: null, promise: null };
  function invalidateFileIndex() { fileIndex.list = null; fileIndex.promise = null; }
  function ensureFileIndex(force) {
    if (force) invalidateFileIndex(); if (fileIndex.list) return Promise.resolve(fileIndex.list); if (fileIndex.promise) return fileIndex.promise;
    fileIndex.promise = (async function () {
      var out = [], seen = {}, dirsSeen = {};
      async function walk(dir, depth) {
        if (depth > 10 || dirsSeen[dir]) return; dirsSeen[dir] = true; var res = await api('vault.tree', dir ? { dir: dir } : {}); if (!res || !res.ok) return;
        var items = (res.data || []).slice(); for (var i = 0; i < items.length; i++) {
          var it = items[i]; if (!it || !it.path) continue; if (it.isDir) { await walk(it.path, depth + 1); continue; }
          if (!/\.md$/i.test(it.name || it.path) || seen[it.path]) continue; seen[it.path] = true;
          out.push(it.path); } }
      try { await walk('', 0); } catch (e) { console.warn('[mdreader] 索引 vault 失败', e); }
      out.sort(function (a, b) { return a.localeCompare(b, 'zh-Hans-CN'); }); if (out.length || !fileIndex.list) fileIndex.list = out; fileIndex.promise = null; return out; })(); return fileIndex.promise; }
  /* 模糊子序列打分：连续命中、词首命中加分；不是子序列返回 null */
  function fuzzyScore(query, text) {
    var q = String(query || '').toLowerCase(), t = String(text || ''), tl = t.toLowerCase(); if (!q) return 1; var qi = 0, score = 0, streak = 0, prev = -2;
    for (var i = 0; i < tl.length && qi < q.length; i++) {
      if (tl.charAt(i) !== q.charAt(qi)) { streak = 0; continue; }
      score += 10; if (i === prev + 1) { streak++; score += streak * 8; } else streak = 0; if (i === 0) score += 14; var before = tl.charAt(i - 1);
      if (before === '/' || before === ' ' || before === '_' || before === '-' || before === '.') score += 9; prev = i;
      qi++; }
    if (qi < q.length) return null; if (tl.indexOf(q) >= 0) score += 45; return score; }
  /* ================= 17. 命令面板（Ctrl+P） ================= */
  var palette = { open: false, items: [], sel: 0, returnFocus: null }; var paletteComposing = false;
  function paletteCommands() {
    return [
      { id: 'new-note', title: '新建笔记', hint: 'file.create', keywords: 'new note create', run: function () { newNote(''); } },
      { id: 'new-folder', title: '新建文件夹', hint: 'file.createFolder', keywords: 'new folder dir', run: function () { newFolder(''); } },
      { id: 'toggle-theme', title: '切换主题（亮 / 暗）', hint: 'theme', keywords: 'theme dark light 主题', run: function () {
        state.theme = state.themeResolved === 'dark' ? 'light' : 'dark'; applyTheme(true); setStatus('主题：' + (state.themeResolved === 'dark' ? '深色' : '浅色'), 'ok');
      } },
      { id: 'toggle-sidebar', title: '切换侧栏', hint: 'Ctrl+B', keywords: 'sidebar 侧栏', run: function () { toggleSidebar(); } },
      { id: 'enable-edit', title: '开启编辑', hint: 'writable', keywords: 'edit write 编辑 写入', run: enableWritable },
      { id: 'open-settings', title: '打开设置', hint: 'Ctrl+,', keywords: 'settings prefs 设置 字号 行宽', run: openSettings },
      { id: 'search-all', title: '全库搜索', hint: 'Ctrl+Shift+F', keywords: 'search find 搜索', run: focusSearch },
      { id: 'rebuild-index', title: '重建索引', hint: 'index.rebuild', keywords: 'rebuild index 索引', run: rebuildIndex },
      { id: 'export-path', title: '导出当前文件路径', hint: '复制到剪贴板', keywords: 'copy path 路径 复制', run: exportCurrentPath }
    ]; }
  function paletteItemsFor(query) {
    var q = String(query || '').trim().toLowerCase(), out = [];
    paletteCommands().forEach(function (c) {
      if (c.id === 'enable-edit' && state.writable) return;   /* PAL-03：可写态不再列「开启编辑」 */
      var s = fuzzyScore(q, c.title + ' ' + (c.keywords || '')); if (s == null) return;
      out.push({ kind: 'cmd', id: c.id, title: c.title, hint: c.hint || '', run: c.run, score: s + 420 }); });
    (fileIndex.list || []).forEach(function (p) {
      var base = stripMd(baseName(p)); var s = fuzzyScore(q, p); if (s == null) return; var bs = fuzzyScore(q, base); if (bs != null) s += bs * 1.3;
      out.push({ kind: 'file', title: base, hint: p, path: p, score: s }); });
    out.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score; return String(a.title).localeCompare(String(b.title), 'zh-Hans-CN'); }); return out.slice(0, 80); }
  function openPalette(initial) {
    var layer = $id('palette-layer'), input = $id('palette-input'); if (!layer || !input) return; if (palette.open) { input.focus(); input.select(); return; }
    palette.open = true; palette.returnFocus = D.activeElement; layer.hidden = false; input.value = initial || ''; palette.items = paletteItemsFor(input.value); palette.sel = 0;
    renderPalette(); input.focus(); if (initial) input.setSelectionRange(initial.length, initial.length); on(D, 'keydown', paletteKeydown, true);
    ensureFileIndex(false).then(function () {
      if (!palette.open) return; palette.items = paletteItemsFor(input.value); palette.sel = 0;
      renderPalette(); }); }
  function closePalette() {
    var layer = $id('palette-layer'); if (!layer || !palette.open) return; palette.open = false; layer.hidden = true; off(D, 'keydown', paletteKeydown, true); var back = palette.returnFocus;
    palette.returnFocus = null; if (back && back.isConnected && typeof back.focus === 'function') {
      try { back.focus(); } catch (e) { /* 忽略 */ } } }
  function renderPalette() {
    var list = $id('palette-list'); if (!list) return; list.textContent = ''; if (!palette.items.length) {
      list.appendChild(el('div', 'palette-empty', fileIndex.list ? '没有匹配项' : '正在索引当前文件夹…')); updatePaletteActiveDesc(); return; }
    palette.items.forEach(function (it, idx) {
      var row = el('div', 'palette-item' + (idx === palette.sel ? ' is-sel' : '')); row.id = 'palette-opt-' + idx; row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', idx === palette.sel ? 'true' : 'false'); row.appendChild(el('span', 'palette-kind', it.kind === 'cmd' ? '命令' : '文件'));
      row.appendChild(el('span', 'palette-title', it.title)); if (it.hint) {
        var hint = el('span', 'palette-hint', it.hint); hint.title = it.hint;
        row.appendChild(hint); }
      on(row, 'mousedown', function (ev) { ev.preventDefault(); runPaletteItem(it); });
      on(row, 'mousemove', function () { if (palette.sel !== idx) { palette.sel = idx; paintPaletteSel(); } }); list.appendChild(row); });
    paintPaletteSel(); }
  function paintPaletteSel() {
    var list = $id('palette-list'); if (!list) return;
    each(list.querySelectorAll('.palette-item'), function (r, idx) {
      var active = idx === palette.sel; r.classList.toggle('is-sel', active); r.setAttribute('aria-selected', active ? 'true' : 'false');
      if (active) { try { r.scrollIntoView({ block: 'nearest' }); } catch (e) { /* 忽略 */ } } });
    updatePaletteActiveDesc(); }
  function updatePaletteActiveDesc() {
    var input = $id('palette-input'); if (!input) return; if (!palette.items.length) { input.removeAttribute('aria-activedescendant'); return; }
    input.setAttribute('aria-activedescendant', 'palette-opt-' + palette.sel); }
  function paletteKeydown(ev) {
    if (!palette.open) return;
    /* PAL-01：IME 组合期（选词确认 Enter / 取消输入 Esc）一律不执行面板动作 */
    if (ev.isComposing || ev.keyCode === 229 || paletteComposing) return;
    var input = $id('palette-input'); if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closePalette(); return; }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault(); if (!palette.items.length) return; var d = ev.key === 'ArrowDown' ? 1 : -1; palette.sel = (palette.sel + d + palette.items.length) % palette.items.length;
      paintPaletteSel(); return; }
    if (ev.key === 'Home' || ev.key === 'End') {
      if (!palette.items.length) return; ev.preventDefault(); palette.sel = ev.key === 'Home' ? 0 : palette.items.length - 1; paintPaletteSel(); return; }
    if (ev.key === 'Enter') {
      ev.preventDefault(); var it = palette.items[palette.sel]; if (it) runPaletteItem(it); return; }
    if (ev.key === 'Tab') {
      /* 模态浮层：Tab 只在输入框与关闭按钮之间循环，不逃出去 */
      ev.preventDefault(); var close = $id('palette-close'); if (D.activeElement === close) input.focus(); else if (close) close.focus(); } }
  function runPaletteItem(it) {
    if (!it) return; closePalette(); if (it.kind === 'file') { openFile(it.path); return; }
    if (typeof it.run === 'function') {
      try { it.run(); } catch (e) { setStatus('命令执行失败：' + (e && e.message ? e.message : e), 'err'); } } }
  function bindPalette() {
    var pin = $id('palette-input');
    var refresh = function () { palette.items = paletteItemsFor(pin.value); palette.sel = 0; renderPalette(); };
    on(pin, 'compositionstart', function () { paletteComposing = true; });
    on(pin, 'compositionend', function () { paletteComposing = false; refresh(); });
    on(pin, 'input', function (ev) {
      /* PAL-01：组合期只收字，不重建列表；compositionend 后再过滤一次 */
      if (paletteComposing || ev.isComposing || ev.keyCode === 229) return;
      refresh(); });
    on($id('palette-close'), 'click', function () { closePalette(); }); }
  /* ================= 18. 浮动菜单（⋯ / 树右键共用） ================= */
  var menuState = { node: null, returnFocus: null };
  function closeMenu(restoreFocus) {
    var n = menuState.node; menuState.node = null; off(D, 'mousedown', menuOutside, true); off(D, 'keydown', menuKeydown, true); off(W, 'blur', menuDismiss);
    if (n && n.parentNode) n.parentNode.removeChild(n); var back = menuState.returnFocus; menuState.returnFocus = null; attr($id('btn-more'), 'aria-expanded', 'false');
    if (restoreFocus !== false && back && back.isConnected && typeof back.focus === 'function') {
      try { back.focus(); } catch (e) { /* 忽略 */ } } }
  function menuDismiss() { closeMenu(false); }
  function menuOutside(ev) {
    if (!menuState.node || menuState.node.contains(ev.target)) return;
    closeMenu(false); }
  function menuKeydown(ev) {
    if (!menuState.node) return; if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeMenu(true); return; }
    if (ev.key === 'Tab') { closeMenu(true); return; }
    var items = $$('.menu-item:not([disabled])', menuState.node); if (!items.length) return; var idx = items.indexOf(D.activeElement); if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault(); var d = ev.key === 'ArrowDown' ? 1 : -1; items[(idx + d + items.length) % items.length].focus();
    } else if (ev.key === 'Home') { ev.preventDefault(); items[0].focus(); }
    else if (ev.key === 'End') { ev.preventDefault(); items[items.length - 1].focus(); } }
  function showMenu(x, y, items) {
    closeMenu(false); menuState.returnFocus = D.activeElement; var box = el('div', 'menu'); box.id = 'floating-menu'; box.setAttribute('role', 'menu'); box.tabIndex = -1;
    (items || []).forEach(function (it) {
      if (!it) return; if (it.sep) { box.appendChild(el('div', 'menu-sep')); return; }
      var b = btn('menu-item', it.label); b.setAttribute('role', 'menuitem'); if (it.hint) b.appendChild(el('span', 'menu-hint', it.hint)); if (it.disabled) b.disabled = true;
      on(b, 'click', function () {
        closeMenu(false); if (typeof it.run === 'function') it.run(); }); box.appendChild(b); }); D.body.appendChild(box); box.style.left = '0px'; box.style.top = '0px';
    var r = box.getBoundingClientRect(); box.style.left = clamp(x, 6, Math.max(6, W.innerWidth - r.width - 6)) + 'px';
    box.style.top = clamp(y, 6, Math.max(6, W.innerHeight - r.height - 6)) + 'px'; menuState.node = box; on(D, 'mousedown', menuOutside, true); on(D, 'keydown', menuKeydown, true);
    on(W, 'blur', menuDismiss); var first = box.querySelector('.menu-item:not([disabled])'); if (first) first.focus(); return box; }
  function openMoreMenu(anchor) {
    var rect = anchor.getBoundingClientRect();
    /* 顶栏还看得见的开关就不再重复收进菜单（窄屏才收） */
    var themeBtn = $id('btn-theme'), sideBtn = $id('btn-sidebar'); var themeInline = !!(themeBtn && getComputedStyle(themeBtn).display !== 'none');
    var sideInline = !!(sideBtn && getComputedStyle(sideBtn).display !== 'none'); var items = [
      { label: '命令面板', hint: 'Ctrl+P', run: function () { openPalette(); } },
      { label: '全库搜索', hint: 'Ctrl+Shift+F', run: focusSearch },
      { label: '新建笔记…', hint: 'file.create', run: function () { newNote(''); } },
      { label: '新建文件夹…', hint: 'file.createFolder', run: function () { newFolder(''); } },
      { sep: true },
      { label: state.writable ? '回到只读' : '开启编辑…', hint: state.writable ? '当前可写' : '当前只读', run: toggleWritable }
    ]; if (!themeInline) {
      items.push({ label: '切换主题', hint: state.themeResolved === 'dark' ? '当前深色' : '当前浅色', run: function () {
        state.theme = state.themeResolved === 'dark' ? 'light' : 'dark'; applyTheme(true);
      } }); }
    if (!sideInline) items.push({ label: '切换侧栏', hint: 'Ctrl+B', run: function () { toggleSidebar(); } }); items.push({ sep: true }); items.push({ label: '设置…', hint: 'Ctrl+,', run: openSettings });
    showMenu(rect.right - 220, rect.bottom + 6, items); }
  async function enableWritable() {
    if (state.writable) { setStatus('已经是可写模式'); return; }
    await toggleWritable(); }
  async function rebuildIndex() {
    setStatus('正在重建索引…'); var res = await api('index.rebuild', {}); invalidateFileIndex(); if (res && res.ok) { loadBroken(); setStatus('索引已重建', 'ok'); }
    else setStatus('重建失败：' + ((res && res.error) || '未知错误'), 'err'); }
  /* ================= 19. 新建 / 移动 / 复制路径 ================= */
  var BAD_NAME = /[\\/:*?"<>|]/;
  function promptText(opts) {
    return new Promise(function (resolve) {
      var label = el('label', 'modal-label', opts.label || '名称'); label.setAttribute('for', 'modal-prompt-input'); var input = el('input', 'modal-input'); input.type = 'text';
      input.id = 'modal-prompt-input'; input.value = opts.value || ''; input.placeholder = opts.placeholder || ''; input.autocomplete = 'off'; input.spellcheck = false;
      var note = el('p', 'modal-note', opts.note || ''); var settled = false;
      function done(v) {
        if (settled) return; settled = true; closeModal();
        resolve(v); }
      modal(opts.title, [label, input, note], [
        { label: '取消', onClick: function () { done(null); } },
        { label: opts.confirm || '确定', cls: 'btn-accent', onClick: function () { done(input.value.trim()); } }
      ]); on(input, 'keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); done(input.value.trim()); } });
      setTimeout(function () { input.focus(); input.select(); }, 40); }); }
  async function newNote(dir) {
    dir = dir || ''; if (!state.writable) { setStatus('只读模式：先开启编辑才能新建笔记', 'warn'); return; }
    var raw = await promptText({
      title: '新建笔记', label: '文件名', placeholder: '例如 会议纪要', confirm: '创建',
      note: dir ? '位置：' + dir + '/' : '位置：当前文件夹' }); if (raw == null) return; var name = stripMd(String(raw).trim()); if (!name) { setStatus('文件名不能为空', 'warn'); return; }
    if (BAD_NAME.test(name)) { setStatus('文件名不能包含 \\ / : * ? " < > |', 'err'); return; }
    var rel = (dir ? dir + '/' : '') + name + '.md'; var res = await api('file.create', { path: rel, content: '# ' + name + '\n\n' }); if (!res || !res.ok) {
      var err = (res && res.error) || 'unknown'; if (err === 'exists') setStatus('同名笔记已存在：' + rel, 'err'); else if (err === 'readonly') setStatus('宿主拒绝写入（只读）', 'err');
      else if (err === 'unknown_cmd') setStatus('宿主不支持 file.create，请更新 mdreader.exe', 'err'); else setStatus('新建失败：' + err, 'err'); return; }
    var made = (res.data && res.data.path) || rel; invalidateFileIndex(); if (dir) treeState.expanded[dir] = true; delete treeState.cache[dir];
    if (state.sidebarTab !== 'tree') setSidebarTab('tree'); await refreshTreeAt(made); setStatus('已新建 ' + baseName(made), 'ok');
    await openFile(made); }
  async function newFolder(dir) {
    dir = dir || ''; if (!state.writable) { setStatus('只读模式：先开启编辑才能新建文件夹', 'warn'); return; }
    var raw = await promptText({
      title: '新建文件夹', label: '文件夹名', placeholder: '例如 项目资料', confirm: '创建',
      note: dir ? '位置：' + dir + '/' : '位置：当前文件夹' }); if (raw == null) return; var name = String(raw).trim().replace(/\/+$/, ''); if (!name) { setStatus('文件夹名不能为空', 'warn'); return; }
    if (BAD_NAME.test(name)) { setStatus('文件夹名不能包含 \\ / : * ? " < > |', 'err'); return; }
    var rel = (dir ? dir + '/' : '') + name; var res = await api('file.createFolder', { path: rel }); if (res && res.ok) {
      invalidateFileIndex(); delete treeState.cache[dir]; if (dir) treeState.expanded[dir] = true; if (state.sidebarTab !== 'tree') setSidebarTab('tree'); await refreshTreeAt(rel);
      setStatus('已新建文件夹 ' + rel, 'ok'); return; }
    var err = (res && res.error) || 'unknown'; if (err === 'exists') { setStatus('文件夹已存在：' + rel, 'err'); return; }
    if (err === 'notfound') { setStatus('父目录不存在：' + (dir || '（文件夹根）'), 'err'); return; }
    if (err === 'readonly') { setStatus('只读模式：宿主拒绝写入，先开启编辑', 'err'); return; }
    if (err === 'forbidden') { setStatus('这个位置不允许写入：' + rel, 'err'); return; }
    if (err === 'invalid') { setStatus('文件夹名不合法：' + name, 'err'); return; }
    /* 宿主还是老版本（unknown_cmd / timeout）时优雅降级 */
    if (err === 'unknown_cmd' || err === 'unsupported-cmd' || err === 'timeout') {
      var abs = vaultAbsolute(rel);
      modal('宿主还不支持新建文件夹', [
        el('p', null, '当前 mdreader.exe 版本没有实现 file.createFolder。'),
        el('p', 'modal-note', '你可以复制下面的路径，在资源管理器里手动创建；文件夹建好后回到这里会自动出现在树里。'),
        readonlyField(abs)
      ], [
        { label: '复制路径', onClick: function () { copyText(abs); } },
        { label: '关闭', cls: 'btn-accent', onClick: closeModal }
      ]); return; }
    setStatus('新建文件夹失败：' + err, 'err'); }
  /* 重命名 / 移动：走 A 的 file.move（跨目录 + 全库 wikilink 一起改） */
  async function moveEntry(node) {
    if (!node) return; if (!state.writable) { setStatus('只读模式：先开启编辑才能移动', 'warn'); return; }
    var isMd = /\.md$/i.test(node.path); var initial = isMd ? node.path.replace(/\.md$/i, '') : node.path; var raw = await promptText({
      title: '重命名 / 移动', label: '新路径（可带目录，相对当前文件夹）', value: initial, confirm: '移动',
      note: '不写目录 = 原地改名；改目录 = 移动。改写指向它的 [[wikilink]]。' }); if (raw == null) return; var next = String(raw).trim().replace(/^\/+/, ''); if (!next) { setStatus('新路径不能为空', 'warn'); return; }
    if (next === initial) { setStatus('新路径和原来一样', 'warn'); return; }
    if (isMd && !/\.md$/i.test(next)) next += '.md'; var res = await api('file.move', { path: node.path, newPath: next }); if (res && res.ok) {
      var made = (res.data && res.data.path) || next; var links = (res.data && res.data.linksUpdated) || 0; invalidateFileIndex(); forgetSubtree(node.path); var tab = findTab(node.path); if (tab) {
        delete state.knownPaths[node.path]; tab.path = made; tab.title = baseName(made); state.knownPaths[made] = true; if (tab === state.active) D.title = tab.title + ' — mdreader'; renderTabs();
        loadBacklinks(tab); }
      delete treeState.cache[parentOf(node.path)]; delete treeState.cache[parentOf(made)]; if (parentOf(made)) treeState.expanded[parentOf(made)] = true;
      if (state.sidebarTab !== 'tree') setSidebarTab('tree'); await refreshTreeAt(made); loadBroken(); setStatus('已移动到 ' + made + (links ? '，更新了 ' + links + ' 处链接' : ''), 'ok'); return; }
    var err = (res && res.error) || 'unknown'; if (err === 'exists') setStatus('目标已存在：' + next, 'err'); else if (err === 'notfound') setStatus('源文件或目标目录不存在：' + next, 'err');
    else if (err === 'readonly') setStatus('只读模式：宿主拒绝写入，先开启编辑', 'err'); else if (err === 'forbidden') setStatus('这个位置不允许写入：' + next, 'err'); else if (err === 'invalid') setStatus('路径不合法或没有变化', 'err');
    else if (err === 'unknown_cmd' || err === 'unsupported-cmd' || err === 'timeout') setStatus('宿主不支持 file.move，请更新 mdreader.exe', 'err'); else setStatus('移动失败：' + err, 'err'); }
  function vaultAbsolute(rel) {
    var root = String((state.vault && state.vault.root) || '').replace(/[\\/]+$/, ''); var p = String(rel || '').replace(/\//g, '\\');
    if (!root) return p; return root + (p ? '\\' + p : ''); }
  function readonlyField(value) {
    var wrapEl = el('div', 'copy-field'); var input = el('input', 'modal-input copy-input'); input.type = 'text'; input.value = value; input.readOnly = true; input.spellcheck = false;
    input.setAttribute('aria-label', '可复制的路径'); on(input, 'focus', function () { try { input.select(); } catch (e) { /* 忽略 */ } }); wrapEl.appendChild(input); return wrapEl; }
  function copyText(text, onFail) {
    var done = function (ok) {
      if (ok) setStatus('已复制：' + text, 'ok'); else if (typeof onFail === 'function') onFail(); else setStatus('复制失败，手动选一下路径', 'warn'); };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { shimCopy(text, done); });
    } else shimCopy(text, done); }
  function shimCopy(text, done) {
    var ta = el('textarea', 'copy-shim'); ta.value = text; D.body.appendChild(ta); ta.select(); var ok = false; try { ok = D.execCommand('copy'); } catch (e) { ok = false; }
    D.body.removeChild(ta);
    done(ok); }
  function exportCurrentPath() {
    var tab = state.active; if (!tab) { setStatus('没有打开的文件', 'warn'); return; }
    var abs = vaultAbsolute(tab.path);
    copyText(abs, function () {
      modal('当前文件路径', [
        el('p', 'modal-note', '剪贴板不可用，手动复制：'),
        readonlyField(abs)
      ], [{ label: '关闭', cls: 'btn-accent', onClick: closeModal }]); }); }
  /* ================= 20. 设置面板 ================= */
  var settingsReturnFocus = null;
  function applyReadingPrefs() {
    var app = $id('app'); if (!app) return; app.style.setProperty('--doc-size', state.fontSize + 'px'); app.style.setProperty('--measure', Math.round(state.measure) + 'px');
    syncSettingsUI(); }
  function syncSettingsUI() {
    each($$('input[name="set-theme"]'), function (r) { r.checked = (r.value === state.theme); }); var f = $id('set-font'), m = $id('set-measure'), s = $id('set-sidebar');
    if (f) f.value = String(state.fontSize); if (m) m.value = String(state.measure); if (s) s.checked = !sidebarHidden(); var fo = $id('set-font-out'), mo = $id('set-measure-out');
    if (fo) fo.textContent = String(state.fontSize); if (mo) mo.textContent = String(state.measure); }
  function openSettings() {
    var layer = $id('settings-layer'); if (!layer || !layer.hidden) {
      if (layer && !layer.hidden) { var c0 = $id('settings-close'); if (c0) c0.focus(); }
      return; }
    settingsReturnFocus = D.activeElement; layer.hidden = false; syncSettingsUI(); on(D, 'keydown', settingsKeydown, true);
    setTimeout(function () { var c = $id('settings-close'); if (c) c.focus(); }, 30); }
  function closeSettings() {
    var layer = $id('settings-layer'); if (!layer || layer.hidden) return; layer.hidden = true; off(D, 'keydown', settingsKeydown, true); var back = settingsReturnFocus;
    settingsReturnFocus = null; if (back && back.isConnected && typeof back.focus === 'function') {
      try { back.focus(); } catch (e) { /* 忽略 */ } } }
  function settingsKeydown(ev) {
    var layer = $id('settings-layer'); if (!layer || layer.hidden) return; if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeSettings(); return; }
    if (ev.key !== 'Tab') return; var box = layer.querySelector('.settings'); if (!box) return;
    var items = box.querySelectorAll('button, input, [href], select, textarea, [tabindex]:not([tabindex="-1"])'); if (!items.length) return;
    var first = items[0], last = items[items.length - 1]; if (ev.shiftKey && D.activeElement === first) { ev.preventDefault(); last.focus(); }
    else if (!ev.shiftKey && D.activeElement === last) { ev.preventDefault(); first.focus(); } }
  /* SET-02：滑杆 IPC 按帧合并（trailing 保证最后一帧的值一定发出） */
  var prefQueue = {}, prefRaf = 0, prefTimer = 0;
  function flushPrefs() {
    if (prefRaf) { try { W.cancelAnimationFrame(prefRaf); } catch (e) { /* 忽略 */ } prefRaf = 0; }
    if (prefTimer) { clearTimeout(prefTimer); prefTimer = 0; }
    var keys = Object.keys(prefQueue), vals = prefQueue; prefQueue = {};
    keys.forEach(function (k) { setUiPref(k, vals[k]); }); }
  function queuePref(short, value) {
    prefQueue[short] = value;
    if (prefRaf || prefTimer) return;
    if (typeof W.requestAnimationFrame === 'function') prefRaf = W.requestAnimationFrame(function () { prefRaf = 0; flushPrefs(); });
    prefTimer = setTimeout(flushPrefs, 48);   /* 无 rAF/隐藏页兜底，同时保证 trailing */ }
  function bindSettings() {
    var layer = $id('settings-layer'); if (!layer) return; on(layer, 'click', function (ev) { if (ev.target === layer) closeSettings(); }); on($id('settings-close'), 'click', closeSettings);
    on($id('settings-done'), 'click', closeSettings);
    each($$('input[name="set-theme"]'), function (r) {
      on(r, 'change', function () {
        if (!r.checked) return; state.theme = r.value; applyTheme(true); syncSettingsUI(); }); }); var f = $id('set-font');
    on(f, 'input', function () {
      state.fontSize = clamp(parseInt(f.value, 10) || 16, 14, 20); applyReadingPrefs(); queuePref('fontSize', state.fontSize); });
    on(f, 'change', flushPrefs); var m = $id('set-measure');
    on(m, 'input', function () {
      state.measure = clamp(parseInt(m.value, 10) || 720, 600, 1000); applyReadingPrefs(); queuePref('lineWidth', state.measure); });
    on(m, 'change', flushPrefs); var s = $id('set-sidebar');
    on(s, 'change', function () {
      toggleSidebar(!s.checked); syncSettingsUI(); saveConfig('sidebarVisible', !!s.checked); });
    on($id('settings-reset'), 'click', function () {
      state.theme = 'auto'; state.fontSize = 16; state.measure = 720; applyTheme(true); applyReadingPrefs();
      if (sidebarHidden()) toggleSidebar(false);
      syncSettingsUI();                       /* SET-01：侧栏状态落地后再统一回写 checkbox/滑杆 */
      setUiPref('fontSize', state.fontSize); setUiPref('lineWidth', state.measure);
      saveConfig('sidebarVisible', true);
      setStatus('设置已恢复默认', 'ok'); }); }
  /* ================= 21. 拖入打开 ================= */
  function dropHasFiles(ev) {
    var dt = ev && ev.dataTransfer; if (!dt) return false; var types = dt.types; if (!types) return !!(dt.files && dt.files.length);
    for (var i = 0; i < types.length; i++) { if (types[i] === 'Files') return true; }
    return false; }
  function relFromDroppedFile(f) {
    var raw = ''; try { raw = f.path || f.webkitRelativePath || ''; } catch (e) { raw = ''; }
    if (!raw) return ''; var full = String(raw).replace(/\\/g, '/'); var root = String((state.vault && state.vault.root) || '').replace(/\\/g, '/').replace(/\/+$/, ''); if (!root) return '';
    if (full.toLowerCase().indexOf(root.toLowerCase() + '/') !== 0) return ''; return full.slice(root.length + 1); }
  function initDrop() {
    var veil = $id('drop-veil'), depth = 0;
    function show(onOff) {
      if (!veil) return; veil.hidden = !onOff;
      D.body.classList.toggle('is-dropping', onOff); }
    on(D, 'dragenter', function (ev) { if (!dropHasFiles(ev)) return; ev.preventDefault(); depth++; show(true); });
    on(D, 'dragover', function (ev) {
      if (!dropHasFiles(ev)) return; ev.preventDefault(); if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy'; });
    on(D, 'dragleave', function (ev) {
      if (!dropHasFiles(ev)) return; depth = Math.max(0, depth - 1); if (!depth) show(false); });
    on(D, 'drop', async function (ev) {
      if (!dropHasFiles(ev)) return; ev.preventDefault(); depth = 0; show(false); var files = Array.prototype.slice.call((ev.dataTransfer && ev.dataTransfer.files) || []);
      if (!files.length) { setStatus('没拿到文件', 'warn'); return; }
      var f = files[0], name = f.name || ''; if (!/\.md$/i.test(name)) { setStatus('只支持 .md 文件：' + (name || '?'), 'err'); return; }
      var rel = relFromDroppedFile(f); if (rel) { await openFile(rel); return; }
      /* WebView2 拿不到绝对路径：退回按文件名在 vault 里找 */
      var list = await ensureFileIndex(false); var hits = (list || []).filter(function (p) { return baseName(p) === name; });
      if (hits.length === 1) { setStatus('按文件名匹配到 ' + hits[0], 'ok'); await openFile(hits[0]); return; }
      if (hits.length > 1) { pickFile(hits); return; }
      setStatus('不在当前文件夹内：' + (name || '?'), 'err'); }); }
  /* ================= 22. 标签循环 / 树右键 ================= */
  function cycleTab(dir) {
    if (!state.tabs.length) { setStatus('没有打开的标签', 'warn'); return; }
    if (state.tabs.length === 1) { activateTab(state.tabs[0]); return; }
    var i = state.tabs.indexOf(state.active); if (i < 0) i = 0; var next = state.tabs[(i + dir + state.tabs.length) % state.tabs.length]; activateTab(next);
    setStatus('切换到 ' + next.title); }
  function treeContextMenu(ev, node) {
    ev.preventDefault(); ev.stopPropagation(); var dir = node.isDir ? node.path : parentOf(node.path); var items = [
      { label: '新建笔记…', hint: dir ? dir + '/' : '根目录', run: function () { newNote(dir); } },
      { label: '新建文件夹…', hint: dir ? dir + '/' : '根目录', run: function () { newFolder(dir); } },
      { sep: true }
    ]; if (!node.isDir) {
      items.push({ label: '打开', hint: 'Enter 也能开', run: function () { openFile(node.path); } }); items.push({ label: '重命名 / 移动…', hint: 'file.move', run: function () { moveEntry(node); } });
      items.push({ label: '复制相对路径', run: function () { copyText(node.path); } }); }
    items.push({ label: '在资源管理器中显示', run: function () { api('file.reveal', { path: node.path }); } });
    showMenu(ev.clientX, ev.clientY, items); }
  /* ================= 23. 启动 ================= */
  /* 配置回灌：老键 + A 的新 ui.* 键（新键优先） */
  function absorbConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return; var num = function (v) { return typeof v === 'number' && isFinite(v); };
    if (cfg.theme === 'dark' || cfg.theme === 'light' || cfg.theme === 'auto') state.theme = cfg.theme; if (num(cfg.sidebarWidth)) state.sidebarWidth = clamp(cfg.sidebarWidth, 180, 480);
    /* 老配置/宿主可能存成像素（>1），这种值一律忽略，别让它把分栏顶成 0.75 */
    if (num(cfg.splitRatio) && cfg.splitRatio > 0 && cfg.splitRatio < 1) state.splitRatio = clamp(cfg.splitRatio, 0.2, 0.8);
    if (num(cfg.fontSize)) state.fontSize = clamp(Math.round(cfg.fontSize), 14, 20); if (num(cfg.measureWidth)) state.measure = clamp(Math.round(cfg.measureWidth), 600, 1000);
    if (num(cfg['ui.fontSize'])) state.fontSize = clamp(Math.round(cfg['ui.fontSize']), 14, 20); if (num(cfg['ui.lineWidth'])) state.measure = clamp(Math.round(cfg['ui.lineWidth']), 600, 1000);
    if (cfg['ui.theme'] === 'dark' || cfg['ui.theme'] === 'light' || cfg['ui.theme'] === 'auto') state.theme = cfg['ui.theme'];
    if (num(cfg['ui.sidebarW'])) state.sidebarWidth = clamp(Math.round(cfg['ui.sidebarW']), 180, 480);
    if (num(cfg['ui.split']) && cfg['ui.split'] > 0 && cfg['ui.split'] < 1) state.splitRatio = clamp(cfg['ui.split'], 0.2, 0.8); if (cfg.sidebarVisible === false) state.sidebarPref = false; }
  /* 拿到 vault 根后再喂给 C：图片相对路径 + 第二虚拟主机（B1：不再重复 mount） */
  function configurePreview() {
    if (!state.previewReady || !W.Preview) return; try {
      if (typeof W.Preview.configure === 'function') {
        W.Preview.configure({ vaultRoot: (state.vault && state.vault.root) || '', vaultHost: 'https://vault.local/' });
      } else if (typeof W.Preview.mount === 'function') {
        W.Preview.mount($id('preview-host'), { vaultRoot: (state.vault && state.vault.root) || '', theme: state.themeResolved }); }
    } catch (e) { console.warn('[mdreader] Preview 配置失败', e); } }
  function bindTopbar() {
    var themeBtn = $id('btn-theme'); on(themeBtn, 'click', function () { state.theme = state.themeResolved === 'dark' ? 'light' : 'dark'; applyTheme(true); });
    on(themeBtn, 'dblclick', function () { state.theme = 'auto'; applyTheme(true); setStatus('主题跟随系统'); }); var sbtn = $id('btn-sidebar');
    attr(sbtn, 'aria-expanded', sidebarHidden() ? 'false' : 'true'); on(sbtn, 'click', function () { toggleSidebar(); }); on($id('btn-writable'), 'click', toggleWritable); var moreBtn = $id('btn-more');
    on(moreBtn, 'click', function (ev) {
      ev.stopPropagation(); if (moreBtn.getAttribute('aria-expanded') === 'true') { closeMenu(true); return; }
      openMoreMenu(moreBtn); moreBtn.setAttribute('aria-expanded', 'true'); }); var vaultName = $id('vault-name'); if (vaultName) {
      on(vaultName, 'click', function () { openPalette(); }); vaultName.tabIndex = 0; vaultName.setAttribute('role', 'button');
      on(vaultName, 'keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openPalette(); } }); }
    var stabs = $$('.stab', $id('sidebar-tabs'));
    stabs.forEach(function (b) {
      b.tabIndex = b.classList.contains('is-active') ? 0 : -1; on(b, 'click', function () { setSidebarTab(b.dataset.tab); });
      on(b, 'keydown', function (ev) {
        var idx = stabs.indexOf(b), nextIdx = -1; if (ev.key === 'ArrowRight') nextIdx = (idx + 1) % stabs.length;
        else if (ev.key === 'ArrowLeft') nextIdx = (idx - 1 + stabs.length) % stabs.length; else if (ev.key === 'Home') nextIdx = 0; else if (ev.key === 'End') nextIdx = stabs.length - 1;
        if (nextIdx < 0) return; ev.preventDefault(); stabs[nextIdx].focus();
        setSidebarTab(stabs[nextIdx].dataset.tab); }); }); }
  function initMediaQuery() {
    try {
      var mq = W.matchMedia('(prefers-color-scheme: dark)'); var onChange = function () { if (state.theme === 'auto') applyTheme(false); };
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange); else if (typeof mq.addListener === 'function') mq.addListener(onChange);
    } catch (e) { /* 忽略 */ } }
  function initResizeWatch() {
    var onResize = debounce(function () { syncViewportMode(); }, 100); on(W, 'resize', onResize); on(W, 'orientationchange', onResize); if (typeof ResizeObserver === 'function') {
      try { new ResizeObserver(debounce(function () { syncViewportMode(); }, 100)).observe($id('app')); } catch (e) { /* 忽略 */ } } }
  /* 启动：本地绑定同步做完 → 4 个 IPC 同一 tick 并发发出（不串行 await）
     → 关键的 config/vault 先落地 → stats/tags 这类非关键结果放 requestIdleCallback */
  function boot() {
    var t0 = now(); perf('boot.start'); cacheKeyEls(); setupPreview(); bindTopbar(); bindSettings(); bindPalette(); initResizers(); initShortcuts(); initPreviewClicks(); initDrop(); initMediaQuery();
    initResizeWatch(); initPasteGuard(); state.writable = false; applyWritable(); replaceHint(); setBacklinks(null, [], false); perf('bindings'); var pCfg = api('app.config', {});
    var pInfo = api('vault.info', {}); var pStats = api('index.stats', {}); var pTags = api('index.tags', {}); perf('ipc.dispatched', t0);
    pCfg.then(function (res) {
      if (res && res.ok && res.data && typeof res.data === 'object') absorbConfig(res.data); applyTheme(false); applyReadingPrefs(); state.autoCollapsed = W.innerWidth <= 900;
      state.userCollapsed = false; applyLayout(); if (state.sidebarPref === false && !state.autoCollapsed) { state.userCollapsed = true; applySidebar(); }
      perf('config.applied', t0); });
    pInfo.then(function (res) {
      if (res && res.ok && res.data) {
        state.vault = res.data; state.writable = res.data.writable === true; state.singleFile = res.data.singleFile === true;
      } else {
        state.vault = { name: '未连接宿主', root: '', fileCount: 0, writable: false }; state.writable = false;
        setStatus('宿主未就绪，侧栏显示的是 demo 数据', 'warn'); }
      applyTopbar(); applyWritable(); configurePreview(); applySingleFileMode(); setSidebarTab('tree'); perf('vault.ready', t0); perf('boot.end', t0); });
    idle(function () {
      pStats.then(function (res) { if (res && res.ok) applyStats(res.data); }); pTags.then(function (res) { if (res && res.ok) state.tagsCache = res.data || []; });
      perf('idle.stats-tags'); }); }
  on(W, 'error', function (e) {
    try { setStatus('脚本错误：' + (e.message || ''), 'err'); } catch (x) { /* 忽略 */ } });
  on(W, 'unhandledrejection', function (e) {
    try {
      var r = e && e.reason; setStatus('未处理的异步错误：' + (r && r.message ? r.message : r), 'err'); } catch (x) { /* 忽略 */ } });
  /* A2 兜底：没走宿主握手（如进程被杀/崩溃）时，beforeunload/pagehide 里尽量把改动发出去 */
  function flushBestEffort() {
    scheduleSave.cancel(); if (!state.writable) return;
    state.tabs.forEach(function (t) {
      if (!t.dirty) return;
      var content = (t === state.active) ? editorValue() : t.content;
      try { api('file.write', { path: t.path, content: content, baseMtime: t.mtime }); } catch (e) { /* 忽略 */ } }); }
  on(W, 'beforeunload', flushBestEffort); on(W, 'pagehide', flushBestEffort);
  /* 供 D / 调试用，不参与契约 */
  W.mdreaderShell = {
    state: state,
    openFile: openFile,
    openWikilink: openWikilink,
    saveActive: saveActive,
    flushAll: flushAll,
    prefs: {
      set: setUiPref,
      apply: applyUiValue,
      get: function () { return { fontSize: state.fontSize, measure: state.measure, theme: state.theme }; } },
    simulateHostEvent: handleHostEvent,
    perf: perfMarks,
    ensureEditor: ensureEditor }; if (D.readyState === 'loading') on(D, 'DOMContentLoaded', boot); else boot(); })();
