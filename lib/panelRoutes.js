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
module.exports={reader,remember,hostKey};
