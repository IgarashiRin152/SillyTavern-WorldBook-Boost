export const defaults = { enabled: true, plain: true, budget: true, rounds: 0 };
export const bridge = Symbol.for('worldbook-boost.v1');

// In the standalone edition only merge literal runs whose OR can be
// represented by a case-independent regexp without changing boundaries.
// Avoid scoring, timed effects (entry hash), macros and arbitrary patterns.
function compact(entry, wholeWords) {
    const keys = entry?.key;
    if (!Array.isArray(keys) || keys.length < 2 || entry.disable || entry.constant ||
        entry.group || entry.sticky || entry.cooldown || entry.delay ||
        (entry.matchWholeWords ?? wholeWords) || keys.length > 128) return null;
    if (!keys.every(k => typeof k === 'string' && k.length <= 80 &&
        /^[\u3400-\u9fff0-9\u3000-\u303f· _-]+$/u.test(k) && k.trim())) return null;
    const words = [...new Set(keys.map(k => k.trim()))];
    if (words.join('|').length > 2048) return null;
    const key = words.length === 1 ? words[0] : '/(?:' + words.join('|') + ')/';
    return { ...entry, key: [key] };
}

export function prepare(lists, wholeWords) {
    let saved = 0;
    for (const list of lists) {
        if (!Array.isArray(list) || Object.isFrozen(list)) continue;
        for (let i = 0; i < list.length; i++) {
            const next = compact(list[i], wholeWords);
            if (!next) continue;
            saved += list[i].key.length - 1;
            list[i] = next;
        }
    }
    return saved;
}

// In enhanced mode the host calls this factory once per checkWorldInfo.
// Each scan gets private storage. Macros and regex matching remain native.
export function createScan(ctx, options, stats) {
    if (!options.enabled) return null;
    const buffers = new Map();
    let lastRound = -1;
    const encoder = new TextEncoder();
    let previous = '';
    let byteLength = 0;
    return {
        key(value, substitute) {
            if (options.plain && typeof value === 'string' && value.length &&
                !/[{}<>\\]/.test(value) && !value.trimStart().startsWith('/')) {
                stats.plain++;
                return value;
            }
            return substitute(value);
        },
        text(buffer, entry, state, round, depth) {
            if (lastRound !== round) {
                buffers.clear();
                lastRound = round;
            }
            const d = entry.scanDepth ?? depth;
            if (!Number.isSafeInteger(d)) return buffer.get(entry, state);
            const flags = (+!!entry.matchPersonaDescription) |
                (!!entry.matchCharacterDescription << 1) |
                (!!entry.matchCharacterPersonality << 2) |
                (!!entry.matchCharacterDepthPrompt << 3) |
                (!!entry.matchScenario << 4) |
                (!!entry.matchCreatorNotes << 5);
            const id = d + ':' + flags;
            if (buffers.has(id)) {
                stats.reused++;
                return buffers.get(id);
            }
            const value = buffer.get(entry, state);
            if (buffers.size < 32) buffers.set(id, value);
            return value;
        },
        // Only bypass a budget comparison when even a conservative byte
        // upper bound cannot reach it. No estimated counts enter ST's cache.
        fits(text, remaining, round) {
            if (!options.budget || ctx.mainApi !== 'openai' ||
                typeof ctx.getTokenizerModel !== 'function' || !(remaining > 0)) return false;
            const model = ctx.getTokenizerModel();
            if (!/^(?:gpt-(?:3\.5-turbo|4(?:o)?|5)|o[134])(?:[.\-][a-z0-9.-]+)?$/.test(model)) return false;
            if (round !== this.budgetRound) {
                this.budgetRound = round;
                previous = '';
                byteLength = 0;
            }
            if (text.length + 32 >= remaining) return false;
            // The host appends complete entries followed by a newline.
            const extra = text.slice(previous.length);
            if (extra.length === 0 || !text.startsWith(previous)) return false;
            if (/[\x00-\x1f"\\\ud800-\udfff]/.test(extra.replace(/[\r\n\t]/g, ''))) return false;
            byteLength += encoder.encode(extra).length;
            previous = text;
            if (byteLength + 32 >= remaining) return false;
            stats.skipped++;
            return true;
        },
    };
}
