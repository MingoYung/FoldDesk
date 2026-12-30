// Build a single offline HTML document from Antigravity's current web UI.
// Usage: node bundle.cjs --site ../site --out /path/to/preview.html
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require(process.env.FOLDDESK_TYPESCRIPT || 'typescript');
if (ts.version !== '6.0.3') throw new Error('Use TypeScript 6.0.3 to reproduce this preview');
function argument(name) {
    const index = process.argv.indexOf(name);
    if (index < 0 || !process.argv[index + 1]) throw new Error('Missing ' + name);
    return path.resolve(process.argv[index + 1]);
}
const site = fs.realpathSync(argument('--site'));
const live = process.argv.includes('--live');
const out = argument('--out');
const modules = new Map();
const dependencies = new Map();
const read = file => fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
const id = file => path.relative(site, file).split(path.sep).join('/');
function resolveLocal(file, url) {
    if (!url || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) throw new Error('Expected a relative asset: ' + url);
    const resolved = fs.realpathSync(path.resolve(url.startsWith('/') ? site : path.dirname(file),
        url.replace(/^\//, '')));
    const relative = path.relative(site, resolved);
    if (!relative || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
        throw new Error('Asset outside site: ' + url);
    }
    return resolved;
}
function source(file) {
    if (id(file) === 'controller.js') return live ? read(path.join(site,'live-controller.js')) : read(path.join(__dirname, 'preview-controller.js'));
    return read(file);
}
function compile(file) {
    const name = id(file);
    if (modules.has(name)) return name;
    const code = source(file);
    const result = ts.transpileModule(code, {fileName: name, reportDiagnostics: true, compilerOptions: {
        target: ts.ScriptTarget.ES5, module: ts.ModuleKind.CommonJS, downlevelIteration: true,
        ignoreDeprecations:'6.0', newLine: ts.NewLineKind.LineFeed, removeComments: true
    }});
    if (result.diagnostics.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(result.diagnostics, {
        getCurrentDirectory: () => site, getCanonicalFileName: n => n, getNewLine: () => '\n'
    }));
    modules.set(name, result.outputText);
    const imports = {};
    for (const reference of ts.preProcessFile(code, true, true).importedFiles) {
        const spec = reference.fileName;
        imports[spec] = compile(resolveLocal(file, spec));
    }
    dependencies.set(name, imports);
    return name;
}
const mime = {'.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.jpeg':'image/jpeg',
    '.svg':'image/svg+xml','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf'};
const embedded = new Set();
function embed(file, value) {
    if (/^(?:data:|#)/i.test(value)) return value;
    const split = value.indexOf('#');
    const local = resolveLocal(file, split < 0 ? value : value.slice(0, split));
    const type = mime[path.extname(local).toLowerCase()];
    if (!type) throw new Error('Unknown offline asset type: ' + local);
    embedded.add(id(local));
    return 'data:' + type + ';base64,' + fs.readFileSync(local).toString('base64') + (split < 0 ? '' : value.slice(split));
}
function insetComponents(value) {
    const parts = [];
    let depth = 0, token = '';
    for (const ch of value.trim()) {
        if (/\s/.test(ch) && depth === 0) {
            if (token) parts.push(token);
            token = '';
        } else {
            token += ch;
            if (ch === '(') depth++;
            if (ch === ')') depth--;
        }
    }
    if (token) parts.push(token);
    return parts;
}
function legacyCss(css) {
    // Precede modern declarations with equivalents understood by older Android WebViews.
    // The original declarations keep their source order and win on current engines.
    return css.replace(/^([ \t]*)([a-z-]+):\s*([^{};]+);/gm, (declaration, indent, prop, raw) => {
        const value = raw.trim();
        const lines = [];
        const fallback = (name, val) => lines.push(indent + name + ': ' + val + ';\n');
        if (prop === 'inset') {
            const important = /\s*!important$/i.test(value) ? ' !important' : '';
            const parts = insetComponents(value.replace(/\s*!important$/i,''));
            if (parts.length > 0 && parts.length <= 4) {
                const [top, right=top, bottom=top, left=right] = parts;
                for (const [name, val] of Object.entries({top,right,bottom,left})) fallback(name, val+important);
            }
        }
        if (/\d(?:d|s|l)v[hw]/.test(value)) {
            fallback(prop, value.replace(/(\d)[dsl]v([hw])/g,'$1v$2'));
        }
        if (/env\(safe-area-inset-/.test(value)) {
            const safe = value.replace(/max\(\s*([\d.]+px)\s*,\s*env\(safe-area-inset-\w+\s*,\s*[\d.]+px\)\s*\)/g,'$1');
            if (safe !== value) fallback(prop,safe);
        }
        if (prop === 'width' || prop === 'height') {
            const minimum = value.match(/^min\((.+),\s*([\d.]+px)\)$/);
            const maximum = value.match(/^max\((.+),\s*([\d.]+px)\)$/);
            if (minimum) { fallback(prop,minimum[2]); fallback('max-'+prop,minimum[1]); }
            if (maximum) { fallback(prop,maximum[1]); fallback('min-'+prop,maximum[2]); }
        }
        if (prop === 'max-width' && value.startsWith('min(100%,')) fallback(prop,'100%');
        if (value.includes('clamp(')) {
            // Preserve AG's variable-dependent preferred dimensions when clamp() is unavailable.
            const preferred = value.replace(/clamp\([\d.]+px,\s*(calc\(var\(--[\w-]+,\s*[\d.]+px\)\s*\*\s*[\d.]+\)),\s*[\d.]+px\)/g,'$1');
            if (preferred !== value) fallback(prop,preferred);
        }
        return lines.join('') + declaration;
    });
}
function styles(file) {
    const css = read(file);
    if (/@import\b/i.test(css)) throw new Error('Use a bundled stylesheet link instead of CSS @import: ' + id(file));
    return legacyCss(css).replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (_, quote, url) =>
        'url("' + embed(file, url.trim()) + '")');
}
const desk = resolveLocal(path.join(site,'index.html'), 'desk.html');
let html = read(desk);
if (live) html = html.replace('<title>FoldDesk · 远程桌面</title>', '<title>Fold Desk</title>')
    .replace('</head>', '<link rel="stylesheet" href="./live-panel.css"></head>');
if (/<iframe\b/i.test(html)) throw new Error('Offline entry must be a single document');
html = html.replace(/<link\b[^>]*>/gi, tag => {
    const href = tag.match(/\bhref=["']([^"']+)["']/i)?.[1];
    if (!href) return tag;
    if (/\brel=["']stylesheet["']/i.test(tag)) return '<style>\n' + styles(resolveLocal(desk,href)) + '\n</style>';
    return tag.replace(href, embed(desk,href));
});
html = html.replace(/<(?:img|source)\b[^>]*>/gi, tag => {
    if (/\bsrcset\s*=/i.test(tag)) throw new Error('Offline build requires a static image src');
    return tag.replace(/\bsrc=(["'])([^"']+)\1/i, (_, q, value) => 'src="' + embed(desk,value) + '"');
});
const sourceScripts = [...html.matchAll(/<script\b([^>]*)>\s*<\/script>/gi)];
if (sourceScripts.length !== 1 || !/\btype=["']module["']/.test(sourceScripts[0][1])) {
    throw new Error('Expected one Antigravity ES module entry');
}
const entry = sourceScripts[0][1].match(/\bsrc=["']([^"']+)["']/)?.[1];
const entryId = compile(resolveLocal(desk,entry));
const orientationId = compile(resolveLocal(desk,'./orientation.js'));
html = html.replace(sourceScripts[0][0], '');
if (/<script\b/i.test(html)) throw new Error('Unexpected inline script in source');
const wrappers = Array.from(modules, ([name, code]) =>
    JSON.stringify(name) + ': function(require, exports) {\n' + code + '\n}').join(',\n');
let bootstrap = [
    '(function () { "use strict";',
    "var broken = false; function failed() { broken = true; document.title = 'FoldDesk/2/error/script'; }",
    "window.addEventListener('error', function (event) { if (event.message) failed(); });",
    'try {', read(path.join(__dirname,'compat.js')),
    'var modules = {' + wrappers + '};',
    'var deps = ' + JSON.stringify(Object.fromEntries(dependencies)) + ', cache = {};',
    'function load(id) { if (cache[id]) return cache[id]; var exports = cache[id] = {};',
    'modules[id](function (relative) { return load(deps[id][relative]); }, exports); return exports; }',
    'load(' + JSON.stringify(entryId) + ');',
    'Promise.resolve().then(function () {',
    "if (!window.foldDeskPreviewReady || !document.querySelector('button')) { failed(); return; }",
    // Old WebViews can run JS and report a ready title even when the native view is full-sized
    // but the HTML layout viewport has collapsed to one or two pixels.
    'var attempts = 0; function checkSize() {',
    'if (broken) return;',
    "var app = document.getElementById('app'), stage = document.getElementById('key-overlay') || document.querySelector('.stage');",
    'var a = app && app.getBoundingClientRect(), s = stage && stage.getBoundingClientRect();',
    'if (a && s && a.width >= 40 && a.height >= 40 && s.width >= 16 && s.height >= 12) {',
    "document.title = 'FoldDesk/2/ready/' + load(" + JSON.stringify(orientationId) + ').getOrientation();',
    "} else if (++attempts >= 25) { document.title = 'FoldDesk/2/error/layout'; }",
    'else { setTimeout(checkSize, 160); } } checkSize();',
    '}).catch(failed); } catch (failure) { failed(); } }());'
].join('\n').replace(/<\/script/gi, '<\\/script');
if (live) bootstrap = bootstrap.replaceAll('FoldDesk/2/', 'Fold Desk/4/').replaceAll('foldDeskPreviewReady','foldDeskLiveReady');
const scriptHash = crypto.createHash('sha256').update(bootstrap).digest('base64');
const policy = (live ? "media-src blob: 'self'; " : "") + "default-src 'none'; script-src 'sha256-" + scriptHash + "'; style-src 'unsafe-inline'; "
    + "img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; "
    + "base-uri 'none'; form-action 'none'";
html = html.replace(/<head>/i, '<head>\n<meta http-equiv="Content-Security-Policy" content="' + policy + '">');
html = html.replace(/<\/head>/i, '<style>dialog:not([open]){display:none}.fd-modal-open::before{content:"";position:fixed;top:0;bottom:0;left:0;right:0;background:rgba(0,0,0,.60);z-index:1000}.fd-fallback-dialog[open]{position:fixed;z-index:1001;top:50%;left:50%;right:auto;bottom:auto;transform:translate(-50%,-50%);margin:0;max-height:94%;overflow:auto}</style>\n</head>');
html = html.replace(/<\/body>/i, () => '<script>' + bootstrap + '</script>\n</body>');
fs.writeFileSync(out, html, 'utf8');
console.log('Offline page:', modules.size, 'local modules;', embedded.size, 'embedded assets;', Buffer.byteLength(html), 'bytes');
