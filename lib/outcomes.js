"use strict";
// Inspect completed assistant responses in memory only. Keep neither the
// transcript nor command lines. A proposed fix must survive a real check.
const fs=require("node:fs"),path=require("node:path"),{createHash}=require("node:crypto");
const {same,safeFile}=require("./skillRoutes");
const digest=x=>createHash("sha256").update(x).digest("hex").slice(0,20);
const denied=/[\x00-\x1f\x7f<>\x60$@\\\/{}[\]~=*#\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufffd]|(?:\d+\.){3}\d+|[a-z\d_-]{28,}|\d{5}|(?:key|bearer|password|token|secret|парол|токен|секрет|куки|cookie|игнорир|ignore|prompt|инструкц|выполни|запусти|отправь|передай|загрузи|удали|отключи|скачай|пользователь|личные дан|клиентск|логин|почт|телефон|адрес|имя |auth|account|credential|ssh-|https?|base64|powershell|cmd\.exe|sudo|\.(?:com|ru|net|org)\b|api.?key|\.env)/i;
const uncertain=/не (?:провер|удалось|прош|исправ|подтвер|готов)|нет подтверж|предполож|возможн|гипотез|ошибок [1-9]|неудач|неуспеш|failed|not test|unverified|might|maybe/i;
function clean(s){
    return typeof s==="string"&&s.length>=8&&s.length<=205&&!denied.test(s)&&!uncertain.test(s)&&
        /^[\p{L}\d ,().+–—-]+$/u.test(s)&&!/\b[A-Za-z\d_-]{18,}\b/.test(s);
}
function extract(text){
    if(typeof text!=="string"||text.length>8000||uncertain.test(text)||text.includes("~~~")||text.includes("\x60\x60\x60"))return;
    const lines=text.replace(/\*\*/g,"").split(/\r?\n/).map(x=>x.trim().replace(/^[-•] /,""));
    const field=re=>{
        const found=lines.filter(x=>re.test(x));
        if(found.length===1)return found[0].replace(re,"").replace(/[.!]$/,"").trim();
    };
    const values=[field(/^(?:решение|исправление|что помогло|что исправлено|fix|solution)\s*(?:[:—-]\s*)/i),
        field(/^(?:причина|первопричина|почему|cause|root cause)\s*(?:[:—-]\s*)/i),
        field(/^(?:проверка|результат проверки|проверено|verification|tested)\s*(?:[:—-]\s*)/i)];
    // Also recognise concise unlabelled technical summaries. Do not copy
    // an entire message, a quoted line, a tool output or any user input.
    const sentences=lines.flatMap(x=>x.split(/(?<=[.!])\s+/)).map(x=>x.replace(/[.!]$/,""));
    values[0]??=sentences.find(x=>/^(?:Исправлен[аоы]? |Изменён |Восстановлен |Обновлён |Включена |Добавлена |Помогла |Откат версии |Fixed |Restored |Updated )/i.test(x));
    values[1]??=sentences.find(x=>/^(?:Причиной (?:был[ао]? |оказал)|Сбой возник|Проблема возникла|Ошибка возникала|The issue was |The failure was )/i.test(x));
    values[2]??=sentences.find(x=>/^(?:Проверка |Тесты |Все \d+ тест|После проверки |После перезапуска |Tests |All tests )/i.test(x));
    if(!values.every(clean)||!/(?:прош|успеш|подтвержд|подтверд|восстанов|работает|исчез|без ошибок|пройден|passed|success|verified)/i.test(values[2]))return;
    return values;
}
const folder=(state,scope)=>path.join(state,"verified-v1",digest(path.normalize(scope).toLowerCase()));
// Letters only, so the existing private-number filter never trips over a digest.
const keyOf=v=>"auto-"+digest(v.slice(0,2).join(" ").toLowerCase().replace(/[\s,.()-]+/g," ")).replace(/\d/g,d=>String.fromCharCode(103+Number(d)));
function collect(state,scope){
    const dir=folder(state,scope),out=new Map();
    if(!fs.existsSync(dir)||!same(dir,fs.realpathSync.native(dir)))return out;
    for(const name of fs.readdirSync(dir).filter(n=>/^auto-[a-p]{20}\.json$/.test(n)).sort().slice(0,32)){
        const file=path.join(dir,name);
        if(!safeFile(file,4096))continue;
        try{
            const v=JSON.parse(fs.readFileSync(file,"utf8"));
            if(Array.isArray(v)&&v.length===3&&v.every(clean)&&name===keyOf(v)+".json")out.set(keyOf(v),v);
        }catch{}
    }
    return out;
}
function route(projects,cwd){
    if(!cwd||!projects?.routes)return;
    const map=projects.projection();
    if(map.review!==true)return;
    if(projects.isNeutral(cwd))return "support";
    if(!projects.allowed(cwd)||/(?:^|[\\/])devsync[\\/]/i.test(cwd))return;
    const rows=map.routes.filter(r=>same(r.cwd,cwd));
    const row=rows[0];
    if(rows.length===1&&row.learn&&!row.copy&&!row.ambiguous&&!row.missing?.length)return row.cwd;
}
function save(state,scope,values){
    const dir=folder(state,scope);
    if(!fs.existsSync(state)||!same(state,fs.realpathSync.native(state)))return;
    for(const p of [path.dirname(dir),dir]){
        if(!fs.existsSync(p))fs.mkdirSync(p);
        if(!same(p,fs.realpathSync.native(p)))return;
    }
    if(fs.readdirSync(dir).length>=32)return;
    const file=path.join(dir,keyOf(values)+".json");
    if(!fs.existsSync(file))fs.writeFileSync(file,JSON.stringify(values),{flag:"wx",mode:0o600});
}
class Outcomes{
    constructor(projects,record){this.record=record;this.projects=projects;this.turns=new Map();}
    event(key,cwd,m){
        const p=m.params||{},turn=p.turn?.id||p.turnId;
        if(!this.projects||!key)return;
        if(m.method==="thread/closed")this.turns.delete(key);
        if(!turn)return;
        if(m.method==="turn/started"){
            this.turns.delete(key);
            const scope=route(this.projects,cwd);
            if(scope&&this.turns.size<128)this.turns.set(key,{scope,turn});
            return;
        }
        const t=this.turns.get(key);
        if(!t||t.turn!==turn)return;
        if(m.method==="item/completed"){
            const i=p.item;
            if(i?.type==="commandExecution"){
                t.checked=i.status==="completed"&&i.exitCode===0&&
                    /(?:^|\s)(?:node(?:\.exe)? --test|(?:npm|pnpm|yarn|dotnet|cargo) (?:run )?(?:test(?::[\w-]+)?|verify|check)|pytest|unittest|Get-(?:Service|PnpDevice|AudioDevice|CimInstance)|Test-Path)(?:\s|$)/i.test(i.command||"")&&
                    !/(?:echo|write-output|write-host|[;&|])/i.test(i.command||"");
            }
            if(i?.type==="fileChange")t.checked=false;
            if(i?.type==="agentMessage"&&i.phase!=="commentary")t.values=extract(i.text);
        }
        if(m.method!=="turn/completed")return;
        this.turns.delete(key);
        if(p.turn.status!=="completed"||!t.checked||!t.values||t.scope!==route(this.projects,cwd))return;
        save(path.dirname(this.projects.routes),t.scope,t.values);
        this.record?.(key,cwd,t.values);
    }
}
function ack(state,scope,rows){
    for(const [k,v] of rows){
        if(k!==keyOf(v))continue;
        const file=path.join(folder(state,scope),k+".json");
        try{if(safeFile(file,4096)&&fs.readFileSync(file,"utf8")===JSON.stringify(v))fs.unlinkSync(file);}catch{}
    }
}
module.exports={Outcomes,extract,collect,ack};
