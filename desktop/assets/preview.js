/* mdreader 渲染层 (C) — assets/preview.js
 * 暴露 window.Preview = { mount(el,opts), render(mdStr), setTheme('dark'|'light'),
 *   configure(opts), setBasePath(p), setImageResolver(fn), onWikilink, state }
 * 依赖全在 vendor/（运行时零网络）；任何库缺失都降级，绝不抛未捕获异常。
 * 排版（字号/行高/段距/标题字号）归 style.css；这里只写结构外观，颜色走 CSS 变量。
 * 安全：markdown-it html:true 的产物在插入 DOM 前统一过 sanitizeHtml()。
 * 阈值：>500KB 延迟 KaTeX/mermaid；>300KB 跳过高亮。
 */
(function () { 'use strict';
  var VENDOR = 'vendor/', BIG_DOC = 500 * 1024, HLJS_LIMIT = 300 * 1024; var S = {
    el: null, root: null, md: null, theme: 'dark', vaultRoot: null, vaultHost: null,
    basePath: '', imageResolver: null, seq: 0, mermaidTheme: null, libs: {}, pending: {} };
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function attrEsc(s) { return esc(s).replace(/'/g, '&#39;'); }
  function log() { try { console.warn.apply(console, ['[preview]'].concat([].slice.call(arguments))); } catch (e) { } }
  function byteLen(s) {                        // 阈值按 UTF-8 字节算（中文 3 字节/字）
    try { if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length; } catch (e) { }
    return s.length; }
  function loadCss(href, id) { var old = document.getElementById(id);
    if (old && old.getAttribute('href') === href) return Promise.resolve();
    return new Promise(function (resolve) { var l = old || document.createElement('link');
      l.id = id; l.rel = 'stylesheet'; l.href = href; l.onload = function () { resolve(); };
      l.onerror = function () { log('css 加载失败:', href); resolve(); };    // 降级：不 block
      if (old) l.setAttribute('href', href); else document.head.appendChild(l);
      setTimeout(resolve, 3000);                // 兜底，避免永远 pending
    }); }
  /** 注入 <script>：同 url 只加载一次；超时 reject（不让渲染永远吊住） */
  function loadScript(url, timeoutMs) {
    if (S.libs[url]) return Promise.resolve(S.libs[url]);
    if (S.pending[url]) return S.pending[url];
    S.pending[url] = new Promise(function (resolve, reject) {
      var done = false, timer = setTimeout(function () { if (done) return;
        done = true; delete S.pending[url]; reject(new Error('script 超时: ' + url));
      }, timeoutMs || 15000); var finish = function (ok, err) { if (done) return;
        done = true; clearTimeout(timer);
        if (ok) { S.libs[url] = true; resolve(); } else { delete S.pending[url]; reject(err); }
      }; var s = document.createElement('script'); s.src = url; s.async = true;
      s.onload = function () { finish(true); };
      s.onerror = function () { finish(false, new Error('script load failed: ' + url)); };
      document.head.appendChild(s); }); return S.pending[url]; }
  /* ---- HTML 消毒：只削"可执行面" ----
   * 删 script/style/iframe/object/embed/link/meta/base/template、所有 on*、srcdoc/formaction/autofocus，
   * 以及 href/src 等 URL 里不在白名单内的协议。template 必删：querySelectorAll 不穿透 .content，
   * 留着等于给 <template><img onerror> 开后门。遍历对 content/shadowRoot 再递归兜底。
   * URL 白名单：http/https/mailto/tel/file + 相对路径/锚点/协议相对；data: 只放 png/jpeg/gif/webp
   * （明确排除 data:image/svg+xml —— svg 内可带脚本）。其余协议（javascript:/vbscript:/ml: …）一律剥属性。
   * details/kbd/mark/figure/table 与 style 属性保留；style 里的 position:fixed 可画假界面，
   * 属基线已登记的已知限制（拿不到 webview 桥，读不到数据），不做二次清洗。 */
  var DROP_TAGS = { script: 1, style: 1, iframe: 1, object: 1, embed: 1, link: 1, meta: 1, base: 1, template: 1 };
  var DROP_ATTRS = { srcdoc: 1, formaction: 1, autofocus: 1 };
  var URL_ATTRS = { href: 1, src: 1, 'xlink:href': 1, action: 1, poster: 1, background: 1 };
  var SAFE_SCHEME_RE = /^(?:https?|mailto|tel|file):/i;
  var SAFE_DATA_RE = /^data:image\/(?:png|jpe?g|gif|webp);/i;
  function isSafeUrl(v) {
    var s = String(v == null ? '' : v).replace(/[\u0000-\u0020\u007f-\u009f]+/g, '');   // 去空白/控制字符：java\tscript: 也拦
    if (!s) return true;
    if (/^data:/i.test(s)) return SAFE_DATA_RE.test(s);
    var m = /^([a-z][a-z0-9+.\-]*):/i.exec(s);
    return !m || SAFE_SCHEME_RE.test(m[0]);   // 无协议（相对路径 / #锚点 / //host）放行
  }
  function isDangerousUrl(v) { return !isSafeUrl(v); }   // 旧名保留（内部/调试引用）
  function sanitizeHtml(html) { if (!html) return html; var doc; try {
      if (typeof DOMParser === 'undefined') throw new Error('no DOMParser');
      doc = new DOMParser().parseFromString(html, 'text/html'); } catch (e) {
      // 兜底：没有 DOMParser 时正则粗过滤（宁可丢内容，不放行脚本）
      return String(html)
        .replace(/<(script|style|iframe|object|embed|link|meta|base|template)\b[\s\S]*?<\/\1\s*>/gi, '')
        .replace(/<(script|style|iframe|object|embed|link|meta|base|template)\b[^>]*\/?>/gi, '')
        .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/\sautofocus\b(\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/gi, '')
        .replace(/(href|src)\s*=\s*("|')\s*(javascript|vbscript|data:text\/html)[^"']*\2/gi, '$1="#"');
    }
    cleanTree(doc.body);
    return doc.body.innerHTML; }
  /* 递归清洗：正常只在 body 上跑一次；对 template.content / shadowRoot 也兜底（防未来放宽 DROP_TAGS） */
  function cleanTree(scope) {
    var all = scope.querySelectorAll('*'); for (var i = 0; i < all.length; i++) {
      var el = all[i], tag = el.tagName.toLowerCase();
      if (DROP_TAGS[tag]) { if (el.parentNode) el.parentNode.removeChild(el); continue; }
      var attrs = el.attributes; for (var j = attrs.length - 1; j >= 0; j--) {
        var name = attrs[j].name, lname = name.toLowerCase(), val = attrs[j].value;
        if (/^on/i.test(lname) || DROP_ATTRS[lname]) { el.removeAttribute(name); continue; }
        if (URL_ATTRS[lname] && !isSafeUrl(val)) { el.removeAttribute(name); continue; }
        if (lname === 'srcset' && String(val).split(',').some(function (p) {
          return !isSafeUrl(p.trim().split(/\s+/)[0]);              // 多个候选逐个查协议
        })) el.removeAttribute(name); }
      if (el.content && el.content.querySelectorAll) cleanTree(el.content);
      if (el.shadowRoot && el.shadowRoot.querySelectorAll) cleanTree(el.shadowRoot);
    } }
  /* ---- 结构外观：字号/行高/段距/标题归 B（verify-css 的边界），C 只给结构上色 ---- */
  var CSS = [ '.md-body{word-wrap:break-word;overflow-wrap:anywhere;isolation:isolate;}',
    // isolation: .md-body 自成层叠上下文，正文里任何 z-index（含用户 style）都被封在这一层，
    // 不会盖过命令面板/设置面板(#palette-layer/#settings-layer z=120)与模态(#modal-layer z=100)。
    // 表格：边框归 C；横向滚动交给外层 .table-wrap（min-width:max-content 让宽表按内容撑开）
    '.md-body .table-wrap{max-width:100%;overflow-x:auto;overflow-y:hidden;margin:0 0 .8em;}', '.md-body .table-wrap > table{display:table!important;margin:0!important;}',
    '.md-body table{border-collapse:collapse;min-width:max-content;}', '.md-body th,.md-body td{border:1px solid var(--border,#dee3e7);padding:.4em .75em;}',
    '.md-body th{background:var(--bg-side,#eef1f3);font-weight:600;}', '.md-body blockquote{border-left:3px solid var(--border-strong,#7e8b94);}',
    // 行内代码 / 代码块
    '.md-body code{font-family:var(--font-mono,ui-monospace,Consolas,monospace);background:var(--code-bg,#eef1f4);padding:.15em .38em;border-radius:4px;}',
    '.md-body pre{background:var(--code-bg,#eef1f4);border:1px solid var(--border,#dee3e7);border-radius:8px;padding:14px 16px;overflow:auto;}',
    '.md-body pre code{background:none;padding:0;border-radius:0;}',
    // 图片：不溢出；失败换占位框（见 markBrokenImg）
    '.md-body img{max-width:100%;height:auto;border-radius:4px;}',
    '.md-body .img-broken{display:inline-flex;align-items:center;gap:.4em;max-width:100%;padding:7px 12px;border:1px dashed var(--border-strong,#7e8b94);border-radius:6px;background:var(--bg-side,#eef1f3);color:var(--fg-mute,#616a73);font-size:.88em;line-height:1.4;}',
    '.md-body .img-broken .img-broken-alt{color:var(--fg-dim,#4d565f);}',
    // 复制按钮（纯 C 组件，自带尺寸）；字号一律 em —— 跟随 --doc-size，不写死 px，免得盖掉设置里的字号
    '.md-body .code-block{position:relative;}',
    '.md-body .code-block .copy-btn{position:absolute;top:8px;right:8px;z-index:2;font-family:var(--font-ui,system-ui);font-size:.69em;line-height:1;color:var(--fg-mute,#616a73);background:var(--bg-side,#eef1f3);border:1px solid var(--border,#dee3e7);border-radius:5px;padding:4px 7px;cursor:pointer;opacity:0;transition:opacity .15s;}',
    '.md-body .code-block:hover .copy-btn{opacity:.85;}', '.md-body .copy-btn:hover{opacity:1;color:var(--fg,#16191c);}',
    // wikilink：颜色/下划线归 B，C 只补"目标不存在"的灰显
    '.md-body .wikilink.new{color:var(--fg-mute,#616a73);border-bottom-color:var(--fg-mute,#616a73);}',
    // 公式 / mermaid
    '.md-body .math-block{display:block;overflow-x:auto;overflow-y:hidden;text-align:center;}', '.md-body .math-err{color:#cf222e;font-family:var(--font-mono,monospace);}',
    '.md-body .mermaid-src{display:flex;justify-content:center;}', '.md-body .mermaid-src svg{max-width:100%;height:auto;}',
    '.md-body .mermaid-err{white-space:pre-wrap;color:#cf222e;font-family:var(--font-mono,monospace);background:var(--code-bg,#eef1f4);border:1px solid #cf222e;border-radius:8px;padding:10px 14px;width:100%;}',
    // frontmatter 属性面板（<details> 默认收起）
    '.md-body .frontmatter{margin:0 0 1.1em;padding:2px 10px;border:1px solid var(--border,#dee3e7);border-radius:8px;background:var(--bg-side,#eef1f3);font-size:.86em;line-height:1.6;}',
    '.md-body .frontmatter > summary{cursor:pointer;padding:4px 2px;color:var(--fg-dim,#4d565f);font-weight:600;letter-spacing:.02em;list-style:none;user-select:none;}',
    '.md-body .frontmatter > summary::-webkit-details-marker{display:none;}',
    '.md-body .frontmatter > summary::before{content:"\u25B8";display:inline-block;width:1em;transition:transform .12s;}',
    '.md-body .frontmatter[open] > summary::before{transform:rotate(90deg);}', '.md-body .frontmatter .fm-body{padding-bottom:4px;}',
    '.md-body .fm-table{width:100%;margin:0;border-collapse:collapse;font-size:1em;}',
    '.md-body .fm-table th,.md-body .fm-table td{border:0;border-top:1px solid var(--border,#dee3e7);padding:4px 6px;text-align:left;vertical-align:top;}',
    '.md-body .fm-table th{width:1%;white-space:nowrap;background:none;color:var(--fg-mute,#616a73);font-weight:500;}',
    '.md-body .fm-chip{display:inline-block;margin:1px 4px 1px 0;padding:0 .5em;border-radius:10px;border:1px solid var(--border,#dee3e7);background:var(--bg-elev,#fff);color:var(--accent,#1c5f8d);font-size:.94em;}',
    '.md-body .fm-raw{white-space:pre-wrap;font-family:var(--font-mono,ui-monospace,monospace);}', '.md-body .fm-empty{color:var(--fg-mute,#616a73);}',
    '.md-body .md-frontmatter{white-space:pre-wrap;color:var(--fg-mute,#616a73);background:var(--code-bg,#eef1f4);border-left:3px solid var(--border,#dee3e7);border-radius:4px;padding:.5em .8em;}',
    // callout（8 类）：颜色全走变量，B 覆写变量即可换肤
    '.md-body .callout{margin:0 0 .9em;padding:.5em .9em .5em .8em;border-left:4px solid var(--callout-color,#448aff);border-radius:6px;background:var(--callout-bg,rgba(68,138,255,.09));}',
    '.md-body .callout-title{display:flex;gap:.45em;align-items:baseline;font-weight:600;color:var(--callout-color,#448aff);}',
    '.md-body .callout-icon{font-style:normal;line-height:1;}',
    '.md-body .callout-content > :first-child{margin-top:.3em;}', '.md-body .callout-content > :last-child{margin-bottom:0;}',
    '.md-body .callout-note{--callout-color:#448aff;--callout-bg:rgba(68,138,255,.09);}', '.md-body .callout-info{--callout-color:#00b0ff;--callout-bg:rgba(0,176,255,.09);}',
    '.md-body .callout-tip{--callout-color:#00bfa5;--callout-bg:rgba(0,191,165,.09);}', '.md-body .callout-success{--callout-color:#2ea043;--callout-bg:rgba(46,160,67,.10);}',
    '.md-body .callout-warning{--callout-color:#e3a008;--callout-bg:rgba(227,160,8,.12);}', '.md-body .callout-danger{--callout-color:#e5484d;--callout-bg:rgba(229,72,77,.10);}',
    '.md-body .callout-quote{--callout-color:#8b949e;--callout-bg:rgba(139,148,158,.10);}', '.md-body .callout-todo{--callout-color:#8b5cf6;--callout-bg:rgba(139,92,246,.10);}',
    '.md-body input[type=checkbox]{margin:0 .35em 0 0;vertical-align:middle;}', // 脚注
    '.md-body .footnote-ref{font-size:.78em;line-height:0;}', '.md-body .footnote-ref a{text-decoration:none;}',
    '.md-body .footnotes{margin-top:2em;padding-top:.6em;border-top:1px solid var(--border,#dee3e7);font-size:.92em;color:var(--fg-dim,#4d565f);}',
    '.md-body .footnotes ol{padding-left:1.4em;}', '.md-body .footnote-backref{margin-left:.35em;text-decoration:none;}',
    // 打印：只留正文、全宽，链接补出 URL（wikilink 的 href 是 #，跳过）。
    // 宿主是 WebView2 内滚动（body{overflow:hidden}），不打散滚动容器就只能印出首屏。
    '@media print{', '@page{margin:14mm;}',
    '#sidebar,#sidebar-resizer,#sidebar-scrim,#topbar,#tabbar,#backlinks,#editor-host,#pane-resizer,#drop-veil,#palette-layer,#settings-layer,#modal-layer,.skip-link{display:none!important;}',
    '#app,#main,#panes{display:block!important;width:auto!important;height:auto!important;max-height:none!important;overflow:visible!important;}',
    '#preview-host,.md-body{width:auto!important;max-width:none!important;height:auto!important;max-height:none!important;overflow:visible!important;padding:0!important;margin:0!important;box-shadow:none!important;font-size:var(--doc-size,16px);}',
    '.md-body pre,.md-body .table-wrap{overflow:visible!important;} .md-body .copy-btn{display:none!important;}',
    '.md-body a[href]:not([href^="#"])::after{content:" (" attr(href) ")";font-size:.85em;word-break:break-all;}',
    '.md-body .frontmatter,.md-body .callout,.md-body table{break-inside:avoid;}', '}'
  ].join('\n'); function injectStyle() {
    if (document.getElementById('preview-style')) return;
    var st = document.createElement('style'); st.id = 'preview-style'; st.textContent = CSS;
    document.head.appendChild(st); }
  /* ---- 相对路径解析（图片/附件） ---- */
  function posixNorm(p) { var out = [];
    String(p).replace(/\\/g, '/').split('/').forEach(function (seg) {
      if (!seg || seg === '.') return; if (seg === '..') { out.pop(); return; }
      out.push(seg); }); return out.join('/'); }
  function dirnamePosix(p) { var q = posixNorm(p || ''), i = q.lastIndexOf('/');
    return i < 0 ? '' : q.slice(0, i); }
  /* markdown-it 交出来的 src 已经过百分号编码（图片/截图.png → %E5%9B%BE…），直接 encodeURI 会把 `%`
   * 再编成 `%25`（中文图全挂）。这里逐段"先解回原文再编一次"：已是 %XX 的原样一遍，未编码的才编码；
   * 文件名里的 `#` `?` `%` 也进 %XX，不会被当成 fragment/query 截断。段内容损坏（裸 %）时退回原段。 */
  function encodeAssetPath(p) {
    return String(p).split('/').map(function (seg) {
      var s = seg; try { s = decodeURIComponent(seg); } catch (e) { } return encodeURIComponent(s);
    }).join('/'); }
  function encodeFilePath(p) {                   // file:/// 用：盘符的冒号必须保留
    return String(p).replace(/\\/g, '/').split('/').map(function (seg) {
      return /^[a-zA-Z]:$/.test(seg) ? seg : encodeAssetPath(seg); }).join('/'); }
  /* 优先级：imageResolver → vaultHost（虚拟主机，推荐）→ file:/// 绝对路径 → 原样 */
  function resolveAsset(src) { if (!src) return src; var s = String(src).trim();
    if (/^(?:[a-z][a-z0-9+.\-]*:|\/\/|#)/i.test(s)) return s;     // 已有 scheme / data: / 锚点
    var rel = posixNorm(dirnamePosix(S.basePath) + '/' + s); if (S.imageResolver) { try {
        var r = S.imageResolver(s, { rel: rel, basePath: S.basePath, vaultRoot: S.vaultRoot });
        if (r) return r; } catch (e) { log('imageResolver 异常', e); } }
    if (S.vaultHost) return S.vaultHost.replace(/\/?$/, '/') + encodeAssetPath(rel);
    if (S.vaultRoot) return 'file:///' + encodeFilePath(String(S.vaultRoot).replace(/[\\/]+$/, '') + '/' + rel);
    return s;                                    // 无根信息：原样输出（宿主可用 data-src 二次修正）
  }
  /* ---- markdown-it ---- */
  function makeSlugger() { var seen = Object.create(null); return function (str) {
      var base = String(str).trim().toLowerCase()
        .replace(/[^\w\u00c0-\uffff\- ]+/g, '')   // 保留中日韩与拉丁字母数字
        .replace(/\s+/g, '-').replace(/^-+|-+$/g, '') || 'section';
      var n = seen[base] = (seen[base] || 0) + 1;
      return n === 1 ? base : base + '-' + (n - 1); }; }
  /** 代码高亮：fence 与 code_block 的唯一入口 */
  function highlightFence(code, lang, noHl) { var body = null;
    var hl = (window.hljs && typeof window.hljs.highlight === 'function') ? window.hljs : null;
    if (hl && !noHl) { try { var res = (lang && hl.getLanguage(lang))
          ? hl.highlight(code, { language: lang, ignoreIllegals: true })
          : hl.highlightAuto(code); body = res.value;
        if (!lang) lang = (res.language || '');
      } catch (e) { log('highlight 失败', e); body = null; } }
    return { body: body == null ? esc(code) : body, lang: lang || '' }; }
  function fenceHtml(code, lang, noHl, noTitle) { var r = highlightFence(code, lang, noHl);
    var cls = 'hljs' + (r.lang ? ' language-' + attrEsc(r.lang) : '');
    return '<div class="code-block"><button class="copy-btn" type="button"'
      + (noTitle ? '' : ' title="复制代码"') + '>复制</button>'
      + '<pre><code class="' + cls + '">' + r.body + '</code></pre></div>\n'; }
  /* 有些编辑器把围栏整体缩进 4 空格/1 tab → CommonMark 当缩进 code_block，"```js" 成了正文首行。
   * 这里把"带 info 的围栏首行 + 裸围栏收尾"还原成真围栏，避免误伤"用缩进代码块演示 markdown"。 */
  var LEAK_HEAD_RE = /^[ \t]*(`{3,}|~{3,})[ \t]*([^\s`~][^\s]*)[ \t]*$/;
  function unwrapLeakedFence(code) {
    var lines = String(code == null ? '' : code).split('\n');
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (lines.length < 3) return null;                             // 首行 + 内容 + 尾行
    var head = LEAK_HEAD_RE.exec(lines[0]); if (!head) return null;
    var mark = head[1], ch = mark.charAt(0);
    var closeRe = new RegExp('^' + (ch === '`' ? '`' : '~') + '{' + mark.length + ',}$');
    if (!closeRe.test(lines[lines.length - 1].trim())) return null;
    return { lang: head[2], code: lines.slice(1, -1).join('\n') + '\n' }; }
  function renderFence(tokens, idx, options, env) {
    var info = (tokens[idx].info || '').trim(), lang = info.split(/\s+/)[0];
    var code = tokens[idx].content;
    var noHl = env && (env.noHl || env.big);                       // 大文档跳过高亮（hljs 长文本很慢）
    if (/^mermaid$/i.test(lang)) { // 只放占位，SVG 交给异步 pass
      return '<div class="mermaid-src" data-src="' + attrEsc(encodeURIComponent(code)) + '">'
        + '<pre style="width:100%;margin:0"><code>' + esc(code) + '</code></pre></div>\n'; }
    return fenceHtml(code, lang, noHl); }
  function renderCodeBlock(tokens, idx, options, env) { var code = tokens[idx].content;
    var leaked = unwrapLeakedFence(code);                          // 缩进写的围栏：还原成真围栏
    if (leaked) return fenceHtml(leaked.code, leaked.lang, env && (env.noHl || env.big));
    return fenceHtml(code, '', true, true); }
  function initMarkdown() {
    var md = window.markdownit({ html: true, linkify: true, breaks: false, typographer: false, highlight: null });
    md.renderer.rules.fence = renderFence; md.renderer.rules.code_block = renderCodeBlock;
    // 图片：相对路径 → 可访问 URL；原始路径留 data-src 供二次修正
    var defaultImage = md.renderer.rules.image || function (tokens, idx, opts, env, self) {
      return self.renderToken(tokens, idx, opts); };
    md.renderer.rules.image = function (tokens, idx, opts, env, self) {
      var tok = tokens[idx], i = tok.attrIndex('src'); if (i >= 0) {
        var raw = tok.attrs[i][1]; tok.attrs[i][1] = resolveAsset(raw);
        tok.attrSet('data-src', raw); }
      tok.attrSet('loading', 'lazy'); return defaultImage(tokens, idx, opts, env, self); };
    // 链接：外链打标记（B 可拦，或点击时直接调宿主）
    var defaultLinkOpen = md.renderer.rules.link_open || function (tokens, idx, opts, env, self) {
      return self.renderToken(tokens, idx, opts); };
    md.renderer.rules.link_open = function (tokens, idx, opts, env, self) {
      if (/^https?:\/\//i.test(tokens[idx].attrGet('href') || '')) {
        tokens[idx].attrSet('data-external', '1');
        tokens[idx].attrSet('rel', 'noopener noreferrer'); }
      return defaultLinkOpen(tokens, idx, opts, env, self); };
    if (window.markdownitTaskLists) {
      try { md.use(window.markdownitTaskLists, { enabled: true, label: true, labelAfter: true }); }
      catch (e) { log('task-lists 插件失败', e); } }
    if (window.markdownItAnchor) { try { md.use(window.markdownItAnchor, {
          slugify: makeSlugger(), permalink: false, tabIndex: false, level: [1, 2, 3, 4, 5, 6]
        }); } catch (e) { log('anchor 插件失败', e); } }
    installWikilink(md); installMath(md); installMathBlock(md); return md; }
  /* ---- [[wikilink]]：目标 / 别名 / #锚点 / 本页锚点 ----
   * inLink: 落在已有 <a> 里（`[文字 [[a]]](url)`、原始 HTML 的 <a>）时不能再生 <a>——
   * 嵌套 <a> 会被 HTML 解析器拆开，链接文字被切成两截。此时退化成带 data 的 span。 */
  var WIKI_RE = /\[\[([^\[\]|]+?)(?:\|([^\[\]]*?))?\]\]/g;
  function wikiHrefHtml(target, alias, inLink) {
    var t = String(target).trim(), anchor = '', file = t, h = t.indexOf('#');
    if (h >= 0) { file = t.slice(0, h).trim(); anchor = t.slice(h + 1).trim(); }
    if (alias == null) alias = anchor ? anchor : (file || t);
    var label = String(alias).trim() || t, tag = inLink ? 'span' : 'a';
    return '<' + tag + (inLink ? '' : ' href="#"') + ' class="wikilink" data-wikilink="' + attrEsc(t)
      + '" data-file="' + attrEsc(file) + '"' + (anchor ? ' data-anchor="' + attrEsc(anchor) + '"' : '') + '>'
      + esc(label) + '</' + tag + '>';
  }
  /** 字符串里的 [[链接]] → 真链接（正文与属性值共用） */
  function inlineWikiHtml(s) { var str = String(s == null ? '' : s), out = '', last = 0, m;
    WIKI_RE.lastIndex = 0; while ((m = WIKI_RE.exec(str)) !== null) {
      out += esc(str.slice(last, m.index)) + wikiHrefHtml(m[1], m[2]);
      last = m.index + m[0].length; }
    return out + esc(str.slice(last)); }
  /* 转义：`\[[a]]` 的 `[[` 必须是字面量。markdown-it 的 escape 规则会把 `\[` 吃成 `[`，
   * 之后 text_join 又把相邻 text 合并 → 转义信息丢了，"[[a]]" 照样被当链接。
   * 解法：在 inline 解析之前把"奇数个反斜杠 + [["改写成哨兵（不是 `[`，不会被匹配），
   * 渲染前再还原成 `[[`。偶数个反斜杠（`\\[[a]]`）是"转义的反斜杠 + 真链接"，不动。 */
  var WIKI_SENTINEL = '\u0001';
  function protectWikiEscapes(src) {
    var s = String(src), out = '', i = 0;
    while (i < s.length) {
      if (s.charCodeAt(i) === 0x5c) {
        var j = i; while (s.charCodeAt(j) === 0x5c) j++;
        if ((j - i) % 2 === 1 && s.substr(j, 2) === '[[') {      // 奇数个 \ → 字面量
          out += s.slice(i, j - 1) + WIKI_SENTINEL; i = j + 2; continue; }
        out += s.slice(i, j); i = j; continue; }
      out += s.charAt(i); i++; }
    return out; }
  function installWikilink(md) {
    md.core.ruler.before('inline', 'wikilink_escape', function (state) {
      var tk = state.tokens;
      for (var i = 0; i < tk.length; i++)
        if (tk[i].type === 'inline' && tk[i].content.indexOf('\\') >= 0)
          tk[i].content = protectWikiEscapes(tk[i].content);
    });
    md.core.ruler.push('wikilink', function (state) {
      var tokens = state.tokens; for (var i = 0; i < tokens.length; i++) {
        if (tokens[i].type !== 'inline' || !tokens[i].children) continue;
        var kids = tokens[i].children, out = [], depth = 0; for (var j = 0; j < kids.length; j++) {
          var tk = kids[j];
          if (tk.type === 'link_open') depth++;
          else if (tk.type === 'link_close') depth = Math.max(0, depth - 1);
          else if (tk.type === 'html_inline') {                 // 原始 HTML 的 <a …>…</a> 也要算
            if (/^<a[\s>]/i.test(tk.content)) depth++;
            else if (/^<\/a\s*>/i.test(tk.content)) depth = Math.max(0, depth - 1); }
          if (tk.type !== 'text' || tk.content.indexOf('[[') < 0) { out.push(tk); continue; }
          var text = tk.content, last = 0, m; WIKI_RE.lastIndex = 0;
          while ((m = WIKI_RE.exec(text)) !== null) { if (m.index > last) {
              var plain = new state.Token('text', '', 0);
              plain.content = text.slice(last, m.index); out.push(plain); }
            var html = new state.Token('html_inline', '', 0);
            html.content = wikiHrefHtml(m[1], m[2], depth > 0); out.push(html);
            last = m.index + m[0].length; }
          if (last === 0) { out.push(tk); continue; } if (last < text.length) {
            var tail = new state.Token('text', '', 0); tail.content = text.slice(last);
            out.push(tail); }
        }
        for (var k2 = 0; k2 < out.length; k2++) {                // 哨兵 → 字面 [[
          if (out[k2].type === 'text' && out[k2].content.indexOf(WIKI_SENTINEL) >= 0)
            out[k2].content = out[k2].content.split(WIKI_SENTINEL).join('[['); }
        tokens[i].children = out; }
    }); }
  /* ---- KaTeX：$...$ / $$...$$ ----
   * 防误判：$ 后不是空白、闭 $ 前不是空白、≥3 字符、纯数字/千分位（$5、$1,200）不当公式、
   * 含 CJK 不当公式、\$ 转义跳过。只输出占位（data-tex），排版在 renderMath()。 */
  var MONEY_RE = /^\d[\d.,]*$/, NUMISH_RE = /^[\d\s.,，、+%]+$/;
  var CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/;
  function isMathBody(s) { if (!s) return false;
    if (/^\s/.test(s) || /\s$/.test(s)) return false;
    if (MONEY_RE.test(s) || NUMISH_RE.test(s)) return false; return !CJK_RE.test(s); }
  /* State.push(type, tag, nesting) 是自己造 token，不能把 Token 实例当参数传 */
  function pushMathToken(state, type, content, display) { state.push(type, '', 0);
    var t = state.tokens[state.tokens.length - 1];
    t.content = content; t.meta = { display: !!display }; return t; }
  function installMath(md) {
    md.inline.ruler.after('escape', 'math_inline', function (state, silent) {
      var src = state.src, pos = state.pos;
      if (src.charCodeAt(pos) !== 0x24) return false;               // '$'
      if (src.charCodeAt(pos + 1) === 0x24) return false;           // '$$' 交给块级
      var start = pos + 1; if (start >= state.posMax) return false;
      for (var i = start; i < state.posMax; i++) { var c = src.charCodeAt(i);
        if (c === 0x5c) { i++; continue; }                           // 跳过 \$
        if (c !== 0x24) continue;
        if (i + 1 < state.posMax && src.charCodeAt(i + 1) === 0x24) continue;
        var body = src.slice(start, i); if (!isMathBody(body)) continue;
        if (!silent) pushMathToken(state, 'math_inline', body, false); state.pos = i + 1;
        return true; }
      return false; }); md.renderer.rules.math_inline = function (tokens, idx) {
      var tex = tokens[idx].content;
      return '<span class="math-inline" data-tex="' + attrEsc(tex) + '">' + esc(tex) + '</span>';
    }; }
  function pushMathTail(state, text) {            // `$$a$$ 后面的话`：右侧正文不能丢
    if (!String(text).trim()) return;
    state.push('paragraph_open', 'p', 1);
    var t = state.push('inline', '', 0);
    t.content = String(text).trim(); t.children = [];   // children 交给 core 的 inline 规则填，自己别再 parse（会重复）
    state.push('paragraph_close', 'p', -1); }
  function installMathBlock(md) {
    md.block.ruler.before('fence', 'math_block', function (state, startLine, endLine, silent) {
      var pos = state.bMarks[startLine] + state.tShift[startLine], max = state.eMarks[startLine];
      if (pos + 2 > max || state.src.slice(pos, pos + 2) !== '$$') return false;
      var firstLine = state.src.slice(pos + 2, max);
      if (!silent) state.line = startLine + 1;
      var closeIdx = firstLine.indexOf('$$');                     // 单行 $$...$$
      if (closeIdx >= 0) { if (!silent) {
          pushMathToken(state, 'math_block', firstLine.slice(0, closeIdx).trim(), true);
          pushMathTail(state, firstLine.slice(closeIdx + 2)); }    // `$$ 后面的文字` 保留
        return true; }
      var next = startLine + 1, body = [], closed = false, tail = ''; while (next < endLine) {
        var line = state.src.slice(state.bMarks[next] + state.tShift[next], state.eMarks[next]);
        var t = line.indexOf('$$');
        if (t >= 0) { body.push(line.slice(0, t)); tail = line.slice(t + 2); closed = true; break; } body.push(line);
        next++; }
      if (!closed) return false; if (!silent) {
        pushMathToken(state, 'math_block', body.join('\n').trim(), true);
        pushMathTail(state, tail);                               // 尾行 `$$` 之后同样不吞
        state.line = next + 1; }
      return true; }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
    md.renderer.rules.math_block = function (tokens, idx) { var tex = tokens[idx].content;
      return '<div class="math-block" data-tex="' + attrEsc(tex) + '">' + esc(tex) + '</div>\n';
    }; }
  /* ---- frontmatter ----
   * 只能出现在文件最开头（允许前置空白/BOM）：不收 /m，禁 `^` 命中中间行；
   * 结束行必须是独立的 `---`（前后只允许空白）；未闭合 → 整篇按正文，一个字不吞；
   * body 用"结束行的末尾"切（绝不从头切）。代码围栏在第一行时不会命中。
   * 换行先归一到 \n：只有 \r 的老式文件（E-03）也认得出；正文输出统一 \n，markdown-it 本来也一样。
   * 空 fm → 什么都不渲染；有内容但解析不出键值 → .md-frontmatter 原文块。 */
  var FM_OPEN_RE = /^[ \t]*---[ \t]*(?:\n|$)/;
  var FM_CLOSE_RE = /^---[ \t]*(?:\n|$)/gm;
  function splitFrontmatter(src) {
    var s = String(src == null ? '' : src).replace(/^\uFEFF+/).replace(/\r\n?/g, '\n');
    var open = FM_OPEN_RE.exec(s);
    if (!open) return { fm: null, body: s };
    var rest = s.slice(open[0].length);
    FM_CLOSE_RE.lastIndex = 0;                               // 带 /g 的正则必须复位，否则复用会从上次位置找
    var m = FM_CLOSE_RE.exec(rest);
    if (!m) return { fm: null, body: s };                    // 未闭合：整篇正文
    return { fm: rest.slice(0, m.index), body: rest.slice(m.index + m[0].length) }; }
  /** 极简 YAML：key: value / key: [a, b] / key:\n  - a / key:\n  sub: x（整块当原文）；键按第一个 : 切 */
  function parseFrontmatter(fmText) {
    var lines = String(fmText == null ? '' : fmText).replace(/\r\n?/g, '\n').split('\n');
    var entries = [], pairs = 0; for (var i = 0; i < lines.length; i++) {
      var raw = lines[i]; if (!raw.trim() || /^\s*#/.test(raw)) continue;
      var kv = /^([^:：]+?)[ \t]*[:：][ \t]?(.*)$/.exec(raw);
      if (!kv) {                                 // 不是键值行：挂到上一条文本值尾（不丢内容）
        var last = entries[entries.length - 1];
        if (last && last.kind === 'text') last.value += (last.value ? ' ' : '') + raw.trim();
        continue; }
      var key = kv[1].trim(), rest = kv[2]; pairs++;
      if (rest !== '') { entries.push({ key: key, value: rest, kind: 'text' }); continue; }
      var items = [], nest = [], j = i + 1;       // 空值：看后面是否跟块级列表/嵌套映射
      while (j < lines.length) { var l = lines[j]; if (!l.trim()) { j++; continue; }
        if (!/^[ \t]/.test(l)) break; var item = /^[ \t]*-(?:[ \t]+(.*))?$/.exec(l);
        if (item && !nest.length) items.push((item[1] || '').trim());
        else nest.push(l.replace(/^[ \t]+/, '')); j++; }
      if (items.length && !nest.length) entries.push({ key: key, value: items, kind: 'list' });
      else if (nest.length) entries.push({ key: key, value: nest.join('\n'), kind: 'raw' });
      else entries.push({ key: key, value: '', kind: 'text' }); i = j - 1; }
    return { entries: entries, ok: pairs > 0 }; }
  function splitListValue(v) { var s = String(v == null ? '' : v).trim(); if (!s) return [];
    var inner = /^\[(.*)\]$/.exec(s); if (inner) s = inner[1];
    return s.split(/\s*,\s*/).filter(function (x) { return x !== ''; }); }
  /** 超长键名截断显示（保留完整键名到 title），避免 90 字符的键把表格撑爆 */
  function keyShort(k) { var s = String(k == null ? '' : k); return s.length > 60 ? [s.slice(0, 60) + '…', 1] : [s, 0]; }
  function frontmatterHtml(entries) {              // 默认折叠 = 不加 open
    var rows = []; for (var i = 0; i < entries.length; i++) {
      var e = entries[i], isTag = /^(tags?|标签)$/i.test(e.key);
      var list = e.kind === 'list' ? e.value
        : (isTag || /^\[[^\]]*\]$/.test(e.value) ? splitListValue(e.value) : null); var val;
      if (list && list.length) {
        val = list.map(function (t) { return '<span class="fm-chip">' + inlineWikiHtml(t) + '</span>'; }).join('');
      } else if (e.kind === 'raw') val = '<span class="fm-raw">' + esc(e.value) + '</span>';
      else val = inlineWikiHtml(e.value) || '<span class="fm-empty">—</span>';
      rows.push('<tr><th scope="row"' + (keyShort(e.key)[1] ? ' title="' + attrEsc(e.key) + '"' : '')
        + '>' + esc(keyShort(e.key)[0]) + '</th><td>' + val + '</td></tr>'); }
    return '<details class="frontmatter"><summary>属性（' + entries.length + '）</summary>'
      + '<div class="fm-body"><table class="fm-table">' + rows.join('') + '</table></div></details>';
  }
  /* ---- 脚注：[^1] 引用 + [^1]: 定义（自实现，不引库） ---- */
  var FENCE_LINE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;
  /** 抽走定义（含缩进续行） */
  function extractFootnotes(src) {
    var lines = String(src).replace(/\r\n?/g, '\n').split('\n');
    var defs = Object.create(null), order = [], out = [], fence = '';
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i], f = FENCE_LINE_RE.exec(line); if (f) {
        if (!fence) fence = f[1].charAt(0); else if (f[1].charAt(0) === fence) fence = '';
        out.push(line); continue; }
      if (fence) { out.push(line); continue; }
      var d = /^\[\^([^\]\s]+)\]:[ \t]?(.*)$/.exec(line);
      if (!d) { out.push(line); continue; } var id = d[1], body = [d[2]], j = i + 1;
      while (j < lines.length) {                   // 缩进续行 + 空行都算定义体
        var l = lines[j];
        if (/^[ \t]+\S/.test(l)) { body.push(l.replace(/^[ \t]+/, '')); j++; continue; }
        if (!l.trim()) { body.push(''); j++; continue; } break; }
      while (body.length && !body[body.length - 1].trim()) body.pop();
      if (!(id in defs)) order.push(id);
      defs[id] = (defs[id] == null ? '' : defs[id] + '\n') + body.join('\n'); i = j - 1; }
    return { src: out.join('\n'), defs: defs, order: order }; }
  /** 只对"行内代码之外"的片段应用 fn：`` `[^1]` `` 是字面量，不能变脚注上标（C14） */
  function mapOutsideCode(line, fn) {
    var out = '', i = 0, n = line.length;
    while (i < n) {
      if (line.charAt(i) !== '`') { var j = i; while (j < n && line.charAt(j) !== '`') j++;
        out += fn(line.slice(i, j)); i = j; continue; }
      var e = i; while (e < n && line.charAt(e) === '`') e++;
      var run = e - i, k = e, close = -1;                 // 反引号串长必须配对
      while (k < n) { if (line.charAt(k) !== '`') { k++; continue; }
        var m2 = k; while (m2 < n && line.charAt(m2) === '`') m2++;
        if (m2 - k === run) { close = k; k = m2; break; } k = m2; }
      if (close < 0) { out += fn(line.slice(i)); break; }  // 未闭合：按普通文本处理
      out += line.slice(i, k); i = k; }
    return out; }
  /** 正文里的 [^id] → 上标链接；无定义的保持原文；行内代码里的不动 */
  function replaceFootnoteRefs(src, defs) { var lines = String(src).split('\n'), fence = '';
    var nums = Object.create(null), occ = Object.create(null), refs = [], n = 0;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i], f = FENCE_LINE_RE.exec(line); if (f) {
        if (!fence) fence = f[1].charAt(0); else if (f[1].charAt(0) === fence) fence = '';
        continue; }
      if (fence || line.indexOf('[^') < 0) continue;
      lines[i] = mapOutsideCode(line, function (seg) {
        return seg.replace(/\[\^([^\]\s]+)\]/g, function (all, id) {
          if (!(id in defs)) return all;
          if (!(id in nums)) { nums[id] = ++n; refs.push({ id: id }); }
          occ[id] = (occ[id] || 0) + 1; var suffix = occ[id] === 1 ? '' : '-' + occ[id];
          return '<sup class="footnote-ref"><a href="#fn-' + attrEsc(id) + '" id="fnref-' + attrEsc(id) + suffix
            + '" data-footnote="' + attrEsc(id) + '">' + nums[id] + '</a></sup>'; }); }); }
    return { src: lines.join('\n'), refs: refs, occ: occ }; }
  function buildFootnotes(root, defs, refs, occ) { if (!refs || !refs.length) return;
    var sec = document.createElement('section'), ol = document.createElement('ol');
    sec.className = 'footnotes'; for (var i = 0; i < refs.length; i++) {
      var id = refs[i].id, li = document.createElement('li'), body = ''; li.id = 'fn-' + id;
      try { body = S.md ? sanitizeHtml(S.md.renderInline(defs[id] || '')) : esc(defs[id] || ''); }
      catch (e) { body = esc(defs[id] || ''); } var back = '', times = occ[id] || 1;
      for (var k = 1; k <= times; k++) {
        back += '<a class="footnote-backref" href="#fnref-' + attrEsc(id) + (k === 1 ? '' : '-' + k)
          + '" aria-label="回到正文">\u21A9</a>'; }
      li.innerHTML = body + back; ol.appendChild(li); }
    sec.appendChild(ol); root.appendChild(sec); }
  /* ---- 渲染后 DOM 处理（幂等；失败只记日志） ---- */
  var CALLOUTS = {
    note: { icon: '\u270E', label: '笔记' }, info: { icon: '\u2139', label: '信息' },
    tip: { icon: '\u2726', label: '提示' }, success: { icon: '\u2714', label: '成功' },
    warning: { icon: '\u26A0', label: '警告' }, danger: { icon: '\u26A1', label: '危险' },
    quote: { icon: '\u275D', label: '引用' }, todo: { icon: '\u2611', label: '待办' } };
  var CALLOUT_RE = /^[ \t]*\[!([A-Za-z\u4e00-\u9fff-]+)\][+-]?[ \t]*/;
  /** 砍掉元素开头 n 个字符（可能跨多个文本节点），保留后面的行内元素 */
  function stripTextHead(el, n) { var stack = [el]; while (n > 0 && stack.length) {
      var node = stack.shift(), kids = [].slice.call(node.childNodes);
      for (var i = 0; i < kids.length && n > 0; i++) { var k = kids[i];
        if (k.nodeType === 3) { var t = k.nodeValue || '';
          if (t.length <= n) { n -= t.length; k.nodeValue = ''; }
          else { k.nodeValue = t.slice(n); n = 0; }
        } else if (k.nodeType === 1) stack.unshift(k); }
    }
  }
  /** callout 首段里"标题行 + 正文"被 markdown-it 合成了同一个 <p>（软换行 \n 不是 <br>）。
   *  在第一个换行（或 <br>）处切开：标题留在原段，换行之后的内容搬进新 <p>。
   *  不切的话整段既进 title 又被 body 搬一遍，同一句话出现两次。 */
  function splitCalloutBody(p) {
    var text = p.textContent || '', idx = text.indexOf('\n'), br = p.querySelector('br');
    var r = null, node = null, off = 0; try { r = document.createRange(); } catch (e) { return null; }
    if (idx >= 0) {                               // 定位第 idx 个字符所在的文本节点
      var walker = document.createTreeWalker(p, 4 /* SHOW_TEXT */, null, false), acc = 0;
      while ((node = walker.nextNode()) !== null) {
        var len = (node.nodeValue || '').length;
        if (acc + len > idx) { off = idx - acc; break; }
        acc += len; node = null; } }
    try {
      if (node) r.setStart(node, off + 1);        // 跳过那个换行本身
      else if (br) r.setStartAfter(br);
      else return null;
      r.setEnd(p, p.childNodes.length);
      var box = document.createElement('p'), frag = r.extractContents();
      box.appendChild(frag);
      return (box.textContent.trim() || box.querySelector('img,br,code')) ? box : null;
    } catch (e) { return null; } }
  function transformCallouts(root) { var bqs = root.querySelectorAll('blockquote');
    for (var i = 0; i < bqs.length; i++) { var bq = bqs[i], p = bq.firstElementChild;
      if (!p || p.tagName !== 'P') continue; var m = CALLOUT_RE.exec(p.textContent || '');
      if (!m) continue; var type = String(m[1]).toLowerCase();
      var def = CALLOUTS[type] || CALLOUTS.note, cls = CALLOUTS[type] ? type : 'note';
      stripTextHead(p, m[0].length);
      var rest = splitCalloutBody(p);                // 换行之后 = 正文（是否带标题分支都成立）
      var titleHtml = p.innerHTML.trim();
      if (p.parentNode === bq) bq.removeChild(p);    // 标题段已取走，不能再被下面搬进 body
      var wrap = document.createElement('div'), head = document.createElement('div');
      var ico = document.createElement('span'), tt = document.createElement('span');
      var body = document.createElement('div'); wrap.className = 'callout callout-' + cls;
      wrap.setAttribute('data-callout', cls); head.className = 'callout-title';
      ico.className = 'callout-icon'; ico.setAttribute('aria-hidden', 'true');
      ico.textContent = def.icon; tt.className = 'callout-title-text';
      if (titleHtml && titleHtml.replace(/<[^>]*>/g, '').trim()) tt.innerHTML = titleHtml;
      else tt.textContent = def.label; head.appendChild(ico); head.appendChild(tt);
      wrap.appendChild(head); body.className = 'callout-content';
      while (bq.firstChild) {                      // 标题段落已搬进 head，正文里不再重复
        var n = bq.firstChild;
        if (n === p && !p.textContent.trim() && !p.querySelector('img,br,code')) { bq.removeChild(n); continue; }
        body.appendChild(n); }
      if (!bq.parentNode) break;                   // 已成孤儿，不再处理
      if (rest) body.insertBefore(rest, body.firstChild);   // 正文段先落位，再搬剩余节点
      bq.parentNode.replaceChild(wrap, bq); if (body.firstChild) wrap.appendChild(body); }
  }
  /** 宽表格套横向滚动容器（不动 table 自身样式） */
  function wrapTables(root) { var tables = root.querySelectorAll('table');
    for (var i = 0; i < tables.length; i++) { var t = tables[i], par = t.parentNode;
      if (!par || (par.classList && par.classList.contains('table-wrap'))) continue;
      var w = document.createElement('div'); w.className = 'table-wrap';
      w.setAttribute('role', 'group'); w.setAttribute('aria-label', '表格，可横向滚动');
      w.setAttribute('tabindex', '0'); par.insertBefore(w, t); w.appendChild(t); }
  }
  function wireTaskLists(root) {                   // 任务列表 → 只读复选框
    var boxes = root.querySelectorAll('input[type=checkbox]');
    for (var i = 0; i < boxes.length; i++) { var b = boxes[i]; b.disabled = true;
      b.setAttribute('tabindex', '-1');
      b.setAttribute('aria-label', b.checked || b.hasAttribute('checked') ? '已完成' : '未完成');
    }
  }
  function markBrokenImg(img) { if (!img || img.__mdBroken) return; img.__mdBroken = true;
    var src = img.getAttribute('data-src') || img.getAttribute('src') || '';
    var alt = img.getAttribute('alt') || ''; var box = document.createElement('span');
    box.className = 'img-broken'; box.setAttribute('role', 'img');
    box.setAttribute('aria-label', '图片不存在' + (alt ? '：' + alt : '')); box.title = src;
    box.innerHTML = '<span aria-hidden="true">\u{1F5BC}</span><span>图片不存在</span>'
      + (alt ? '<span class="img-broken-alt">' + esc(alt) + '</span>' : '');
    // 图片留着（只隐藏），占位框插在它前面 —— 不改变 DOM 语义
    img.setAttribute('aria-hidden', 'true'); img.style.display = 'none';
    if (img.parentNode) img.parentNode.insertBefore(box, img); }
  /** 懒加载 + 失败占位（error 不冒泡，逐图挂监听；root.innerHTML 每次换新，不会叠加） */
  function wireImages(root) { var imgs = root.querySelectorAll('img');
    for (var i = 0; i < imgs.length; i++) { var img = imgs[i];
      img.setAttribute('loading', 'lazy'); img.setAttribute('decoding', 'async');
      if (!img.hasAttribute('alt')) img.setAttribute('alt', '');
      img.addEventListener('error', function (ev) { var t = ev.target;
        if (t && t.tagName === 'IMG') markBrokenImg(t); }, false); }
  }
  /* ---- 库加载（幂等：同一个 Promise 复用） ---- */
  var corePromise = null; function ensureCore() {
    if (S.md && window.hljs) return Promise.resolve(); if (corePromise) return corePromise;
    var jobs = []; if (!S.md) { var p = window.markdownit ? Promise.resolve()
        : loadScript(VENDOR + 'markdown-it.min.js', 6000).catch(function (e) { log('markdown-it 失败', e); });
      jobs.push(p .then(function () {
          return window.markdownitTaskLists || !window.markdownit
            ? null : loadScript(VENDOR + 'markdown-it-task-lists.min.js', 5000).catch(function () { });
        }) .then(function () { return window.markdownItAnchor || !window.markdownit
            ? null : loadScript(VENDOR + 'markdown-it-anchor.umd.js', 5000).catch(function () { });
        }) .then(function () { if (!window.markdownit || S.md) return;
          try { S.md = initMarkdown(); } catch (e) { log('markdown-it 初始化异常', e); } })); }
    if (!window.hljs) {
      jobs.push(S.hljsDead ? Promise.resolve() : loadScript(VENDOR + 'highlight.min.js', 8000)
        .catch(function (e) { log('highlight 失败', e); S.hljsDead = true; })); }
    corePromise = Promise.all(jobs).then(function () { corePromise = null; },
      function () { corePromise = null; }); return corePromise; }
  /* KaTeX 的 CSS 必须每次都在位：index.html 会预加载 katex.min.js，此时 window.katex 已存在，
   * 早期写成 `if (window.katex) return` 就漏掉 CSS → .katex-mathml 不被隐藏，
   * 浏览器原生 MathML 与 katex-html 同时可见 = 公式渲染两遍（ref-c-stress.png 的 E = mc²E = mc2）。 */
  function ensureKatex() {
    var css = loadCss(VENDOR + 'katex.min.css', 'preview-katex-css');   // loadCss 同 href 直接 resolve
    if (window.katex) return css.then(function () { return window.katex; });
    return Promise.all([loadScript(VENDOR + 'katex.min.js', 15000), css])
      .then(function () { return window.katex || null; })
      .catch(function (e) { log('katex 失败', e); return null; }); }
  var mermaidReady = null; function ensureMermaid() {
    if (window.mermaid) return Promise.resolve(window.mermaid);
    if (mermaidReady) return mermaidReady;
    mermaidReady = loadScript(VENDOR + 'mermaid.min.js').then(function () {
      var m = window.mermaid; if (!m) throw new Error('mermaid 未注册全局变量'); m.initialize({
        startOnLoad: false, securityLevel: 'strict',
        theme: S.theme === 'light' ? 'default' : 'dark', fontFamily: 'inherit' });
      S.mermaidTheme = S.theme; return m;
    }).catch(function (e) { mermaidReady = null; throw e; });    // 允许下次重试
    return mermaidReady; }
  /* ---- 公式 / mermaid / 复制按钮 ---- */
  function renderMath(root) { var nodes = root.querySelectorAll('.math-inline,.math-block');
    if (!nodes.length || !window.katex) return;                   // 降级：保留 TeX 原文
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i], tex = n.getAttribute('data-tex') || ''; try {
        window.katex.render(tex, n, {
          displayMode: n.classList.contains('math-block'), throwOnError: false, errorColor: '#ff7b72', strict: 'ignore'
        }); } catch (e) { n.classList.add('math-err'); n.textContent = tex; } }
  }
  var mid = 0, mmdSeq = 0; function renderMermaid(root) {
    var blocks = root.querySelectorAll('.mermaid-src');
    if (!blocks.length) return Promise.resolve();
    var my = ++mmdSeq;                             // 本轮重画代号：回来时不是最新就整轮丢弃
    var live = function (blk) { return my === mmdSeq && document.body.contains(blk); };
    return ensureMermaid().then(function (m) {
      var chain = Promise.resolve(); Array.prototype.forEach.call(blocks, function (blk) {
        chain = chain.then(function () {
          if (!live(blk)) return;                  // 已被新渲染/新主题整轮替换
          var code = '';
          try { code = decodeURIComponent(blk.getAttribute('data-src') || ''); } catch (e) { code = ''; }
          if (!code) return;
          var id = 'mmd-' + (++mid) + '-' + Math.random().toString(36).slice(2, 7);
          return Promise.resolve().then(function () { return m.render(id, code); }).then(function (out) {
            if (!live(blk)) return;                // 异步回来时内容已换代：不许覆盖
            blk.innerHTML = out && out.svg ? out.svg : '<div class="mermaid-err">mermaid 返回空结果</div>';
          }).catch(function (e) {
            if (!live(blk)) return;
            blk.innerHTML = '<div class="mermaid-err">mermaid 渲染失败：' + esc((e && e.message) || e) + '</div>';
            var junk = document.getElementById('d' + id) || document.getElementById(id);
            if (junk && junk.parentNode) junk.parentNode.removeChild(junk); }); }); });
      return chain; }).catch(function (e) {
      if (my !== mmdSeq) return;
      var msg = '<div class="mermaid-err">mermaid 库加载失败（图表无法显示）：' + esc((e && e.message) || e) + '</div>';
      Array.prototype.forEach.call(blocks, function (blk) {
        if (document.body.contains(blk)) blk.innerHTML = msg; }); }); }
  /** 等首帧之后再做重活（rAF 双跳，保证真的画过一帧） */
  function afterPaint(fn) { if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(function () { window.requestAnimationFrame(fn); });
    } else setTimeout(fn, 32); }
  function addCopyButtons(root) {
    Array.prototype.forEach.call(root.querySelectorAll('.code-block'), function (wrap) {
      if (wrap.querySelector('.copy-btn')) return; var b = document.createElement('button');
      b.className = 'copy-btn'; b.type = 'button'; b.textContent = '复制';
      wrap.appendChild(b); }); }
  function copyText(text, btn) { var done = function (ok) { if (!btn) return;
      var old = btn.textContent; btn.textContent = ok ? '已复制' : '复制失败';
      setTimeout(function () { btn.textContent = old; }, 1200); }; try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
        return; }
    } catch (e) { } try { var ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); var ok = document.execCommand('copy');
      document.body.removeChild(ta); done(ok); } catch (e) { done(false); } }
  /** 点击代理：复制按钮 / wikilink / 外链（mount 时一次性挂好） */
  function onRootClick(ev) { var t = ev.target; if (!t || !t.closest) return;
    var btn = t.closest('.copy-btn'); if (btn) {
      var wrap = btn.closest('.code-block'), code = wrap && wrap.querySelector('code');
      copyText(code ? code.textContent : '', btn); ev.preventDefault(); return; }
    var wiki = t.closest('a[data-wikilink]'); if (wiki) { ev.preventDefault();
      var detail = {
        target: wiki.getAttribute('data-wikilink') || '', file: wiki.getAttribute('data-file') || '',
        anchor: wiki.getAttribute('data-anchor') || '', el: wiki };
      if (typeof window.Preview.onWikilink === 'function') {
        try { window.Preview.onWikilink(detail); return; } catch (e) { log('onWikilink 异常', e); }
      }
      if (typeof window.openWikilink === 'function') {
        try { window.openWikilink(detail); return; } catch (e) { log('openWikilink 异常', e); }
      }
      try { S.el.dispatchEvent(new CustomEvent('preview:wikilink', { detail: detail, bubbles: true })); }
      catch (e) { log('wikilink 事件派发失败', e); } return; }
    var ext = t.closest('a[data-external]'); if (ext) { ev.preventDefault();
      var url = ext.getAttribute('href') || ''; try {
        if (typeof window.api === 'function') window.api('app.openExternal', { url: url });
        else window.open(url, '_blank', 'noopener'); } catch (e) { log('外链打开失败', e); } }
  }
  /* 兜底：B 未调 setBasePath 时，从 api('file.read') 返回里嗅探当前文件路径（只读）。
   * TODO(集成)：B 在 openFile 里直接 Preview.setBasePath(rel) 一行即可去掉嗅探。 */
  function sniffApiForPath() { if (S.apiWrapped || typeof window.api !== 'function') return;
    try { var orig = window.api; window.api = function () {
        var p = orig.apply(this, arguments), cmd = arguments[0];
        if (cmd === 'file.read' && p && typeof p.then === 'function') {
          return p.then(function (r) {
            try { if (!S.basePathSet && r && r.ok && r.data && r.data.path) S.basePath = r.data.path; } catch (e) { }
            return r; }); }
        return p; }; S.apiWrapped = true; } catch (e) { log('api 嗅探失败（不影响渲染）', e); } }
  var vaultRootPending = false; function ensureVaultRoot() {
    if (S.vaultRoot || vaultRootPending || typeof window.api !== 'function') return;
    vaultRootPending = true; try { window.api('vault.info').then(function (r) {
        vaultRootPending = false;
        if (r && r.ok && r.data && r.data.root && !S.vaultRoot) S.vaultRoot = r.data.root;
      }, function () { vaultRootPending = false; });
    } catch (e) { vaultRootPending = false; } }
  /* ---- 公共 API ---- */
  function mount(el, opts) { if (!el) { log('mount 缺少容器'); return null; } injectStyle();
    S.el = el; if (opts) { if (opts.vaultRoot) S.vaultRoot = opts.vaultRoot;
      if (opts.vaultHost) S.vaultHost = opts.vaultHost;
      if (opts.basePath != null) { S.basePath = opts.basePath; S.basePathSet = true; }
      if (typeof opts.imageResolver === 'function') S.imageResolver = opts.imageResolver;
      if (opts.theme) S.theme = (opts.theme === 'light' ? 'light' : 'dark'); }
    sniffApiForPath(); ensureVaultRoot();
    if (!S.root) { S.root = document.createElement('div'); S.root.className = 'md-body'; }
    if (S.root.parentNode !== el) el.appendChild(S.root);          // 容器被重建/清空后重新挂回
    if (!S.el.__previewClickBound) { S.el.addEventListener('click', onRootClick);
      S.el.__previewClickBound = true; }
    setTheme(S.theme); ensureCore(); return el; }
  /* 主题色不在这里定义（变量由 style.css 给）。setTheme 只切 highlight 的 css、
   * 记 mermaid 配色，主题变了就复原源码并重画已存在的图。 */
  function setTheme(theme) { S.theme = (theme === 'light') ? 'light' : 'dark';
    if (S.root) S.root.setAttribute('data-theme', S.theme);
    if (S.el) S.el.setAttribute('data-theme', S.theme);
    loadCss(VENDOR + (S.theme === 'light' ? 'highlight-light.css' : 'highlight-dark.css'), 'preview-hljs-css');
    if (S.root && window.mermaid && S.mermaidTheme && S.mermaidTheme !== S.theme) { try {
        window.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict',
          theme: S.theme === 'light' ? 'default' : 'dark', fontFamily: 'inherit' });
        S.mermaidTheme = S.theme;
        Array.prototype.forEach.call(S.root.querySelectorAll('.mermaid-src'), function (blk) {
          if (!blk.getAttribute('data-src')) return; try {
            blk.innerHTML = '<pre style="margin:0"><code>'
              + esc(decodeURIComponent(blk.getAttribute('data-src'))) + '</code></pre>';
          } catch (e) { } }); renderMermaid(S.root);
      } catch (e) { log('mermaid 主题切换失败', e); } }
  }
  /** markdown-it 缺失/渲染抛错时的纯文本降级 */
  function fallbackText(root, text) { root.textContent = '';
    var pre = document.createElement('pre'); pre.textContent = text; root.appendChild(pre);
  }
  function render(mdStr) { var my = ++S.seq;                             // 渲染代号，防止旧渲染覆盖新渲染
    // 换行先归一（孤立 CR 的 frontmatter/围栏才认得出）；再剥掉每个逻辑行开头的 BOM（E-02），
    // 否则 frontmatter 之后那行 `# 标题` 会变成正文。
    var text = (mdStr == null ? '' : String(mdStr)).replace(/\r\n?/g, '\n').replace(/(^|\n)\uFEFF+/g, '$1');
    var mountEl = S.el; if (!mountEl) { log('render 前未 mount'); return Promise.resolve(); }
    return ensureCore().then(function () { if (my !== S.seq) return;
      if (!S.root) mount(mountEl); var bytes = byteLen(text), big = bytes > BIG_DOC;
      if (!S.md) { fallbackText(S.root, text); return; }          // markdown-it 缺失：纯文本
      var parts = splitFrontmatter(text), fmHtml = ''; if (parts.fm != null && parts.fm.trim()) {
        var parsed = parseFrontmatter(parts.fm);
        fmHtml = parsed.ok ? frontmatterHtml(parsed.entries)                    // 属性面板
          : '<div class="md-frontmatter">' + esc(parts.fm) + '</div>';          // 解析不了：原文
      } else if (parts.fm != null) { fmHtml = ''; }                             // 空 fm：什么都不画
      var fn = extractFootnotes(parts.body);                      // 先抽定义，再换引用
      var fnRefs = replaceFootnoteRefs(fn.src, fn.defs); var html; try {
        html = S.md.render(fnRefs.src, { big: big, noHl: bytes > HLJS_LIMIT, basePath: S.basePath });
      } catch (e) { log('markdown 渲染异常，降级为纯文本', e); fallbackText(S.root, text); return; }
      // 消毒在插入 DOM 之前做（DOMParser 惰性文档，避免 <img onerror> 先跑）
      S.root.innerHTML = fmHtml + sanitizeHtml(html);
      try {                                                       // 结构化后处理
        transformCallouts(S.root); wrapTables(S.root); wireTaskLists(S.root);
        wireImages(S.root); buildFootnotes(S.root, fn.defs, fnRefs.refs, fnRefs.occ);
      } catch (e) { log('后处理异常（正文已渲染）', e); } addCopyButtons(S.root);
      var root = S.root; var hasMath = root.querySelector('.math-inline,.math-block');
      var hasMmd = root.querySelector('.mermaid-src');
      if (big) {                                                  // 大文档：正文先出，空闲再排版
        var later = function () { if (my !== S.seq) return;
          if (hasMath) ensureKatex().then(function () { if (my === S.seq) renderMath(root); });
          if (hasMmd) renderMermaid(root); };
        if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(later, { timeout: 1200 });
        else setTimeout(later, 60); return; }
      var jobs = [];
      if (hasMath) jobs.push(ensureKatex().then(function () { if (my === S.seq) renderMath(root); }));
      // mermaid：等首帧画完再注入 3.3MB 的库，避免阻塞正文首屏
      if (hasMmd) { jobs.push(new Promise(function (resolve) {
          afterPaint(function () { renderMermaid(root).then(resolve, resolve); }); })); }
      return Promise.all(jobs).then(function () { }); }).catch(function (e) {
      log('render 未预期异常', e);
      try { if (S.root && my === S.seq) fallbackText(S.root, text); } catch (e2) { } }); }
  window.Preview = { mount: mount, render: render, setTheme: setTheme, // 非契约扩展
    configure: function (opts) { if (!opts) return S;
      if (opts.vaultRoot != null) S.vaultRoot = opts.vaultRoot;
      if (opts.vaultHost != null) S.vaultHost = opts.vaultHost;
      if (opts.basePath != null) { S.basePath = opts.basePath; S.basePathSet = true; }
      if (typeof opts.imageResolver === 'function') S.imageResolver = opts.imageResolver;
      if (opts.theme) setTheme(opts.theme); return S; },
    setImageResolver: function (fn) { S.imageResolver = fn || null; },
    setBasePath: function (p) { S.basePath = p == null ? '' : String(p); S.basePathSet = p != null; },
    onWikilink: null,       // 宿主可直接覆盖：(detail) => {}
    get state() { return S; } };
  ensureVaultRoot();        // 启动时就试一次（api 若还没定义，mount/render 里会再试）
})();
