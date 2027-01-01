"use strict";
// This file is appended to the self-contained orbit renderer at install time.
// The plugin only reads a local graph. No HTTP, commands, URI parameters or
// Markdown evaluation. Only a file node from the dedicated vault can be opened.
const orbit=module.exports;
const {Plugin,ItemView,TFile}=require("obsidian");
const type="harbor-knowledge-map";
const fileOk=s=>typeof s==="string"&&/^(?:(?:Группы|Компьютеры|Проекты|Специалисты|Решения|События)\/)?[a-z0-9-]+\.md$/.test(s);
class MapView extends ItemView{
    getViewType(){return type;}
    getDisplayText(){return "Harbor · Карта поиска";}
    getIcon(){return "network";}
    display(data){
        const root=this.contentEl;
        root.replaceChildren();
        root.addClass("harbor-map");
        const header=root.createEl("div",{cls:"harbor-map-caption"});
        header.createEl("strong",{text:"Harbor"});
        header.createEl("span",{text:"Заметки · "+data.nodes.length+"    Связи · "+data.edges.length});
        const scene=root.createEl("div",{cls:"harbor-map-scene"});
        orbit(scene,data,id=>{
            const name=data.nodes.find(n=>n.id===id)?.file;
            if(!fileOk(name))return;
            const f=this.app.vault.getAbstractFileByPath(name);
            if(f instanceof TFile)void this.app.workspace.getLeaf("tab").openFile(f);
        },true);
    }
}
module.exports=class HarborMapPlugin extends Plugin{
    onload(){
        this.registerView(type,leaf=>new MapView(leaf));
        this.addCommand({id:"show-search",name:"Показать карту последнего поиска",callback:()=>void this.check(true)});
        this.app.workspace.onLayoutReady(()=>{
            void this.check();
            this.registerInterval(window.setInterval(()=>void this.check(),1300));
        });
    }
    onunload(){this.closed=true;}
    async check(manual=false){
        if(this.closed||this.busy)return;
        this.busy=true;
        try{
            const v=this.app.vault.adapter,file=".harbor-map.json",stat=await v.stat(file);
            if(!stat||stat.size>65536||!manual&&this.last===stat.mtime)return;
            const d=JSON.parse(await v.read(file));
            this.last=stat.mtime;
            if(!this.closed&&d.hidden===true){
                for(const leaf of this.app.workspace.getLeavesOfType(type)){
                    if(leaf.view instanceof MapView)leaf.view.contentEl.replaceChildren();
                }
                return;
            }
            if(this.closed||!manual&&(!Number.isSafeInteger(d.at)||Math.abs(Date.now()-d.at)>45000)||
                !Array.isArray(d.nodes)||!d.nodes.length||d.nodes.length>24||!Array.isArray(d.edges)||d.edges.length>100||
                !d.nodes.every(n=>fileOk(n.file)&&typeof n.title==="string"&&typeof n.id==="string")||
                !d.edges.every(e=>Array.isArray(e)&&e.length===2))return;
            const w=this.app.workspace;
            let leaf=w.getLeavesOfType(type)[0];
            if(!leaf){
                leaf=w.getLeaf("tab");
                await leaf.setViewState({type,active:true});
            }
            if(this.closed)return;
            await w.revealLeaf(leaf);
            if(leaf.view instanceof MapView)leaf.view.display(d);
        }catch{/* No published search yet. Never log the vault or the query. */}
        finally{this.busy=false;}
    }
};
