const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

(async () => {
    const browser = await chromium.launch({ ...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {channel:'msedge'}), headless:true });
    try {
        for (const mode of ['normal','enhanced','helper']) {
            const enhanced = mode === 'enhanced';
            const helper = mode === 'helper' ? require('../世界书加速器-酒馆助手.json').content : null;
            const page=await browser.newPage({viewport:{width:370,height:800}});
            const errors=[];
            page.on('pageerror',e=>errors.push(e.message));
            const base='/scripts/extensions/third-party/worldbook-boost/';
            await page.route('**/*', route=>{
                const pathname = new URL(route.request().url()).pathname;
                if(pathname === '/') return route.fulfill({contentType:'text/html',body:'<meta charset="utf-8"><div id="extensions_settings2"></div>'});
                if(pathname === '/scripts/world-info.js') return route.fulfill({contentType:'text/javascript',body:
                    'export const checkWorldInfo=()=>"WORLDINFO_SCAN_DONE", world_info_depth=2, parseRegexFromString=()=>{}, world_info_match_whole_words=false, scan_state={NONE:0,RECURSION:2}, worldBookBoostVersion='+Number(enhanced)});
                if (['index.js','engine.js','savings.js','style.css'].some(f=>pathname===base+f)) return route.fulfill({path:path.join(__dirname,'..',path.basename(pathname))});
                return route.abort();
            });
            await page.goto('http://test.invalid/');
            await page.evaluate(async ([base,helper])=>{
                window.events={};
                window.ctx={eventSource:{on:(k,f)=>events[k]=f}, eventTypes:new Proxy({},{get:(_,k)=>k}),extensionSettings:{},extensionPrompts:{},saveSettingsDebounced:()=>{}};
                window.SillyTavern={getContext:()=>ctx};
                if (!helper) await import(base+'index.js');
                else {
                    ctx.eventSource.removeListener = (k,f)=>{if(events[k]===f) delete events[k]};
                    document.body.insertAdjacentHTML('beforeend','<input id="world_info_match_whole_words" type="checkbox"><iframe></iframe>');
                    const doc = document.querySelector('iframe').contentDocument;
                    const script = doc.createElement('script');
                    script.textContent = helper;
                    doc.body.append(script);
                }
            },[base,helper]);
            await page.addStyleTag({url:'http://test.invalid'+base+'style.css'});
            const counts=await page.evaluate(()=>{
                events.GENERATION_STARTED('normal',{},false);
                window.worldBookBoostCaptureChat?.([{name:'小明',mes:'北海'}]);
                const characterLore=[{key:['高山','西山'],world:'书',uid:1},{key:['蔷薇'],world:'书',uid:2}];
                events.WORLDINFO_ENTRIES_LOADED({characterLore});
                const sortedEntries=structuredClone(characterLore);
                const count=()=>sortedEntries.filter(e=>!e.key.length).length;
                const first=count();
                const state={loopCount:1,current:1,next:2};
                const data={state,sortedEntries,activated:{text:'高山',entries:new Map()},new:{successful:[{content:'高山'}]}};
                events.WORLDINFO_SCAN_DONE(data);
                const second=count();
                Object.assign(state,{loopCount:2,current:2,next:0});
                events.WORLDINFO_SCAN_DONE(data);
                events.GENERATE_AFTER_DATA({},false);
                return [first,second,count()];
            });
            assert.deepEqual(counts,[mode==='normal'?2:0,enhanced?0:1,0]);
            assert.match(await page.innerText('output'),/第 2 轮/);
            await page.selectOption('[data-key=rounds]','2');
            const simulate=()=>page.evaluate(()=>{
                events.GENERATION_STARTED('normal',{},false);
                const characterLore=[{key:['西山','东风','北海']}];
                events.WORLDINFO_ENTRIES_LOADED({characterLore});
                const state={loopCount:2,next:2};
                events.WORLDINFO_SCAN_DONE({state,activated:{entries:new Map([[1,{}]])}});
                events.GENERATE_AFTER_DATA({},false);
                return [characterLore[0].key.length,state.next,Boolean(window[Symbol.for('worldbook-boost.v1')]?.(ctx,false))];
            });
            assert.deepEqual(await simulate(),[enhanced?3:1,0,enhanced]);
            assert.match(await page.innerText('output'),/激活 1 条/);
            assert.match(await page.innerText('output'),/提前停止/);
            await page.click('[data-key=enabled]');
            assert.deepEqual(await simulate(),[3,2,false]);
            assert.match(await page.innerText('output'),/加速关闭/);
            assert.equal(await page.evaluate(()=>document.body.scrollWidth <= innerWidth),true);
            // Check all three entry points, including cross-frame helper events.
            await page.click('[data-key=enabled]');
            await page.selectOption('[data-key=rounds]','0');
            const simulateSavings = (type='normal') => page.evaluate(type=>{
                const raw='【固定】必须带信。\n【北港】乘船。\n【花市】这里有卖花的商人。';
                const base={world:'书',position:0,role:0,order:100,key:['北港']};
                const characterLore=[
                    {...base,uid:0,constant:true,comment:'[分块]',content:raw},
                    {...base,uid:1,content:'联系渡船。'}, {...base,uid:2,content:'联系渡船。'},
                ];
                ctx.chat=[{mes:'准备去北港。'}];
                events.GENERATION_STARTED(type,{},false);
                window.worldBookBoostCaptureChat?.(ctx.chat);
                events.WORLDINFO_ENTRIES_LOADED({characterLore});
                const entries=new Map(characterLore.map(e=>['书.'+e.uid,e]));
                const state={current:1,next:2,loopCount:1};
                const data={state,activated:{entries}};
                events.WORLDINFO_SCAN_DONE(data);
                if(entries.size!==3 || entries.get('书.0').content!==raw) throw new Error('early edit');
                Object.assign(state,{current:2,next:0,loopCount:2});
                events.WORLDINFO_SCAN_DONE(data);
                events.GENERATE_AFTER_DATA({prompt:[{role:'system',content:'不变的开头。'.repeat(60)},{role:'user',content:'准备去北港。'}]},false);
                if(characterLore[0].content!==raw||characterLore[1].position!==0) throw new Error('original changed');
                if(JSON.stringify(ctx.extensionSettings).includes('北港')) throw new Error('text persisted');
                return [entries.size,entries.get('书.0').content.includes('花市'),entries.get('书.1').position];
            },type);
            assert.deepEqual(await simulateSavings(),[3,true,0]);
            await page.click('[data-savings=preview]');
            assert.deepEqual(await simulateSavings(),[3,true,0]);
            assert.match(await page.innerText('.wbb-report'),/上次预览.*世界书约省/);
            await page.click('[data-savings=on]');
            assert.deepEqual(await simulateSavings('quiet'),[3,true,0]);
            assert.deepEqual(await simulateSavings(),[2,false,4]);
            assert.deepEqual(await simulateSavings(),[2,false,4]);
            assert.match(await page.innerText('.wbb-report'),/100%/);
            await page.locator('.wbb-tools summary').nth(0).click();
            await page.locator('.wbb-tools summary').nth(1).click();
            await page.fill('[data-key=unitPrice]','4.635');
            await page.locator('[data-key=unitPrice]').blur();
            assert.match(await page.innerText('.wbb-report'),/方案输入约/);
            for (const width of [320,375,768]) {
                await page.setViewportSize({width,height:840});
                assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
                if (width === 375 && process.env.WBB_SHOTS) {
                    await page.addStyleTag({content:'body {background:#261f29;color:#f6edf6;font:15px/1.5 system-ui;} label.checkbox_label{display:flex;align-items:center;gap:6px;}input,select{color:inherit;background:#372f3a;border:1px solid #786178} input[type=checkbox]{accent-color:#ed9bbb;} small{display:block;}'});
                    await page.locator('.wbb-saver').screenshot({path:path.join(process.env.WBB_SHOTS,mode+'.png')});
                }
            }
            await page.selectOption('[data-key=charge]','flat');
            assert.equal(await page.inputValue('[data-key=unitPrice]'),'');
            await page.fill('[data-key=unitPrice]','0.05');
            await page.locator('[data-key=unitPrice]').blur();
            assert.match(await page.innerText('.wbb-report'),/每次 0.05 · 按次计价，省 0/);
            await page.selectOption('[data-key=charge]','tokens');
            assert.equal(await page.inputValue('[data-key=unitPrice]'),'4.635');
            await page.click('[data-key=moveLore]');
            assert.deepEqual(await simulateSavings(),[2,false,0]);
            await page.evaluate(()=>events.CHAT_CHANGED());
            assert.doesNotMatch(await page.innerText('.wbb-report'),/100%/);
            await page.click('[data-savings=off]');
            assert.deepEqual(await simulateSavings(),[3,true,0]);
            if (helper) assert.deepEqual(await page.evaluate(()=>{
                document.querySelector('iframe').contentWindow.dispatchEvent(new Event('pagehide'));
                return [Object.keys(events).length,document.querySelectorAll('#worldbook-boost').length];
            }),[0,0]);
            assert.deepEqual(errors,[]);
            await page.close();
            console.log(mode+' UI passed');
        }
    } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
