"use strict";
const fs=require("node:fs"),path=require("node:path");
const {samePath}=require("./windows");
const {sameFolder}=require("./deskActivity");
const {devices,Bridge}=require("../desk/connections");
const {load}=require("./model");
const {remember}=require("./panelRoutes");
const {status}=require("./deskStatus");
const {sameProfile,waitForProfile}=require("./deskProfile");
const {journalDir,families}=require("./threadHistory");
const {versionPage,conversation,inArchive}=require("./versionReader");
const valid=id=>typeof id==="string"&&/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id);

function applied(root,settings){
    const file=load(path.join(root,"rollback.json"),null)?.file;
    if(!file||!samePath(file,settings.read())||!fs.existsSync(file)||
       !samePath(path.dirname(path.dirname(file)),path.join(root,"versions"))||
       path.basename(file).toLowerCase()!=="codexhandoff.exe")
        throw Error("Сначала подключи компьютеры в Codex Harbor и примени настройки в этом профиле VS Code.");
    return path.dirname(file);
}
function row(t,host,localDir,projects){
    if(!valid(t?.id)||!t.cwd)return null;
    let ref=t.harborProject;
    const {isAnchor,readLink}=require("./remoteWorkspace");
    if(isAnchor(t.cwd)&&localDir){
        try{ref=readLink(projects||new (require("./chatProjects").ChatProjects)(path.dirname(localDir)),t.cwd);}catch{}
    }
    const project=isAnchor(t.cwd)?(ref?.cwd?"SSH · "+(ref.name||ref.machine)+" · "+path.basename(ref.cwd):"SSH · проверьте подключение"):path.basename(t.cwd)||t.cwd;
    return {host,id:t.id,title:String(t.name||t.preview||"Новый чат").replace(/\s+/g," ").slice(0,128),
        project,cwd:String(t.cwd),updatedAt:t.updatedAt,model:t.model||"",
        recencyAt:t.recencyAt,running:t.status?.type==="active"};
}
async function recent(call,host,cursor,localDir){
    const result=await call("thread/list",{limit:45,archived:false,cursor,sourceKinds:["vscode","cli","appServer"],modelProviders:[],useStateDbOnly:true});
    const data=result.data.filter(t=>!t.archived&&!t.ephemeral).map(t=>row(t,host,localDir)).filter(Boolean);
    const links=localDir?families(localDir,data):result.harborFamilies;
    for(const t of data)if(links?.[t.id])t.family=links[t.id];
    return {data,next:result.nextCursor||null};
}
class Catalog{
    constructor(root,settings,identity=require("./deskProfile").windowIdentity()){
        this.root=root;this.settings=settings;
        this.dir=applied(root,settings);
        this.devices=devices(root,true,identity);
        this.bridges=new Set();
        this.disposed=false;
        this.routes=fs.existsSync(path.join(this.dir,"panelRoutes.js"));
    }
    assertCurrent(){
        if(this.disposed||!samePath(this.dir,applied(this.root,this.settings)))throw Error("Подключения изменились. Обнови список.");
    }
    async read(spec,fn,quick=false){
        this.assertCurrent();
        const profile=spec.profile&&await waitForProfile(spec.profile);
        this.assertCurrent();
        // Listing and verifying a local thread only need a short-lived app-server.
        // A running conversation keeps its original durable session.
        const b=new Bridge(quick&&spec.local&&spec.startList?{...spec,durable:false,start:spec.startList}:spec);
        this.bridges.add(b);
        try{
            await b.open();
            this.assertCurrent();
            if(quick&&spec.profile&&!sameProfile(profile,spec.profile()))throw Error("Профиль изменился. Обновите список.");
            const result=await fn((m,p)=>b.call(m,p,m.startsWith("handoff/project/")||m==="handoff/archivePrevious"?36000:m.startsWith("thread/")?18000:5500),b.child?.desktopSession,quick?profile:undefined);
            this.assertCurrent();
            return result;
        }finally{b.disconnect();this.bridges.delete(b);}
    }
    async home(spec,cursor,publish){
        if(!spec?.local||!this.devices.includes(spec))throw Error("Выберите этот компьютер.");
        return this.read(spec,async (call,_session,profile)=>{
            const dir=journalDir(process.env.LOCALAPPDATA,profile?.home);
            const result=await recent(call,spec.id,cursor,dir);
            this.assertCurrent();
            if(spec.profile&&!sameProfile(profile,spec.profile()))throw Error("Профиль изменился. Обновите список.");
            publish(result,profile);
            // Show active chats first, without waiting for archive pagination.
            if(dir&&result.data.some(t=>t.family?.linked)){
                try{
                    const earlier=await versionPage(call,result.data,dir,t=>row(t,spec.id),()=>this.assertCurrent());
                    this.assertCurrent();
                    if(earlier.length&&(!spec.profile||sameProfile(profile,spec.profile())))
                        publish({...result,data:[...result.data,...earlier]},profile);
                }catch{
                    this.assertCurrent();
                    if(!spec.profile||sameProfile(profile,spec.profile()))
                        publish({data:[],notice:"Архив не загрузился. Обновите список, чтобы увидеть все версии."},profile);
                }
            }
            // Auth checks never hold the history or leak account details to the webview.
            if(cursor||!profile)return false;
            try{
                const r=await call("account/read",{refreshToken:false});
                if(r?.account?.type==="chatgpt"&&profile.email&&r.account.email?.toLowerCase()===profile.email)
                    await call("account/rateLimits/read",{});
                return r?.account===null&&r.requiresOpenaiAuth===true;
            }catch(e){return e.loginRequired===true;}
        },true);
    }
    async list(spec,cursor=null,pins=[]){
        return this.read(spec,async (call,session)=>{
            const page=async()=>{
                const {data,next}=await recent(call,spec.id,cursor);
                if(!cursor&&this.routes){
                    const ids=new Set(pins.filter(p=>valid(p?.id)&&p.host===spec.id).map(p=>p.id));
                    for(const t of data)ids.delete(t.id);
                    // At most three pinned panels. Preserve selection order even
                    // if a slower computer answers the last request first.
                    const missing=await Promise.all([...ids].slice(0,3).map(async threadId=>{
                        const r=await call("thread/read",{threadId,includeTurns:false}).catch(()=>null);
                        return r?.thread?.id===threadId&&!inArchive(r.thread)?row(r.thread,spec.id):null;
                    }));
                    data.push(...missing.filter(Boolean));
                }
                return {data,next};
            };
            const [result,info]=await Promise.all([page(),cursor?null:status(call,session)]);
            return {...result,info};
        });
    }
    async inspect(spec){return this.read(spec,status);}
    async version(spec,profile,t,cursor,restore=false){
        if(!spec?.local||t.host!==spec.id||!t.prior||!valid(t.id)||!this.devices.includes(spec))
            throw Error("Выберите прежнюю версию на этом компьютере.");
        return this.read(spec,async(call,_session,selected)=>{
            const check=()=>{
                this.assertCurrent();
                if(spec.profile&&(!sameProfile(profile,selected)||!sameProfile(profile,spec.profile())))
                    throw Error("Профиль изменился. Обновите список.");
            };
            const dir=journalDir(process.env.LOCALAPPDATA,selected?.home);
            return conversation(call,t,cursor,restore,dir,check,sameFolder);
        },true);
    }
    async verify(items,quick=false){
        this.assertCurrent();
        await Promise.all([...new Set(items.map(t=>t.host))].map(host=>{
            const spec=this.devices.find(h=>h.id===host);
            if(!spec)throw Error("Нет подключения к выбранному ПК.");
            return this.read(spec,async call=>{
                await Promise.all(items.filter(x=>x.host===host).map(async t=>{
                    const {thread}=await call("thread/read",{threadId:t.id,includeTurns:false});
                    if(thread?.id!==t.id||inArchive(thread)||thread.ephemeral||!sameFolder(thread.cwd,t.cwd))throw Error("Чат недоступен или его папка изменилась. Обновите список.");
                }));
            },quick);
        }));
        this.assertCurrent();
        if(this.routes)remember(this.dir,items);
    }
    close(){
        this.disposed=true;
        for(const b of this.bridges)b.disconnect();
    }
}
function selectItems(rows,selections){
    const all=rows.flatMap(h=>h.data);
    const chosen=new Set();
    if(!Array.isArray(selections)||!selections.length||selections.length>3)throw Error("Выбери от одного до трёх чатов.");
    return selections.map(p=>{
        const item=all.find(t=>t.host===p?.host&&t.id===p?.id);
        if(!item||!valid(item.id))throw Error("Выбранный чат сейчас недоступен.");
        if(chosen.has(item.id))throw Error("Этот чат уже выбран в другой колонке.");
        if(all.some(t=>t.id===item.id&&t.host!==item.host))throw Error("Этот диалог есть на двух ПК. Выбери другой чат.");
        chosen.add(item.id);
        return item;
    });
}
module.exports={Catalog,selectItems,valid,row,applied};
