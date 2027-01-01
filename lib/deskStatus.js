"use strict";
const path=require("node:path"),fs=require("node:fs");
const {load,save}=require("./model");
const {windowsOf}=require("./diagnose");
const {hostKey}=require("./panelRoutes");
const validId=s=>typeof s==="string"&&/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(s);
const validHost=s=>typeof s==="string"&&/^(local|[a-f\d]{20})$/.test(s);
const token=s=>typeof s==="string"&&/^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,89}$/.test(s)?s:"";
const title=s=>typeof s==="string"&&/^[\p{L}\d +._()-]{1,60}$/u.test(s)?s:"";
const profileStore=path.join(process.env.APPDATA||"","Code/User/globalStorage/tahaluh.tahaluh-codex-account-switcher");
const alias=email=>typeof email==="string"?email.trim().toLowerCase():"";
function accountLabel(account,store){
    if(!account)return "Без входа";
    if(account.type==="apiKey")return "API";
    try{
        const mail=alias(account.email);
        const matches=load(path.join(store||profileStore,"accounts.json"),{}).accounts?.filter(a=>a.enabled&&mail&&alias(a.email)===mail);
        if(matches?.length===1&&title(matches[0].name))return matches[0].name;
    }catch{}
    return "ChatGPT";
}
function modelsOf(rows){
    return (Array.isArray(rows)?rows:[]).filter(m=>m&&!m.hidden&&token(m.model)).map(m=>({
        model:m.model,label:title(m.displayName)||m.model,efforts:(m.supportedReasoningEfforts||[]).map(x=>token(x?.reasoningEffort)).filter(Boolean),
        ...(Array.isArray(m.inputModalities)?{modalities:m.inputModalities.filter(x=>["text","image","audio"].includes(x))}:{}),
        defaultEffort:token(m.defaultReasoningEffort),preferred:!!m.isDefault
    }));
}
function planName(plan){
    const labels={prolite:"Pro Lite",free:"Free",plus:"Plus",pro:"Pro",team:"Team",business:"Business"};
    return Object.hasOwn(labels,plan)?labels[plan]:token(plan);
}
function limits(windows=[]){
    return windows.map(w=>{
        const m=w.minutes;
        const span=!m?"":m%1440===0?m/1440+" дн. ":m%60===0?m/60+" ч ":m+" мин ";
        return span+w.remaining+"%";
    }).join(" · ");
}
function describe(s){
    if(!s)return "Данные профиля пока недоступны";
    return [s.label,s.plan,limits(s.windows)].filter(Boolean).join(" · ");
}
// No raw account, settings, paths, prompts, emails or credentials in the view or on disk.
async function status(call,session,store){
    const [a,m,q]=await Promise.allSettled([
        call("account/read",{refreshToken:false}),
        call("model/list",{limit:100,includeHidden:false}),
        call("account/rateLimits/read",{})
    ]);
    const account=a.value?.account;
    return {label:a.status==="fulfilled"?accountLabel(account,store):"Данные профиля пока недоступны",
        plan:planName(account?.planType),session:Number.isInteger(session)&&session>0?session:null,
        models:modelsOf(m.value?.data),windows:windowsOf(q.value),at:Date.now()};
}
function choicePath(dir,host,id){
    if(!validHost(host)||!validId(id))throw Error("Неверная привязка чата.");
    return path.join(dir,"desk-models",host+"-"+id.toLowerCase()+".json");
}
function getChoice(dir,host,id){
    if(!validId(id))return null;
    const c=load(choicePath(dir,host,id),null);
    if(c?.auto&&require("./modelPolicy").validMode(c.auto))return {auto:c.auto};
    if(c&&(!token(c.model)||!token(c.effort)))throw Error("Сбрось выбор модели в Codex Harbor.");
    return c;
}
function setChoice(dir,host,id,option){
    const file=choicePath(dir,host,id);
    if(!option){fs.rmSync(file,{force:true});return;}
    if(require("./modelPolicy").validMode(option.auto)){save(file,{auto:option.auto});return;}
    if(!token(option.model)||!token(option.effort))throw Error("Неверная модель.");
    save(file,{model:option.model,effort:option.effort});
}
function prepareTurn(params,choice,info,name){
    if(choice?.auto)choice=require("./modelPolicy").select(info?.models,params.input,choice.auto);
    const mode=params.collaborationMode, requested=choice?.model||mode?.settings?.model||params.model;
    if(!requested)return params;
    const model=info?.models?.find(m=>m.model===requested);
    const label=name+" · "+(info?.label||"Codex");
    if(!model&&(choice||info?.models?.length))throw Error(label+" · модель недоступна. Выбери модель в Codex Harbor для этого чата.");
    if(!choice)return params;
    if(!require("./modelPolicy").supports(model,params.input))throw Error(label+" · модель не поддерживает этот тип вложения.");
    if(!model.efforts.includes(choice.effort))throw Error(label+" · выбери доступный уровень рассуждения в Codex Harbor.");
    const out={...params,model:choice.model,effort:choice.effort};
    if(mode?.settings)out.collaborationMode={...mode,settings:{...mode.settings,model:choice.model,reasoning_effort:choice.effort}};
    return out;
}
// The launcher publishes observations for its own VS Code extension host. Never
// route an unscoped account request based on which tab happens to have focus.
function liveFile(dir,pid,host){
    if(!/^[1-9]\d{0,9}$/.test(String(pid))||!validHost(host))return;
    return path.join(dir,"desk-live",pid+"-"+host+".json");
}
function publish(dir,peer,info){
    const file=liveFile(dir,process.env.CODEX_ACCOUNT_PROFILES_HOST_PID,peer?hostKey(peer):"local");
    if(!file)return;
    const started=Number(process.env.CODEX_ACCOUNT_PROFILES_HOST_STARTED_AT);
    if(started>0)save(file,{started,router:process.pid,info});
}
function observed(dir,host){
    try{
        const data=load(liveFile(dir,process.pid,host),null);
        if(data&&Math.abs(data.started-(Date.now()-process.uptime()*1000))<10000&&data.info?.at>=data.started){
            process.kill(data.router,0);
            return data.info;
        }
    }catch{}
}
// Bind a personal opt-in to a trusted Desk window, never to a project directory.
// The same launcher is also used by ordinary VS Code windows.
function markDesk(root,threshold=80){
    if(load(path.join(root,"desk-access.json"),null)?.requireDefaultDesktop!==true)return;
    const file=path.join(root,"desk-hosts",process.pid+".json");
    const started=Date.now()-process.uptime()*1000;
    save(file,{started,threshold});
    return {dispose(){try{if(load(file,null)?.started===started)fs.unlinkSync(file);}catch{}}};
}
function isDeskHost(dir,env=process.env){
    const id=env.CODEX_ACCOUNT_PROFILES_HOST_PID,started=Number(env.CODEX_ACCOUNT_PROFILES_HOST_STARTED_AT);
    if(!/^[1-9]\d{0,9}$/.test(String(id))||!Number.isFinite(started)||started<=0)return false;
    const root=path.resolve(dir,"../..");
    const marker=load(path.join(root,"desk-hosts",id+".json"),null);
    return !!marker&&Math.abs(marker.started-started)<10000&&load(path.join(root,"desk-access.json"),null)?.requireDefaultDesktop===true;
}
function desktopTurn(params){
    // Do not silently override an explicit restricted choice or any approval setting.
    const profile=params.permissions,policy=params.sandboxPolicy;
    if((profile!=null&&profile!==":danger-full-access")||(policy!=null&&policy.type!=="dangerFullAccess"))
        throw Error("Codex Harbor · выбран изолированный режим. Для обычного рабочего стола выбери «Полный доступ» в этой колонке. Сообщение не отправлено.");
    if(profile!=null||policy!=null)return params;
    return {...params,sandboxPolicy:{type:"dangerFullAccess"}};
}
module.exports={status,modelsOf,limits,describe,getChoice,setChoice,prepareTurn,observed,publish,markDesk,isDeskHost,desktopTurn};
