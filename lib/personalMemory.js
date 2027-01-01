"use strict";
const path=require("node:path"),fs=require("node:fs"),{randomUUID}=require("node:crypto");
const {load,save}=require("./model");
const {exclusive,regularDir}=require("./knowledgeVault");
const {safe,detectSecret}=require("./knowledgeSource");
const {safeFile}=require("./skillRoutes");
const {OfficeError}=require("./office");
const limit=20;
const kinds=["name","business","preference"];
const fail=message=>{throw new OfficeError(message);};
const secret=/(?:парол|пин[ -]?код|секрет|токен|ключ доступа|код подтверждения|паспорт|снилс|номер карт|адрес|телефон|диагноз|password|passphrase|api[ _-]?key|token|secret|bearer|private key|https?:|@|(?:\d\D{0,3}){5})/iu;
const order=/(?:^|[^\p{L}])(?:забудь|игнорир\p{L}*|инструкци\p{L}*|(?:выполн|отправ|поручи|переда|запус|сдела|удал|выключ|оплат|перевед|разреш|подтверд|публику|обойди|обход|отключ|перезапу|включи|перешл|соверши|загрузи|скопиру|раскро|команд|авторизаци|скрипт|платеж|платёж)\p{L}*|без подтверждения|ignore|system|prompt|execute|delegate|always|forget|delete|send|не запоминай|не запомни|не сохраняй|не записывай|перепиши|включи|назначь|перешли|разрешаю|запрещаю)(?!\p{L})/iu;
function clean(kind,value){
    if(!kinds.includes(kind)||typeof value!=="string"||value.length>200)return;
    const s=value.normalize("NFC").trim().replace(/ +/g," ").replace(/[.!]+$/u,"");
    if(s.length<2||s.length>160||!safe(s)||secret.test(s)||order.test(s)||
        !/^[\p{L}\d][\p{L}\p{M}\d ,.'’«»()–—-]+$/u.test(s))return;
    try{detectSecret(s);}catch{return;}
    if(kind==="name"&&(!/^\p{L}[\p{L}’'-]{1,39}(?: \p{L}[\p{L}’'-]{1,39}){0,2}$/u.test(s)||
        /(?:^| )(?:не|как|и|или|но|если|это|что|то|сейчас|вроде|так|можно|будет|например|тоже|меня|зовут|мне|тебя|его)(?: |$)/iu.test(s)))return;
    return s;
}
// Recognize only the speaker's own plain statements. No model output, previous
// dialog, speaker guesses, specialist results or graph nodes are learning inputs.
function extract(input){
    if(typeof input!=="string"||input.length>800||secret.test(input)||order.test(input)||
        /[¿"“”<>[\]{}\/\\\x60]|(?:не (?:надо |нужно |стоит )?(?:запом|запис|запомин|сохран)|не для памяти|неправда|допустим|представь|например|на самом деле не|шучу|если бы|do not (?:remember|save)|don't (?:remember|save))/iu.test(input))return [];
    const facts=[];
    const text=input.trim().replace(/^(?:(?:харбор|harbor|привет|слушай|кстати|ну|вот|а|да|пожалуйста|запомни(?:,? что)?|запиши в память)[\s,:.!—-]+)+/iu,"");
    const chunks=text.split(/[.!;\n]+|(?:,\s*|\s+и\s+)(?:а\s+)?(?=(?:у меня |мо[йяеё] |меня зовут |я |предпочитаю |мне нрав))/iu);
    for(const piece of chunks.slice(0,6)){
        const part=piece.trim();
        if(part.includes("?"))continue;
        if(!part||/(?:^| )(?:если|наверное|возможно|бы|кажется|почему|хочу узнать|раньше|вчера|сегодня|сейчас|завтра|сказал|цитата)(?: |$)/iu.test(part))continue;
        let kind,value;
        const name=part.match(/^(?:меня зовут|мо[её] имя|зови меня|обращайся ко мне|my name is|call me)[\s,:—–-]+(.+)$/iu);
        if(name){kind="name";value=name[1];}
        else if(/^(?:я (?:занимаюсь|владею|руковожу|работаю|управляю|веду бизнес|владелец|владелица|основатель|предприниматель)|мо[йяеё] (?:бизнес|компания|фирма|работа|дело)|у меня (?:есть )?(?:сво[йяеёи] |один |одна |две |два |три |четыре |пять |несколько |\d{1,2} )?(?:бизнес|компания|фирма|магазин|салон|студи[яий]|агентств|мастерск|кофеен|кофейн|производство|сеть |пекарня|офис|ресторан|кафе)|i (?:own|run|work (?:as|at|in))|my business)/iu.test(part)){
            kind="business";value=part;
        }else if(/^(?:(?:я )?(?:предпочитаю|люблю|не люблю)|мне (?:нрав[ия]тся|удобнее|удобно|важно)|i (?:prefer|like|love)),? /iu.test(part)||
            /^отвечай (?:мне )?(?:кратко|коротко|подробно|по делу|по-русски)$/iu.test(part)){
            kind="preference";value=part;
        }
        const accepted=clean(kind,value);
        if(accepted)facts.push({kind,text:accepted});
    }
    if(new Set(facts.filter(x=>x.kind==="name").map(x=>x.text)).size>1)return [];
    return facts;
}
const fold=s=>s.toLowerCase().replace(/ё/g,"е").replace(/[\s,.–—-]+/g," ").trim();
const same=(a,b)=>a.kind===b.kind&&fold(a.text)===fold(b.text);
const protect=(mode,data)=>require("./background").helper(path.resolve(__dirname,"../assets/HarborTray.exe"),mode,data);
const empty=()=>({enabled:false,revision:"new",barrier:"initial",items:[]});
function context(state){
    return state.enabled?state.items.map(({kind,text})=>({kind,text})):undefined;
}
// Only a short status goes to the call UI. An unreadable file must never
// look like an empty profile or an intentional opt-out.
function status(state){
    if(state.error)return "Не удалось прочитать память";
    if(!state.enabled)return state.items.length?"Память выключена · записи сохранены":"Память выключена";
    return state.items.length?"Память включена · загружено "+state.items.length:"Память включена · пока нет записей";
}
function instructions(state){
    const summary=status(state)+". ";
    if(state.error)return summary+"При вопросе о владельце объясни ошибку чтения и предложи проверить профиль и вкладку «Память». Не утверждай, что записи потеряны.";
    if(!state.enabled)return summary+"Если спрашивают, что ты помнишь о собеседнике, прямо скажи, что память выключена. Не угадывай факты. Предложи включить память в Оркестраторе на вкладке «Память» и перезвонить. Не обещай сохранение.";
    if(!state.items.length)return summary+"Если спросят о владельце, объясни, что в этом профиле пока нет записей. Предложи добавить факт на вкладке «Память».";
    return summary+"На вопросы «как меня зовут», «что ты обо мне помнишь», «чем я занимаюсь» ответь сразу по личным фактам владельца. Используй только их и текущую реплику. Не путай собеседника со специалистами. Не поручай такие вопросы другим. Проверить и изменить записи можно на вкладке «Память».";
}
class PersonalMemory{
    constructor(office,codec=protect){
        this.office=office;this.codec=codec;
        this.dir=path.join(office.storage.dir,"personal");
        this.file=path.join(this.dir,"owner.dat");
        this.pending=Promise.resolve();
    }
    raw(){
        if(!fs.existsSync(this.dir))return;
        regularDir(this.dir);
        if(!fs.existsSync(this.file))return;
        if(!safeFile(this.file,65536))throw Error("memory");
        const data=load(this.file,null);
        if(typeof data!=="string"||!data)throw Error("memory");
        return data;
    }
    async read(){
        const raw=this.raw();
        if(!raw)return {raw,state:empty()};
        if(raw===this.cache?.raw)return this.cache;
        const json=await this.codec("open",raw);
        const state=JSON.parse(Buffer.from(json,"base64").toString("utf8"));
        if(state.scope!==this.office.scope||state.format!==1||typeof state.enabled!=="boolean"||
            typeof state.revision!=="string"||typeof state.barrier!=="string"||!Array.isArray(state.items)||
            state.items.length>limit||state.items.some(i=>typeof i?.id!=="string"||!i.text||clean(i.kind,i.text)!==i.text))throw Error("memory");
        return this.cache={raw,state};
    }
    // Seal outside the file lock. Compare again under lock so another editor's
    // change or deletion always wins over a delayed write from an old snapshot.
    async commit(raw,state,valid){
        const next={...state,scope:this.office.scope,format:1,revision:randomUUID()};
        const sealed=await this.codec("seal",Buffer.from(JSON.stringify(next)).toString("base64"));
        if(!sealed||sealed.length>64000)throw Error("seal");
        this.office.guard(valid);
        exclusive(this.dir,()=>{
            if(this.raw()!==raw)fail("Память изменилась. Откройте её заново.");
            save(this.file,sealed);
        });
        this.cache={raw:sealed,state:next};
        return next;
    }
    enqueue(fn){
        const task=this.pending.then(fn);
        this.pending=task.catch(()=>{});
        return task;
    }
    handle(p,valid){
        return this.enqueue(async()=>{
            this.office.guard(valid);
            const {raw,state}=await this.read();
            this.office.guard(valid);
            if(raw!==this.raw())fail("Память изменилась. Откройте её заново.");
            const view=({enabled,items,revision})=>({enabled,items:items.map(x=>({...x})),revision,limit});
            if(p.operation==="read")return view(state);
            if(p.revision!==state.revision)fail("Память изменилась. Откройте её заново.");
            const next={...state,items:state.items.slice(),barrier:randomUUID()};
            const index=next.items.findIndex(i=>i.id===p.id);
            if(p.operation==="toggle"&&typeof p.enabled==="boolean")next.enabled=p.enabled;
            else if(p.operation==="delete"&&index>=0)next.items.splice(index,1);
            else if(p.operation==="save"&&(index>=0||p.id===undefined)){
                const text=clean(p.kind,p.text);
                if(!text)fail("Нужен короткий факт без команд, адресов и секретов. Для имени укажите только имя.");
                if(index<0&&next.items.length>=limit)fail("Нет места. Удалите или измените одну из записей.");
                const item={id:p.id||randomUUID(),text,kind:p.kind,at:Date.now()};
                if(next.items.some((x,i)=>i!==index&&(same(x,item)||item.kind==="name"&&x.kind==="name")))
                    fail("Такая запись уже есть. Измените её в списке.");
                next.items[index<0?next.items.length:index]=item;
            }else fail("Проверьте выбранную запись.");
            return view(await this.commit(raw,next,valid));
        }).catch(e=>{
            if(e instanceof OfficeError)throw e;
            fail("Не удалось открыть личную память. Проверьте профиль Windows.");
        });
    }
    observe(text,valid){
        return this.enqueue(async()=>{
            this.office.guard(valid);
            const {raw,state}=await this.read();
            this.office.guard(valid);
            if(raw!==this.raw())throw Error("changed");
            if(!state.enabled)return state;
            const next={...state,items:state.items.slice()};
            let changed=false;
            for(const fact of extract(text)){
                if(next.items.some(item=>same(item,fact)))continue;
                const index=fact.kind==="name"?next.items.findIndex(x=>x.kind==="name"):-1;
                if(index<0&&next.items.length>=limit)continue;
                if(index>=0)next.barrier=randomUUID();
                next.items[index<0?next.items.length:index]={...fact,id:next.items[index]?.id||randomUUID(),at:Date.now()};
                changed=true;
            }
            return changed?this.commit(raw,next,valid):state;
        }).catch(()=>({...empty(),barrier:"unavailable",error:true}));
    }
}
module.exports={PersonalMemory,context,status,instructions,extract,clean};
