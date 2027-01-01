"use strict";
const {selectItems}=require("./deskCatalog");
const {organize,journalDir,rememberActive}=require("./threadHistory");
const {sameProfile,unavailable}=require("./deskProfile");

function createHome({panel,health,send,state,lock,refresh,showTab,selected,reload,all,projects,tasks,office}){
    let busy=false,preview,archive;
    const current=h=>state().live&&state().h===h;
    const matches=h=>!h.spec.profile||sameProfile(h.profile,h.spec.profile());
    const changed="Профиль изменился. Обновите список.";
    function render(){
        const {live,h}=state();
        if(live&&h)send({type:"history",name:h.name,more:!!h.next,loading:h.loading,error:h.error,
            login:!!h.login,notice:h.notice,data:h.data.map(({id,title,project,updatedAt,prior,currentId,versions,leftAt,lastActive,original,archived})=>
                ({id,title,project,updatedAt,prior,currentId,versions,leftAt,lastActive,original,archived}))});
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
        h.loading=true;h.error="";if(!more)h.notice="";
        render();
        let published=false;
        try{
            const login=await catalog.home(h.spec,more?h.next:null,(r,profile)=>{
                if(!current(h))return;
                if((more||published)&&h.profile&&!sameProfile(profile,h.profile))throw Error(changed);
                h.profile=profile;
                if(r.notice){h.notice=r.notice;render();return;}
                const extra=published;
                h.data=organize([...(more||extra?h.data:[]),...r.data.filter(t=>!extra||t.archived)]);
                if(!extra){h.next=r.next;h.loading=false;}
                published=true;render();refresh();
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
        if(m.type==="ready"||m.type==="refresh"){archive=preview=undefined;return reload();}
        if(m.type==="archiveClose"){archive=undefined;return;}
        if(m.type==="archiveOpen"){
            if(!h?.local||!catalog||!panel.active)return send({type:"archiveError"});
            const next=require("./archiveMemory").createArchive(catalog,
                ()=>archive===next&&current(h)&&state().catalog===catalog,send);
            archive=next;
            send({type:"archiveHosts",hosts:catalog.devices.map(({id,name})=>({id,name}))});return;
        }
        if(["archiveFind","archiveMore","archiveRead"].includes(m.type)){
            if(!archive||!panel.active)return send({type:"archiveError"});
            return archive.handle(m);
        }
        if(m.type==="back"){preview=undefined;return;}
        if(m.type==="more")return load(true);
        if(m.type==="all")return all();
        if(m.type==="office")return office();
        if(m.type==="tasks")return tasks();
        if(m.type==="projects")return projects();
        if(!h?.local||!catalog||!panel.active||!["direct","login","resume","earlier"].includes(m.type))return;
        if(m.type==="login"&&(!h.login||!h.profile))return;
        const t=m.type!=="login"?selectItems([h],[{id:m.id,host:h.id}])[0]:null;
        if(["resume","earlier"].includes(m.type)&&(preview?.id!==t.id||preview.h!==h||!t.prior))return;
        h.error="";busy=true;lock(true);send({type:"busy",id:t?.id});
        try{
            if(!matches(h))throw Error(changed);
            if(t){
                if(t.prior&&m.type!=="resume"){
                    const append=m.type==="earlier";
                    if(append&&!preview.cursor)return;
                    const page=await catalog.version(h.spec,h.profile,t,append?preview.cursor:null);
                    if(!current(h)||!panel.active||!matches(h))return;
                    preview={id:t.id,h,cursor:page.next};
                    send({type:"version",id:t.id,append,more:!!page.next,messages:page.messages});
                    return;
                }
                if(t.prior){
                    rememberActive(journalDir(process.env.LOCALAPPDATA,h.profile?.home),t);
                    if(t.archived){
                        await catalog.version(h.spec,h.profile,t,null,true);
                        t.archived=false;
                        if(!current(h)||!panel.active||!matches(h))return;
                    }
                }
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
