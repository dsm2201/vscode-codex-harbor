"use strict";
const {valid}=require("./deskCatalog");
const NAME="Handoff Desk.code-workspace";
const TYPE="chatgpt.conversationEditor";
const groupCommands=["First","Second","Third"].map(n=>"workbench.action.focus"+n+"EditorGroup");
function tabId(tab){
    const uri=tab?.input?.uri;
    if(uri?.scheme!=="openai-codex"||uri.authority!=="route")return;
    if(!uri.path.startsWith("/local/"))return;
    const id=uri.path.slice(7);
    return valid(id)?id:undefined;
}
function workspace(){
    return {folders:[{path:"./Desk",name:"Codex Harbor"}],settings:{
        "workbench.editor.restoreEditors":false,
        "workbench.editor.enablePreview":false,
        "workbench.startupEditor":"none",
        "workbench.editor.showTabs":"multiple",
        "workbench.secondarySideBar.defaultVisibility":"hidden",
        "window.title":"Codex Harbor · "+'$'+"{activeEditorShort}",
        "workbench.editor.labelFormat":"short",
        "workbench.editor.limit.enabled":false,
        "workbench.editor.openSideBySideDirection":"right",
        "workbench.editor.closeEmptyGroups":false
    }};
}
function preset(mode,n){
    if(n===3&&mode==="panels")return {orientation:0,groups:[{size:.6},{size:.4,groups:[{size:.5},{size:.5}]}]};
    return {orientation:0,groups:Array.from({length:n},()=>({size:1/n}))};
}
function normalized(layout){
    if(![0,1].includes(layout?.orientation))return;
    let leaves=0;
    function groups(arr,depth){
        if(!Array.isArray(arr)||!arr.length||arr.length>3||depth>2)throw Error();
        const sum=arr.reduce((v,g)=>v+g.size,0);
        return arr.map(g=>{
            const size=g.size/sum;
            if(!Number.isFinite(size)||size<=0||typeof g.size!=="number")throw Error();
            if(g.groups)return {size,groups:groups(g.groups,depth+1)};
            leaves++;
            return {size};
        });
    }
    try{
        const result={orientation:layout.orientation,groups:groups(layout.groups,0)};
        if(leaves<=3)return {layout:result,count:leaves};
    }catch{}
}
function choose(layout,mode,count){
    const v=normalized(layout);
    return v?.count===count?v.layout:preset(mode,count);
}
module.exports={NAME,TYPE,workspace,groupCommands,tabId,preset,normalized,choose};
