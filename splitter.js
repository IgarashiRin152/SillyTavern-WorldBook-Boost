// All extraction is local. No book cache: only the current scan or the
// explicitly opened file review owns any of the text below.
import { coreLabel, estimate, guarded, recentMessages } from './savings.js';

const splitTag = /\[分块\]|【分块】|\[(?:自动)?拆书\]|【(?:自动)?拆书】/u;
const kindLabel = /^(?:人物|角色|地点|地名|场景|事件|剧情|物品|道具|地标|组织|地区|势力|国家|章节|姓名|名称|城市|技能|种族|人物档案|角色档案|name|location|character|event)\s*(?:[：:·—-]\s*|$)/iu;
const aliasWord = /^(?:又名|又称|别称|别名|别号|化名|昵称|代号|小名|绰号|外号|人称|曾用名|本名|俗称|简称|英文名|触发词|关键词|关键字|aliases?|aka|keywords?)\s*(?:[为是叫：:]\s*)?/iu;
const aliasLine = /(?:又名|又称|别称|别名|别号|化名|昵称|代号|小名|绰号|外号|人称|曾用名|本名|俗称|简称|英文名|触发词|关键词|关键字|aliases?\b|aka\b|keywords?\b)\s*[】]?\s*(?:[为是叫：:]\s*)?/giu;
const subjectLine = /^([\p{L}·]{2,14}?)(?=[，,]?(?:又名|又称|别名|别称|人称|昵称|外号|绰号|俗称|坐落于|位于|是一[名座位个处]|的(?:小名|别名|昵称)是))/u;
const chapterLine = /^(第[零〇一二三四五六七八九十百千万两0-9]{1,10}[章节回幕卷篇])(?:[ ：:.、\t—-]+(.{1,64}))?$/u;
const generic = new Set('人物 角色 关系 设定 介绍 简介 基本信息 档案 描述 外貌 性格 喜好 爱好 职业 性别 身高 体重 年龄 特征 衣着 家庭 住址 头发 发色 瞳色 爱人 朋友 配偶 生日 备注 喜欢 讨厌 出身 外观 背景故事 说话方式 属性 状态 身份 经历 关系网 能力 经常 密码 特点 故事 其他 情况 名称 资料 地点 事件 场景 城市 世界 这里 一个 一些 这个 那个 他们 她们 我们 你们 自己 可以 没有 不是 什么 但是 已经 因为 如果 时候 于是 现在 还有 那里 知道 这样 可能 非常 一直 这时 对方 这个世界 其中 起来 正在 新的 觉得 几乎 总是 看见 突然 今天 昨天 明天 似乎 还是 那样 一个个 the and with that this from have into was are you her his for their'.split(' '));

export function cleanKeys(input) {
    const seen = new Set();
    const keys = [];
    for (let term of input) {
        term = term.trim().replace(/^[「『“‘"'《【]+|[」』”’"'》】。]+$/gu, '').trim();
        const lower = term.toLowerCase();
        if (term.length < 2 || term.length > 48 || generic.has(lower) || seen.has(lower) ||
            !/[\p{L}]/u.test(term) || /[{}<>\[\]，,。？?!！；;\n|｜、]/u.test(term) ||
            /^[/@]/u.test(term) || /^(?:无|未知|暂无|没有|不详|无别名|none|null)$/iu.test(term)) continue;
        seen.add(lower);
        keys.push(term);
    }
    return keys;
}

function labels(raw) {
    return raw.replace(/[（()）]/gu,'｜').split(/[|｜、,，;；/]/u)
        .map(word => word.trim().replace(aliasWord,'').trim());
}

// A colon by itself is ambiguous. Only infer a list of flat records
// when we see several names and no stronger headings in the same entry.
function flatName(line) {
    const pair=/^[-*•]?\s*([\p{L}·]{2,14}(?:[（(][^()（）\n]{2,48}[）)])?)\s*[:：]\s*\S/u.exec(line);
    if (!pair || aliasWord.test(pair[1]) || kindLabel.test(pair[1]) ||
        generic.has(pair[1].toLowerCase()) || coreLabel.test(pair[1])) return null;
    return pair[1];
}

function titleFor(line) {
    const text = line.trim();
    const box = /^【([^】\n]{1,100})】(.*)$/u.exec(text);
    const md = /^#{1,6}\s+(.{1,100})$/u.exec(text);
    const chapter = chapterLine.exec(text.slice(0,100));
    if (chapter && text.length <= 100) return [chapter[1], chapter[2]].filter(Boolean).join('｜');
    if (box || md) {
        let title = (box || md)[1].trim();
        if (aliasWord.test(title) || generic.has(title) && !kindLabel.test(title) && !coreLabel.test(title)) return null;
        if (kindLabel.test(title) && !title.replace(kindLabel,'') && box) title=box[2].trim().replace(/^[：:]/u,'');
        return title.split(/[。！？；;]|[，,](?=(?:又名|又称|人称|别名|别称|他|她|它|是|在))/u)[0].trim() || null;
    }
    const field = /^[-*•]?\s*((?:[\p{L}]{2,12})\s*[:：]\s*[^。！？；;\n，,]{1,100})/u.exec(text);
    if (field && kindLabel.test(field[1])) return field[1];
    return subjectLine.exec(text.slice(0,80))?.[1] || null;
}

function declaredKeys(title, body) {
    const words = labels(title.replace(kindLabel,''));
    const chapter=chapterLine.exec(title.replace('｜',' '));
    if (chapter?.[2]) words.push(chapter[2].replace(/^(?:重返|前往|回到|抵达|来到|初遇|再见|探索|走进|初到|踏入)/u,''));
    for (const m of body.matchAll(aliasLine)) {
        // Consume only the label, so multiple alias fields on one line
        // (e.g. 别名：阿梨，昵称：小梨) can each be seen by matchAll.
        const offset=m.index+m[0].length;
        const tail=body.slice(offset,offset+140).split(/[\n。！？；;（）()【】]/u)[0];
        const values = tail.split(/[,，](?=\s*(?:[他她它这其是为在由有]|[\p{L}]{1,6}[:：]|[\p{L}]{7}))/u)[0];
        words.push(...labels(values.replace(/\.$/u,'')));
    }
    return cleanKeys(words);
}

// Use the browser's local word boundaries and document frequency only for
// prose without a usable title. Avoid treating common narrative words as keys.
let segmenter;
function candidates(text) {
    const freq = new Map();
    const count = word => {
        if (word.length < 2 || word.length>18 || !/\p{L}/u.test(word) || generic.has(word.toLowerCase())) return;
        freq.set(word, (freq.get(word) || 0) + 1);
    };
    if (typeof Intl.Segmenter === 'function') {
        segmenter ??= new Intl.Segmenter('zh',{granularity:'word'});
        let previous='';
        for (const part of segmenter.segment(text)) {
            if (!part.isWordLike) {previous='';continue;}
            const word=part.segment;
            count(word);
            if (previous.length>=2 && /^[馆城湾港站镇村街楼宫塔山河湖寺岛桥门殿院园堂区国寺海林]$/u.test(word)) {
                count(previous+word);
            }
            previous=word;
        }
    } else {
        for (const m of text.matchAll(/[\p{Script=Han}]{2,4}|[a-zA-Z]{3,18}/gu)) count(m[0]);
    }
    return freq;
}

function paragraphs(text) {
    const pieces=[];
    let start=0;
    while (text.length-start>1350) {
        const sample=text.slice(start,start+1100);
        let cut=Math.max(sample.lastIndexOf('\n'),sample.lastIndexOf('。'),sample.lastIndexOf('！'),
            sample.lastIndexOf('？'),sample.lastIndexOf('. '))+1;
        if (cut<500) cut=sample.length;
        if (/^[\uDC00-\uDFFF]$/.test(text[start+cut])) cut++;
        pieces.push(text.slice(start,start+cut));
        start+=cut;
    }
    pieces.push(text.slice(start));
    return pieces;
}

function eligibleForSplit(e) {
    if (!e || typeof e.content!=='string' || !e.content.trim() || e.disable || e.enabled===false ||
        String(e.comment||'').startsWith('[已拆]') || coreLabel.test(String(e.comment||'').trim()) ||
        guarded({...e,position:e.position??0},new Set()) ||
        e.keysecondary?.length || (e.key && (!Array.isArray(e.key) || e.key.some(k=>typeof k!=='string'||/^\s*\/|\{\{/u.test(k)))) ||
        e.characterFilter?.names?.length || e.characterFilter?.tags?.length || e.characterFilter?.length ||
        e.characterFilterNames?.length || e.characterFilterTags?.length ||
        e.matchPersonaDescription || e.matchCharacterDescription || e.matchCharacterPersonality ||
        e.matchCharacterDepthPrompt || e.matchScenario || e.matchCreatorNotes ||
        (e.useProbability && e.probability!=null && e.probability!==100) || e.scanDepth===0 ||
        /^(?:\s*@@|\s*~~~|\s*\x60{3})/mu.test(e.content)) return false;
    return true;
}

export function splitEntry(e) {
    if (!eligibleForSplit(e)) return null;
    const marked=splitTag.test(e.comment);
    const text=e.content;
    const sections=[];
    let start=0, title='';
    let headings=[];
    const flat=[];
    for (const line of text.matchAll(/[^\n]+/gu)) {
        const next=titleFor(line[0]);
        if (next) {
            headings.push({next,offset:line.index,box:line[0].trim().startsWith('【')});
        } else if (!headings.length) {
            const name=flatName(line[0].trim());
            if (name) flat.push({next:name,offset:line.index});
        }
    }
    if (!headings.length && new Set(flat.map(x=>x.next)).size>=2) headings=flat;
    for (const {next,offset,box} of headings) {
        // Avoid turning descriptive lines about the same character into
        // separate cards just because the name is repeated in the body.
        if (title && !box && labels(title.replace(kindLabel,'')).includes(next.replace(kindLabel,''))) continue;
        if (offset>start && text.slice(start,offset).trim()) {
            sections.push({title,body:text.slice(start,offset)});
            start=offset;
        }
        title=next;
    }
    sections.push({title,body:text.slice(start)});
    const parts=[];
    for (const section of sections) {
        const {title,body}=section;
        // Preserve a short preamble on its original trigger.
        if (coreLabel.test(title) || (!title && sections.length>1 && body.length<=500)) {
            parts.push({core:true,body,keys:[]});
            continue;
        }
        const name = title || (sections.length===1 && kindLabel.test(e.comment||'') ? e.comment : '');
        const named=declaredKeys(name,body.length>3000 ? body.slice(0,1100) : body);
        if (!title && !named.length && body.length<1351 && !marked) return null;
        if (body.length>3000) {
            for (const [i,piece] of paragraphs(body).entries()) {
                const keys=i===0 ? named : declaredKeys('',piece);
                if (keys.length) parts.push({body:piece,keys});
                else parts.push({body:piece,words:candidates(piece)});
            }
        } else if (named.length || title) {
            if (!named.length) return null;
            parts.push({body,keys:named});
        } else {
            for (const piece of paragraphs(body)) parts.push({body:piece,words:candidates(piece)});
        }
    }
    if (parts.length===1 && !marked && !parts[0].core) {
        const part=parts[0];
        // Keep any existing literal trigger on single records. Do not
        // repurpose a parent's broad key for every unrelated child.
        if (!part.keys?.length) return null;
        const prior=(e.key??[]).filter(k=>k.trim());
        const fromComment=kindLabel.test(e.comment||'') ? labels(e.comment.replace(kindLabel,'')) : [];
        if (!title && !fromComment.length && !prior.length) return null;
        const extra=cleanKeys([...fromComment,...part.keys]).filter(k=>!prior.includes(k));
        if (!extra.length && !e.constant) return null;
        part.keys=[...new Set([...prior,...extra])];
    }
    const freq=new Map();
    const prose=parts.filter(p=>p.words);
    for (const p of prose) for (const word of p.words.keys()) freq.set(word,(freq.get(word)||0)+1);
    for (const [index,p] of prose.entries()) {
        const score=w=>p.words.get(w)*Math.min(w.length,5)/freq.get(w);
        const terms=[...p.words.keys()].filter(w=>prose.length<3 || freq.get(w)<prose.length*0.7);
        p.keys=cleanKeys(terms.sort((a,b)=>score(b)-score(a))).slice(0,5);
        // Highly repetitive paragraphs have no distinguishing natural term.
        // Give them an explicit retrieval key instead of sending all of them.
        if (!p.keys.length && p.words.size) p.keys=['#段'+(index+1)+'#'];
        if (!p.keys.length) return null;
    }
    if (parts.every(p=>p.core)) return null;
    return parts;
}

// Shared by the live filter and the file converter. Original IDs are kept
// on the first part and never reused for another entry in this world.
function allocator(lists) {
    const worlds=new Map();
    for (const list of lists) for (const entry of list) {
        if (entry && Number.isSafeInteger(entry.uid)) {
            const name=entry.world??'';
            if (!worlds.has(name)) worlds.set(name,{used:new Set(),next:0});
            const state=worlds.get(name);
            state.used.add(entry.uid);
            state.next=Math.max(state.next,entry.uid+1);
        }
    }
    return name=>{
        const world=name??'';
        if (!worlds.has(world)) worlds.set(world,{used:new Set(),next:0});
        const state=worlds.get(world);
        if (state.next>=1000000) state.next=0;
        while (state.used.has(state.next)) state.next++;
        if (state.next>=1000000) throw new Error('世界书编号空间不足，请分卷处理。');
        state.used.add(state.next);
        return state.next++;
    };
}

function childEntry(e,part,uid,depth) {
    if (part.core) return {...e,uid,comment:'[已拆] [保留] '+(e.comment||'核心'),content:part.body};
    return {...e,uid,key:part.keys,keysecondary:[],constant:false,selective:false,
        content:part.body,comment:'[已拆] '+part.keys[0],excludeRecursion:true,preventRecursion:true,
        scanDepth:depth,matchWholeWords:e.matchWholeWords===true,caseSensitive:e.caseSensitive===true};
}

export function findTrigger(keys, lowerMessages) {
    return keys.find(k=>lowerMessages.some(m=>m.includes(k.toLowerCase())));
}

export function scanBooks(lists, chat, options) {
    if (!options?.autoSplit || !['on','preview'].includes(options.savings)) return null;
    const messages=recentMessages(chat,options.recentDepth);
    if (!messages) return null;
    const usable=lists.filter(a=>Array.isArray(a) && !Object.isFrozen(a) && !Object.isSealed(a));
    const nextId=allocator(usable);
    const report={books:0,parts:0,core:0,hits:0,skipped:0,examples:[],before:0,kept:0};
    const updates=[];
    for (const list of usable) {
        const output=[];
        for (const e of list) {
            const parts=splitEntry(e);
            if (!parts) {output.push(e);continue;}
            report.books++;
            report.before+=estimate(e.content);
            for (const [i,part] of parts.entries()) {
                const uid=i===0?e.uid:nextId(e.world);
                if (part.core) {
                    report.core++;
                } else {
                    report.parts++;
                    const found=findTrigger(part.keys,messages);
                    if (!found) {report.skipped++;continue;}
                    report.hits++;
                    if (report.examples.length<6) report.examples.push(found);
                }
                report.kept+=estimate(part.body);
                output.push(childEntry(e,part,uid,options.recentDepth));
            }
        }
        updates.push({list,output});
    }
    if (options.savings==='on') for (const {list,output} of updates) {
        list.length=0;
        for (const e of output) list.push(e);
    }
    return report;
}

// Accept a standalone SillyTavern World Info object, never an extension/script.
export function convertBook(data,depth=3) {
    if (!data || typeof data!=='object' || !data.entries || typeof data.entries!=='object' ||
        Array.isArray(data.entries) || data.type==='script') {
        throw new Error('请选择酒馆世界书导出的原生 JSON，不能使用角色卡或助手脚本。');
    }
    const source=Object.entries(data.entries);
    if (!source.length || source.some(([id,e])=>!e || !Number.isSafeInteger(e.uid) || e.uid<0 ||
        id!==String(e.uid) || typeof e.content!=='string' || !Array.isArray(e.key))) {
        throw new Error('世界书为空或条目格式不完整。请重新从酒馆导出。');
    }
    // An exported book has one shared UID namespace, even when an
    // external editor has left a world property on individual records.
    const nextId=allocator([source.map(([,e])=>({uid:e.uid}))]);
    const entries={};
    const editable=[];
    let changed=0;
    for (const [,e] of source) {
        const parts=splitEntry(e);
        if (!parts) {entries[e.uid]=e;continue;}
        changed++;
        for (const [i,part] of parts.entries()) {
            const entry=childEntry(e,part,i===0?e.uid:nextId(''),depth);
            entries[entry.uid]=entry;
            if (!part.core) editable.push(entry);
        }
    }
    const book={...data,entries};
    // Drop only the obsolete pre-conversion character-book mirror from
    // the new standalone download. Never leave two conflicting lists.
    if (changed) delete book.originalData;
    return {book,changed,editable};
}
