/* mdreader — 编辑器层 (D)
 * 依赖: assets/vendor/codemirror/cm.js (暴露 window.CM)；缺失时退化为 textarea
 * 契约: window.Editor = { mount, load, getValue, focus, setTheme }
 * 扩展: setReadOnly / destroy / path / gotoLine / onWikilinkClick / onDropImage / onLargeFile / isLargeFile
 */
(function () {
  'use strict';
  var CM = window.CM || null;
  // ---- 内部状态 ----
  var host = null, view = null, ta = null;      // 容器 / CM EditorView / 降级 textarea
  var opts = {};                                // { onChange, onSave, onScroll, 三个 onXxx }
  var themeName = 'light', readOnly = false, curPath = null;
  var lastValue = '', pendingChange = false, largeMode = false;
  var themeConf = null, roConf = null, langConf = null; // langConf: 大文件模式整体卸掉
  var onWikilink = null, onDropImage = null, onLargeFile = null;
  var LARGE_BYTES = 2 * 1024 * 1024;   // 大文件阈值：UTF-8 字节（与 preview 的 byteLen/BIG_DOC 同口径）
  var LARGE_LIMIT = LARGE_BYTES;       // 对 onLargeFile.limit 上报的同一个数，不许另起一份
  // 每个 UTF-16 码元最多编成 3 字节（代理对 2 码元 4 字节），故长度 ≤ 2MB/3 时字节数必然 ≤ 2MB：
  // 小文件直接跳过 TextEncoder，只有真正可能超限的才花编码成本。
  var BYTE_MIN_LEN = Math.floor(LARGE_BYTES / 3);
  var fenceKickTimer = null;
  function safe(fn, arg) {
    if (typeof fn !== 'function') return;
    try { fn(arg); } catch (e) { console.error('[Editor] callback error:', e); }
  }
  // 尾部节流: 首次立即执行, 窗口内后续调用合并到尾部
  function throttle(fn, ms) {
    var last = 0, timer = null, queued = null;
    return function (arg) {
      queued = arg;
      var wait = ms - (Date.now() - last);
      if (wait <= 0) { last = Date.now(); var a = queued; queued = null; fn(a); }
      else if (!timer) timer = setTimeout(function () {
        timer = null; last = Date.now();
        var b = queued; queued = null;
        if (b !== null) fn(b);
      }, wait);
    };
  }

  // ---- 主题 ----
  var PAL = {
    dark: {
      bg: '#1b1c1f', fg: '#d5d7dc', caret: '#7aa2f7', sel: '#2f4a7a', active: '#20222a', panel: '#232630',
      border: '#3a3f4b', btn: '#2e3340', btnFg: '#cfd3db', heading: '#8ab4f8', link: '#7dcfff', url: '#79a8f0',
      code: '#e0af68', quote: '#8b93a1', marker: '#5b6371', strong: '#f0f1f3', em: '#c8ccd4', codeKw: '#c678dd',
      codeStr: '#98c379', codeNum: '#d19a66', codeCom: '#6b7280', codeFn: '#61afef', codeType: '#e5c07b', codeOp: '#56b6c2'
    },
    light: {
      bg: '#fcfcfc', fg: '#26282d', caret: '#1a73e8', sel: '#cfe3ff', active: '#f3f6fb', panel: '#f5f7fb',
      border: '#dde2ea', btn: '#e9edf4', btnFg: '#33383f', heading: '#1a4fa0', link: '#0b64b8', url: '#0b64b8',
      code: '#a3540b', quote: '#6b7280', marker: '#a6adba', strong: '#111316', em: '#3c4149', codeKw: '#a626a4',
      codeStr: '#50a14f', codeNum: '#986801', codeCom: '#a0a1a7', codeFn: '#4078f2', codeType: '#c18401', codeOp: '#0184bc'
    }
  };
  function palette(kind) { return PAL[kind === 'dark' ? 'dark' : 'light']; }
  function highlightStyle(kind) {
    var p = palette(kind), t = CM.tags;
    var rules = [
      { tag: t.heading1, color: p.heading, fontWeight: '700', fontSize: '1.5em' }, { tag: t.heading2, color: p.heading, fontWeight: '700', fontSize: '1.3em' },
      { tag: t.heading3, color: p.heading, fontWeight: '700', fontSize: '1.15em' }, { tag: [t.heading4, t.heading5, t.heading6], color: p.heading, fontWeight: '700' },
      { tag: t.strong, color: p.strong, fontWeight: '700' }, { tag: t.emphasis, color: p.em, fontStyle: 'italic' },
      { tag: t.strikethrough, textDecoration: 'line-through', color: p.quote }, { tag: t.link, color: p.link, textDecoration: 'underline' },
      { tag: t.url, color: p.url }, { tag: [t.monospace, t.labelName], color: p.code, fontFamily: 'Consolas, "Cascadia Mono", monospace' },
      { tag: t.quote, color: p.quote, fontStyle: 'italic' }, { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: p.marker },
      { tag: t.list, color: p.link }
    ];
    // 围栏代码块 token（fenceStyle 复用同一份 style）
    if (t.keyword) rules.push(
      { tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword], color: p.codeKw }, { tag: [t.string, t.special(t.string), t.regexp], color: p.codeStr },
      { tag: [t.number, t.bool, t.null, t.atom], color: p.codeNum }, { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: p.codeCom, fontStyle: 'italic' },
      { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], color: p.codeFn }, { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], color: p.codeType },
      { tag: [t.operator, t.punctuation, t.derefOperator], color: p.codeOp }, { tag: [t.tagName, t.angleBracket], color: p.codeKw },
      { tag: [t.attributeName], color: p.codeType }, { tag: [t.attributeValue, t.propertyName], color: p.codeStr },
      { tag: [t.definition(t.variableName), t.definition(t.propertyName), t.special(t.variableName)], color: p.codeFn }
    );
    return CM.HighlightStyle.define(rules);
  }
  function viewTheme(kind) {
    var p = palette(kind), dark = kind === 'dark', style = highlightStyle(kind);
    var css = {
      '&': { height: '100%', backgroundColor: p.bg, color: p.fg, fontSize: '15px' }, '&.cm-focused': { outline: 'none' },
      '.cm-scroller': {
        fontFamily: '"Source Han Sans SC", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif',
        lineHeight: '1.75', padding: '18px 0 18px 0', overflow: 'auto'
      },
      '.cm-content': { padding: '0 32px', caretColor: p.caret, maxWidth: '980px', margin: '0 auto' },
      // 键盘进入编辑区必须有可见焦点环（contentDOM 已设 tabindex=0，见 createState）
      '.cm-content:focus-visible': { outline: '2px solid ' + p.caret, outlineOffset: '-2px' },
      '.cm-line': { padding: '0' }, '.cm-gutters': { display: 'none' },   // 散文编辑不要行号
      '.cm-activeLine': { backgroundColor: p.active }, '.cm-activeLineGutter': { backgroundColor: p.active },
      '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': { backgroundColor: p.sel }, '.cm-cursor, .cm-dropCursor': { borderLeftColor: p.caret, borderLeftWidth: '2px' },
      '.cm-panels': { backgroundColor: p.panel, color: p.fg, borderColor: p.border }, '.cm-panels.cm-panels-top': { borderBottom: '1px solid ' + p.border },
      '.cm-panels.cm-panels-bottom': { borderTop: '1px solid ' + p.border }, '.cm-search': { padding: '6px 8px', fontFamily: 'inherit', fontSize: '13px' },
      '.cm-search input, .cm-search button, .cm-search label': { fontSize: '13px' },
      '.cm-search input': { backgroundColor: p.bg, color: p.fg, border: '1px solid ' + p.border, borderRadius: '4px', padding: '3px 6px', marginRight: '4px', outline: 'none' },
      '.cm-search button': { backgroundColor: p.btn, color: p.btnFg, border: '1px solid ' + p.border, borderRadius: '4px', padding: '3px 8px', marginRight: '4px', cursor: 'pointer' },
      '.cm-searchMatch': { backgroundColor: dark ? '#5f4a1a' : '#ffe9a8', outline: '1px solid ' + p.marker }, '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: dark ? '#8a6a1f' : '#ffd66b' },
      '.cm-selectionMatch': { backgroundColor: dark ? '#2b3a4d' : '#e6f0ff' }, '.cm-matchingBracket': { backgroundColor: dark ? '#2b3a4d' : '#e6f0ff', outline: '1px solid ' + p.border },
      '.cm-tooltip': { backgroundColor: p.panel, color: p.fg, border: '1px solid ' + p.border }, '.cm-placeholder': { color: p.marker }
    };
    // 同一份 HighlightStyle 供围栏自绘高亮复用
    return [CM.EditorView.theme(css, { dark: dark }), CM.syntaxHighlighting(style), CM.fenceStyle.of(style)];
  }
  // 语言支持 + 围栏高亮；大文件模式整体卸掉（markdown() 一并关闭，省解析开销）
  function langExts() {
    if (largeMode) return [];
    return [CM.markdown(), CM.fenceHighlight || [],   // 围栏自绘高亮（替代 parseCode 嵌套失效）
      CM.fenceLangs ? CM.fenceLangs.of(CM.LANGUAGES || []) : []];
  }

  // ---- 变更上报 / 只读扩展 ----
  function emitChange() {
    if (!view) return;
    pendingChange = false;
    lastValue = view.state.doc.toString();
    safe(opts.onChange, lastValue);
  }
  function doSave() { safe(opts.onSave, curPath); }
  function readOnlyExt() { return readOnly ? [CM.EditorState.readOnly.of(true), CM.EditorView.editable.of(false)] : []; }

  // ---- 状态构造 ----
  function createState(doc) {
    return CM.EditorState.create({
      doc: doc || '',
      extensions: [
        CM.proseSetup, langConf.of(langExts()), CM.EditorView.lineWrapping,
        // contentDOM 默认为 -1 → 键盘 Tab 永远进不来；只读态也要能聚焦（可读、可选中）
        CM.EditorView.contentAttributes.of({ spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off',
          'data-gramm': 'false', tabindex: '0', role: 'textbox', 'aria-multiline': 'true' }),
        themeConf.of(viewTheme(themeName)), roConf.of(readOnlyExt()),
        CM.keymap.of([
          { key: 'Mod-s', preventDefault: true, run: function () { doSave(); return true; } },
          { key: 'Mod-h', preventDefault: true, run: function (v) { return openReplacePanel(v); } }
        ]),
        CM.EditorView.updateListener.of(function (u) {
          if (!u.docChanged) return;
          if (u.view.composing) { pendingChange = true; return; } // 输入法组合中不报，结束后补发
          emitChange();
        }),
        CM.EditorView.domEventHandlers({
          mousedown: function (e, v) {   // Ctrl/Cmd+点击 wikilink
            if (e.button !== 0 || !(e.ctrlKey || e.metaKey) || e.altKey) return false;
            var pos = null;
            try { pos = v.posAtCoords({ x: e.clientX, y: e.clientY }); } catch (err) {}
            var info = pos == null ? null : wikilinkAt(v.state, pos);
            if (!info) return false;
            e.preventDefault();
            safe(onWikilink, { target: info.target, anchor: info.anchor, alias: info.alias, path: curPath });
            return true;
          },
          // Chromium 里最终事务可能晚于 compositionend 到达；下一拍兜底
          compositionend: function () {
            setTimeout(function () { if (pendingChange && view && !view.composing) emitChange(); }, 0);
            return false;
          },
          scroll: onScrollThrottled
        })
      ]
    });
  }

  // ---- 查找替换：面板常驻替换框，Mod-h 直接聚焦它 ----
  function openReplacePanel(v) {
    try { CM.openSearchPanel(v); } catch (e) { return false; }
    var focusReplace = function () {
      if (!v || !v.dom) return;
      var f = v.dom.querySelector('.cm-search input[name=replace]') ||
              v.dom.querySelector('.cm-search input[name=search]');
      if (f) { f.focus(); try { f.select(); } catch (e2) {} }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusReplace);
    setTimeout(focusReplace, 0);
    return true;
  }

  // ---- wikilink：行内取 [[...]]，剥掉 |别名 和 #锚点 ----
  var LINK_RE = /\[\[([^\[\]\n]+?)\]\]/g;
  function parseWikilink(inner) {
    var s = String(inner == null ? '' : inner), alias = null, anchor = null, bar = s.indexOf('|');
    if (bar >= 0) { alias = s.slice(bar + 1).trim(); s = s.slice(0, bar); }
    var hash = s.indexOf('#');
    if (hash >= 0) { anchor = s.slice(hash + 1).trim() || null; s = s.slice(0, hash); }
    return { target: s.trim(), anchor: anchor, alias: alias, raw: inner };
  }
  function wikilinkAt(state, pos) {
    var line = state.doc.lineAt(pos), m;
    LINK_RE.lastIndex = 0;
    while ((m = LINK_RE.exec(line.text))) {
      var start = line.from + m.index;
      if (pos >= start && pos <= start + m[0].length) return parseWikilink(m[1]);
    }
    return null;
  }

  // ---- Tab / Shift+Tab：只在列表 / 代码 / 引用上下文里动手 ----
  var LIST_RE = /^\s*([-*+]|\d+[.)])\s/, FENCE_RE = /^\s*(```|~~~)/,
    QUOTE_RE = /^\s*>/, INDENT_CODE_RE = /^\s{4,}\S/;
  function indentContextFor(state) {
    var doc = state.doc, sel = state.selection.main;
    var first = doc.lineAt(sel.from).number, last = doc.lineAt(sel.to).number, fence = false;
    for (var n = 1; n <= last; n++) {
      var text = doc.line(n).text, isFence = FENCE_RE.test(text);
      if (n < first) { if (isFence) fence = !fence; continue; }
      if (fence || isFence) return true;
      if (LIST_RE.test(text) || QUOTE_RE.test(text) || INDENT_CODE_RE.test(text)) return true;
    }
    return false;
  }
  // 缩进 / 反缩进：每行行首加 2 空格，或去掉 1 个 tab / 最多 2 个空格
  function changeIndent(v, out) {
    var state = v.state, sel = state.selection, doc = state.doc, changes = [], seen = {};
    sel.ranges.forEach(function (r) {
      if (!out && r.empty) { changes.push({ from: r.head, insert: '  ' }); return; }
      var a = doc.lineAt(r.from).number, b = doc.lineAt(r.to).number;
      for (var n = a; n <= b; n++) {
        if (seen[n]) continue;
        seen[n] = 1;
        var line = doc.line(n);
        if (!out) { changes.push({ from: line.from, insert: '  ' }); continue; }
        var m = /^(\t| {1,2})/.exec(line.text);
        if (m) changes.push({ from: line.from, to: line.from + m[1].length });
      }
    });
    if (!changes.length) return false;
    if (out) { v.dispatch({ changes: changes, userEvent: 'delete.dedent' }); return true; }
    var one = sel.ranges.length === 1 && sel.main.empty;
    v.dispatch({ changes: changes, selection: one ? { anchor: sel.main.head + 2 } : undefined, userEvent: 'input.indent' });
    return true;
  }
  // 捕获阶段拦 Tab：缩进上下文自己处理，其余 stopPropagation 让原生焦点行为生效
  function onTabKeydown(e) {
    if (e.key !== 'Tab' || e.ctrlKey || e.altKey || e.metaKey) return;
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
    if (t && t.closest && t.closest('.cm-panel')) return; // 面板内 Tab 走原生焦点切换
    if (!view || readOnly || !indentContextFor(view.state)) {
      e.stopPropagation();   // 别让 CM 的 indentWithTab 劫持 Tab；不 preventDefault → 浏览器切焦点
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    changeIndent(view, !!e.shiftKey);
  }

  // ---- 拖入图片 ----
  function isImageFile(f) {
    if (!f) return false;
    if (f.type && /^image\//i.test(f.type)) return true;
    return /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(f.name || '');
  }
  function droppedImages(dt) {
    var out = [];
    if (!dt || !dt.files) return out;
    for (var i = 0; i < dt.files.length; i++) if (isImageFile(dt.files[i])) out.push(dt.files[i]);
    return out;
  }
  function hasFileDrag(dt) {
    if (!dt || !dt.types) return false;
    for (var i = 0; i < dt.types.length; i++) if (dt.types[i] === 'Files') return true;
    return false;
  }
  function insertAt(v, pos, text) {
    if (readOnly || typeof text !== 'string' || !text) return;
    v.dispatch({ changes: { from: pos, insert: text }, selection: { anchor: pos + text.length },
      userEvent: 'input.drop', scrollIntoView: true });
    v.focus();
  }
  // 降级 textarea 的插入：按当前选区替换并补发 onChange
  function putFallback(s) {
    if (readOnly || typeof s !== 'string' || !ta) return;
    var start = ta.selectionStart, end = ta.selectionEnd;
    ta.value = ta.value.slice(0, start) + s + ta.value.slice(end);
    ta.selectionStart = ta.selectionEnd = start + s.length;
    lastValue = ta.value;
    safe(opts.onChange, lastValue);
  }
  // 统一入口：返回 true 表示自己吃掉了 drop
  function handleDropImages(e, v) {
    if (!hasFileDrag(e.dataTransfer)) return false; // 纯文本拖拽交回 CM
    e.preventDefault();
    e.stopPropagation();
    var imgs = droppedImages(e.dataTransfer);
    if (!imgs.length || !onDropImage) return true;  // 非图片文件也吃掉，别让浏览器直接打开
    var pos = null;
    if (v) { try { pos = v.posAtCoords({ x: e.clientX, y: e.clientY }); } catch (err) {} }
    if (pos == null) pos = v ? v.state.selection.main.head : (ta ? ta.selectionStart : 0);
    var res, put = v ? function (s) { insertAt(v, pos, s); } : putFallback;
    try { res = onDropImage({ files: imgs, pos: pos, path: curPath }); }
    catch (err2) { console.error('[Editor] onDropImage error:', err2); return true; }
    if (typeof res === 'string') put(res);
    else if (res && typeof res.then === 'function') {
      res.then(put).catch(function (err3) { if (v) console.error('[Editor] onDropImage async error:', err3); });
    }
    return true;
  }
  function wireDropzone(dom) {
    dom.addEventListener('dragover', function (e) {
      if (!hasFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      try { e.dataTransfer.dropEffect = 'copy'; } catch (err) {}
    }, true);
    dom.addEventListener('drop', function (e) { handleDropImages(e, view); }, true);
  }

  // ---- 大文件模式：按 UTF-8 字节判（与 preview 同口径），状态翻转才通知（外壳据此点亮/清空状态栏） ----
  function utf8Bytes(s) {                      // 单位：字节。TextEncoder 优先，退化用 Blob
    if (!s) return 0;
    if (typeof TextEncoder === 'function') return new TextEncoder().encode(s).length;
    try { return new Blob([s]).size; } catch (e) { return s.length * 3; }
  }
  function isLargeContent(content) {
    if (!content || content.length <= BYTE_MIN_LEN) return false; // 必然 ≤ 2MB，不必编码
    return utf8Bytes(content) > LARGE_BYTES;  // 边界同 preview：严格大于才算大文档
  }
  function notifyLarge(active, bytes) {
    safe(onLargeFile, { active: !!active, size: bytes || 0, limit: LARGE_LIMIT,
      message: active ? '大文件模式' : null });
  }
  function applyMaybeLarge(content) {
    var isLarge = isLargeContent(content);
    if (isLarge === largeMode) return largeMode;  // 未翻转：不重算字节、不重复上报
    largeMode = isLarge;
    notifyLarge(isLarge, utf8Bytes(content || '')); // size 一律是字节数
    return largeMode;
  }

  // ---- 滚动节流上报 ----
  var onScrollThrottled = throttle(function () {
    if (!view) return;
    var sc = view.scrollDOM;
    safe(opts.onScroll, {
      scrollTop: sc.scrollTop, scrollHeight: sc.scrollHeight, clientHeight: sc.clientHeight,
      ratio: sc.scrollHeight > sc.clientHeight ? sc.scrollTop / (sc.scrollHeight - sc.clientHeight) : 0
    });
  }, 100);

  // ---- 降级: textarea ----
  function applyFallbackTheme() {
    if (!ta) return;
    var p = palette(themeName);
    ta.style.backgroundColor = p.bg;
    ta.style.color = p.fg;
  }
  // 降级 textarea 的焦点环：内联样式无法表达 :focus-visible，注入一条规则（只在本层，不动 style.css）
  function ensureFallbackStyle() {
    if (document.getElementById('md-editor-fallback-style')) return;
    var st = document.createElement('style');
    st.id = 'md-editor-fallback-style';
    st.textContent = '.editor-fallback:focus-visible{outline:2px solid var(--focus,#1c5f8d);outline-offset:-2px}';
    (document.head || document.documentElement).appendChild(st);
  }
  function mountTextarea(el) {
    ta = document.createElement('textarea');
    ta.className = 'editor-fallback';
    ta.spellcheck = false;
    ta.style.cssText = [
      'width:100%', 'height:100%', 'box-sizing:border-box', 'resize:none', 'border:none',
      'padding:18px 32px', 'font-size:15px', 'line-height:1.75', 'overflow:auto', 'tab-size:4',
      'font-family:"Microsoft YaHei UI",system-ui,sans-serif'
    ].join(';');
    ensureFallbackStyle();
    ta.addEventListener('input', function () {
      if (ta.__composing) { pendingChange = true; return; } // 输入法组合中不上报
      pendingChange = false;
      lastValue = ta.value;
      safe(opts.onChange, lastValue);
    });
    ta.addEventListener('compositionstart', function () { ta.__composing = true; });
    ta.addEventListener('compositionend', function () {
      ta.__composing = false;
      setTimeout(function () {
        if (pendingChange) { pendingChange = false; lastValue = ta.value; safe(opts.onChange, lastValue); }
      }, 0);
    });
    ta.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) { e.preventDefault(); doSave(); }
    });
    ta.addEventListener('scroll', function () { onScrollThrottled({}); }, { passive: true });
    applyFallbackTheme();
    el.appendChild(ta);
    return ta;
  }
  // 围栏高亮刷新（文档 load 后语法树可能还没建完）
  function scheduleFenceRefresh() {
    if (!CM || !CM.fenceRefresh) return;
    var kick = function () {
      if (!view) return;
      try { view.dispatch({ effects: CM.fenceRefresh.of(null) }); } catch (e) {}
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(kick);
    if (fenceKickTimer) clearTimeout(fenceKickTimer);
    fenceKickTimer = setTimeout(kick, 120);
  }
  function clampPos(pos, len) {   // 位置 clamp 到 [0, len]
    var n = parseInt(pos, 10);
    if (!isFinite(n) || n < 0) n = 0;
    return n > len ? len : n;
  }
  // 降级 textarea 用：第 n 行行首的字符偏移
  function posOfLine(text, n) {
    var idx = 0, line = 1;
    while (line < n) {
      var next = text.indexOf('\n', idx);
      if (next < 0) break;
      idx = next + 1;
      line++;
    }
    return idx;
  }

  // ---- 对外 API ----
  var Editor = {
    /** 挂载。el 为 #editor-host；CM 缺失时退化为 textarea，不抛异常 */
    mount: function (el, options) {
      if (!el || !el.appendChild) { console.error('[Editor] mount: 无效宿主元素'); return; }
      host = el;
      opts = options || {};
      // 回调也可通过 Editor.onXxx 事后注册
      if (typeof opts.onWikilinkClick === 'function') onWikilink = opts.onWikilinkClick;
      if (typeof opts.onDropImage === 'function') onDropImage = opts.onDropImage;
      if (typeof opts.onLargeFile === 'function') onLargeFile = opts.onLargeFile;
      el.innerHTML = '';
      var fallback = function () {   // 退化路径：清空容器 → textarea → 拖拽
        view = null; el.innerHTML = ''; mountTextarea(el); wireDropzone(ta);
      };
      if (!CM || !CM.EditorView) {
        console.warn('[Editor] window.CM 缺失，退化为 textarea 纯文本编辑');
        fallback();
        applyMaybeLarge(lastValue || '');
        return;
      }
      try {
        themeConf = new CM.Compartment();
        roConf = new CM.Compartment();
        langConf = new CM.Compartment();
        applyMaybeLarge(lastValue || '');
        view = new CM.EditorView({ state: createState(lastValue || ''), parent: el });
        // 点击空白处聚焦
        view.dom.addEventListener('mousedown', function (e) {
          if (e.target === view.dom) { e.preventDefault(); view.focus(); }
        });
        view.dom.addEventListener('keydown', onTabKeydown, true); // Tab 缩进（捕获阶段）
        wireDropzone(view.dom);
      } catch (e) {
        console.error('[Editor] CodeMirror 初始化失败，退化为 textarea:', e);
        fallback();
      }
    },
    /* 载入文档。新建 state 重置 undo 历史。
     * 不传 opts → 旧行为：滚到顶、光标 0。
     * opts.preserveScroll → 等一帧再恢复滚动（CM 测量会覆盖同步赋值）。
     * opts.preserveCursor:{anchor,head} → 光标/选区恢复（按新文档长度 clamp）。 */
    load: function (path, content, lo) {
      lo = lo || {};
      curPath = path || null;
      lastValue = content == null ? '' : String(content);
      pendingChange = false;
      applyMaybeLarge(lastValue);
      var wantScroll = (typeof lo.preserveScroll === 'number' && isFinite(lo.preserveScroll))
        ? Math.max(0, lo.preserveScroll) : null;
      var wantCursor = lo.preserveCursor || null;
      if (ta) {
        ta.value = lastValue;
        if (wantScroll !== null) ta.scrollTop = wantScroll;
        if (wantCursor) try {
          ta.setSelectionRange(clampPos(wantCursor.anchor, ta.value.length), clampPos(wantCursor.head, ta.value.length));
        } catch (e) {}
        return;
      }
      if (!view) return;
      view.setState(createState(lastValue));
      var len = view.state.doc.length;
      if (wantCursor) {
        var anchor = clampPos(wantCursor.anchor, len);
        var head = (typeof wantCursor.head === 'number') ? clampPos(wantCursor.head, len) : anchor;
        view.dispatch({ selection: { anchor: anchor, head: head } });
      } else view.dispatch({ selection: { anchor: 0 } });
      if (wantScroll === null) view.scrollDOM.scrollTop = 0;
      else {
        // 重建 state 后 CM 会重新测量，同步赋值会被覆盖 → 等一帧再设
        var applyScroll = function () { if (view) view.scrollDOM.scrollTop = wantScroll; };
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(applyScroll);
        setTimeout(applyScroll, 32); // 双保险：视口尚未测量时再补一次
      }
      scheduleFenceRefresh();
    },
    /** 跳到第 line 行（1-based），滚到屏幕中间并把光标放到行首。搜索结果定位用。 */
    gotoLine: function (line) {
      var n = parseInt(line, 10);
      if (!isFinite(n)) return;
      if (ta) {
        n = Math.min(Math.max(n, 1), ta.value.split('\n').length);
        var lh = parseFloat(getComputedStyle(ta).lineHeight) || 24, at = posOfLine(ta.value, n);
        ta.scrollTop = Math.max(0, (n - 1) * lh - ta.clientHeight / 3);
        try { ta.setSelectionRange(at, at); } catch (e) {}
        ta.focus();
        return;
      }
      if (!view) return;
      var doc = view.state.doc, ln = Math.min(Math.max(n, 1), doc.lines), pos = doc.line(ln).from;
      view.dispatch({ selection: { anchor: pos, head: pos },
        effects: CM.EditorView.scrollIntoView(pos, { y: 'center' }) });
      view.focus();
    },
    getValue: function () { return ta ? ta.value : (view ? view.state.doc.toString() : (lastValue || '')); },
    focus: function () { if (ta) ta.focus(); else if (view) view.focus(); },
    /** 动态换主题，不重建文档、不丢 undo 历史（Compartment.reconfigure） */
    setTheme: function (name) {
      themeName = (name === 'dark') ? 'dark' : 'light';
      if (ta) { applyFallbackTheme(); return; }
      if (view && themeConf) view.dispatch({ effects: themeConf.reconfigure(viewTheme(themeName)) });
    },
    /** 只读切换（壳层 writable=false 时用） */
    setReadOnly: function (flag) {
      readOnly = !!flag;
      if (ta) { ta.readOnly = readOnly; return; }
      if (view && roConf) view.dispatch({ effects: roConf.reconfigure(readOnlyExt()) });
    },
    path: function () { return curPath; },
    isLargeFile: function () { return largeMode; },
    /* 回调注册：cb 非函数等价于注销 */
    onWikilinkClick: function (cb) { onWikilink = (typeof cb === 'function') ? cb : null; }, // cb({target, anchor, alias, path})
    onDropImage: function (cb) { onDropImage = (typeof cb === 'function') ? cb : null; },     // cb({files, pos, path}) → 文本或 Promise
    onLargeFile: function (cb) { onLargeFile = (typeof cb === 'function') ? cb : null; },     // cb({active, size, limit, message})
    /** 卸载（切 tab 销毁用） */
    destroy: function () {
      if (view) { try { view.destroy(); } catch (e) {} view = null; }
      if (ta) { if (ta.parentNode) ta.parentNode.removeChild(ta); ta = null; }
      if (host) host.innerHTML = '';
      host = null; opts = {}; curPath = null; lastValue = ''; pendingChange = false; largeMode = false;
    }
  };
  window.Editor = Editor;
  // 调试用（不参与契约）
  Object.defineProperty(Editor, 'view', { get: function () { return view; } });
  Object.defineProperty(Editor, 'isFallback', { get: function () { return !!ta; } });
})();
