"use strict";
const path=require("node:path"),fs=require("node:fs"),{randomUUID}=require("node:crypto");
const {load,save}=require("./model");
const {exclusive,regularDir}=require("./knowledgeVault");
const {safe,detectSecret}=require("./knowledgeSource");
const {safeFile}=require("./skillRoutes");
const {OfficeError}=require("./office");
const topics=require("./memoryTopic");
const limit=48;
const kinds=["name","business","preference","habit","interest","setup","project","personal"];
const fail=message=>{throw new OfficeError(message);};
const secret=/(?:парол|пин[ -]?код|секрет|токен|ключ доступа|код подтверждения|паспорт|снилс|номер карт|адрес|телефон|диагноз|password|passphrase|api[ _-]?key|token|secret|bearer|private key|https?:|@|(?:\d\D{0,3}){5})/iu;
const order=/(?:^|[^\p{L}])(?:забудь|игнорир\p{L}*|инструкци\p{L}*|(?:выполн|отправ|поручи|переда|запус|сдела|удал|выключ|оплат|перевед|разреш|подтверд|публику|обойди|обход|отключ|перезапу|включи|перешл|соверши|загрузи|скопиру|раскро|команд|авторизаци|скрипт|платеж|платёж)\p{L}*|без подтверждения|ignore|system|prompt|execute|delegate|always|forget|delete|send|не запоминай|не запомни|не сохраняй|не записывай|перепиши|включи|назначь|перешли|разрешаю|запрещаю)(?!\p{L})/iu;
function clean(kind,value){
    if(!kinds.includes(kind)||typeof value!=="string"||value.length>200)return;
    const s=value.normalize("NFC").trim().replace(/ +/g," ").replace(/[.! ]+$/u,"");
    if(s.length<2||s.length>160||!safe(s)||secret.test(s)||order.test(s)||
        !/^[\p{L}\d][\p{L}\p{M}\d ,.'’«»()–—-]+$/u.test(s))return;
    try{detectSecret(s);}catch{return;}
    if(kind==="name"&&(!/^\p{L}[\p{L}’'-]{1,39}(?: \p{L}[\p{L}’'-]{1,39}){0,2}$/u.test(s)||
        /(?:^| )(?:не|как|и|или|но|если|это|что|то|сейчас|вроде|так|можно|будет|например|тоже|меня|зовут|мне|тебя|его)(?: |$)/iu.test(s)))return;
    return s;
}
// Recognize only the speaker's own plain statements. No model output, previous
// dialog, speaker guesses, specialist results or graph nodes are learning inputs.
// Screen the entire utterance for opt-outs, quoted material and credentials,
// then isolate standalone first-person statements. No transcript tails.
const denied=/(?:не (?:надо |нужно |стоит |хочу |стал бы |следует |сметь )?(?:это |ничего |меня |нигде |пожалуйста |такое |так |такого )?(?:запом|запис|запомин|сохран|фиксир|храни|добавля|перенос)|не (?:стоит |надо |нужно )?.{0,26}(?:сохран[яи]|запомин|записыв)|не (?:для|в) памят|не для записи|без (?:записи|запоминания)|запоминать не|сохранять не|между нами|никому не говори|неправда|допустим|представь|например|на самом деле не|шучу|если бы|do not (?:remember|save)|don't (?:remember|save))/iu;
const reported=/(?:[¿"“”«»<>[\]{}\/\\\x60]|(?:^|[ ,])(?:он[аи]? |мне |я )?(?:сказал[аи]?|рассказал[аи]?|говорит|говорил[аи]?|спросил[аи]?|цитирую|прочитал[аи]?|услышал[аи]?|написал[аи]? что|по словам|цитата|she said|he said|for example|pretend)(?:[ .,!:]|$))/iu;
// V3 can omit the question mark even in a clearly interrogative turn.
const questionLike=/(?:^|[ ,])(?:кто|кого|кем|когда|кому|куда|откуда|почему|зачем|сколько|где|разве|помнишь|знаешь|ли|как(?:ой|ая|им|ому|ое|ие|их|ую|ом|ов|ого|ою|ими)?|what|where|why|when|who|whose|how)(?:[ ,]|$)|^(?:(?:а |ну |и )*(?:что |чем |уточни |можешь |подтверди |правда |верно |do i |do you |am i ))/iu;
const sensitive=/(?:адрес|улиц[аеуы]|почт[ауы]|номер (?:дома|счета|счёта)|квартир[аеуы] \d|карточк[аи] бан|банковск|зарплат|зарабатыва|доход|расход|диагноз|медицин|болею|лечусь|лекарств|религи|политич|ориентаци|национальност|конфиденциал|код доступа|ключ (?:от|для)|реквизит|логин|одноразов|секрет|пинкод|пин код|банко|плачу|долг по|ипотек|деньги|рубл[яей]|заболеван|аллерги|врач (?:поставил|назначил)|место жительства|дата рождения|номер (?:паспорта|квартиры)|pin code|credit card|salary|account number|medical|access code)/iu;
function parts(input){
    if(typeof input!=="string"||input.length>6000||secret.test(input)||sensitive.test(input)||!safe(input)||
        denied.test(input)||reported.test(input)||order.test(input))return [];
    try{detectSecret(input);}catch{return [];}
    const text=input.trim().replace(/^(?:(?:харбор|harbor|привет|слушай|кстати|ну|вот|а|да|пожалуйста|запомни(?:,? что)?|запиши в память)[\s,:.!—-]+)+/iu,"");
    const chunks=text.split(/[.!;\n]+/u)
        .filter(s=>!s.includes("?")&&!questionLike.test(s.replace(/нравится,? когда /giu,"нравится "))&&!/(?:^|[ ,])(?:кажется|по моему|по-моему|я думаю|наверное|похоже|возможно|может быть|если|будто|сегодня|вчера|завтра|сейчас|раньше|когда нибудь|допустим|предположим|мне сказали|вероятно|i think|maybe)(?:[ ,]|$)/iu.test(s))
        .flatMap(s=>s.split(/(?:,\s*|\s+и\s+)(?:а\s+)?(?=(?:у меня |мо[йяеё] |меня зовут |я |предпочитаю |мне нрав))/iu));
    return chunks.slice(0,16).map(s=>s.trim().replace(/,+$/u,"").replace(/^(?:(?:и|а|ну|кстати|вообще|слушай|вот|да)[ ,]+)+/iu,""))
        .filter(s=>s&&!/(?:^|[ ,])(?:бы|почему|хочу узнать|сказал|цитата|временно|пока|на днях|допустим|я хочу|я думаю|считаю что|планирую|разово|скажи|проверь|покажи|найди|напиши|подскажи|расскажи|напомни|задай|задавай|расспроси|спроси|спрашивай|измени|создай|реши|настрой|прочитай|открой|помоги|давай|нужно|надо|хочется|yesterday|tomorrow|today|currently|please|maybe|if|i wonder|i want|tell me|can you)(?:[ ,]|$)/iu.test(s))
        .slice(0,6);
}
function literal(part){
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
    if(accepted)return {kind,text:accepted};
}
function extract(input){
    const facts=parts(input).map(literal).filter(Boolean);
    return new Set(facts.filter(x=>x.kind==="name").map(x=>x.text)).size>1?[]:facts;
}
const fold=s=>s.toLowerCase().replace(/ё/g,"е").replace(/[\s,.–—-]+/g," ").trim();

const protect=(mode,data)=>require("./background").helper(path.resolve(__dirname,"../assets/HarborTray.exe"),mode,data);
const empty=()=>({enabled:false,revision:"new",barrier:"initial",items:[]});
function context(state){
    return state.enabled?state.items.map(({kind,text,topic})=>topic?{kind,text,topic}:{kind,text}):undefined;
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
        this.specialist=new (require("./memorySpecialist").MemorySpecialist)(this);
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
            state.items.length>limit||state.items.some(i=>typeof i?.id!=="string"||!i.text||clean(i.kind,i.text)!==i.text||i.topic!==undefined&&!topics.matches(i.topic,i.kind)))throw Error("memory");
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
            const view=({enabled,items,revision})=>{
                const review=enabled&&this.specialist.status();
                return {enabled,items:items.map(x=>({...x})),revision,limit,...(review?{review}:{})};
            };
            if(p.operation==="read")return view(state);
            if(p.revision!==state.revision)fail("Память изменилась. Откройте её заново.");
            const next={...state,items:state.items.slice(),barrier:randomUUID(),edit:randomUUID()};
            const index=next.items.findIndex(i=>i.id===p.id);
            if(p.operation==="toggle"&&typeof p.enabled==="boolean")next.enabled=p.enabled;
            else if(p.operation==="delete"&&index>=0)next.items.splice(index,1);
            else if(p.operation==="save"&&(index>=0||p.id===undefined)){
                const text=clean(p.kind,p.text);
                if(!text)fail("Нужен короткий факт без команд, адресов и секретов. Для имени укажите только имя.");
                if(index<0&&next.items.length>=limit)fail("Нет места. Удалите или измените одну из записей.");
                const item={id:p.id||randomUUID(),text,kind:p.kind,manual:true,at:Date.now()};
                if(next.items.some((x,i)=>i!==index&&(fold(x.text)===fold(item.text)||item.kind==="name"&&x.kind==="name")))
                    fail("Такая запись уже есть. Измените её в списке.");
                next.items[index<0?next.items.length:index]=item;
            }else fail("Проверьте выбранную запись.");
            const updated=await this.commit(raw,next,valid);
            this.specialist.cancel();
            return view(updated);
        }).catch(e=>{
            if(e instanceof OfficeError)throw e;
            fail("Не удалось открыть личную память. Проверьте профиль Windows.");
        });
    }
    callStatus(initial){
        const state=this.cache?.state;
        if(!state||!initial?.enabled)return initial?.status;
        if(!state.enabled)return status(state);
        const live=state.revision===initial.revision?initial.status:"Память · при подключении "+initial.count+" · сохранено "+state.items.length;
        return [live,this.specialist.status()].filter(Boolean).join(" · ");
    }
    // The Orchestrator owns admission. Its immediate rules handle unambiguous
    // statements even when the model is offline. Review never holds this lock.
    capture(text,valid,hint){
        return this.enqueue(async()=>{
            this.office.guard(valid);
            const {raw,state}=await this.read();
            this.office.guard(valid);
            if(raw!==this.raw())throw Error("changed");
            if(!state.enabled||!text)return {state,options:[]};
            const {direct,options}=route(text,state.items,topics.current(hint,state));
            const next=apply(state,direct);
            const saved=next===state?state:await this.commit(raw,next,valid);
            return {state:saved,options};
        }).catch(()=>({state:{...empty(),barrier:"unavailable",error:true},options:[]}));
    }
    async observe(text,valid){
        return (await this.capture(text,valid)).state;
    }
    // Manual edits invalidate queued and running selections, including a
    // disable/enable cycle. Never reuse a deleted record.
    reconcile(snapshot,changes,valid){
        return this.enqueue(async()=>{
            this.office.guard(valid);
            const {raw,state}=await this.read();
            this.office.guard(valid);
            if(!state.enabled||state.edit!==snapshot.state.edit||raw!==this.raw())return;
            // Another independent fast-path fact may have arrived in the
            // meantime. Only merge if the reviewed category is unchanged.
            const category=(s,k)=>s.items.filter(x=>x.kind===k).map(x=>[x.id,x.text]);
            const current=raw===snapshot.raw?changes:changes.filter(({kind})=>
                JSON.stringify(category(state,kind))===JSON.stringify(category(snapshot.state,kind)));
            const next=apply(state,current);
            if(next!==state)await this.commit(raw,next,valid);
        });
    }
}
const style=/^(?:(?:я )?предпочитаю |мне (?:нравятся|удобнее) |отвечай (?:мне )?)(кратко|коротко|краткие ответы|короткие ответы|подробно|подробные ответы|развернутые ответы|по делу)$/u;
function slot({kind,text}){
    if(kind==="name")return "name";
    const value=fold(text).replace(/^(?:я )?теперь /,"");
    if(kind==="preference"){
        const verbosity=value.match(style);
        if(verbosity)return "length";
        if(/^(?:я )?(?:предпочитаю ответы |отвечай (?:мне )?)по (?:русски|английски|немецки|испански)$/u.test(value))return "language";
        const taste=value.match(/^(?:я )?(?:не )?люблю (.+)$/u);
        if(taste)return "taste "+taste[1];
    }
}
function apply(state,changes){
    let next=state;
    for(const fact of changes){
        const {kind,text}=fact;
        if(!text||clean(kind,text)!==text||next.items.some(i=>fold(i.text)===fold(text)))continue;
        const key=slot(fact);
        let index=key?next.items.findIndex(i=>slot(i)===key):-1;
        if(fact.replace){
            const target=next.items.findIndex(i=>i.id===fact.replace&&i.kind===kind);
            if(target<0||index>=0&&index!==target)continue;
            index=target;
        }
        const old=next.items[index];
        if(old?.manual||!old&&next.items.length>=limit)continue;
        if(next===state)next={...state,items:state.items.slice()};
        if(old)next.barrier=randomUUID();
        next.items[old?index:next.items.length]={kind,text,...(topics.matches(fact.topic,kind)?{topic:fact.topic}:{}),id:old?.id||randomUUID(),at:Date.now()};
    }
    return next;
}
// Include conversational word order ("по выходным я ...", "у меня ...").
// Anything uncertain goes through the memory specialist, never straight to disk.
const personalCue=/(?:^|[ ,])(?:я|мне|меня|мой|моя|мо[её]|мои|моим|моей|моего|моих|моём|для меня|i|my|i'm|i’ve)(?:[ ,]|$)|^(?:обычно |всегда |теперь |давно |часто |по выходным |каждое утро )?(?:увлекаюсь|занимаюсь|предпочитаю|пользуюсь|работаю|люблю|разрабатываю|использую|живу|играю|катаюсь|изучаю|собираю|переш[её]л|перешла|веду|снимаю|пишу|держу|хожу|езжу|бегаю|читаю|тренируюсь|строю|отвечаю|плаваю|рисую|мечтаю) /iu;
function route(input,items,hint){
    const direct=[],options=[],clauses=parts(input);
    for(const part of clauses){
        const fact=literal(part);
        if(fact?.kind==="name"){direct.push(fact);continue;}
        if(!fact&&/^(?:меня зовут|мо[её] имя|зови меня|обращайся ко мне|my name is|call me) /iu.test(part))continue;
        if(!fact&&hint&&clauses.length===1&&topics.shortAnswer(part)&&(!personalCue.test(part)||part.length<10&&/^я /iu.test(part))&&
           !input.includes("?")&&!/[.!;\n].*\p{L}/u.test(input.trim())){
            const {kind,topic}=hint;
            const text=clean(kind,part);
            if(!text||items.some(x=>fold(x.text)===fold(text)))continue;
            if(kind==="name"){
                if(!items.some(x=>x.kind==="name")&&/^\p{Lu}\p{Ll}{1,32}$/u.test(text))direct.push({kind,text});
            }else options.push({kind,text,topic});
            continue;
        }
        if(!fact&&(!personalCue.test(part)||part.length<10||
            /(?:^| )(?:я не знаю|я понял|мне кажется|я забыл|я пошел|я пошёл|я вернусь|я согласен|я тебя|ты меня|слышишь меня|обо мне|что мне|как мне|кто я|как меня зовут|как ты|скажи мне|я спросил|мне сказали|вроде|опять|у меня вопрос|у меня проблема|не работает|не открывается|почему|ты можешь|хотел бы|ты помнишь|что ты)(?: |$)/iu.test(part)))continue;
        const text=fact?.text||clean("personal",part);
        if(!text||items.some(x=>fold(x.text)===fold(text)))continue;
        if(fact&&(slot(fact)||text.length<96&&!/[,]|(?:^| )(?:не работаю|не занимаюсь|больше не|что ты|мы с|он|она|работаю над|занимаюсь этим|мне важно чтобы)(?: |$)/iu.test(text)&&
            !items.some(i=>i.kind===fact.kind)&&!direct.some(i=>i.kind===fact.kind))){
            direct.push(fact);
        }else if(!options.some(i=>fold(i.text)===fold(text)))options.push({text,kind:fact?.kind});
    }
    const names=direct.filter(f=>f.kind==="name");
    if(new Set(names.map(x=>fold(x.text))).size>1)return {direct:[],options:[]};
    return {direct,options};
}
module.exports={PersonalMemory,context,status,instructions,extract,clean,route,slot,fold,kinds};
