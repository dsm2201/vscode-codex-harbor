"use strict";
const {TYPE,tabId,groupCommands}=require("./deskLayout");
const pause=ms=>new Promise(r=>setTimeout(r,ms));
function columnTransfer(vscode,{state,all,idAt,get,item,deviceOf,save,capture,refresh,connected,archived}){
    const {window}=vscode;
    const {row:asRow,valid}=require("./deskCatalog");
    const {sameFolder}=require("./deskActivity");
    const run=(...args)=>vscode.commands.executeCommand(...args);
    const transfers=new Set();

    async function retire(source,h,i,original,tab,target){
        const key=original.id,next=target.id;
        const enabled=()=>vscode.workspace.getConfiguration("codexHandoff").get("archiveAfterTransfer",true);
        const available=()=>{
            const s=state(),groups=all(),g=groups[i];
            return !s.disposed&&!s.opening&&!s.changing&&!s.picker&&s.catalog===source&&
                vscode.workspace.isTrusted&&enabled()&&idAt(i)===next&&g?.viewColumn===i+1&&
                g.tabs.includes(tab)&&tabId(tab)===key&&!tab.isDirty&&!tab.isPinned&&
                !groups.some(other=>other!==g&&other.tabs.some(t=>[key,next].includes(tabId(t))));
        };
        if(!enabled())return "Прежняя вкладка сохранена";
        // Opening a custom editor can succeed before its Codex session connects.
        for(let n=0;n<80&&available()&&!connected(target);n++)await pause(250);
        if(!available()||!connected(target))return "Прежний чат оставлен открытым";
        let result;
        try{
            result=await source.read(h.spec,call=>available()&&connected(target)&&
                call("handoff/archivePrevious",{threadId:key,next,cwd:original.cwd}));
        }catch{return "Архивирование не подтверждено. Проверь список чатов";}
        if(result?.archived!==true||result.threadId!==key||result.next!==next)return "Прежний чат оставлен открытым";
        // The native editor may already have reacted to thread/archived.
        if(state().catalog===source&&!state().disposed){
            await archived(h,key,target);
            if(available())await window.tabGroups.close(tab,true);
        }
        return all().some(g=>g.tabs.includes(tab))?"Прежний чат в архиве, вкладка осталась открыта":"Прежний чат в архиве";
    }

    async function follow(row,manual=false){
        const {key,next,host}=row;
        const {catalog,disposed,picker,opening,changing}=state();
        if(!valid(next)||!valid(key)||next===key||!vscode.workspace.isTrusted||!catalog||disposed||picker||opening||changing||transfers.has(key))return false;
        if(!manual&&get("followed",[]).includes(next))return;
        const old=item(key),h=state().rows?.find(x=>x.id===host)||deviceOf(old),i=all().findIndex(g=>tabId(g.activeTab)===key);
        if((old&&old.host!==host)||i<0||i>2||idAt(i)!==key||h?.id!==host||row.state!=="done"&&row.state!=="ready"&&row.state!=="failed")return false;
        if(all().some(g=>g.viewColumn!==i+1&&g.tabs.some(a=>tabId(a)===next)))return;
        const source=catalog;
        const tab=all()[i].activeTab;
        transfers.add(key);
        try{
            source.assertCurrent();
            let pair;
            try{pair=await source.read(h.spec,async call=>Promise.all([key,next].map(async id=>{
                const {thread}=await call("thread/read",{threadId:id,includeTurns:false});
                if(thread?.id!==id||thread.ephemeral||thread.status?.type==="active")return null;
                return asRow(thread,host);
            })));}catch(e){if(manual)throw e;return false;}
            const [original,target]=pair,now=state();
            if(!original||!target||!sameFolder(original.cwd,target.cwd))return false;
            if(idAt(i)!==key||source!==now.catalog||!vscode.workspace.isTrusted||now.disposed||
                now.picker||now.opening||now.changing||(now.rows&&!now.rows.includes(h))||
                all().some(g=>g.viewColumn!==i+1&&g.tabs.some(a=>tabId(a)===next)))return false;
            source.assertCurrent();
            if(pair.some(t=>item(t.id)&&item(t.id).host!==host))throw Error("Проверь компьютер продолжения.");
            if(source.routes)require("./panelRoutes").remember(source.dir,pair);
            for(const t of pair){
                const known=item(t.id);
                if(known)Object.assign(known,t);
                else h.data.unshift(t);
            }
            // A background column may change its tab, never the active group.
            const uri=vscode.Uri.from({scheme:"openai-codex",authority:"route",path:"/local/"+next});
            const active=window.tabGroups.activeTabGroup.viewColumn;
            const sourceTab=idAt(active-1);
            await run("vscode.openWith",uri,TYPE,{viewColumn:i+1,preserveFocus:active!==i+1,preview:false});
            for(let n=0;n<40&&!state().disposed&&idAt(i)!==next;n++)await pause(100);
            if(state().disposed||idAt(i)!==next||state().catalog!==source)return false;
            // Some custom editors activate their group even with preserveFocus.
            if(active!==i+1&&groupCommands[active-1]&&window.tabGroups.activeTabGroup.viewColumn===i+1&&
                sourceTab&&idAt(active-1)===sourceTab)await run(groupCommands[active-1]);
            await save("followed",[...get("followed",[]),next].slice(-256));
            await capture();
            refresh();
            const status=manual?"Прежняя вкладка сохранена":await retire(source,h,i,original,tab,target);
            if(!state().disposed)window.setStatusBarMessage("$(check) "+h.name+" · Контекст перенесён. "+status,6500);
            return true;
        }finally{transfers.delete(key);}
    }
    return follow;
}
module.exports={columnTransfer};
