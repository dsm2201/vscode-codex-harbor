"use strict";
const path=require("node:path"),fs=require("node:fs"),crypto=require("node:crypto");
const {peer}=require("./model");
function hostKey(raw){
    const p=peer(raw);
    return crypto.createHash("sha256").update(JSON.stringify([p.host,p.port,p.machine,p.user,p.serverKey])).digest("hex").slice(0,20);
}
// Only the selected UUID and a fingerprint of a configured host cross the
// boundary between the picker and an independent Codex extension host.
function remember(dir,items){
    const sub=path.join(dir,"desk-routes");
    fs.mkdirSync(sub,{recursive:true});
    for(const {id,host} of items){
        if(!/^[a-f0-9-]{36}$/i.test(id)||!/^(local|[0-9a-f]{20})$/.test(host))throw Error("Неизвестный чат или компьютер.");
        const dest=path.join(sub,id.toLowerCase());
        try{fs.writeFileSync(dest,host,{flag:"wx"});}
        catch(error){
            if(error.code!=="EEXIST"||fs.readFileSync(dest,"utf8")!==host)
                throw Error("Чат уже привязан к другому ПК. Проверь историю Codex.");
        }
    }
}
function reader(dir,peers){
    const cache=new Map();
    function panelHost(id){
        const key=id.toLowerCase();
        if(cache.has(key))return cache.get(key);
        let value;
        try{value=fs.readFileSync(path.join(dir,"desk-routes",key),"utf8");}
        catch(e){if(e.code==="ENOENT")return;throw e;}
        const n=value==="local"?0:peers.findIndex(p=>hostKey(p)===value)+1;
        if(!n&&value!=="local")throw Error("Нет подключения к компьютеру этого чата. Проверь Handoff.");
        cache.set(key,n);
        return n;
    }
    // Take one directory listing per catalog page. Normal unpinned rows
    // must not incur a synchronous file-open failure for every conversation.
    function catalogRoutes(){
        const names=new Set(cache.keys());
        try{for(const name of fs.readdirSync(path.join(dir,"desk-routes")))names.add(name.toLowerCase());}
        catch(e){if(e.code!=="ENOENT")throw e;}
        return id=>{
            if(typeof id!=="string"||!/^[a-f0-9-]{36}$/i.test(id)||!names.has(id.toLowerCase()))return;
            // A missing/unconfigured pinned device cannot be substituted.
            try{return panelHost(id)??-1;}catch{return -1;}
        };
    }
    return {panelHost,catalogRoutes};
}
// Home deliberately pages just the local catalog. A native editor can still
// be connected to another PC or be outside the fetched page. Do not mutate
// the picker, infer a host from a title, or fall back to a stale saved pin.
function editorChat(dir,rows,id,activity){
    if(!dir||typeof id!=="string"||!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id))return;
    let route;
    try{route=fs.readFileSync(path.join(dir,"desk-routes",id.toLowerCase()),"utf8");}
    catch(e){if(e.code!=="ENOENT")return;}
    if(activity&&activity.key!==id||route!==undefined&&activity&&route!==activity.host)return;
    const host=route??activity?.host;
    const hits=rows.filter(h=>host!==undefined?h.id===host:h.data.some(t=>t.id===id));
    if(hits.length!==1)return;
    const h=hits[0],chat=h.data.find(t=>t.id===id&&t.host===h.id);
    return chat||{id,host:h.id,title:"Чат Codex",cwd:""};
}
module.exports={reader,remember,hostKey,editorChat};
