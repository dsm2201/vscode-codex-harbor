"use strict";
const path=require("node:path");
const {safeName,valid,same}=require("./chatProjects");
const {remember}=require("./panelRoutes");
const label=value=>String(value).replaceAll("$(","（");

async function chooseProject(vscode,{catalog,rows,active,current,open,refresh},mode){
    const {window,workspace}=vscode;
    const binding=mode==="bind";
    if(!catalog||!workspace.isTrusted)throw Error("Сначала открой Handoff Desk.");
    if(binding&&!active)throw Error("Сначала выбери вкладку чата в Desk.");
    const device=binding?rows.find(h=>h.id===active.host):
        (await window.showQuickPick(rows.map(h=>({label:label(h.name),description:h.local?"На этом ПК":"Удалённый ПК",h})),
            {title:"Где будет работать новый чат"}))?.h;
    if(!device)return;
    const check=()=>{
        if(!workspace.isTrusted||!current())throw Error("Вкладка или соединение изменились. Выбери проект ещё раз.");
        catalog.assertCurrent();
    };
    const call=(method,params)=>catalog.read(device.spec,rpc=>rpc("handoff/project/"+method,params));
    check();
    const result=await call("list",{}).catch(()=>{throw Error("Список недоступен. Проверь версию и подключение Desk на "+device.name+".");});
    const options=result.items.map(({cwd,skill})=>({label:label(path.basename(cwd)),description:skill?"$"+skill:"",detail:cwd,cwd}));
    if(!binding)options.unshift(...result.roots.map(root=>({label:"$(new-folder) Создать проект и чат",description:root,root})));
    if(!options.length)throw Error("На этом ПК не найдены подходящие папки в it.");
    const selected=await window.showQuickPick(options,{title:device.name+" · "+(binding?"Привязать чат к проекту":"Новый чат проекта"),matchOnDetail:true,matchOnDescription:true});
    if(!selected)return;
    let params={cwd:selected.cwd};
    if(selected.root){
        const name=await window.showInputBox({title:"Новый проект в "+selected.root,prompt:"Имя одной новой папки",validateInput:n=>safeName(n)?null:"Укажи имя папки без пути."});
        if(!name)return;
        params={root:selected.root,name};
    }
    if(binding){
        const ok=await window.showWarningMessage("Привязать «"+active.title+"» к "+selected.cwd+"?",{modal:true,
            detail:device.name+" · "+active.cwd+"\nИстория останется в чате. Новая папка и навыки применятся к следующим сообщениям."},"Привязать");
        if(ok!=="Привязать")return;
        Object.assign(params,{threadId:active.id,previous:active.cwd});
    }
    check();
    const r=await call(binding?"bind":"new",params).catch(()=>{throw Error("Изменение не подтверждено. Проверь папку, состояние чата и список проектов перед повтором.");});
    if(!valid(r?.id)||!same(r.cwd,selected.cwd||path.join(params.root,params.name))||binding&&r.id!==active.id)
        throw Error("Не удалось подтвердить выбранный проект.");
    check();
    if(binding){
        active.cwd=r.cwd;active.project=path.basename(r.cwd);
        refresh();
        void window.showInformationMessage(device.name+" · "+r.cwd+" · со следующего сообщения.");
        return;
    }
    const t={host:device.id,id:r.id,cwd:r.cwd,title:path.basename(r.cwd),project:path.basename(r.cwd)};
    remember(catalog.dir,[t]);
    if(!device.data.some(i=>i.id===t.id))device.data.unshift(t);
    await open(t);
}
module.exports={chooseProject};
