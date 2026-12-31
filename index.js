import { scanBooks } from './splitter.js';
import { mountBookEditor } from './book-editor.js';
import * as wi from '../../../world-info.js';
import { bridge, defaults, createScan, prepare, screenInitial, screenNext, searchText } from './engine.js';
import { savingDefaults, savingOptions, optimizeLore, protectedSources, measurePrompt, estimateBill } from './savings.js';

const host = globalThis;
const doc = host.document;
const getContext = () => host.SillyTavern.getContext();
const subscriptions = [];
const { eventSource, eventTypes: events, extensionSettings } = getContext();
const enhanced = wi.worldBookBoostVersion === 1;
const settings = extensionSettings.worldBookBoost = { ...defaults, ...savingDefaults, ...extensionSettings.worldBookBoost };
const now = () => host.performance.now();
const totals = () => ({ plain: 0, reused: 0, skipped: 0 });
let current, last, previous, panel, clearBook;
const recent = new WeakMap();
const standalone = host === globalThis;
const hasRounds = !!events.WORLDINFO_SCAN_DONE;

// ST passes a reference to the processed chat; do not persist it, log it or
// clone it. Read only when the corresponding world info has finished loading.
if (standalone) {
    host.worldBookBoostCaptureChat = (chat) => {
        if (current && hasRounds && ((!enhanced && settings.enabled && settings.screen) || current.economy)) {
            current.chat = chat;
        }
    };
}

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

on('GENERATION_STARTED', (type, _opts, dry) => {
    if (dry) return;
    const options = savingOptions(settings);
    const eligible = hasRounds && options.savings !== 'off' &&
        ['normal', 'regenerate', 'swipe', 'continue', '', undefined].includes(type);
    current = {
        economy: eligible ? options : null,
        start: now(), stats: totals(), saved: 0, total: 0, active: 0, loops: 0, ms: 0,
        requests: 0, tokenMs: 0, enabled: settings.enabled, rounds: [], screened: 0,
    };
    render();
});

on('WORLDINFO_ENTRIES_LOADED', data => {
    const lists = [data.globalLore, data.characterLore, data.chatLore, data.personaLore];
    if (current) {
        // Filter transient entries before the native scan can reject an
        // oversized parent. Never replace an array on its containing object.
        current.scanStart = now();
        current.firstStart ??= current.scanStart;
        if (current.economy?.autoSplit && settings.autoSplit && settings.enabled &&
            settings.savings === current.economy.savings) {
            current.split = scanBooks(lists, current.chat ?? getContext().chat, current.economy);
        }
        if (current.economy) current.protectedIds = protectedSources(lists);
        current.beforeCount = 0;
        current.pending = 0;
        current.total = lists.reduce((n, list) => n + (list?.length || 0), 0);
    }
    if (!enhanced && settings.enabled && settings.plain && typeof wi.parseRegexFromString === 'function') {
        const saved = prepare(lists, wi.world_info_match_whole_words ?? true);
        if (current) current.saved += saved;
    }
    if (current?.chat) {
        const chat = current.chat;
        if (!current.economy) delete current.chat;
        if (!settings.enabled || !settings.screen || enhanced || !standalone ||
            !hasRounds || wi.scan_state?.RECURSION !== 2 ||
            !wi.checkWorldInfo?.toString().includes('WORLDINFO_SCAN_DONE')) return;
        const depth = wi.world_info_depth;
        const text = searchText(chat, getContext().extensionPrompts, depth);
        current.pending = screenInitial(lists, text, depth);
        current.dynamic = text == null;
    }
});

on('WORLDINFO_SCAN_DONE', data => {
    const state = data.state;
    const limit = Number(settings.rounds);
    const stop = settings.enabled && [1, 2, 3, 5].includes(limit) &&
        state?.loopCount >= limit && state.next > 0 && wi.scan_state?.NONE === 0;
    if (stop) state.next = 0;
    const nextCount = screenNext(data, !enhanced && settings.enabled && settings.screen);
    if (!current || !state) return;
    if (current.economy && !current.savingsReport && state.next === 0 && settings.enabled &&
        settings.savings === current.economy.savings) {
        const chat = current.chat ?? getContext().chat;
        current.savingsReport = optimizeLore(data.activated?.entries, current.economy, chat, current.protectedIds);
        delete current.chat;
        delete current.protectedIds;
    }
    current.limited ||= stop;
    current.overflow ||= data.budget?.overflowed;
    current.loops++;
    current.active = current.savingsReport?.activated ?? data.activated?.entries?.size ?? 0;
    if (current.scanStart != null) {
        const end = now();
        const elapsed = end - current.scanStart;
        current.ms += elapsed;
        current.screened += current.pending;
        current.rounds.push({elapsed, added:current.active - current.beforeCount, skipped:current.pending,
            start:current.scanStart, end});
        current.beforeCount = current.active;
        current.pending = nextCount;
        current.lastEnd = end;
        current.scanStart = state.next ? end : null;
    }
    render();
});

// Observe timing only. Never intercept requests, bodies, or responses.
const jq = host.jQuery;
if (typeof jq === 'function') {
    jq(doc).on('ajaxSend.worldBookBoost', (_e, request, config) => {
        if (current?.scanStart == null || !config.url?.includes('/api/tokenizers/')) return;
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

function finish(complete, data) {
    if (!current) return;
    delete current.chat;
    delete current.protectedIds;
    if (complete && current.economy && !current.savingsReport && current.total === 0) {
        current.savingsReport = optimizeLore(new Map(), current.economy, getContext().chat);
    }
    if (complete && current.economy && current.savingsReport) {
        current.promptStats = measurePrompt(data, last?.promptStats);
    }
    if (complete) current.elapsed = now() - current.start;
    // Resource Timing also covers fetch and XHR outside jQuery. Report
    // separately since these observations can describe the same request.
    const resources = host.performance?.getEntriesByType?.('resource') ?? [];
    const tokens = resources.filter(x => x.name.split('?')[0].includes('/api/tokenizers/') &&
        current.rounds.some(t => x.startTime >= t.start && x.startTime <= t.end));
    current.resources = tokens.length;
    current.resourceMs = tokens.reduce((sum,x) => sum + x.duration,0);
    previous = last ? { elapsed: last.elapsed, enabled: last.enabled } : null;
    last = current;
    current = null;
    render();
}
on('GENERATE_AFTER_DATA', (data, dry) => { if (!dry) finish(true, data); });
on('GENERATION_STOPPED', () => finish(false));
on('GENERATION_ENDED', () => finish(false));
on('CHAT_CHANGED', () => { clearBook?.(); current = last = previous = null; render(); });

const duration = t => t == null ? '—' : t < 1000 ? Math.round(t) + ' ms' : (t / 1000).toFixed(2) + ' 秒';
const label = run => run.enabled ? '开启' : '关闭';
function renderSavings(run) {
    const root = panel.querySelector('.wbb-saver');
    const mode = savingOptions(settings).savings;
    const enabled = hasRounds && mode !== 'off';
    root.querySelectorAll('[data-savings]').forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.savings === mode));
        button.disabled = !settings.enabled || !hasRounds;
    });
    root.querySelector('.wbb-tools').hidden = !enabled;
    root.querySelector('.wbb-hint').textContent = !hasRounds ? '当前酒馆缺少逐轮扫描事件。'
        : !settings.enabled ? '请先开启优化。'
        : mode === 'off' ? '默认关闭。建议先预览一次，设置对所有角色生效。'
        : mode === 'preview' ? '只计算方案，不删减或移动本轮条目。发送消息仍会计费。'
        : '所有角色生效。可能略过部分设定，关闭后下一轮恢复。';
    const info = root.querySelector('.wbb-split-status');
    info.hidden = !enabled || !settings.autoSplit;
    const split = run?.split;
    info.textContent = split && split.books ?
        (mode === 'preview' ? '预览' : '初筛') + ' · 拆开 ' + split.books + ' 条，命中 ' + split.hits +
        ' / ' + split.parts + ' 块，另留 ' + split.core + ' 块核心。' +
        '拆书范围约 ' + split.before.toLocaleString('zh-CN') + ' → ' + split.kept.toLocaleString('zh-CN') +
        ' Token。' + (split.examples.length ? '命中词有 ' + split.examples.join('、') + '。' : '') +
        '最终插入受酒馆条件与预算限制。下方只统计原生扫描后的条目。' :
        split ? '未发现可拆条目。普通世界书按原规则扫描。' :
        run?.savingsReport ? '未取得可用的近期消息，保留原书。' : '自动提取关键词与别名，按近期消息匹配。无命中的普通分块不发送。';
    if (!enabled) {
        root.querySelector('.wbb-report').textContent = '';
        return;
    }
    root.querySelector('.wbb-price-name').textContent = settings.charge === 'flat' ? '每次价格' : '每百万输入';
    const report = run?.savingsReport?.mode === mode ? run.savingsReport : null;
    const saved = report ? Math.max(0, report.before - report.after) : 0;
    const ratio = report?.before ? Math.round(100 * saved / report.before) : 0;
    for (const [key, value] of Object.entries({ before: report?.before, after: report?.after, saved })) {
        root.querySelector('[data-stat="' + key + '"]').textContent = report ? value.toLocaleString('zh-CN') : '—';
    }
    root.querySelector('.wbb-track span').style.width = ratio + '%';
    const output = root.querySelector('.wbb-report');
    if (!report) {
        output.textContent = run === current && current ? '正在组装…' : '发送一条普通消息后查看世界书用量。';
        return;
    }
    const rows = [
        (report.mode === 'preview' ? '上次预览' : '本轮方案') +
            (split?.books ? ' · 扫描后再省约 ' : ' · 世界书约省 ') + ratio + '%',
        '略过 ' + report.blocks + ' 块 · 重复 ' + report.duplicates + ' 条 · 超预算 ' + report.trimmed + ' 条',
        '保护 ' + report.protected + ' 条 · 后移 ' + report.moved + ' 条',
    ];
    if (report.duplicates && report.before) {
        rows.push('去重约少发 ' + report.duplicateTokens + ' Token，占原世界书 ' +
            (100 * report.duplicateTokens / report.before).toFixed(1) + '%');
    }
    if (report.affected.length) rows.push('涉及条目（最多 8 个） ' + report.affected.join('、'));
    if (report.missing && report.before) rows.push('未取得近期消息，本轮保留原文。');
    if (report.over) rows.push('需保留的内容超过软上限，已保留完整条目。');
    if (run.promptStats) {
        const match = run.promptStats.prefix;
        rows.push('组装输入约 ' + run.promptStats.tokens.toLocaleString('zh-CN') + ' Token');
        rows.push(match == null ? '首轮暂无前缀对比' : '与上一轮相同的开头约占 ' + match + '%');
    }
    const bill = estimateBill(report, run.promptStats, settings);
    const money = n => Number(n.toFixed(6)).toString();
    if (bill) {
        if (bill.flat) rows.push('每次 ' + money(bill.amount) + ' · 按次计价，省 0');
        else rows.push((run.promptStats ? '方案输入约 ' : '仅世界书约 ') + money(bill.amount) + ' · 预计省 ' + money(bill.saved));
    } else rows.push('展开费用试算并填写单价，即可估算输入花费。');
    output.textContent = rows.join('\n');
}

function render() {
    if (!panel) return;
    const r = current || last;
    renderSavings(r);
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
    if (r.elapsed && r.firstStart != null && r.lastEnd != null) {
        rows.push('扫描前 ' + duration(r.firstStart-r.start) + ' · 扫描后 ' + duration(r.elapsed-(r.lastEnd-r.start)));
    }
    for (const [i, round] of r.rounds.slice(0,10).entries()) {
        rows.push('第 ' + (i+1) + ' 轮 ' + duration(round.elapsed) + ' · 新增 ' + round.added + ' · 跳过 ' + round.skipped);
    }
    if (r.rounds.length>10) rows.push('仅列出前 10 轮');
    if (!enhanced) rows.push('预筛跳过 ' + r.screened + ' 条次');
    if (r.dynamic) rows.push('注入文本含动态内容或上下文不完整，首轮交给酒馆扫描。');
    if (enhanced) {
        rows.push('跳过宏处理 ' + r.stats.plain + ' 次 · 复用文本 ' + r.stats.reused + ' 次',
            '省去预算检查 ' + r.stats.skipped + ' 次');
    } else rows.push('合并后减少 ' + r.saved + ' 个主关键词');
    if (jq) rows.push('分词观测（jQuery）' + r.requests + ' 次 · 累计 ' + duration(r.tokenMs));
    if (r.resources != null) rows.push('分词观测（浏览器）' + r.resources + ' 次 · 累计 ' + duration(r.resourceMs));
    if (!current && previous?.elapsed != null) rows.push('前一次组装 ' + duration(previous.elapsed) + '（加速' + label(previous) + '）');
    if (r.limited) rows.push('已按你的设置提前停止扫描，后续条目可能未触发。');
    if (r.overflow) rows.push('酒馆报告世界书预算已满。');
    if (!current && !r.elapsed) rows.push('未收到组装完成事件，无法计算总耗时。');
    else if (!current && r.ms < r.elapsed * 0.2) rows.push('扫描占比较低，可检查其他扩展和提示词处理。');
    else if (Math.max(r.tokenMs,r.resourceMs || 0) > r.ms * 0.5) rows.push('分词请求耗时较多，可检查酒馆服务器的连接延迟。');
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
        <section class="wbb-saver">
          <div class="wbb-title"><b>省钱模式</b><small>世界书 · 本地估算</small></div>
          <div class="wbb-switch" role="group" aria-label="省钱模式">
            <button type="button" data-savings="off">关闭</button>
            <button type="button" data-savings="preview">仅预览</button>
            <button type="button" data-savings="on">启用</button>
          </div>
          <small class="wbb-hint"></small>
          <div class="wbb-tools" hidden>
            <label class="checkbox_label"><input type="checkbox" data-key="autoSplit">自动拆书 · 只加载命中分块</label>
            <small>会筛选常驻条目。重要内容请在备注标 [保留]。无标题长文的自动选词可能漏掉设定。</small>
            <small class="wbb-split-status" hidden></small>
            <div class="wbb-meters" aria-live="polite">
              <div><small>世界书原量</small><strong data-stat="before">—</strong></div>
              <div><small>预计保留</small><strong data-stat="after">—</strong></div>
              <div><small>预计少发</small><strong data-stat="saved">—</strong></div>
            </div>
            <div class="wbb-track"><span></span></div>
            <div class="wbb-report" role="status"></div>
            <details>
              <summary>分块与预算</summary>
              <div class="wbb-pair">
                <label>最近消息数<input type="number" class="text_pole" min="1" max="20" step="1" inputmode="numeric" data-key="recentDepth"></label>
                <label>软上限 · Token<input type="number" class="text_pole" min="0" max="1000000" step="1" inputmode="numeric" data-key="softLimit"></label>
              </div>
              <small>0 表示不限。优先保留最近提到和顺序值高的条目，超出预算可能漏设定。不会截断单条正文。</small>
              <label class="checkbox_label"><input type="checkbox" data-key="sliceBooks">智能分块</label>
              <label class="checkbox_label"><input type="checkbox" data-key="deduplicate">去除同位置的重复条目</label>
              <label class="checkbox_label"><input type="checkbox" data-key="moveLore">缓存优化 · 动态条目后移</label>
              <small>后移至聊天深度 1，可能改变权重。需要固定的条目在备注加 [保留]。自动拆书也会筛选常驻长文，未开启时仅对带 [分块] 的常驻条目做标题筛选。</small>
            </details>
            <details>
              <summary>费用试算</summary>
              <div class="wbb-pair">
                <label>计价方式<select class="text_pole" data-key="charge"><option value="tokens">按量</option><option value="flat">按次</option></select></label>
                <label><span class="wbb-price-name"></span><input class="text_pole" type="number" inputmode="decimal" min="0" step="any" placeholder="填入单价" data-key="unitPrice"></label>
              </div>
              <small>使用你的计价单位。按未命中估算纯文本输入，不含回复、工具和缓存折扣。按次价不会因缩短输入降低。</small>
            </details>
            <small>数字均为估算。前缀相同不代表上游命中缓存，实际用量以服务商账单为准。</small>
          </div>
          <details class="wbb-editor">
            <summary>拆书工具 · 预览、改词与导出</summary>
            <small>选酒馆导出的世界书 JSON。仅在本机处理，不改原书。无需发送消息，切换聊天会清空预览。</small>
            <input hidden type="file" data-book="file" accept=".json,application/json">
            <button type="button" data-book="open">选择世界书 JSON</button>
            <div data-book="review" hidden>
              <small data-book="summary"></small>
              <label>本地试匹配 · 只检查关键词分块
                <input type="text" class="text_pole" data-book="query" autocomplete="off" maxlength="2000" placeholder="试试输入一句话，如「去旧码头找阿梨」">
              </label>
              <button type="button" data-book="test">试匹配 / 跳到下一处命中</button>
              <small data-book="hits" role="status"></small>
              <div class="wbb-nav">
                <button type="button" data-book="back">上一条</button>
                <span data-book="page"></span>
                <button type="button" data-book="next">下一条</button>
              </div>
              <div tabindex="0" data-book="body"></div>
              <label>关键词与别名 · 用顿号分隔
                <textarea rows="2" class="text_pole" data-book="keys"></textarea>
              </label>
              <div class="wbb-actions">
                <button type="button" data-book="clear">清空</button>
                <button type="button" data-book="download">导出世界书副本</button>
              </div>
            </div>
            <small data-book="status" role="status"></small>
          </details>
        </section>
        <label class="checkbox_label"><input type="checkbox" data-key="plain"><span class="wbb-plain"></span></label>
        <label class="checkbox_label wbb-screen"><input type="checkbox" data-key="screen">预筛普通关键词，减少重复扫描</label>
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
        <small>组装不含模型等待，扫描从条目载入后开始。两种分词观测可能重叠，0 次表示没观测到请求。</small>
      </div>
    </div>`;
    panel.querySelector('.wbb-mode').textContent = enhanced ? '增强版' : '普通版';
    panel.querySelector('.wbb-mode').textContent += ' 1.3.0';
    if (enhanced || !hasRounds) panel.querySelector('.wbb-screen').remove();
    panel.querySelector('.wbb-plain').textContent = enhanced ? '跳过普通关键词的宏处理' : '合并纯中文、数字主关键词';
    if (!enhanced) panel.querySelector('.wbb-budget').remove();
    if (!hasRounds) {
        panel.querySelector('[data-key=rounds]').parentElement.remove();
        panel.querySelector('output').previousElementSibling.textContent = '本版本酒馆未提供逐轮扫描事件，预筛和限轮不可用。';
    }
    panel.querySelectorAll('[data-savings]').forEach(button => button.addEventListener('click', () => {
        settings.savings = button.dataset.savings;
        if (current) current.economy = null;
        last = previous = null;
        getContext().saveSettingsDebounced();
        render();
    }));
    const fields = panel.querySelectorAll('[data-key]');
    function fieldKey(field) {
        return field.dataset.key === 'unitPrice' && settings.charge === 'flat' ? 'flatPrice' : field.dataset.key;
    }
    function sync() {
        fields.forEach(field => {
            const key = fieldKey(field);
            if (field.type === 'checkbox') field.checked = !!settings[key];
            else field.value = String(settings[key]);
            field.disabled = key !== 'enabled' && !settings.enabled;
        });
    }
    fields.forEach(field => field.addEventListener('change', () => {
        const key = fieldKey(field);
        if (field.type === 'checkbox') settings[key] = field.checked;
        else if (key === 'charge') settings.charge = field.value;
        else if ((key === 'unitPrice' || key === 'flatPrice') && !field.value) settings[key] = '';
        else if (field.value && field.checkValidity()) settings[key] = Number(field.value);
        if (!settings.enabled || key === 'autoSplit' || key === 'recentDepth') {
            if (current) current.economy = null;
            last = previous = null;
        }
        sync();
        render();
        getContext().saveSettingsDebounced();
    }));
    clearBook = mountBookEditor(panel.querySelector('.wbb-editor'), host, () => savingOptions(settings).recentDepth);
    parent.append(panel);
    sync();
    render();
}
mount();
on('APP_READY', mount);
