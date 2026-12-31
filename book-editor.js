// Kept outside the generation path. The file and edits stay in this closure
// until cleared, the active chat changes, or the panel is unloaded.
import { convertBook, cleanKeys, findTrigger } from './splitter.js';

export function mountBookEditor(root,host,depth) {
    const doc=host.document;
    const get=name=>root.querySelector('[data-book="'+name+'"]');
    const file=get('file'), review=get('review'), message=get('status'), keys=get('keys');
    const query=get('query'), hits=get('hits');
    let draft, filename, index=0, generation=0, lastMatch=-1;

    function clearMatch() {
        lastMatch=-1;
        hits.textContent='';
    }

    function reset() {
        generation++;
        file.value=query.value='';
        clearMatch();
        review.hidden=true;
        draft=filename=null;
        get('body').textContent=keys.value=message.textContent=get('summary').textContent='';
    }
    function show(i) {
        index=i;
        const entry=draft.editable[index];
        get('page').textContent=(index+1)+' / '+draft.editable.length;
        get('back').disabled=index===0;
        get('next').disabled=index===draft.editable.length-1;
        keys.value=entry.key.join('、');
        get('body').textContent=entry.content;
        get('body').scrollTop=0;
        message.textContent='';
    }
    function save() {
        if (!draft) return false;
        const entry=draft.editable[index];
        if (keys.value===entry.key.join('、')) return true;
        const parts=keys.value.split(/[、,，|｜\n]/u).map(t=>t.trim()).filter(Boolean);
        const words=cleanKeys(parts);
        if (!words.length || words.length!==parts.length) {
            message.textContent='请填写不重复的关键词，每个 2～48 字。用顿号隔开，避开通用词和特殊符号。';
            keys.focus();
            return false;
        }
        entry.key=words;
        entry.comment='[已拆] '+words[0];
        return true;
    }

    get('open').onclick=()=>file.click();
    file.onchange=async()=>{
        const source=file.files?.[0];
        if (!source) return;
        reset();
        const ticket=generation;
        message.textContent='正在本地拆书…';
        try {
            if (source.size>32*1024*1024) throw new Error('文件超过 32 MiB，请先分卷。');
            const text=await source.text();
            if (ticket!==generation) return;
            draft=convertBook(JSON.parse(text.replace(/^\uFEFF/u,'')),depth());
            if (!draft.editable.length) {
                reset();
                message.textContent='没有可拆的普通条目。可添加标题、姓名或别名，检查是否有保护标记。';
                return;
            }
            filename=source.name.replace(/\.json$/iu,'')+'-按词触发.json';
            get('summary').textContent='已拆 '+draft.changed+' 条，生成 '+draft.editable.length+' 个关键词条目。其余内容随副本保留。';
            review.hidden=false;
            show(0);
        } catch (error) {
            if (ticket!==generation) return;
            reset();
            message.textContent=error instanceof SyntaxError ? 'JSON 格式不正确，请检查文件。' :
                error?.message?.startsWith('世界书') || error?.message?.startsWith('请选择') || error?.message?.startsWith('文件超过') ?
                    error.message : '无法读取，请使用酒馆导出的世界书 JSON。';
        }
    };
    query.oninput=keys.oninput=clearMatch;
    get('test').onclick=()=>{
        if (!save()) return;
        message.textContent='';
        const sentence=query.value.trim().toLowerCase();
        if (!sentence) {
            hits.textContent='请先输入要试的消息。';
            query.focus();
            return;
        }
        const matches=[];
        for (const [i,entry] of draft.editable.entries()) {
            const trigger=findTrigger(entry.key,[sentence]);
            if (trigger) matches.push({i,trigger});
        }
        if (!matches.length) {
            hits.textContent='这句话没有命中关键词分块。';
            lastMatch=-1;
            return;
        }
        lastMatch=(lastMatch+1)%matches.length;
        const match=matches[lastMatch];
        show(match.i);
        hits.textContent='命中 '+matches.length+' 块，当前第 '+(lastMatch+1)+' 处 · '+match.trigger;
    };
    get('back').onclick=()=>{if (save() && index>0) {clearMatch();show(index-1);}};
    get('next').onclick=()=>{if (save() && index+1<draft.editable.length) {clearMatch();show(index+1);}};
    get('clear').onclick=reset;
    get('download').onclick=()=>{
        if (!save()) return;
        try {
            const blob=new host.Blob([JSON.stringify(draft.book,null,2)],{type:'application/json'});
            const url=host.URL.createObjectURL(blob);
            const link=doc.createElement('a');
            link.href=url;
            link.download=filename;
            doc.body.append(link);
            link.click();
            link.remove();
            host.setTimeout(()=>host.URL.revokeObjectURL(url),60000);
            message.textContent='已请求下载。导入新世界书后，停用原书，避免重复加载。';
        } catch {
            message.textContent='浏览器未能导出，请检查下载权限。';
        }
    };
    return reset;
}
