"use strict";
// One owner per Windows user, account and session. Persist only UUIDs and
// checked directories. The project index is local to the execution computer.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {load,save}=require("./model");
const selection=require("./skillRoutes");
const valid=id=>typeof id==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
const plain=s=>typeof s==="string"?s.replace(/^\\\\\?\\(?=[a-z]:\\)/i,""):"";
const same=(a,b)=>!!plain(a)&&!!plain(b)&&path.normalize(plain(a)).toLowerCase()===path.normalize(plain(b)).toLowerCase();
const safeName=n=>typeof n==="string"&&/^[\p{L}\d_][\p{L}\d_ .()-]{0,78}[\p{L}\d_()-]$|^[\p{L}\d_]$/u.test(n)&&
    !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)|(?:^|[-_ .])(?:backup|archive|split-1\.0\.0|архив)(?:$|[-_ .])/i.test(n);
function real(p,folder=true){
    try{
        const s=fs.lstatSync(p);
        return (folder?s.isDirectory():s.isFile()&&s.size<=262144)&&!s.isSymbolicLink()&&same(p,fs.realpathSync.native(p));
    }catch{return false;}
}
const normalize=s=>s.toLowerCase().replace(/(^|[-_ .])chats(?=$|[-_ .])/g,"$1chat").replace(/[-_ .]+/g,"");
class ChatProjects{
    constructor(dir,{home=os.homedir(),roots}={}){
        this.dir=path.join(dir,"projects");this.home=home;
        this.roots=(roots||["C:/it","D:/it","E:/Work/it","D:/Work/it","C:/Work/it",path.join(home,"it")]).map(p=>path.resolve(p)).filter(p=>real(p));
        this.map=path.join(home,".share-codex-skills","project-map.json");
        this.routes=path.join(home,".share-codex-skills","project-routes.json");
    }
    skill(name){
        if(!selection.nameOk(name))return;
        const files=[".agents",".codex"].map(root=>path.join(this.home,root,"skills",name,"SKILL.md"))
            .filter(f=>fs.existsSync(path.dirname(f)));
        if(files.length!==1)return;
        const file=files[0];
        if(selection.safeFile(file)&&selection.implicit(path.dirname(path.dirname(file)),name))try{
            const declared=/^name:\s*["']?([\w-]+)["']?\s*$/m.exec(fs.readFileSync(file,"utf8").slice(0,2000))?.[1];
            if(declared===name)return {type:"skill",name,path:file};
        }catch{}
    }
    projection(){
        try{
            // Older windows regenerate only the one-skill compatibility index.
            // A damaged current map must not revive an old or muted binding.
            if(fs.lstatSync(this.routes,{throwIfNoEntry:false})){
                const r=selection.safeFile(this.routes,2*1024*1024)&&load(this.routes,null);
                const hasFolder=x=>typeof x?.cwd==="string"&&path.isAbsolute(x.cwd);
                const ids=a=>Array.isArray(a)&&a.every(selection.nameOk);
                if(r?.version===1&&ids(r.installed)&&Array.isArray(r.blocked)&&typeof r.suggest==="boolean"&&
                    Array.isArray(r.items)&&r.items.every(x=>hasFolder(x)&&selection.nameOk(x.id))&&
                    Array.isArray(r.routes)&&r.routes.every(x=>hasFolder(x)&&ids(x.skills)&&typeof x.suggest==="boolean"))return r;
                return {items:[],installed:[],suggest:false};
            }
        }catch{return {items:[],installed:[],suggest:false};}
        try{
            const r=selection.safeFile(this.map,2*1024*1024)&&load(this.map,null);
            if(r?.version===1&&Array.isArray(r.items))return {...r,items:r.items.filter(i=>i&&typeof i.cwd==="string"&&typeof i.id==="string")};
        }catch{}
        return {items:[]};
    }
    index(){return this.projection().items;}
    selected(cwd,input=[],pinned){
        try{
            const map=this.projection();
            return selection.route(map,cwd,input,pinned)
                .filter(s=>!map.blocked?.includes(s.id)).map(s=>this.skill(s.id)).filter(Boolean);
        }catch{return [];}
    }
    enrich(params,cwd,pinned){
        if(!Array.isArray(params.input))return params;
        if(this.isNeutral(cwd)){
            const map=this.projection();
            if(map.review!==true)return params;
            pinned=map.installed.filter(id=>/^harbor-notes-support-[a-f0-9]{10}$/.test(id)&&!map.blocked.includes(id)).slice(0,4);
            if(!pinned.length)return params;
            const skills=pinned.map(id=>this.skill(id)).filter(skill=>skill&&!params.input.some(i=>i.type==="skill"&&i.name===skill.name));
            return skills.length?{...params,input:[...skills,...params.input]}:params;
        }
        const skills=this.selected(cwd,params.input,pinned);
        return skills.length?{...params,input:[...skills,...params.input]}:params;
    }
    allowed(cwd){
        const p=plain(cwd);
        if(!path.isAbsolute(p)||!this.roots.some(root=>{
            const rel=path.relative(root,p).split(path.sep);
            return rel.length<=3&&rel.every(n=>safeName(n)&&!/^(?:LegacyResearch.*|tests?|PaintNET-BgremBuild)$|backup|archive/i.test(n))
                &&!(rel.length===1&&/^DevSync$/i.test(rel[0]));
        }))return false;
        return real(p);
    }
    list(){
        const dirs=new Map(),index=this.index();
        const add=p=>{
            if(!this.allowed(p))return;
            const cwd=path.resolve(p);
            const ids=[...new Set(index.filter(i=>same(i.cwd,cwd)).map(i=>i.id))];
            const skill=ids.length===1&&this.skill(ids[0])?.name||null;
            dirs.set(cwd.toLowerCase(),{cwd,skill});
        };
        for(const root of this.roots)if(real(root))for(const e of fs.readdirSync(root,{withFileTypes:true}))
            if(e.isDirectory()&&!e.isSymbolicLink()&&safeName(e.name)){
                const p=path.join(root,e.name);
                if(!/^DevSync$/i.test(e.name)){
                    if(!index.some(i=>same(i.cwd,p))&&real(p)){
                        if(index.some(i=>same(i.cwd,path.join(p,"studio")))&&
                            real(path.join(p,"studio","PROJECT_CONTEXT.md"),false)&&!real(path.join(p,"PROJECT_CONTEXT.md"),false))continue;
                        // An empty clone around a nested checkout is not a second candidate.
                        if(index.some(i=>same(i.cwd,path.join(p,e.name)))&&
                            fs.readdirSync(p).every(n=>n===".git"||n.toLowerCase()===e.name.toLowerCase()))continue;
                        // Keep empty folders available, but don't list document-only collections.
                        const names=fs.readdirSync(p,{withFileTypes:true});
                        if(names.length&&names.every(n=>n.isFile()&&/\.(xml|pdf|jpe?g|png|docx?|xlsx?)$/i.test(n.name)))continue;
                    }
                    add(p);continue;
                }
                if(!real(p))continue;
                for(const child of fs.readdirSync(p,{withFileTypes:true})){
                    const q=path.join(p,child.name);
                    if(child.isDirectory()&&!child.isSymbolicLink()&&real(path.join(q,"AGENTS.md"),false)&&
                        real(path.join(q,"HANDOFF.md"),false))add(q);
                }
            }
        for(const i of index)add(i.cwd);
        return {roots:this.roots.filter(p=>real(p)),items:[...dirs.values()]};
    }
    context(cwd){
        if(!this.allowed(cwd))return;
        const names=["PROJECT_CONTEXT.md",".ai/PROJECT_CONTEXT.md","HomeControlPower/PROJECT_CONTEXT.md","HANDOFF.md"];
        const files=names.filter(n=>real(path.join(plain(cwd),n),false));
        const ids=[...new Set(this.index().filter(i=>same(i.cwd,cwd)).map(i=>i.id))];
        const skill=ids.length===1?this.skill(ids[0])?.name||null:null;
        const hint={cwd:plain(cwd),rules:real(path.join(plain(cwd),"AGENTS.md"),false)?"AGENTS.md":null,
            context:files[0]||null,skill};
        const skills=this.selected(cwd).map(s=>s.name).filter(n=>n!=="project-continuity");
        if(skills.length>1)hint.skills=skills;
        // A component may use the root's single context. Only an exact, marked
        // directory/skill pair may link it. Never inherit a parent's rules or skill.
        for(let parent=path.dirname(hint.cwd);!hint.context&&skill&&this.allowed(parent);parent=path.dirname(parent)){
            const file=path.join(parent,"PROJECT_CONTEXT.md");
            if(!real(file,false))continue;
            const relative=path.relative(parent,hint.cwd).split(path.sep).join("/");
            const line="| `"+relative+"` | `$"+skill+"` |";
            const block=fs.readFileSync(file,"utf8").split("<!-- handoff-project:v1 -->")[1]?.split("<!-- /handoff-project -->")[0];
            if(block?.split(/\r?\n/).includes(line))hint.context=file;
        }
        return hint;
    }
    create(root,name){
        if(!this.roots.includes(root)||!real(root)||!safeName(name)||/^(?:DevSync|LegacyResearch.*|tests?|PaintNET-BgremBuild)$|backup|archive/i.test(name))throw Error("project");
        const cwd=path.join(root,name);
        fs.mkdirSync(cwd,{recursive:false});
        if(!this.allowed(cwd))throw Error("project");
        return cwd;
    }
    neutral(){
        const root=this.roots.find(p=>real(p));
        if(!root)return;
        // Never grant the entire it tree as a shared writable workspace.
        const p=path.join(root,".handoff-chats");
        if(!fs.existsSync(p))fs.mkdirSync(p,{mode:0o700});
        if(!real(p))throw Error("project");
        return p;
    }
    isNeutral(p){return this.roots.some(r=>same(p,path.join(r,".handoff-chats")));}
    // Match only an explicit project directive, never the chat title or a
    // quoted path buried in history, code or a handoff summary.
    resolve(input){
        const line=input?.find?.(i=>i.type==="text")?.text?.split(/\r?\n/,1)[0]||"";
        const name=/^\s*(?:проект|project)\s*[:=]\s*(.{1,180}?)\s*$/iu.exec(line)?.[1];
        if(!name)return;
        const matches=this.list().items.filter(i=>same(i.cwd,name)||
            (/^DevSync$/i.test(path.basename(path.dirname(i.cwd)))?
                same(path.join("DevSync",path.basename(i.cwd)),name):
                [i.skill,path.basename(i.cwd)].some(n=>n&&normalize(n)===normalize(name))));
        if(matches.length>1){
            // A declared component can share its project's name or skill.
            // Collapse it only if every match uses the very same context file.
            const paths=matches.map(x=>{
                const ctx=this.context(x.cwd)?.context;
                return ctx&&path.resolve(x.cwd,ctx);
            });
            if(paths[0]&&paths.every(f=>same(f,paths[0]))){
                const root=matches.find(x=>normalize(path.basename(x.cwd))===normalize(name)&&
                    matches.every(y=>same(x.cwd,y.cwd)||y.cwd.toLowerCase().startsWith(x.cwd.toLowerCase()+path.sep)));
                if(root)return root.cwd;
            }
        }
        if(matches.length!==1)throw Error("choose");
        return matches[0].cwd;
    }
    file(id){if(!valid(id))throw Error("thread");return path.join(this.dir,id.toLowerCase()+".json");}
    binding(id,history=false){
        if(!valid(id))return;
        const row=load(this.file(id),null);
        if(!row)return;
        if(row.id!==id||row.version!==1||!Array.isArray(row.sources)||!path.isAbsolute(plain(row.cwd))||
            !history&&!this.allowed(row.cwd))throw Error("binding");
        return row;
    }
    accepts(id,from,to){
        const b=this.binding(id);
        return !!b&&same(to,b.cwd)&&(same(from,b.cwd)||b.sources.some(c=>same(c,from)));
    }
    cwd(id,raw,history=false){
        const b=this.binding(id,history);
        if(!b)return raw;
        if(!same(b.cwd,raw)&&!b.sources.some(c=>same(c,raw)))throw Error("mismatch");
        return b.cwd;
    }
    bind(id,raw,target){
        if(!valid(id)||!path.isAbsolute(plain(raw))||!this.allowed(target))throw Error("project");
        const prev=this.binding(id,true);
        if(prev)this.cwd(id,raw,true);
        const sources=[...new Set([plain(raw),...(prev?[prev.cwd,...prev.sources]:[])])].slice(0,12);
        const row={version:1,id,sources,cwd:path.resolve(plain(target))};
        save(this.file(id),row);
        return row.cwd;
    }
    inherit(id,t){
        const b=this.binding(id);
        if(b){
            if(!same(b.cwd,t.cwd))throw Error("mismatch");
            this.bind(t.id,t.cwd,b.cwd);
        }
    }
    projectThread(t,history=false){
        if(t?.id&&t.cwd)t.cwd=this.cwd(t.id,t.cwd,history);
        return t;
    }
    result(method,r){
        if(!r)return r;
        if(method==="thread/list"&&Array.isArray(r.data))for(const t of r.data){
            // A moved/missing directory must not hide unrelated history.
            try{this.projectThread(t,true);}catch{}
        }
        if(r.thread&&["thread/start","thread/resume","thread/read","thread/fork"].includes(method)){
            const t=this.projectThread(r.thread,method==="thread/read");
            if(t.cwd&&r.cwd)r.cwd=t.cwd;
        }
        return r;
    }
    prepare(method,p,known){
        if(!p||!["thread/resume","thread/settings/update","turn/start"].includes(method))return p;
        const b=this.binding(p.threadId);
        if(b&&known)this.cwd(p.threadId,known);
        const cwd=b?.cwd||known;
        if(!cwd)return p;
        const out={...p,cwd,runtimeWorkspaceRoots:[cwd]};
        if(method!=="turn/start"||!Array.isArray(p.input)||(!this.allowed(cwd)&&!this.isNeutral(cwd)))return out;
        return this.enrich(out,cwd);
    }
}
module.exports={ChatProjects,valid,same,safeName};
