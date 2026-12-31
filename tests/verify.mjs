import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { optimizeLore, savingDefaults, protectedSources } from '../savings.js';
import { scanBooks, convertBook } from '../splitter.js';
import { run } from '../setup.mjs';
import { prepare, createScan, defaults, bridge, searchText, screenInitial, screenNext } from '../engine.js';

const protectedFields = [{sticky:2}, {group:'测试'}, {cooldown:1}, {delay:1}, {matchWholeWords:true},
    {key:['{{char}}','港口']}, {key:['/a/i','港口']}, {key:['abc','港口']}, {disable:true}];
for (const opt of protectedFields) {
    const entry = { key:['西山','兄弟'], ...opt };
    const list = [entry];
    assert.equal(prepare([list],false),0);
    assert.equal(list[0],entry);
}
assert.equal(prepare([[{key:['东西','南北']}]],true),0);
const stats = {plain:0,reused:0,skipped:0};
const scan = createScan({ mainApi:'openai',getTokenizerModel:()=> 'gpt-4o' }, defaults, stats);
for (const k of ['{{user}}','<BOT>','/word/i','{x}',null]) assert.equal(scan.key(k,()=>42),42);
assert.equal(scan.key('王城',()=>42),'王城');
assert.equal(scan.fits('一\n',36,1),false);
assert.equal(scan.fits('一\n',37,2),true);
assert.equal(createScan({mainApi:'openai',getTokenizerModel:()=> 'claude'},defaults,stats).fits('x\n',200,1),false);
assert.equal(createScan({}, {...defaults, enabled:false},stats),null);
assert.equal(searchText([],{a:{value:'{{user}}',scan:true}},2),null);
assert.equal(searchText([],{a:{value:'<BOT>',scan:true}},2),null);
const sample = [{name:'港口',mes:'东门'},{name:'船夫',mes:'南山'}];
const testText = searchText(sample,{a:{value:'北海',scan:true}},1);
const examples = ['船夫','南山','东门','北海','/a/','{{user}}'].map(key=>({key:[key]}));
examples.push({key:['西门'],scanDepth:3},{key:['西门'],matchScenario:true},
    {key:['西门'],delayUntilRecursion:2},{key:['西门'],group:'g'});
const savedEntry = examples[2];
assert.equal(screenInitial([examples],testText,1),1);
assert.equal(examples[2].key.length,0);
assert.deepEqual(savedEntry.key,['东门']);
const cloned = structuredClone(examples);
assert.equal(screenNext({sortedEntries:cloned,state:{current:1,next:3}},true),0);
assert.deepEqual(cloned[2],savedEntry);
console.log('Key guard, budget and disabled-mode tests passed');
if (!process.argv[2]) process.exit(0);

// Supply a trusted local copy of the original world-info.js.
// Exercise its scan loop and classes with deterministic external dependencies.
const source = fs.readFileSync(process.argv[2],'utf8');
const root = fs.mkdtempSync(path.join(os.tmpdir(),'wbb-'));
const dir = path.join(root,'public','scripts');
const file = path.join(dir,'world-info.js');
fs.mkdirSync(dir,{recursive:true});
const version = path.basename(process.argv[2]).match(/^(1\.\d+\.\d+)\.js$/)?.[1] ?? '1.19.1';
fs.writeFileSync(path.join(root,'package.json'), JSON.stringify({name:'sillytavern',version,type:'module'}));
fs.writeFileSync(file,source);
run('install',root);
assert.equal(fs.readFileSync(file,'utf8'),source);
for (const name of ['savings.js','splitter.js','book-editor.js']) {
    assert(fs.existsSync(path.join(dir,'extensions','third-party','SillyTavern-WorldBook-Boost',name)));
}
let patched = null;
if (/^1\.1[3-9]\./.test(version)) {
    run('enhance',root);
    patched = fs.readFileSync(file,'utf8');
    assert.throws(()=>run('enhance',root));
    fs.appendFileSync(file,'\n// later user change');
    assert.throws(()=>run('restore',root));
    fs.writeFileSync(file,patched);
    run('restore',root);
    assert.equal(fs.readFileSync(file,'utf8'),source);
    console.log('Installer, overwrite guard and byte-for-byte restore passed');
} else {
    assert.throws(()=>run('enhance',root));
    console.log('Ordinary installer and unsupported enhanced-version check passed');
}
fs.rmSync(root,{recursive:true,force:true});

const book = Array.from({length:650},(_,uid)=>({
    uid, world:'试验', order:1000-uid, key:['海港'+uid+'号','南山'+uid+'号','码头'+uid+'号','哨所'+uid+'号'],
    content:'居民'+uid, decorators:[], position:0, hash:uid,
}));
Object.assign(book[0],{constant:true,content:'南山500号'});
Object.assign(book[1],{key:['{{char}}'],content:'哨所600号'});
Object.assign(book[2],{key:['/Sea/i'],position:1});
Object.assign(book[3],{key:['码头'],selective:true,keysecondary:['北风','北门'],selectiveLogic:0});
Object.assign(book[4],{key:['码头'],selective:true,keysecondary:['北风','北门'],selectiveLogic:3});
Object.assign(book[5],{key:['码头'],disable:true});
Object.assign(book[6],{key:['码头'],delay:10});
Object.assign(book[7],{key:['海风'],matchScenario:true});
Object.assign(book[8],{key:['海风']});
Object.assign(book[9],{key:['前文'],scanDepth:1});
Object.assign(book[10],{key:['前文'],scanDepth:2});
Object.assign(book[11],{key:['sea'],matchWholeWords:true});
Object.assign(book[12],{key:['Sea'],caseSensitive:true});
Object.assign(book[13],{key:['北风'],delayUntilRecursion:1});
const chat = ['小明 sea 北风 ' + book.slice(20,140).map(e=>e.key[2]).join(' '), '前文'];
function section(text,a,b) {
    const i = text.indexOf(a);
    const j = text.indexOf(b,i);
    assert(i>=0 && j>i,a);
    return text.slice(i,j).replace(/^export /gm,'');
}
async function check(src, mode, max, min=0, economy='off') {
    let savings;
    const protectedIds = protectedSources([book]);
    let macros=0, tokens=0, loops=0;
    let entries=structuredClone(book);
    if (mode==='split') scanBooks([entries],chat.map(mes=>({mes})).reverse(),
        {...savingDefaults,autoSplit:true,savings:economy});
    const supportsRounds=src.includes('event_types.WORLDINFO_SCAN_DONE, args');
    const screen=supportsRounds && ['screen','recursive'].includes(mode);
    if (mode==='normal' || screen) prepare([entries],false);
    if (screen && mode==='screen') {
        const messages=chat.map(mes=>({mes,name:''})).reverse();
        assert(screenInitial([entries],searchText(messages,{},2),2)>0);
    }
    entries=structuredClone(entries);
    const m={plain:0,reused:0,skipped:0};
    const ctx={ extensionPrompts:{},mainApi:'openai', getTokenizerModel:()=> 'gpt-4o' };
    globalThis[bridge] = c=>createScan(c,{...defaults,enabled:mode!=='off'},m);
    const env={
        getContext:()=>ctx, chat_metadata:{}, shouldWIAddPrompt:false, regex_placement:{},
        eventSource:{emit:async(_,data)=>{
            loops++;
            if(screen) screenNext(data,true);
            if(economy !== 'off' && data.state.next === 0) {
                savings = optimizeLore(data.activated.entries, {...savingDefaults,savings:economy},
                    chat.map(mes=>({mes})).reverse(), protectedIds);
            }
        }},event_types:{}, getSortedEntries:async()=>entries,
        getRegexedString:s=>s, sortFn:(a,b)=>b.order-a.order, escapeRegex:s=>s, MAX_SCAN_DEPTH:1000,
        substituteParams:s=>{macros++;return s.replaceAll('{{char}}','小明');},
        getTokenCountAsync:async s=>{tokens++;return s.length?Buffer.byteLength(s)+6:0;},
        console:{log(){},debug(){},warn(){},error:console.error},
    };
    const body=[
        src.includes('export { CHARACTER_FILTER_STATES')
            ? section(src,'export const world_info_insertion_strategy','export { CHARACTER_FILTER_STATES') +
              section(src,'export const scan_state','const WI_ENTRY_HEADER_TEMPLATE')
            : section(src,'export const world_info_insertion_strategy','const WI_ENTRY_HEADER_TEMPLATE'),
        section(src,'export let world_info =','const saveWorldDebounced'),
        section(src,'class WorldInfoBuffer','export function getWorldInfoSettings'),
        section(src,'export const world_info_position','export const wi_anchor_position'),
        src.match(/export function parseRegexFromString[^]*?\n\}/)[0].slice(7),
        section(src,'export async function checkWorldInfo','function convertAgnaiMemoryBook'),
        'world_info_recursive=true;world_info_min_activations='+min+';return checkWorldInfo;',
    ].join('\n');
    const execute = new Function(...Object.keys(env),body)(...Object.values(env));
    const result=await execute(chat,max,false,{scenario:'海风',trigger:'normal'});
    const ids=Array.from(result.allActivatedEntries,e=>e.uid);
    if (economy !== 'off') return { savings, ids, result };
    return { signature:[ids,result.worldInfoBefore,result.worldInfoAfter,loops], macros,tokens,loops,active:ids.length,...m };
}
for (const max of [65536,1024]) {
    const base=await check(source,'base',max);
    for (const mode of ['base','normal','screen','recursive','enhanced','off']) {
        if (!patched && ['enhanced','off'].includes(mode)) continue;
        const data=await check(['enhanced','off'].includes(mode)?patched:source,mode,max);
        assert.deepEqual(data.signature,base.signature);
        if(mode==='off') assert.equal(data.macros,base.macros);
        if(mode==='enhanced') assert(data.macros<base.macros && data.tokens<base.tokens);
        if(mode==='normal') assert(data.macros<base.macros);
        const {signature,...numbers}=data;
        console.log(max,mode,JSON.stringify(numbers));
    }
    if (max===65536) {
        for(const id of [0,1,2,3,7,10,11,13,500,600]) assert(base.signature[0].includes(id),String(id));
        for(const id of [4,5,6,8,9,12]) assert(!base.signature[0].includes(id),String(id));
    }
}
assert.equal(book.length,650);
assert.equal(book[500].key.length,4);
console.log('650-entry scan equivalence passed');

if (source.includes('event_types.WORLDINFO_SCAN_DONE, args')) {
    // Synthetic three-hop activation, followed by a final no-match round.
    book.length=0;
    for (let uid=0;uid<892;uid++) {
        book.push({world:'测试',uid,order:1000-uid,position:0,decorators:[],hash:uid,
            key:['位置'+uid+'号','异名'+uid+'号','别名'+uid+'号'],content:'普通内容'+uid});
    }
    book[0].content='位置118号';
    book[118].content='位置119号';
    chat.splice(0,chat.length,book.slice(0,118).map(e=>e.key[0]).join(' '),'旧消息');
    const legacy=await check(source,'normal',65536);
    assert.equal(legacy.active,120);
    assert.equal(legacy.loops,4);
    for (const mode of ['screen','recursive']) {
        const next=await check(source,mode,65536);
        assert.deepEqual(next.signature,legacy.signature);
        assert(next.macros<legacy.macros);
        console.log('892 entries',mode,legacy.macros,'->',next.macros,'calls');
    }
    chat.push('位置880号');
    const expanded=await check(source,'base',65536,121);
    assert(expanded.signature[0].includes(880));
    for (const mode of ['screen','recursive']) {
        assert.deepEqual((await check(source,mode,65536,121)).signature,expanded.signature);
    }
    console.log('Depth expansion and recursion passed');
}

if (source.includes('event_types.WORLDINFO_SCAN_DONE, args')) {
    const entry = (uid, content, extra={}) => ({
        world:'采集', uid, order:1000-uid, position:0, role:0, decorators:[], hash:uid,
        key:['北港'], content, ...extra,
    });
    book.splice(0,book.length,
        entry(0,'核心设定不可更改。',{constant:true}),
        entry(1,'【核心】送信。\n【北港】找船。\n【花市】买花。',{constant:true,comment:'[分块]'}),
        entry(2,'联络人是小青。'),entry(3,'联络人是小青。'),
        entry(4,'不能丢的提醒。',{comment:'[保留]'}),
        entry(5,'要找灯塔。',{key:['小青']}),
        entry(6,'{{char}}的特殊规则。'),
    );
    const unchanged = structuredClone(book);
    chat.splice(0,chat.length,'准备去北港。');
    for(const src of [source,patched].filter(Boolean)) {
        const base=await check(src,'normal',65536);
        const preview=await check(src,'normal',65536,0,'preview');
        assert.deepEqual(preview.ids,base.signature[0]);
        assert.equal(preview.result.worldInfoBefore,base.signature[1]);
        assert.equal(preview.result.worldInfoAfter,base.signature[2]);
        assert.equal(preview.result.WIDepthEntries.length,0);
        const {savings,result}=await check(src,'normal',65536,0,'on');
        assert.equal(savings.duplicates,1);
        assert.equal(savings.blocks,1);
        assert.equal(savings.after,preview.savings.after);
        assert(result.worldInfoBefore.includes('核心设定不可更改。'));
        assert(result.worldInfoBefore.includes('不能丢的提醒。'));
        assert(result.worldInfoBefore.includes('小明的特殊规则。'));
        assert(result.worldInfoBefore.includes('找船。'));
        assert(!result.worldInfoBefore.includes('花市'));
        assert(!result.worldInfoBefore.includes('联络人'));
        assert.equal(result.WIDepthEntries.length,1);
        const tail=result.WIDepthEntries[0];
        assert.deepEqual([tail.depth,tail.role],[1,0]);
        assert.deepEqual(tail.entries.sort(),['联络人是小青。','要找灯塔。'].sort());
        assert.deepEqual(book,unchanged);
        console.log('Final scan, recursion, preview and depth checks passed',savings.before,savings.after);
    }
}

if (source.includes('event_types.WORLDINFO_SCAN_DONE, args')) {
    const large='【核心】必须保留核心。\n'+Array.from({length:600},(_,i)=>
        '【地点：城市'+i+'号】别名：码头'+i+'号。'+'市集。'.repeat(80)+'\n').join('');
    book.splice(0,book.length,{uid:6,world:'测试',key:[],constant:true,content:large,hash:6,
        decorators:[],position:0,role:0,order:100});
    for (const src of [source,patched].filter(Boolean)) {
        chat.splice(0,chat.length,'带我去码头234号。');
        const result=(await check(src,'split',32768,0,'on')).result;
        assert(result.worldInfoBefore.includes('必须保留核心'));
        assert(result.WIDepthEntries[0].entries[0].includes('城市234号'));
        assert.equal(result.allActivatedEntries.size,2);
        chat.splice(0,chat.length,'打个招呼。');
        const miss=(await check(src,'split',32768,0,'on')).result;
        assert(miss.worldInfoBefore.includes('必须保留核心'));
        assert.equal(miss.allActivatedEntries.size,1);
        assert.equal(miss.WIDepthEntries.length,0);
        assert.equal(book[0].content,large);
    }
    console.log('Pre-budget virtual entries and alias triggers passed');
}

if (source.includes('event_types.WORLDINFO_SCAN_DONE, args')) {
    const demo=JSON.parse(fs.readFileSync(new URL('../examples/自动拆书示例.json',import.meta.url),'utf8'));
    const saved=JSON.parse(JSON.stringify(convertBook(demo).book));
    assert.equal(Object.keys(saved.entries).length,5);
    for (const [mes,count] of [['去旧码头找阿梨',3],['今天下雨了',1],['看看蓝色信封',2]]) {
        chat.splice(0,chat.length,mes);
        const outputs=[];
        for (const [data,mode] of [[demo,'split'],[saved,'normal']]) {
            const entries=Object.values(data.entries).map(e=>({...e,world:'示例',hash:e.uid+1,decorators:[]}));
            book.splice(0,book.length,...entries);
            const result=(await check(source,mode,32768,0,'on')).result;
            assert.equal(result.allActivatedEntries.size,count);
            const bodies=Array.from(result.allActivatedEntries,e=>e.content).sort();
            assert(bodies.some(text=>text.includes('送信人')));
            if (count===3) {
                assert(bodies.some(text=>text.includes('北港')));
                assert(bodies.some(text=>text.includes('沈梨')));
            }
            if (count===2) assert(bodies.some(text=>text.includes('冬夜来信')));
            outputs.push(bodies);
        }
        assert.deepEqual(outputs[0],outputs[1]);
    }
    console.log('Sample live vs exported JSON native scan passed');
}
