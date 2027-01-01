"use strict";
const {watch,alerts}=require("./storage");
const {devices}=require("../desk/connections");
const size=n=>n>=1024**3?(n/1024**3).toFixed(2)+" ГиБ":(n/1024**2).toFixed(1)+" МиБ";
const messages={
    busy:"На ПК ещё открыт VS Code, Codex или фоновый процесс Harbor. Закройте их на этом ПК и дождитесь завершения задач.",
    offline:"ПК недоступен. Проверьте SSH и Node.js на нём.",identity:"Имя ПК или пользователя изменилось. Проверьте подключение.",
    unknown:"Связь потеряна. Результат неизвестен. Обновите сводку перед следующим действием.",
    interrupted:"Переключение прервано. Оставьте приложения закрытыми и выполните возврат.",
    locked:"На этом ПК уже выполняется операция. Обновите сводку через несколько минут.",
    changed:"Файлы или настройки изменились. Обновите сводку и проверьте объём ещё раз.",
    acl:"Не удалось подтвердить, что к копии имеют доступ только владелец и Windows. Проверьте права на другом диске.",
    access:"Проверьте права доступа и занятость файлов.",state:"Проверьте запись операции. Файлы оставлены на месте.",
    space:"Для двух проверенных копий или возврата недостаточно места. Проверьте свободный объём.",
    volume:"Диск недоступен или изменился. Выберите локальный том NTFS.",
    ntfs:"На этом томе сжатие недоступно.",missing:"Нет обеих стандартных папок истории или отсутствует нужный файл.",
    verify:"Проверка содержимого не пройдена. Сохраните все копии до выяснения причины.",
    unsafe:"Обнаружена посторонняя ссылка или нестандартная папка. Изменение заблокировано.",
    storage:"Проверка не завершена. Обновите сводку и проверьте диски и доступ к папкам."
};
const explain=key=>Object.hasOwn(messages,key)?messages[key]:messages.storage;
function plan(v,m,local){
    const t=v.tickets;
    switch(m.op){
    case "survey":
        return [{op:"survey"}];
    case "goal":{
        const total=v.drives.find(d=>d.drive===v.system)?.total;
        if(Number.isSafeInteger(m.gib)&&m.gib>=0&&m.gib*1024**3<=total)return [{op:"goal",gib:m.gib,ticket:t.settings}];
        break;
    }
    case "target":
        if((!v.phase||!v.installerMove?.phase)&&v.choices.includes(m.drive))return [{op:"target",drive:m.drive,ticket:t.settings}];
        break;
    case "movePackages":
        if(!local&&v.target&&v.installerMove?.movable&&!v.packageIssue&&!v.writers?.count)return [
            {op:m.op,ticket:t.installers},"Перенести установочные пакеты",
            "Только загруженные пакеты VS Code. Закройте VS Code, Codex и Harbor на целевом ПК. На "+v.target+
            " нужны две проверенные копии и запас места от "+size(v.groups.packages*2+512*1024**2)+". Исходная копия останется до отдельного подтверждения."];
        break;
    case "finalizePackages":
        if(!local&&v.installerMove?.phase==="mounted"&&!v.installerMove.released&&!v.packageIssue&&!v.writers?.count)return [
            {op:m.op,ticket:t.settings},"Убрать старую копию пакетов",
            "Подтвердите, что проверили VS Code после переноса и снова закрыли приложения. Удалится только прежняя копия установочных пакетов на "+v.system+
            " после сверки SHA-256. Рабочая и резервная копии останутся на "+v.installerMove.source+"."];
        break;
    case "rollbackPackages":
        if(!local&&v.installerMove?.phase&&!v.writers?.count)return [{op:m.op,ticket:t.settings},"Вернуть пакеты",
            "Оставьте приложения на целевом ПК закрытыми. Рабочая папка с новыми пакетами вернётся на "+v.system+". Копии на другом диске сохранятся."];
        break;
    case "auto":
        return [{op:"auto",on:!v.auto,ticket:t.settings},v.auto?"Отключить автоочистку":"Включить автоочистку",
            "При ежедневной проверке Harbor может удалять скачанные пакеты расширений VS Code старше 7 дней. Установленные расширения, данные сайтов и история сохранятся."];
    case "clean":
        if(v.cleanable)return [{op:"clean",ticket:t.clean},"Очистить "+size(v.cleanable),
            "Будут удалены только загруженные пакеты расширений VS Code старше 7 дней. Их можно скачать заново."];
        break;
    case "compress":
        if(v.target&&v.eligible&&!v.unavailable)return [{op:"compress",ticket:t.compress},"Сжать архивы",
            "Объём архивов "+size(v.eligible)+". Сначала на "+v.target+" создаются личные копии и сверяется SHA-256. После сжатия NTFS файлы останутся на "+v.system+" по тем же путям."];
        break;
    case "expand":
        if(v.reversible)return [{op:"expand",ticket:t.compress},"Снять сжатие",
            "Проверьте запас места на "+v.system+". Harbor распакует только ранее сжатые им неизменённые архивы. Копии сохранятся."];
        break;
    case "move":
        if(!local&&v.target&&!v.phase&&!v.unavailable)return [{op:"move",ticket:t.move},"Перенести историю",
            "Закройте VS Code, Codex и фоновый Harbor на целевом ПК. Оставьте их закрытыми до завершения. На "+v.target+" будут созданы рабочая и резервная копии, потребуется минимум "+
            size((v.groups.archive+v.groups.active)*2+512*1024**2)+". Старые пути останутся доступны. Оригиналы останутся на "+v.system+" до отдельного подтверждения."];
        break;
    case "finalize":
        if(!local&&v.phase==="mounted"&&!v.released&&!v.unavailable)return [{op:"finalize",ticket:t.settings},"Освободить место",
            "Подтвердите, что после переноса открыли чаты и проверили историю. Закройте редактор и Harbor Tray на целевом ПК. Сетевые подключения могут остаться. Будут удалены прежние дубликаты с "+v.system+" после сверки с резервной копией на "+v.source+". Рабочие чаты и резервная копия сохранятся."];
        break;
    case "rollback":
        if(!local&&v.phase)return [{op:"rollback",ticket:t.settings},"Вернуть историю",
            "Закройте приложения на целевом ПК. История вернётся на "+v.system+" вместе с новыми сообщениями. Рабочая и резервная копии на "+v.source+" сохранятся."];
    }
}
function createStoragePanel(vscode,context,getPanel,open,list=devices){
    const root=context.globalStorageUri.fsPath,{window,workspace}=vscode;
    const snapshots=new Map(),busy=new Set();
    let revision=0,dead=false,waiting=false;
    const current=panel=>!dead&&workspace.isTrusted&&panel&&panel===getPanel();
    const post=(panel,data)=>{if(current(panel))void panel.webview.postMessage({kind:"storage",...data});};
    function result(panel,s,r,op){
        if(!current(panel))return;
        if(!r.error)snapshots.set(s.id,r);
        else snapshots.delete(s.id);
        post(panel,{id:s.id,op,...(r.error?{problem:explain(r.error)}:{view:{...r,tickets:undefined,
            reason:r.unavailable?explain(r.unavailable):"",packageReason:r.packageIssue?explain(r.packageIssue):""}})});
    }
    async function handle(m){
        const panel=getPanel();
        if(!current(panel))return;
        try{
            const specs=list(root);
            if(m.op==="scan"){
                if(busy.size)return post(panel,{notice:explain("locked")});
                const rev=++revision;
                snapshots.clear();
                post(panel,{start:specs.map(({id,name,local})=>({id,name,local}))});
                await Promise.all(specs.map(async s=>{
                    let r=await s.storage({op:"scan"});
                    // A monitor on a second PC may own today's first sample.
                    // Only a read-only scan can wait and retry a known lock.
                    for(const delay of [1000,2500,5000,10000,15000,15000]){
                        if(r.error!=="locked"||rev!==revision||!current(panel))break;
                        await new Promise(resolve=>setTimeout(resolve,delay));
                        if(rev!==revision||!current(panel))return;
                        const peer=list(root).find(x=>x.id===s.id&&x.name===s.name);
                        if(!peer)return result(panel,s,{error:"identity"});
                        r=await peer.storage({op:"scan"});
                    }
                    if(rev===revision)result(panel,s,r,m.op);
                }));
                return;
            }
            const s=specs.find(x=>x.id===m.id),v=s&&snapshots.get(s.id);
            if(busy.has(m.id))return;
            if(!v)return post(panel,{id:m.id,problem:explain("changed")});
            if(m.op==="apps"||m.op==="windowsStorage"){
                if(!s.local||process.platform!=="win32")return post(panel,{id:s.id,cancelled:true});
                const uri=m.op==="apps"?"ms-settings:appsfeatures":"ms-settings:storagesense";
                const ok=await vscode.env.openExternal(vscode.Uri.parse(uri));
                return post(panel,{id:s.id,cancelled:true,notice:ok?"":"Откройте настройки Windows на этом ПК."});
            }
            const data=plan(v,m,s.local);
            if(!data)return post(panel,{id:m.id,problem:explain("changed")});
            const [q,label,detail]=data;
            busy.add(s.id);
            try{
                if(label&&await window.showWarningMessage(s.name+" · "+label+"?",{modal:true,detail},label)!==label){
                    post(panel,{id:s.id,cancelled:true});return;
                }
                if(!current(panel)||snapshots.get(s.id)!==v)return;
                const actual=list(root).find(x=>x.id===s.id&&x.name===s.name);
                if(!actual)return result(panel,s,{error:"identity"});
                post(panel,{id:s.id,working:true});
                const r=await actual.storage(q);
                result(panel,s,r,m.op);
            }finally{busy.delete(s.id);}
        }catch{post(panel,{id:m.id,problem:explain("unknown")});}
    }
    const sub=watch(root,async rows=>{
        if(dead||!workspace.isTrusted)return;
        const key="harbor.storageAlerts",previous=context.globalState.get(key)||{},next={};
        const notices=[];
        for(const row of rows.filter(r=>r.error)){
            for(const [k,v] of Object.entries(previous))if(k.startsWith(row.id+"-"))next[k]=v;
        }
        for(const a of alerts(rows)){
            const old=previous[a.key];
            if(old?.level>=a.level&&Date.now()-old.at<86400000){next[a.key]=old;continue;}
            next[a.key]={level:a.level,at:Date.now()};
            notices.push(a.name+" · "+a.drive+" свободно "+size(a.free)+" ("+(100*a.free/a.total).toFixed(1)+"%)"+
                (a.goal>a.free?", до цели ещё "+size(a.goal-a.free):""));
        }
        if(JSON.stringify(previous)!==JSON.stringify(next))await context.globalState.update(key,next);
        if(!notices.length||dead)return;
        const button="Открыть хранилище";
        if(await window.showWarningMessage("Harbor · Мало места. "+notices.join(" · "),button)===button&&!dead){
            waiting=!getPanel();
            open();
            if(!waiting)post(getPanel(),{show:true});
        }
    });
    return {handle,ready(){if(waiting){waiting=false;post(getPanel(),{show:true});}},reset(){revision++;snapshots.clear();},dispose(){dead=true;sub.dispose();snapshots.clear();}};
}
module.exports={createStoragePanel,plan};
