"use strict";
const path=require("node:path");
const {families}=require("./threadHistory");
function inArchive(thread){
    if(typeof thread?.archived==="boolean")return thread.archived;
    return typeof thread?.path==="string"&&path.win32.basename(path.win32.dirname(thread.path)).toLowerCase()==="archived_sessions";
}

// Restrict the archived list to the same verified families as the active page.
async function versionPage(call,rows,dir,convert,check){
    const active=new Set(rows.filter(t=>t.family?.linked).map(t=>t.family.group));
    if(!active.size)return [];
    const items=new Map(),seen=new Set();
    let cursor=null;
    do{
        check();
        const page=await call("thread/list",{limit:100,archived:true,cursor,sourceKinds:["vscode","cli","appServer"],
            modelProviders:[],useStateDbOnly:true});
        if(!Array.isArray(page?.data))throw Error("Архив недоступен.");
        const links=families(dir,page.data);
        for(const t of page.data){
            const family=links[t?.id];
            if(!family?.linked||!active.has(family.group)||t.ephemeral||t.archived===false||rows.some(r=>r.id===t.id))continue;
            const item=convert(t);
            if(item)items.set(item.id,{...item,family,archived:true});
        }
        cursor=page.nextCursor;
        if(!cursor||seen.has(cursor)||!page.data.length)break;
        seen.add(cursor);
    }while(true);
    return [...items.values()];
}
function textMessages(turns){
    const messages=[];
    for(const turn of turns.slice().reverse())for(const item of turn.items||[]){
        const user=item.type==="userMessage";
        if(!user&&item.type!=="agentMessage")continue;
        const text=user?(item.content||[]).filter(p=>p.type==="text"&&typeof p.text==="string").map(p=>p.text).join("\n"):item.text;
        if(typeof text==="string"&&text.trim())messages.push({user,text});
    }
    return messages;
}
async function conversation(call,t,cursor,restore,dir,check,same){
    const validate=()=>{
        check();
        const link=families(dir,[t])[t.id];
        if(!link?.linked||link.group!==t.family?.group)throw Error("Версия изменилась. Обновите список.");
    };
    validate();
    const threadId=t.id,{thread}=await call("thread/read",{threadId,includeTurns:false});
    if(thread?.id!==threadId||thread.ephemeral||!same(thread.cwd,t.cwd))
        throw Error("Изменилась папка или версия чата. Обновите список.");
    validate();
    if(restore){
        // thread/read may omit 'archived'. Require Codex's own archive path
        // or explicit flag, and never retry a write with an unknown outcome.
        if(!t.archived||thread.status?.type==="active"||!inArchive(thread))
            throw Error("Проверьте состояние архива и обновите список.");
        const result=await call("thread/unarchive",{threadId});
        validate();
        if(result.thread?.id!==threadId||inArchive(result.thread)||!same(result.thread.cwd,t.cwd))
            throw Error("Не удалось подтвердить восстановление. Обновите список.");
        return;
    }
    const result=await call("thread/turns/list",{threadId,limit:8,itemsView:"full",sortDirection:"desc",cursor:cursor||null});
    validate();
    if(!Array.isArray(result?.data))throw Error("История недоступна.");
    return {messages:textMessages(result.data),next:result.nextCursor||null};
}
module.exports={versionPage,conversation,inArchive,textMessages};
