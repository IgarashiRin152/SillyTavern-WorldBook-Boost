import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const plugin = 'SillyTavern-WorldBook-Boost';
const files = ['manifest.json', 'style.css', 'index.js', 'engine.js', 'savings.js', 'splitter.js', 'book-editor.js'];
const digest = data => createHash('sha256').update(data).digest('hex');
const read = file => fs.readFileSync(file, 'utf8');
function ensure(ok, message) { if (!ok) throw new Error(message); }

export function patch(source) {
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    function edit(anchor, replacement) {
        const at = source.indexOf(anchor);
        ensure(at >= 0 && at === source.lastIndexOf(anchor), '酒馆接口不匹配，无法启用增强版。可以使用普通版。');
        source = source.slice(0, at) + replacement.replace(/\n/g, eol) + source.slice(at + anchor.length);
    }
    ensure(!source.includes('worldBookBoostVersion'), '检测到已有增强接口。请先还原。');
    const start = 'export async function checkWorldInfo(';
    edit(start, 'export const worldBookBoostVersion = 1;\n\n' + start);
    const buffer = 'const buffer = new WorldInfoBuffer(chat, globalScanData);';
    edit(buffer, buffer + "\n    const wbb = globalThis[Symbol.for('worldbook-boost.v1')]?.(context, isDryRun);");
    edit('const textToScan = buffer.get(entry, scanState);',
        'const textToScan = wbb ? wbb.text(buffer, entry, scanState, count, buffer.getDepth()) : buffer.get(entry, scanState);');
    for (const key of ['key', 'keysecondary']) {
        const call = 'substituteParams(' + key + ');';
        edit('= ' + call, '= wbb ? wbb.key(' + key + ', substituteParams) : ' + call);
    }
    edit('if (!entry.ignoreBudget && (textToScanTokens + (await getTokenCountAsync(newContent))) >= budget)',
        'if (!entry.ignoreBudget && !wbb?.fits(newContent, budget - textToScanTokens, count) && (textToScanTokens + (await getTokenCountAsync(newContent))) >= budget)');
    const check = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: source, encoding: 'utf8' });
    ensure(check.status === 0, '增强代码语法检查失败，未写入。');
    return source;
}

function replace(file, data, expected) {
    const tmp = file + '.worldbook-boost.tmp';
    fs.writeFileSync(tmp, data, { flag: 'wx' });
    try {
        ensure(digest(fs.readFileSync(file)) === expected, '文件已变化，停止覆盖。');
        fs.renameSync(tmp, file);
    } finally {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
}

export function run(action, dir) {
    ensure(['install', 'enhance', 'restore'].includes(action) && dir, '用法：node setup.mjs install|enhance|restore "酒馆根目录"');
    const root = fs.realpathSync(dir);
    const pkg = JSON.parse(read(path.join(root, 'package.json')));
    ensure(pkg.name === 'sillytavern', '请选择包含 SillyTavern 的 package.json 的根目录。');
    const scripts = path.join(root, 'public', 'scripts');
    const core = path.join(scripts, 'world-info.js');
    const target = path.join(scripts, 'extensions', 'third-party', plugin);
    const backup = path.join(root, '.worldbook-boost-backup');
    const info = path.join(backup, 'hashes.json');
    const original = path.join(backup, 'world-info.js.orig');
    const source = read(core);
    if (action === 'restore') {
        const hashes = JSON.parse(read(info));
        const data = fs.readFileSync(original);
        ensure(hashes.before === digest(data), '备份校验不通过，请人工检查。');
        ensure(hashes.after === digest(source), '酒馆已更新或文件另有改动，为避免覆盖，已停止还原。');
        replace(core, data, hashes.after);
        fs.unlinkSync(info);
        fs.unlinkSync(original);
        return '已还原 world-info.js，普通版仍保留。重启酒馆并强制刷新网页。';
    }
    const enhanced = action === 'enhance';
    if (enhanced) {
        ensure(/^1\.1[3-9]\.\d+$/.test(pkg.version), '增强版仅针对 1.13.x 至 1.19.x。请选择普通版。');
        ensure(!fs.existsSync(info) && !fs.existsSync(original), '已有备份，请先还原或检查备份。');
    }
    const result = enhanced ? patch(source) : null;
    const bundle = files.map(file => [path.join(target, file), fs.readFileSync(path.join(here, file))]);
    for (const [dest, data] of bundle) {
        ensure(!fs.existsSync(dest) || digest(fs.readFileSync(dest)) === digest(data), '目标有同名且内容不同的文件，请先备份并移走旧版：' + dest);
    }
    fs.mkdirSync(target, { recursive: true });
    for (const [dest, data] of bundle) {
        if (!fs.existsSync(dest)) fs.writeFileSync(dest, data, { flag: 'wx' });
    }
    if (enhanced) {
        fs.mkdirSync(backup, { recursive: true });
        fs.writeFileSync(original, source, { flag: 'wx' });
        fs.writeFileSync(info, JSON.stringify({ before: digest(source), after: digest(result) }), { flag: 'wx' });
        replace(core, result, digest(source));
    }
    return '扩展已安装到 ' + target + (enhanced ? '\n增强接口已启用。原文件备份在 ' + backup : '') + '\n请重启酒馆并强制刷新网页。';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try { console.log(run(process.argv[2], process.argv[3])); }
    catch (e) { console.error('操作未完成：' + e.message); process.exitCode = 1; }
}
