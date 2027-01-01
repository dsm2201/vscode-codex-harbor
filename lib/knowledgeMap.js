"use strict";
const path=require("node:path"),fs=require("node:fs");
const {safeFile}=require("./skillRoutes");
const {hash}=require("./knowledgeSource");
const {rel,regularDir,atomic,exclusive}=require("./knowledgeVault");
const {save,load}=require("./model");
const id="harbor-knowledge-map",canvas="Harbor.canvas",pulse=".harbor-map.json";
const style=[
    ".workspace-leaf-content .view-content.harbor-map{display:flex;flex-direction:column;background:#101925;color:#ecf4ff;gap:12px;padding:24px}",
    ".harbor-map-caption{display:flex;align-items:center;justify-content:space-between;font-size:15px;color:#a6bdd8}",
    ".harbor-map-caption strong{color:#71dfc6;font-size:19px}",
    ".harbor-map-scene{flex:1;display:grid;grid-template-rows:minmax(0,1fr) auto auto;gap:16px;min-height:0}",
    ".harbor-map-scene svg{min-height:0;max-width:100%}",
    ".harbor-map-legend{display:flex;flex-wrap:wrap;justify-content:center;gap:6px 20px;font-size:13px}",
    ".harbor-map-scene button.harbor-orbit-note{white-space:normal;height:auto;padding:16px;background:#1a293b;color:#b5eddf;border:1px solid #2e485b}",
    ".harbor-map-scene button.harbor-orbit-note:hover{background:#203b4f;cursor:pointer}"
].join("\n");
function files(){
    const read=p=>fs.readFileSync(path.join(__dirname,p),"utf8");
    return {"manifest.json":JSON.stringify({id,name:"Harbor Knowledge Map",version:"1.0.0",author:"Codex Harbor",
        minAppVersion:"1.5.0",description:"Открывает карту результатов поиска Harbor в этом хранилище.",isDesktopOnly:true},null,2),
        "main.js":read("../desk/public/orbit.js")+"\n"+read("obsidianView.js"),"styles.css":style};
}
function install(vault){
    exclusive(vault.dir,()=>{
        const c=vault.config();
        if(!c?.enabled||!c.visual)throw Error("opt-in");
        vault.verify(c);
        let dir=c.path;
        for(const name of [".obsidian","plugins",id]){
            dir=path.join(dir,name);
            if(!fs.existsSync(dir))fs.mkdirSync(dir);
            regularDir(dir);
        }
        const bundle=files();
        for(const [name,value] of Object.entries(bundle)){
            const file=path.join(dir,name);
            if(fs.existsSync(file)){
                if(!safeFile(file)||fs.readFileSync(file,"utf8")!==value)throw Error("conflict");
            }else atomic(file,value);
        }
        // Never enable community plugins or alter Obsidian trust settings.
    });
}
function pluginEnabled(root){
    try{
        const file=path.join(root,".obsidian","community-plugins.json");
        if(!safeFile(file)||!load(file,[]).includes(id))return false;
        return Object.entries(files()).every(([name,text])=>{
            const f=path.join(root,".obsidian","plugins",id,name);
            return safeFile(f)&&hash(fs.readFileSync(f,"utf8"))===hash(text);
        });
    }catch{return false;}
}
function board(graph){
    const nodes=graph.nodes.map(({id,file,step,kind},i)=>{
        const inner=i<8,total=inner?Math.min(7,graph.nodes.length-1):graph.nodes.length-8;
        const angle=Math.PI*2*(inner?i-1:i-8)/Math.max(1,total)-Math.PI/2;
        const x=i?Math.round((inner?680:1550)*Math.cos(angle)):0;
        const y=i?Math.round((inner?460:1020)*Math.sin(angle)):0;
        return {id,type:"file",file,x:x-175,y:y-92,width:350,height:184,color:step===0?"4":kind==="project"?"6":"5"};
    });
    const edges=graph.edges.map(([fromNode,toNode],i)=>({id:"link-"+i,fromNode,toNode,toEnd:"none",color:"5"}));
    return {nodes,edges};
}
function open(file){
    if(process.platform!=="win32"||!process.env.SystemRoot)throw Error("platform");
    const uri="obsidian://open?path="+encodeURIComponent(file);
    const child=require("node:child_process").spawn(path.join(process.env.SystemRoot,"explorer.exe"),[uri],
        {windowsHide:true,stdio:"ignore",shell:false});
    child.on("error",()=>{});child.unref();
}
// Called with the per-vault write lock. Clear only a frame we own. Never
// close an Obsidian window or touch a canvas someone may be editing.
function hide(vault,dir){
    const state=path.join(vault.dir,"map.json"),prior=load(state,{});
    if(prior[pulse]){
        const file=path.join(dir,pulse),raw=JSON.stringify({hidden:true,at:Date.now()});
        atomic(file,raw,prior[pulse]);
        prior[pulse]=hash(raw);
    }
    save(state,{...prior,at:0});
}
function present(vault,graph,rows,launch=open){
    const target=exclusive(vault.dir,()=>{
        const c=vault.config();
        if(!c?.visual||!c.enabled||!graph.nodes.length)return;
        vault.verify(c);
        const data={at:Date.now(),nodes:graph.nodes.map(n=>({...n,file:rel(rows.find(d=>d.id===n.id))})),edges:graph.edges.slice(0,100)};
        const state=path.join(vault.dir,"map.json"),prior=load(state,{}),next={...prior};
        const plugin=pluginEnabled(c.path);
        const name=plugin?pulse:canvas;
        const file=path.join(c.path,name),raw=JSON.stringify(plugin?data:board(data),null,2);
        // Keep a manually edited canvas intact. In particular, never replace
        // another canvas just because its file name happens to match.
        if(hash(raw)!==prior[name])atomic(file,raw,prior[name]);
        else if(!safeFile(file)||hash(fs.readFileSync(file,"utf8"))!==prior[name])throw Error("conflict");
        next[name]=hash(raw);
        const focus=!prior.at||Date.now()-prior.at>12000;
        if(focus)next.at=Date.now();
        save(state,next);
        return focus?(plugin?c.path:file):null;
    });
    if(target)launch(target);
}
module.exports={install,pluginEnabled,board,present,hide,open,files};
