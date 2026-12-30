"use strict";
const path=require("node:path"),fs=require("node:fs"),crypto=require("node:crypto");
const {load,save}=require("./model");
const valid=(host,key)=>/^(?:local|[0-9a-f]{20})$/.test(host)&&/^[\da-f-]{36}$/i.test(key);
const labels={ready:"На связи",working:"Работает",tools:"Команда",done:"Готово",failed:"Ошибка",interrupted:"Остановлено",offline:"Нет связи",retry:"Подключаюсь"};
const icons={ready:"circle-outline",working:"sync~spin",tools:"terminal",done:"pass",failed:"error",interrupted:"debug-pause",offline:"debug-disconnect",retry:"loading~spin"};
labels.provider="Codex повторяет запрос";
labels.compacting="Codex сжимает контекст";
icons.provider="cloud-offline";
icons.compacting="fold";
const liveDir=dir=>path.join(dir,"desk-live");
function contextStats(s){
    if(!Number.isSafeInteger(s?.count)||s.count<0||![0,1,2].includes(s.streak)||!Array.isArray(s.history))return;
    const value=n=>Number.isFinite(n)&&n>=0&&n<=999?Math.round(n*10)/10:undefined;
    return {count:s.count,streak:s.streak,exhausted:s.exhausted===true,
        history:s.history.slice(0,3).map(r=>({before:value(r?.before),after:value(r?.after)}))};
}
function usagePercent(usage){
    const used=usage?.last?.totalTokens,max=usage?.modelContextWindow;
    if(Number.isSafeInteger(used)&&used>=0&&Number.isSafeInteger(max)&&max>0)
        return Math.min(999,Math.floor(used*100/max));
}
// Match only a complete native user turn, never model output, history,
// embedded examples, attachments, slash commands or tool messages.
function moveTarget(input,devices){
    if(!Array.isArray(input)||input.length!==1||input[0]?.type!=="text"||typeof input[0].text!=="string")return;
    const m=/^перенеси (?:этот )?чат на ([\p{L}\d][\p{L}\d ._-]{0,47}?)[.!]?$/iu.exec(input[0].text.trim());
    if(!m)return;
    const aliases=new Map([["зеон","xeon"],["райзен","ryzen"],["ноут","laptop"],["ноутбук","laptop"],["лаптоп","laptop"]]);
    const normalize=s=>aliases.get(s.toLowerCase())||s.toLowerCase();
    const hits=devices.filter(h=>h.name&&normalize(h.name)===normalize(m[1].trim()));
    return hits.length===1?hits[0].id:"unknown";
}
function activity(dir,retry,env=process.env) {
    const pid=env.CODEX_ACCOUNT_PROFILES_HOST_PID,started=Number(env.CODEX_ACCOUNT_PROFILES_HOST_STARTED_AT);
    const enabled=/^[1-9]\d*$/.test(pid)&&Number.isFinite(started)&&started>0;
    const file=path.join(liveDir(dir),pid+"-"+process.pid+".json");
    const rows=new Map();
    // Keep archived measurements separate from the owner's decision state.
    // A watch reply can arrive behind a new live sample.
    const readings=new WeakMap();
    function reading(row){
        if(!readings.has(row))readings.set(row,{});
        return readings.get(row);
    }
    function merge(row,m){
        const c=m.live,a=m.archive;
        if(!a||!c){row.compaction=c||a;return;}
        const added=Math.max(0,c.count-m.baseline);
        const count=a.count+added;
        if(c.count>count){row.compaction=c;return;}
        const history=[...c.history.slice(0,added),...a.history].slice(0,3);
        if(c.count===count)for(const [i,pair] of c.history.entries()){
            if(pair.before!=null&&pair.after!=null)history[i]=pair;
        }
        row.compaction={...c,count,history};
    }
    let dirty=false,at=0;
    const flush=()=>{
        if(!enabled||!rows.size)return;
        try{
            if(dirty||Date.now()-at>10000){
                at=Date.now();save(file,{started,at,items:[...rows.values()].slice(-72)});
                dirty=false;
            }
            const signal=load(file+".retry",null);
            if(signal){
                fs.unlinkSync(file+".retry");
                if(Math.abs(signal.at-Date.now())<10000&&signal.started===started&&rows.get(signal.key)?.host===signal.host)retry(signal.key,signal.action);
            }
        }catch{}
    };
    if(enabled){
        const timer=setInterval(flush,900);timer.unref();
        process.once("exit",()=>{try{fs.unlinkSync(file);}catch{}});
    }
    function note(host,key,state,turn,command=false,accepted=false){
        if(!valid(host,key))return;
        const now=Date.now();
        let row=rows.get(key);
        if(!row||host!==row.host){
            if(rows.size>=128)rows.delete(rows.keys().next().value);
            row={host,key,since:now,commands:0,accepted:0,log:[]};rows.set(key,row);
        }
        if(turn&&row.turn!==turn){
            delete row.move;
            delete row.completed;
            row.turn=turn;row.since=now;row.commands=0;row.accepted=0;
        }
        if(command)row.commands++;
        if(accepted)row.accepted++;
        if((state&&row.state!==state)||accepted){
            row.log.push([now,accepted?"accept":state]);row.log=row.log.slice(-16);
        }
        row.state=state||row.state||"ready";row.last=now;dirty=true;
    }
    function forget(key){
        if(!rows.delete(key))return;
        dirty=true;
        if(!enabled)return;
        if(rows.size)flush();
        else try{fs.unlinkSync(file);}catch{}
    }
    return {note,rows,flush,forget,move(host,key,turn,target){
        const row=rows.get(key);
        if(!row||row.host!==host||row.turn!==turn||!turn||!target)return;
        row.move={turn,target,at:Date.now(),completed:row.completed===turn};
        dirty=true;
    },event(host,key,m){
        if(!key)return;
        const p=m.params||{},t=p.turn?.id||p.turnId;
        if(m.method==="handoff/history"){
            const r=rows.get(key);if(!r||r.host!==host)return;
            const stats=contextStats(p.compaction);
            if(!stats||!Number.isSafeInteger(p.baseline)||p.baseline<0)return;
            const v=reading(r);
            v.archive={...stats,exhausted:false,streak:0};v.baseline=p.baseline;
            if(!v.measured&&Number.isInteger(p.contextPercent)&&p.contextPercent>=0&&p.contextPercent<=999){
                r.contextPercent=p.contextPercent;r.historical=true;
            }
            merge(r,v);dirty=true;
            return;
        }
        if(m.method==="handoff/context"||m.method==="handoff/lastUsage"){
            const r=rows.get(key);if(!r||r.host!==host)return;
            const stats=contextStats(p.compaction);
            const v=reading(r);
            if(stats){v.live=stats;merge(r,v);r.legacy=false;dirty=true;}
            else if(p.legacy===true){r.legacy=true;delete v.live;merge(r,v);dirty=true;}
            if(m.method==="handoff/context")return;
        }
        if(m.method==="handoff/progress"){
            const r=rows.get(key);if(!r||r.host!==host)return;
            r.transfer=p.state;r.next=p.next||null;r.transferAt=Date.now();dirty=true;
        }
        else if(m.method==="turn/started"){
            const old=rows.get(key);
            if(old?.next&&t&&old.turn!==t){delete old.next;delete old.transfer;delete old.transferAt;}
            note(host,key,"working",t);
        }
        else if(m.method==="turn/completed"){
            const row=rows.get(key);
            if(t&&row?.turn&&row.turn!==t)return;
            note(host,key,({failed:"failed",interrupted:"interrupted"})[p.turn?.status]||"done",t);
            if(row&&t&&p.turn?.status==="completed"){
                row.completed=t;
                if(row.move?.turn===t)row.move.completed=true;
            }
        }
        else if(m.method==="error")note(host,key,p.willRetry?"provider":"failed",t);
        else if(m.method==="thread/tokenUsage/updated"||m.method==="handoff/lastUsage"){
            const row=rows.get(key),cached=m.method==="handoff/lastUsage";
            const percent=cached?p.contextPercent:usagePercent(p.tokenUsage);
            if(row?.host!==host||row.turn&&t&&t!==row.turn||!Number.isInteger(percent)||percent<0||percent>999||
                cached&&row.contextPercent!==undefined)return;
            row.contextPercent=percent;
            if(!cached){reading(row).measured=true;delete row.historical;}
            dirty=true;
        }
        else if(m.method==="item/started"&&p.item?.type==="contextCompaction")note(host,key,"compacting",t);
        else if(m.method==="item/agentMessage/delta"&&rows.get(key)?.state==="provider")note(host,key,"working",t);
        else if(m.method==="item/started"&&p.item?.type==="commandExecution")note(host,key,"tools",t,true);
        else if(m.method==="item/completed"||m.method==="item/started")note(host,key,"working",t);
        else if(rows.has(key)&&m.method.startsWith("item/"))note(host,key,null,t);
    }};
}
function readActivity(dir,pid=process.pid,now=Date.now(),started=now-process.uptime()*1000){
    const rows=new Map();
    if(!dir)return rows;
    let names;
    try{names=fs.readdirSync(liveDir(dir));}catch{return rows;}
    for(const n of names){
        const ids=/^(\d+)-([1-9]\d*)\.json$/.exec(n);
        if(!ids||Number(ids[1])!==pid)continue;
        try{
            const file=path.join(liveDir(dir),n);
            if(fs.statSync(file).size>160000)continue;
            const data=load(file,{});
            if(!(Math.abs(data.started-started)<10000&&Math.abs(now-data.at)<30000))continue;
            process.kill(Number(ids[2]),0);
            for(const r of data.items)if(valid(r.host,r.key)&&Object.hasOwn(labels,r.state)&&
                (!rows.has(r.key)||rows.get(r.key).last<r.last))rows.set(r.key,{...r,file,started:data.started});
        }catch{}
    }
    return rows;
}
function repair(row,action){save(row.file+".retry",{started:row.started,key:row.key,host:row.host,at:Date.now(),action});}
function describe(row,now=Date.now()){
    if(!row)return "Жду данные от Codex";
    const seconds=Math.max(0,Math.floor((now-row.last)/1000));
    const active=["working","tools","provider","compacting"].includes(row.state);
    const age=Math.max(0,Math.floor(((active?now:row.last)-row.since)/1000));
    const percent=Number.isInteger(row.contextPercent)?row.contextPercent:null;
    return [labels[row.state],row.state==="provider"?"Связь с ПК есть. Codex ждёт ответа сервиса. Не отправляй сообщение повторно.":"",
        percent===null?"":"Контекст "+percent+"%",row.compaction?.count?"Сжатий "+row.compaction.count:"",
        Math.floor(age/60)+" мин "+age%60+" с","Команд "+row.commands,"Авто "+row.accepted,
        "Последнее событие "+new Date(row.last).toLocaleTimeString("ru-RU"),active&&seconds>=120?"Нет новых событий более двух минут. Проверь экран и запросы.":""].filter(Boolean).join(" · ");
}
// Short-lived grants are bound to a single installation, computer, directory
// and exact literal. Never approve a shell wrapper, network or an extra grant.
const allowed=["git status --short","git diff --stat","git diff --cached --stat","npm test","npm run build"];
// App-server summaries can return a lowercase drive while the live
// conversation has an uppercase drive. Preserve case below the root.
const drive=cwd=>typeof cwd==="string"?cwd.replace(/^[a-z](?=:[\\/])/,s=>s.toUpperCase()):null;
const sameFolder=(a,b)=>typeof a==="string"&&!!a&&drive(a)===drive(b);
const ruleFile=(dir,host,cwd)=>path.join(dir,"desk-rules",crypto.createHash("sha256").update(JSON.stringify([host,drive(cwd)])).digest("hex")+".json");
function grants(dir,host,cwd,now=Date.now()){
    try{
        const r=load(ruleFile(dir,host,cwd),null);
        if(r&&r.until>now&&r.until<=now+3600000&&Array.isArray(r.allow))return allowed.filter(x=>r.allow.includes(x));
    }catch{}
    return [];
}
function grant(dir,host,cwd,commands){
    if(!cwd||!path.win32.isAbsolute(cwd)||!valid(host,"0".repeat(36)))throw Error("Проверь компьютер и проект.");
    save(ruleFile(dir,host,cwd),{until:Date.now()+3600000,allow:allowed.filter(x=>commands.includes(x))});
}
function shouldAccept(dir,host,cwd,m){
    const p=m?.params;
    if(m.method!=="item/commandExecution/requestApproval"||!p||!sameFolder(p.cwd,cwd)||!allowed.includes(p.command))return false;
    const known=["threadId","turnId","itemId","approvalId","cwd","command","availableDecisions","commandActions","startedAtMs"];
    if(Object.keys(p).some(k=>!known.includes(k)&&p[k]!=null))return false;
    if(!Array.isArray(p.availableDecisions)||!p.availableDecisions.includes("accept"))return false;
    if(p.commandActions!=null&&(!Array.isArray(p.commandActions)||p.commandActions.length>1||
        p.commandActions.some(a=>a?.command!==p.command)))return false;
    return grants(dir,host,cwd).includes(p.command);
}
module.exports={moveTarget,activity,readActivity,repair,describe,labels,icons,allowed,grants,grant,shouldAccept,sameFolder,usagePercent};
