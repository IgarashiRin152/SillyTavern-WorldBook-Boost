// Operate on the final activation map only. No network, tokenizer or persistent
// chat storage. The helper build inlines this module in its own closure.
export const savingDefaults = {
    savings: 'off', autoSplit: false, sliceBooks: true, moveLore: true, deduplicate: true,
    recentDepth: 3, softLimit: 2000, charge: 'tokens', unitPrice: '', flatPrice: '',
};

export function savingOptions(s) {
    const integer = (x, min, max, fallback) =>
        Number.isSafeInteger(x) && x >= min && x <= max ? x : fallback;
    return {
        savings: s.enabled && ['preview', 'on'].includes(s.savings) ? s.savings : 'off',
        autoSplit: s.autoSplit === true,
        sliceBooks: s.sliceBooks !== false,
        moveLore: s.moveLore !== false,
        deduplicate: s.deduplicate !== false,
        recentDepth: integer(s.recentDepth, 1, 20, 3),
        softLimit: integer(s.softLimit, 0, 1000000, 2000),
    };
}

// Predictable, provider-independent approximation. Never feeds ST's real budget.
export function estimate(text) {
    let units = 0;
    for (const c of text) {
        const cp = c.codePointAt(0);
        units += cp < 128 ? 1 : cp > 65535 ? 8 : 4;
    }
    return Math.ceil(units / 4);
}

const pinned = /\[保留\]|【保留】|\[固定\]|【固定】/u;
const chunkTag = /\[分块\]|【分块】/u;
export const coreLabel = /^(?:常驻|固定|保留|核心|重要|背景|规则|约束|全局|人设|角色设定|基础设定|世界观|设定|总则|禁忌|安全|注意|前提|通用)/u;
const macroText = /\{\{|<%|<\/?[A-Za-z!]|^`{3}|^~~~|^@@/imu;
const entryId = e => String(e.world) + '.' + e.uid;

// Capture protection flags before the host expands macros. Only IDs survive.
export function protectedSources(lists) {
    const ids = new Set();
    for (const list of lists) {
        if (!Array.isArray(list)) continue;
        for (const e of list) {
            if (e && typeof e.content === 'string' && macroText.test(e.content)) ids.add(entryId(e));
        }
    }
    return ids;
}

export function guarded(e, protectedIds) {
    return ![0, 1].includes(e.position) || (e.role ?? 0) !== 0 || e.ignoreBudget ||
        e.group || e.sticky || e.cooldown || e.delay || e.delayUntilRecursion ||
        e.automationId || e.vectorized || e.decorators?.length || e.triggers?.length ||
        pinned.test(e.comment) || protectedIds.has(entryId(e)) || macroText.test(e.content) ||
        /^\s*[\[{]/u.test(e.content) || !e.content.trim();
}

export function recentMessages(chat, depth) {
    if (!Array.isArray(chat) || !chat.length) return null;
    const messages = [];
    for (let i = chat.length - 1; i >= 0 && messages.length < depth; i--) {
        const msg = chat[i];
        if (msg?.is_system || msg?.extra?.isHidden) continue;
        if (typeof msg?.mes !== 'string') return null;
        messages.push(msg.mes.toLowerCase());
    }
    return messages.some(m => m.trim()) ? messages : null;
}

// Keep the preamble and core sections. Unclear boundaries, mixed heading styles,
// nested headings and no positive match all fall back to the full text.
function selectSections(content, messages, marked) {
    if (content.length > 100000 || (!marked && content.length < 240)) return null;
    const parts = [];
    let style = '';
    for (const line of content.match(/[^\n]*\n|[^\n]+$/gu) ?? []) {
        const md = /^ *(#{1,4})[ \t]+([^\n\r]+?)[ \t]*\r?\n?$/u.exec(line);
        const bracket = /^ *【([^】\r\n]{1,64})】/u.exec(line);
        const kind = md?.[1] || (bracket ? '【' : '');
        if (!kind) {
            if (parts.length) parts[parts.length - 1].text += line;
            else parts.push({ text: line, keep: true });
            continue;
        }
        if ((style && style !== kind) || parts.length >= 128) return null;
        style = kind;
        const heading = (md?.[2] ?? bracket[1]).trim();
        const terms = heading.replace(/^(?:人物|角色|地点|事件|场景|物品|地区|组织)[：:]\s*/u, '')
            .split(/[|｜、]/u).map(x => x.trim().toLowerCase()).filter(x => x.length >= 2 && x.length <= 40);
        const keep = !terms.length || coreLabel.test(heading);
        const hit = !keep && messages.some(m => terms.some(t => m.includes(t)));
        parts.push({ text: line, keep, hit });
    }
    if (!parts.some(p => p.hit)) return null;
    const drop = parts.filter(p => !p.keep && !p.hit).length;
    if (!drop) return null;
    return { content: parts.filter(p => p.keep || p.hit).map(p => p.text).join(''), drop };
}

function priority(e, messages) {
    const keys = Array.isArray(e.key) ? e.key : [];
    // The existing optimizer may already have merged several literal keys.
    const terms = keys.flatMap(x => {
        if (typeof x !== 'string') return [];
        if (x.startsWith('/(?:') && x.endsWith(')/')) return x.slice(4, -2).split('|');
        return x.startsWith('/') ? [] : [x];
    }).map(x => x.trim().toLowerCase()).filter(Boolean);
    const rank = messages.findIndex(m => terms.some(t => m.includes(t)));
    return rank < 0 ? messages.length : rank;
}

export function planSavings(entries, options, chat, protectedIds = new Set()) {
    const messages = recentMessages(chat, options.recentDepth);
    const report = {
        mode: options.savings, activated: entries.size, before: 0, after: 0, blocks: 0, duplicates: 0,
        duplicateTokens: 0, trimmed: 0, moved: 0, protected: 0, over: false,
        missing: !messages, affected: [],
    };
    const note = (e, action) => {
        if (report.affected.length < 8 && Number.isSafeInteger(e.uid)) {
            report.affected.push('#' + e.uid + ' ' + action);
        }
    };
    const candidates = [];
    const changes = new Map();
    const limit = options.softLimit || Infinity;
    for (const [id, e] of entries) {
        if (!e || typeof e.content !== 'string') return null;
        const n = estimate(e.content);
        report.before += n;
        const marked = chunkTag.test(e.comment);
        const lock = guarded(e, protectedIds) || coreLabel.test(String(e.comment || '').trim());
        let content = e.content;
        let removed = 0;
        if (messages && !lock && options.sliceBooks && !e.comment?.startsWith?.('[已拆]') && (!e.constant || marked)) {
            const selected = selectSections(content, messages, marked);
            if (selected) {
                content = selected.content;
                removed = selected.drop;
            }
        }
        if (!messages || lock || e.constant) {
            if (removed) {
                note(e, '分块');
                changes.set(id, { ...e, content });
                report.blocks += removed;
            }
            report.protected++;
            report.after += removed ? estimate(content) : n;
            continue;
        }
        candidates.push({ id, entry: e, content, removed, size: removed ? estimate(content) : n,
            rank: priority(e, messages), order: Number(e.order) || 0 });
    }

    // Only sort our own selection queue, never the host's activation order.
    candidates.sort((a,b) => a.rank - b.rank || b.order - a.order);
    const seen = new Set();
    for (const item of candidates) {
        const { id, entry, content, size, removed } = item;
        const key = entry.position + '\n' + content;
        let action = '';
        if (options.deduplicate && seen.has(key)) {
            report.duplicates++;
            report.duplicateTokens += size;
            changes.set(id, null);
            action = '重复';
        } else if (report.after > 0 && report.after + size > limit) {
            report.trimmed++;
            changes.set(id, null);
            action = '超预算';
        } else {
            seen.add(key);
            report.after += size;
            report.blocks += removed;
            if (options.moveLore || removed) {
                const copy = { ...entry, content };
                if (options.moveLore) {
                    // Retain system role, use ST's own in-chat injection.
                    Object.assign(copy, { position: 4, depth: 1, role: 0 });
                    report.moved++;
                }
                changes.set(id, copy);
            }
            if (removed) action = '分块';
        }
        if (action) note(entry, action);
    }
    report.over = report.after > limit;
    return { changes, report };
}

// Apply synchronously after the final scan, on ST's transient activation Map.
// Use the Map brand check rather than instanceof across the helper iframe.
export function optimizeLore(entries, options, chat, protectedIds) {
    if (!['on', 'preview'].includes(options?.savings) || !entries) return null;
    try { Map.prototype.has.call(entries, null); } catch { return null; }
    const plan = planSavings(entries, options, chat, protectedIds);
    if (!plan) return null;
    if (options.savings === 'on') {
        for (const [id, replacement] of plan.changes) {
            if (replacement) Map.prototype.set.call(entries, id, replacement);
            else Map.prototype.delete.call(entries, id);
        }
    }
    return plan.report;
}

// Non-cryptographic block fingerprints for a local prefix comparison. Never
// hold message strings across generations or include them in settings/logs.
export function measurePrompt(data, previous) {
    const prompt = data?.prompt;
    if (typeof prompt !== 'string' && !Array.isArray(prompt)) return null;
    const hashes = [];
    let hash = 2166136261, length = 0, tokens = 0;
    const add = str => {
        tokens += estimate(str);
        for (let i = 0; i < str.length; i++) {
            hash = Math.imul(hash ^ str.charCodeAt(i), 16777619);
            if (++length % 128 === 0) {
                hashes.push(hash);
                hash = 2166136261;
            }
        }
    };
    if (typeof prompt === 'string') add(prompt);
    else for (const msg of prompt) {
        if (typeof msg?.content !== 'string' || msg.tool_calls || msg.tool_call_id) return null;
        add('\n' + (msg.role ?? '') + '\n' + (msg.name ?? '') + '\n');
        add(msg.content);
    }
    if (!length) return null;
    if (length % 128) hashes.push(hash);
    const prev = previous?.hashes;
    let matched = 0;
    if (prev) {
        while (matched < hashes.length && hashes[matched] === prev[matched]) matched++;
    }
    const common = Math.min(matched * 128, length, previous?.length ?? 0);
    return { hashes, length, tokens, prefix: prev ? Math.round(common / length * 100) : null };
}

export function estimateBill(report, prompt, settings) {
    const raw = settings.charge === 'flat' ? settings.flatPrice : settings.unitPrice;
    const price = Number(raw);
    if (raw == null || raw === '' || !Number.isFinite(price) || price < 0) return null;
    if (settings.charge === 'flat') return { amount: price, saved: 0, flat: true };
    const saved = Math.max(0, report.before - report.after);
    const base = prompt ? Math.max(0, prompt.tokens - (report.mode === 'preview' ? saved : 0)) : report.after;
    return { amount: base * price / 1e6, saved: saved * price / 1e6, flat: false };
}
