function harbor(page,token){
    "use strict";
    const host=acquireVsCodeApi();
    const api=window.harborApi={
        postMessage:msg=>host.postMessage({token,msg}),
        setState:value=>host.setState({...host.getState(),[page]:value}),
        getState:()=>host.getState()?.[page]
    };
    const byId=id=>document.getElementById(id);
    const navigate=id=>host.postMessage({token,nav:id});
    byId("harbor").addEventListener("click",event=>{
        const item=event.target.closest("[data-tab]");
        if(item)navigate(item.dataset.tab);
    });
    document.addEventListener("DOMContentLoaded",()=>{
        const main=byId("harbor-main");
        if(!main||!byId("home"))return;
        const compat=["profiles","skills"].includes(page);
        byId(compat?"compatibility":page).hidden=false;
        const act=(action,props={})=>api.postMessage({action,...props});
        main.addEventListener("click",event=>{
            const button=event.target.closest("button");
            if(!button)return;
            const {action,tab}=button.dataset;
            if(tab)return navigate(tab);
            if(["repo","releases"].includes(action))return act("link",{key:action});
            if(action)act(action);
        });
        for(const v of [0,60,70,75,80,85,90,95,100])byId("transfer").add(new Option(v===100?"Только при исчерпании":v?v+" %":"Выкл.",String(v)));
        byId("transfer").onchange=e=>act("transfer",{value:Number(e.target.value)});
        byId("archive").onchange=e=>act("archive",{value:e.target.checked});
        byId("auto").onchange=e=>act("updateAuto",{enabled:e.target.checked});

        window.addEventListener("message",({data})=>{
            if(data?.kind!=="harbor")return;
            const {model:m,profileMode,skillsMode}=data;
            const status=({idle:"Можно проверить новую версию",available:"Доступно обновление "+m.target,
                current:"Расширение обновлено",installed:"Версия "+m.target+" установлена. Перезагрузите окно после работы.",
                installing:"Устанавливаем "+m.target+"…",network:"Не удалось связаться с GitHub",missing:"Пока нет доступных выпусков",
                rate:"GitHub временно ограничил запросы",invalid:"Проверка пакета не пройдена",busy:"Обновление проверяется в другом окне",
                failed:"VS Code не смог установить обновление"})[m.code]||"Не удалось проверить версию";
            for(const el of main.querySelectorAll(".version"))el.textContent="v"+m.version;
            const label=m.working&&m.code!=="installing"?"Проверяем GitHub…":status;
            byId("status").textContent=byId("update-status").textContent=label;
            const owner=byId("local-owner"),running=m.owner;
            owner.hidden=!running;
            if(running){
                const target=m.code==="installed"?m.target:m.version;
                let info="Фоновый процесс на этом ПК · "+running.version;
                if(running.target===target&&running.state==="waiting")info+=" · Ждём завершения задач и очереди";
                else if(running.target===target&&running.state==="failed")info+=" · Проверка не прошла. Harbor повторит её автоматически.";
                else if(running.version!==target)info+=" · Версии различаются. Harbor проверит переход автоматически.";
                owner.textContent=info;
            }
            byId("checked").textContent=m.at?"Последняя проверка · "+new Date(m.at).toLocaleString("ru-RU"):"Источник · GitHub Releases";
            byId("check").disabled=byId("install").disabled=byId("auto").disabled=m.working;
            byId("install").hidden=m.code!=="available";
            byId("check").className=m.code==="available"?"minor":"";
            byId("auto").checked=m.auto;
            byId("changes").textContent="Что изменилось в "+(m.code==="available"?m.target:m.version);
            byId("notes").textContent=m.code==="available"?(m.notes||"Автор не добавил описание выпуска."):data.changes;
            byId("transfer").value=String(data.transfer);
            byId("transfer-info").textContent=data.transfer===0?"Автоперенос и наблюдение за сжатиями отключены.":
                data.transfer===100?"Новый чат откроется только при окончательной ошибке переполнения контекста.":
                "Если два сжатия подряд оставят занятыми хотя бы "+data.transfer+" % контекста, Harbor перенесёт чат после ответа. При исчерпании контекста ждать сжатий не нужно.";
            byId("archive").checked=data.archive;
            const detail=(mode,desc)=>({external:"Подключено отдельное расширение",pending:"Подготовка…",internal:desc,error:"Требуется проверка"})[mode];
            byId("profiles-status").textContent=detail(profileMode,"Профили, лимиты и вход");
            byId("skills-status").textContent=detail(skillsMode,data.skillsSummary||"Библиотека и DevSync");
            if(compat){
                const profiles=page==="profiles",mode=profiles?profileMode:skillsMode;
                byId("legacy-title").textContent=profiles?"Аккаунты":"Навыки";
                byId("legacy-info").textContent=mode==="external"?"Сейчас работает отдельное расширение. Harbor оставил управление ему, чтобы избежать одновременной записи.":mode==="pending"?"Подготовка…":mode==="internal"?"Готово. Вернитесь в обзор и откройте раздел снова.":profiles?"Модуль приостановлен. Проверьте доступ и соответствие данных в локальном реестре профилей.":"Проверьте доступ к локальной библиотеке.";
                byId("legacy-buttons").hidden=mode!=="external";
                byId("legacy-profiles").hidden=!profiles;
                byId("legacy-skills").hidden=profiles;
            }
        });
        act("ready");
    },{once:true});
}
