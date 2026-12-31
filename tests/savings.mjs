import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { savingDefaults, savingOptions, protectedSources, optimizeLore, estimate, estimateBill, measurePrompt } from '../savings.js';

const opts = { ...savingDefaults, enabled:true, savings:'on' };
const recent = [{mes:'先前人在花市。'}, {mes:'旧事。'}, {mes:'准备出发。'}, {mes:'去北港。'}];
const entry = (uid, content, extras={}) => ({
    uid, content, world:'示例', position:0, role:0, order:100, key:['北港'], ...extras,
});
const mapFor = items => new Map(items.map(e => [e.world+'.'+e.uid, e]));
const run = (a, settings={}, chat=recent, ids) => optimizeLore(a, savingOptions({...opts,...settings}), chat, ids);
const book = '总则不能省。\n【常驻】保管好信件。\n【北港】找到渡船。\n【花市】从东门进。';
const card = entry(1,book,{constant:true,comment:'[分块]'});
const items = [card,entry(2,'渡口有巡逻队。'),entry(3,'渡口有巡逻队。')];
const original = structuredClone(items);
const preview = mapFor(items);
assert.equal(savingOptions({enabled:true}).savings,'off');
assert.equal(run(preview,{enabled:false}),null);
assert.equal(run(preview,{savings:'off'}),null);
assert.equal(run(preview,{savings:'invalid'}),null);
assert.equal(run({},{}),null);
assert.equal(run(mapFor([entry(4,null)])),null);
const stats = run(preview,{savings:'preview'});
assert.deepEqual(preview,mapFor(original));
const applied = mapFor(items);
const appliedReport = run(applied);
assert.deepEqual(appliedReport,{...stats,mode:'on'});
assert.equal(appliedReport.blocks,1);
assert.equal(appliedReport.duplicates,1);
assert.equal(appliedReport.moved,1);
assert.equal(appliedReport.protected,1);
assert.equal(appliedReport.activated,3);
assert.equal(applied.size,2);
assert.deepEqual(items,original);
assert.equal(applied.get('示例.1').content,book.slice(0,book.indexOf('【花市】')));
assert.equal(applied.get('示例.1').position,0);
assert.equal(applied.get('示例.2').depth,1);
assert.equal(applied.get('示例.2').position,4);
assert.equal(applied.get('示例.2').role,0);
assert.equal(appliedReport.after,[...applied.values()].reduce((s,e)=>s+estimate(e.content),0));
assert(appliedReport.before>appliedReport.after);
for (const chat of [[],null,[{mes:null}],[{mes:'北港',is_system:true}]]) {
    const m=mapFor(items);
    assert.equal(run(m,{},chat).missing,true);
    assert.deepEqual(m,mapFor(original));
}
for (const changes of [{sliceBooks:false},{recentDepth:4}]) {
    assert.equal(run(mapFor([card]),changes).blocks,0);
}
assert.equal(run(mapFor([card]),{},[{mes:'无匹配。'}]).blocks,0);
assert.equal(run(mapFor(items),{moveLore:false}).moved,0);
assert.equal(run(mapFor(items),{deduplicate:false}).duplicates,0);
assert.equal(run(mapFor([items[1],{...items[2],position:1}])).duplicates,0);
const auto=mapFor([entry(1,'## 常驻\n设定\n## 地点：北港｜码头\n'+'船'.repeat(130)+'\n## 地点：花市\n'+'花'.repeat(120))]);
assert.equal(run(auto,{},[{mes:'码头'}]).blocks,1);
assert(!auto.get('示例.1').content.includes('花市'));
assert.equal(run(mapFor([entry(1,'## 北港\n船\n### 花市\n花',{comment:'[分块]'})])).blocks,0);
const guards = [{constant:true},{comment:'[保留]'},{comment:'核心人设'},{comment:'【固定】'},
    {group:'队友'}, {sticky:1},{delay:1},{cooldown:1},{ignoreBudget:true},{vectorized:true},
    {delayUntilRecursion:2},{automationId:'a'},{role:1},{role:2},{triggers:['normal']},
    ...[2,3,4,5,6,7].map(position=>({position})),{content:'{{user}}姓名'}, {content:'<xml>介绍</xml>'},
    {content:'{"json":1}'},{decorators:['@@activate']}];
const protectedMap=mapFor(guards.map((guard,i)=>entry(i,book,guard)));
const saved=structuredClone(protectedMap);
const protectedReport=run(protectedMap,{softLimit:1});
assert.equal(protectedReport.protected,guards.length);
assert.equal(protectedReport.over,true);
assert.deepEqual(protectedMap,saved);
const ids=protectedSources([[entry(9,'请见{{char}}。')]]);
const expanded=mapFor([entry(9,'请见北港。')]);
assert.equal(run(expanded,{},recent,ids).protected,1);
const many=[entry(1,'甲乙丙',{key:['出发'],order:200}),entry(2,'丁戊己',{order:2}),entry(3,'庚辛壬',{order:10})];
const limited=mapFor(many);
assert.equal(run(limited,{softLimit:3}).trimmed,2);
assert.deepEqual([...limited.keys()],['示例.3']);
assert.equal(run(mapFor(many),{softLimit:0}).trimmed,0);
const price=estimateBill(stats,{tokens:12000},{unitPrice:5,charge:'tokens'});
assert.equal(price.saved,(stats.before-stats.after)*5/1e6);
assert.equal(estimateBill(stats,null,{charge:'flat',flatPrice:.05}).saved,0);
assert.equal(estimateBill(stats,null,{unitPrice:''}),null);
assert.equal(estimateBill(appliedReport,{tokens:2000},{unitPrice:1.5}).amount,.003);
const first=measurePrompt({prompt:[{role:'system',content:'a'.repeat(254)},{role:'user',content:'test'}]});
assert.equal(first.prefix,null);
const second=measurePrompt({prompt:[{role:'system',content:'a'.repeat(254)},{role:'user',content:'new'}]},first);
assert(second.prefix>80 && second.prefix<100);
assert(!JSON.stringify(first).includes('test'));
assert.equal(measurePrompt({prompt:[{content:[{type:'image'}]}]}),null);
const version=JSON.parse(readFileSync(new URL('../manifest.json',import.meta.url))).version;
const helper=JSON.parse(readFileSync(new URL('../世界书加速器-酒馆助手.json',import.meta.url)));
assert(helper.info.startsWith('v'+version) && helper.content.includes(' '+version));
assert.equal(helper.enabled,false);
console.log('Savings: preview, splitting, locks, ranking, deduplication, prefix and price checks passed');
