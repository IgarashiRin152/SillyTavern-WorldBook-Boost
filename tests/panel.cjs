const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

(async () => {
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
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
                if (['index.js','engine.js','style.css'].some(f=>pathname===base+f)) return route.fulfill({path:path.join(__dirname,'..',path.basename(pathname))});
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
            await page.selectOption('select','2');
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
