import fs from 'node:fs';
const load = name => fs.readFileSync(new URL('./'+name, import.meta.url),'utf8');
const engine = load('engine.js').split('// In enhanced mode')[0].replace(/^export /gm,'');
const saver = ['savings.js','splitter.js','book-editor.js'].map(name =>
    load(name).replace(/^import .*$/gm,'').replace(/^export /gm,'')).join('\n');
const ui = load('index.js')
    .replace(/^import .*$/gm,'')
    .replace('const host = globalThis;', '')
    .replace('const standalone = host === globalThis;', 'const standalone = false;')
    .replace('const enhanced = wi.worldBookBoostVersion === 1;', 'const enhanced = false;')
    .replace(/if \(enhanced\) \{[^]*?\n\}/, '')
    .replace(' && typeof wi.parseRegexFromString === \'function\'', '')
    .replace('wi.world_info_match_whole_words ?? true', "doc.getElementById('world_info_match_whole_words')?.checked ?? true")
    .replace('wi.scan_state?.NONE === 0', "typeof state.next === 'number'")
    .replace("enhanced ? '增强版' : '普通版'", "'助手版'");
const content = [
    '(() => {',
    'const host = window.parent;',
    "if (!host.SillyTavern?.getContext || host.document.getElementById('worldbook-boost')) return;",
    engine, saver, ui,
    "const style = doc.createElement('style');",
    'style.textContent = '+JSON.stringify(load('style.css'))+';',
    'doc.head.append(style);',
    "window.addEventListener('pagehide', () => {",
    '    for (const [type, fn] of subscriptions) eventSource.removeListener(type, fn);',
    "    if (typeof jq === 'function') jq(doc).off('.worldBookBoost');",
    '    panel?.remove();',
    '    style.remove();',
    '}, { once: true });',
    '})();',
].join('\n');
new Function(content);
const script = {
    type:'script', id:'a9779c83-cb48-47aa-8718-7c963fc316f1', name:'世界书加速器 · 手机助手版',
    enabled:false, content, info:'v1.3.0 · 扩展设置 → 世界书加速器 → 仅预览 → 自动拆书。可按关键词和别名选择分块，也可本地拆书、改词并导出副本。不要与独立扩展重复安装。',
    button:{enabled:false,buttons:[]}, data:{}, export_with:{data:false,button:false},
};
fs.writeFileSync(new URL('./世界书加速器-酒馆助手.json',import.meta.url),JSON.stringify(script,null,2));
