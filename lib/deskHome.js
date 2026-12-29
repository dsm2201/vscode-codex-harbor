"use strict";
const {selectItems}=require("./deskCatalog");
const {organize}=require("./threadHistory");
const {sameProfile,unavailable}=require("./deskProfile");

function createHome({panel,health,send,state,lock,refresh,showTab,selected,reload,all,projects}){
    let busy=false;
    const current=h=>state().live&&state().h===h;
    const matches=h=>!h.spec.profile||sameProfile(h.profile,h.spec.profile());
    const changed="Профиль изменился. Обновите список.";
    function render(){
        const {live,h}=state();
        if(live&&h)send({type:"history",name:h.name,more:!!h.next,loading:h.loading,error:h.error,
            login:!!h.login,data:h.data.map(({id,title,project,updatedAt,prior})=>({id,title,project,updatedAt,prior}))});
    }
    function failed(h,e){
        if(!current(h))return;
        if(e.loginRequired&&h.spec.profile?.()){
            h.profile=h.spec.profile();h.login=true;
        }else h.error=e.message===unavailable?"Профиль ещё не готов. Обновите список через несколько секунд.":e.message;
    }
    async function load(more=false){
        const {h,catalog}=state();
        if(!h?.local||h.loading||!catalog||!current(h)||more&&!h.next)return;
        h.loading=true;h.error="";
        render();
        let published=false;
        try{
            const login=await catalog.home(h.spec,more?h.next:null,(r,profile)=>{
                if(!current(h))return;
                if(more&&h.profile&&!sameProfile(profile,h.profile))throw Error(changed);
                h.profile=profile;
                h.data=organize([...(more?h.data:[]),...r.data]);
                h.next=r.next;h.loading=false;published=true;render();refresh();
            });
            if(current(h)&&login&&matches(h)){h.login=true;render();}
        }catch(e){
            if(!published)failed(h,e);
        }finally{
            if(!published&&current(h)){h.loading=false;render();refresh();}
        }
    }
    async function handle(m){
        const {h,catalog,column,live}=state();
        if(!live||busy)return;
        if(m.type==="ready"||m.type==="refresh")return reload();
        if(m.type==="more")return load(true);
        if(m.type==="all")return all();
        if(m.type==="projects")return projects();
        if(!h?.local||!catalog||!panel.active||!["direct","login"].includes(m.type))return;
        if(m.type==="login"&&(!h.login||!h.profile))return;
        const t=m.type==="direct"?selectItems([h],[{id:m.id,host:h.id}])[0]:null;
        busy=true;lock(true);send({type:"busy",id:t?.id});
        try{
            if(!matches(h))throw Error(changed);
            if(t){
                await catalog.verify([t],true);
                if(!current(h)||!panel.active||column!==state().column)return;
                if(!matches(h))throw Error(changed);
                const opened=await showTab(t,column-1,()=>current(h)&&panel.active&&column===state().column&&matches(h));
                if(opened&&current(h))await selected(t);
            }else{
                const visible=()=>current(h)&&panel.visible&&matches(h);
                await health.signIn(h.profile,{current:visible,
                    note:message=>{if(visible())send({type:"error",message});},
                    verified:()=>visible()&&reload()});
            }
        }catch(e){if(current(h)){failed(h,e);render();}}
        finally{busy=false;lock(false);if(state().live)send({type:"ready"});}
    }
    return {load,render,handle};
}
module.exports={createHome};
