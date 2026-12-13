import * as wi from '../../../world-info.js';
import { bridge, defaults, createScan, prepare } from './engine.js';

const host = globalThis;
const doc = host.document;
const getContext = () => host.SillyTavern.getContext();
const subscriptions = [];
const { eventSource, eventTypes: events, extensionSettings } = getContext();
const enhanced = wi.worldBookBoostVersion === 1;
const settings = extensionSettings.worldBookBoost = { ...defaults, ...extensionSettings.worldBookBoost };
const now = () => performance.now();
const totals = () => ({ plain: 0, reused: 0, skipped: 0 });
let current, last, previous, panel;
const recent = new WeakMap();

function on(name, fn) {
    if (!events[name]) return;
    const listener = (...args) => {
        try { fn(...args); }
        catch (error) { console.warn('[WorldBook Boost]', name, error); }
    };
    eventSource.on(events[name], listener);
    subscriptions.push([events[name], listener]);
}

if (enhanced) {
    globalThis[bridge] = (ctx, dryRun) => {
        const stats = !dryRun && current ? current.stats : totals();
        return createScan(ctx, { ...settings }, stats);
    };
}

on('GENERATION_STARTED', (_type, _opts, dry) => {
    if (dry) return;
    current = {
        start: now(), stats: totals(), saved: 0, total: 0, active: 0, loops: 0, ms: 0,
        requests: 0, tokenMs: 0, enabled: settings.enabled,
    };
    render();
});

on('WORLDINFO_ENTRIES_LOADED', data => {
    const lists = [data.globalLore, data.characterLore, data.chatLore, data.personaLore];
    if (current) {
        current.scanStart = now();
        current.total = lists.reduce((n, list) => n + (list?.length || 0), 0);
    }
    if (!enhanced && settings.enabled && settings.plain && typeof wi.parseRegexFromString === 'function') {
        const saved = prepare(lists, wi.world_info_match_whole_words ?? true);
        if (current) current.saved += saved;
    }
});

on('WORLDINFO_SCAN_DONE', data => {
    const state = data.state;
    const limit = Number(settings.rounds);
    const stop = settings.enabled && [1, 2, 3, 5].includes(limit) &&
        state?.loopCount >= limit && state.next > 0 && wi.scan_state?.NONE === 0;
    if (stop) state.next = 0;
    if (!current || !state) return;
    current.limited ||= stop;
    current.overflow ||= data.budget?.overflowed;
    current.loops++;
    current.active = data.activated?.entries?.size ?? 0;
    if (current.scanStart != null) {
        const end = now();
        current.ms += end - current.scanStart;
        current.scanStart = state.next ? end : null;
    }
    render();
});

// Observe timing only. Never intercept requests, bodies, or responses.
const jq = host.jQuery;
if (typeof jq === 'function') {
    jq(doc).on('ajaxSend.worldBookBoost', (_e, request, config) => {
        if (current?.scanStart == null || !config.url?.startsWith('/api/tokenizers/')) return;
        current.requests++;
        recent.set(request, [current, now()]);
    }).on('ajaxComplete.worldBookBoost', (_e, request) => {
        const record = recent.get(request);
        if (record) {
            record[0].tokenMs += now() - record[1];
            recent.delete(request);
        }
    });
}

function finish(complete) {
    if (!current) return;
    if (complete) current.elapsed = now() - current.start;
    previous = last;
    last = current;
    current = null;
    render();
}
on('GENERATE_AFTER_DATA', (_data, dry) => { if (!dry) finish(true); });
on('GENERATION_STOPPED', () => finish(false));
on('GENERATION_ENDED', () => finish(false));
on('CHAT_CHANGED', () => { current = last = previous = null; render(); });

const duration = t => t == null ? '—' : t < 1000 ? Math.round(t) + ' ms' : (t / 1000).toFixed(2) + ' 秒';
const label = run => run.enabled ? '开启' : '关闭';
function render() {
    if (!panel) return;
    const r = current || last;
    const output = panel.querySelector('output');
    if (!r) {
        output.textContent = '发送一条消息后，这里会显示组装耗时。';
        return;
    }
    const rows = [
        (current ? '组装中' : '上次组装 ' + duration(r.elapsed)) + ' · 加速' + label(r),
        '世界书扫描 ' + (r.loops ? duration(r.ms) : '—') + ' · ' + r.loops + ' 轮',
        '载入 ' + r.total + ' 条 · 激活 ' + r.active + ' 条',
    ];
    if (enhanced) {
        rows.push('跳过宏处理 ' + r.stats.plain + ' 次 · 复用文本 ' + r.stats.reused + ' 次',
            '省去预算检查 ' + r.stats.skipped + ' 次');
    } else rows.push('合并后减少 ' + r.saved + ' 个主关键词');
    if (jq) rows.push('扫描期间分词请求 ' + r.requests + ' 次 · 累计 ' + duration(r.tokenMs));
    if (!current && previous?.elapsed != null) rows.push('前一次组装 ' + duration(previous.elapsed) + '（加速' + label(previous) + '）');
    if (r.limited) rows.push('已按你的设置提前停止扫描，后续条目可能未触发。');
    if (r.overflow) rows.push('酒馆报告世界书预算已满。');
    if (!current && !r.elapsed) rows.push('未收到组装完成事件，无法计算总耗时。');
    else if (!current && r.ms < r.elapsed * 0.2) rows.push('扫描占比较低，可检查其他扩展和提示词处理。');
    else if (r.tokenMs > r.ms * 0.5) rows.push('分词请求耗时较多，可检查酒馆服务器的连接延迟。');
    output.textContent = rows.join('\n');
}

function mount() {
    const parent = doc.querySelector('#extensions_settings2') || doc.querySelector('#extensions_settings');
    if (!parent || panel) return;
    panel = doc.createElement('div');
    panel.id = 'worldbook-boost';
    panel.className = 'extension_container';
    panel.innerHTML = `
    <div class="inline-drawer">
      <div class="inline-drawer-toggle inline-drawer-header">
        <b>世界书加速器</b><span class="wbb-mode"></span>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
      </div>
      <div class="inline-drawer-content">
        <label class="checkbox_label"><input type="checkbox" data-key="enabled">开启优化（关闭后仍计时）</label>
        <label class="checkbox_label"><input type="checkbox" data-key="plain"><span class="wbb-plain"></span></label>
        <label class="checkbox_label wbb-budget"><input type="checkbox" data-key="budget">预算充足时减少 GPT 分词请求</label>
        <label>最多扫描轮数
          <select class="text_pole" data-key="rounds">
            <option value="0">跟随酒馆（推荐）</option>
            <option value="1">1 轮</option><option value="2">2 轮</option>
            <option value="3">3 轮</option><option value="5">5 轮</option>
          </select>
        </label>
        <small>限制轮数可能漏掉递归触发、延迟条目和最低激活数补扫。设置对所有角色生效。</small>
        <output></output>
        <small>组装计时到请求数据就绪为止，不包括模型等待。扫描计时从条目载入后开始。</small>
      </div>
    </div>`;
    panel.querySelector('.wbb-mode').textContent = enhanced ? '增强版' : '普通版';
    panel.querySelector('.wbb-plain').textContent = enhanced ? '跳过普通关键词的宏处理' : '合并纯中文、数字主关键词';
    if (!enhanced) panel.querySelector('.wbb-budget').remove();
    const fields = panel.querySelectorAll('[data-key]');
    function sync() {
        fields.forEach(field => {
            const key = field.dataset.key;
            if (field.type === 'checkbox') field.checked = !!settings[key];
            else field.value = String(settings[key]);
            field.disabled = key !== 'enabled' && !settings.enabled;
        });
    }
    fields.forEach(field => field.addEventListener('change', () => {
        settings[field.dataset.key] = field.type === 'checkbox' ? field.checked : Number(field.value);
        sync();
        getContext().saveSettingsDebounced();
    }));
    parent.append(panel);
    sync();
    render();
}
mount();
on('APP_READY', mount);
