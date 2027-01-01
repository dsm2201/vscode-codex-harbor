"use strict";
// The picker owns all cursors and routes. A webview can select only a result
// from this search, never supply a filename, host address or thread id.
const {randomUUID}=require("node:crypto");
const {sameFolder}=require("./deskActivity");
const {sameProfile}=require("./deskProfile");
const {row}=require("./deskCatalog");
const {organize}=require("./threadHistory");
const {textMessages}=require("./versionReader");
const norm=v=>String(v||"").trim().toLowerCase().replace(/\s+/g," ");
const ms=v=>Number.isFinite(v)&&v>0?(v<1e12?v*1000:v):0;
const present=t=>t&&!t.ephemeral&&!!t.cwd;
function options(q){
    const text=norm(q.text),project=norm(q.project);
    if(text.length>160||project.length>160)throw Error("filter");
    return {text,project,host:q.host,onlyOld:!!q.onlyOld,
        since:Number.isSafeInteger(q.since)?q.since:0,until:Number.isSafeInteger(q.until)?q.until:Infinity};
}
function preview(t){
    const {token,title,project,machine,prior,archived,events,leftAt,activity,excerpt}=t;
    return {token,title,project,machine,prior,archived,events,leftAt,activity,excerpt};
}
async function inventory(call,device,check){
    const rows=[];
    for(const archived of [false,true]){
        let cursor=null;
        const seen=new Set();
        do{
            check();
            const r=await call("thread/list",{limit:100,archived,cursor,sourceKinds:["vscode","cli","appServer"],
                modelProviders:[],useStateDbOnly:true});
            if(!Array.isArray(r?.data))throw Error("page");
            for(const thread of r.data){
                if(!present(thread)||typeof thread.archived==="boolean"&&thread.archived!==archived)continue;
                const t=row(thread,device.id);
                if(!t)continue;
                t.family=r.harborFamilies?.[t.id];
                t.events=(r.harborTimeline?.[t.id]||[]).filter(e=>e&&["current","prior","archive","restore"].includes(e.kind)&&ms(e.at))
                    .map(e=>({at:ms(e.at),kind:e.kind}));
                if(archived&&ms(thread.archivedAt)&&!t.events.some(e=>e.kind==="archive"))
                    t.events.push({kind:"archive",at:ms(thread.archivedAt)});
                rows.push({...t,archived,machine:device.name,token:randomUUID()});
            }
            cursor=r.nextCursor;
            if(cursor&&(seen.has(cursor)||seen.size>=200))throw Error("cursor");
            seen.add(cursor);
        }while(cursor);
    }
    return organize(rows).map(t=>{
        if(t.leftAt&&!t.events.some(e=>e.kind==="prior"&&e.at===t.leftAt))t.events.push({kind:"prior",at:t.leftAt});
        t.events.sort((a,b)=>a.at-b.at);
        if(t.original)t.title=t.original;
        t.activity=ms(t.lastActive||t.recencyAt||t.updatedAt);
        t.date=t.events.at(-1)?.at||t.activity;
        return t;
    }).sort((a,b)=>b.date-a.date);
}
async function page(call,t,cursor,check,view){
    check();
    const {thread}=await call("thread/read",{threadId:t.id,includeTurns:false});
    if(!present(thread)||thread.id!==t.id||!sameFolder(thread.cwd,t.cwd))throw Error("changed");
    check();
    const r=await call("thread/turns/list",{threadId:t.id,limit:8,itemsView:view,sortDirection:"desc",deferImages:true,cursor:cursor||null});
    check();
    if(!Array.isArray(r?.data)||r.nextCursor&&r.nextCursor===cursor)throw Error("page");
    return {messages:textMessages(r.data),next:r.nextCursor||null};
}
function match(messages,text){
    for(const m of messages.slice().reverse()){
        const s=m.text.replace(/\s+/g," ");
        const at=s.toLowerCase().indexOf(text);
        if(at>=0)return (at>75?"…":"")+s.slice(Math.max(0,at-75),at+text.length+105)+(s.length>at+text.length+105?"…":"");
    }
}
function createArchive(catalog,current,emit){
    const tokens=new Map();
    let jobs=[],running=false,query,reading;
    const available=()=>current()&&(!catalog.disposed);
    const check=job=>{
        if(!available()||!catalog.devices.includes(job.spec)||
            job.spec.profile&&!sameProfile(job.profile,job.spec.profile()))throw Error("changed");
        catalog.assertCurrent();
    };
    const publish=(job,t)=>{
        check(job);
        tokens.set(t.token,{job,t});
        emit({type:"archiveHit",item:preview(t)});
    };
    async function scan(job){
        if(job.done)return;
        try{
            check(job);
            await catalog.read(job.spec,async call=>{
                if(!job.rows){
                    const rows=await inventory(call,job.spec,()=>check(job));
                    job.rows=rows.filter(t=>(!query.onlyOld||t.prior||t.archived)&&
                        (!query.project||norm(t.project+" "+t.cwd).includes(query.project))&&
                        t.date>=query.since&&t.date<query.until);
                }
                let budget=query.text?32:100;
                while(budget-->0&&job.i<job.rows.length){
                    check(job);
                    const t=job.rows[job.i];
                    if(!query.text)publish(job,t);
                    else{
                        try{
                            const r=await page(call,t,job.cursor,()=>check(job),"full");
                            const hit=match(r.messages,query.text);
                            if(hit){
                                t.excerpt=hit;t.hitCursor=job.cursor;
                                publish(job,t);
                            }else if(r.next){
                                if(job.seen.has(r.next))throw Error("cursor");
                                job.seen.add(r.next);job.cursor=r.next;continue;
                            }
                        }catch{check(job);job.skipped++;}
                    }
                    job.cursor=null;job.seen.clear();job.i++;
                }
                job.done=job.i>=job.rows.length;
            });
        }catch{job.failed=job.done=true;}
    }
    async function handle(m){
        if(!available()||running)return;
        running=true;
        try{
            if(m.type==="archiveFind"){
                query=options(m);tokens.clear();reading=null;
                jobs=catalog.devices.filter(s=>!query.host||s.id===query.host)
                    .map(spec=>({spec,profile:spec.profile?.(),i:0,skipped:0,seen:new Set()}));
                if(!jobs.length)throw Error("host");
            }
            if(m.type==="archiveFind"||m.type==="archiveMore"){
                await Promise.all(jobs.map(scan));
                if(available())emit({type:"archiveDone",more:jobs.some(j=>!j.done),count:tokens.size,
                    skipped:jobs.reduce((a,j)=>a+j.skipped,0),failed:jobs.filter(j=>j.failed).map(j=>j.spec.name)});
            }else if(m.type==="archiveRead"){
                const entry=tokens.get(m.token);
                if(!entry)throw Error("unknown");
                const {job,t}=entry;
                check(job);
                if(m.older&&(!reading?.next||reading.token!==t.token))throw Error("stale");
                const cursor=m.older?reading.next:m.latest?null:t.hitCursor;
                const data=await catalog.read(job.spec,call=>page(call,t,cursor,()=>check(job),"full"));
                check(job);
                reading={token:t.token,next:data.next};
                emit({type:"archivePage",token:t.token,older:!!m.older,messages:data.messages,more:!!data.next});
            }
        }catch{if(available())emit({type:"archiveError"});}
        finally{running=false;}
    }
    return {handle};
}
// For an explicit request in a Codex chat. Input travels on stdin. The CLI
// cannot accept connection options, a profile path, a cursor or a thread ID.
async function snippets(catalog,q){
    if(typeof q?.text!=="string"||norm(q.text).length<2||norm(q.text).length>160)throw Error("phrase");
    const devices=catalog.devices.filter(s=>q.machine?norm(q.machine)===norm(s.name):s.local);
    if(devices.length!==1)throw Error("device");
    const rows=[];
    let done;
    const search=createArchive(catalog,()=>true,m=>{
        if(m.type==="archiveHit"&&rows.length<10){
            const {title,project,machine,prior,archived,events,activity,excerpt}=m.item;
            rows.push({title,project,machine,prior,archived,events:events.slice(-8),activity,excerpt});
        }
        if(m.type==="archiveDone")done=m;
        if(m.type==="archiveError")throw Error("search");
    });
    await search.handle({type:"archiveFind",text:q.text,project:q.project,host:devices[0].id,
        onlyOld:q.onlyOld!==false,since:q.since,until:q.until});
    for(let i=1;i<8&&done?.more&&rows.length<10;i++)await search.handle({type:"archiveMore"});
    if(!done||done.failed.length)throw Error("unavailable");
    return {results:rows,more:done.more||done.count>rows.length,skipped:done.skipped};
}
function cliProfile(store){
    const path=require("node:path"),{load}=require("./model"),{samePath}=require("./windows");
    const home=process.env.CODEX_HOME;
    if(!home||!path.isAbsolute(home))return;
    const list=load(path.join(store,"accounts.json"),{})?.accounts;
    if(!Array.isArray(list))return;
    const rows=list.filter(a=>a?.id&&a.enabled!==false&&a.importStatus!=="needsLogin"&&
        a.codexHome&&samePath(a.codexHome,home));
    if(rows.length===1)return {id:rows[0].id,home:rows[0].codexHome,email:rows[0].email};
}
async function query(){
    const path=require("node:path"),{load}=require("./model"),{Catalog}=require("./deskCatalog");
    const root=path.join(process.env.APPDATA,"Code/User/globalStorage/dsm2201.codex-handoff");
    let input="";
    process.stdin.setEncoding("utf8");
    for await(const part of process.stdin){
        input+=part;
        if(input.length>2048)throw Error("input");
    }
    const catalog=new Catalog(root,{read:()=>load(path.join(root,"rollback.json"),{})?.file},cliProfile);
    try{return await snippets(catalog,JSON.parse(input.replace(/^\uFEFF/,"")));}
    finally{catalog.close();}
}
if(require.main===module)query().then(data=>console.log(JSON.stringify(data))).catch(()=>{
    console.error("Архив недоступен. Проверьте поисковую фразу, профиль Codex и имя компьютера.");
    process.exitCode=1;
});
module.exports={inventory,createArchive,match,snippets};
