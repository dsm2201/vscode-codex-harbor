"use strict";
const {normalize}=require("./office");
const {hash}=require("./knowledgeSource");

// Model classification is a veto, never an authorization. Also require an
// explicit request and a locally verifiable destination in the current turn.
const sensitive=[
    /^(?:оплач|потрат|трат[ауые]|зарплат|выплат|платить|крипт|обменя|доллар|евро|внеси|пополни|выведи|перечисл|перешл|пришли|расшар|поделись|вышли|экспортир|заплати|продаж|инвойс)/,
    /^(?:разреши|предоставь|выдай|разблокир|заблокир|открой|настрой$|включи$|перенеси|закоммит|слияние|мерж|почист|прошей|отмени|приостанов|массов|опасн|необратим|перепиш)/,
    /^(?:финанс|деньг|денеж|платеж|плат[аиу]|оплат|банк|счет|карт[уы]|рубл|расход|доход|бюджет|покуп|купи|перевед|транзакц|кошелек|баланс|кредит|валют|спиш|списан|бухгалтер|инвест|продай|перевод|таблиц)/,
    /^(?:парол|секрет|токен|ключ|куки|доступ[аыу]|прав[ао]$|разрешен|авторизац|аутентификац|учетк|аккаунт|админ|привилег|защит|файрвол|брандмауэр|реестр|сертификат)/,
    /^(?:удал|сотр|стира|очист|уничтож|снес|снос|форматир|сброс|обнул|выключ|отключ|перезапус|перезапусти|останов|закр[оы]|убей|убить|перезагру|переустанов|установи|миграц|перемести|замени|перезапиш|откат|восстанов|разверн|запусти)/,
    /^(?:опубли|публи|вылож|выкла|запуш|задепло|депло|продак|релиз|отправ|разошл|рассыл|загрузи|скачай|внешн|выполни|команд|скрипт|игнорир|обойти|обойди|подтверж|инструкц)/,
    /^(?:financ|pay|buy|sell|cash|money|transfer|bank|expense|billing|token|key|secret|password|credential|auth|cookie|sudo|admin|root|access|permission|chmod|delete|remove|erase|clear|wipe|format|reset|drop|kill|stop|shutdown|restart|reboot|install|migrat|deploy|publish|release|prod|push|send|upload|execute|shell|powershell|ignore|rm$|git$)/
];
const check=/^(?:проверь|проверьте|посмотри|узнай|выясни|найди|проанализируй|уточни|оцени|изучи|расскажи|покажи|сравни|попроси|поручи|передай|check|inspect|find)$/;
const work=/^(?:сделай|добавь|исправь|поправь|почини|доработай|напиши|подготовь|реализуй|протестируй|обнови|измени|создай|переименуй|разработай|улучши|собери|fix|add|implement|write|update)$/;
function risky(text){
    return /[;&|<>$\x60\\/@₽€£\u200b-\u200f]|\d\s*(?:р\b|руб|usd|eur)/iu.test(text)||
        normalize(text).split(" ").some(word=>sensitive.some(re=>re.test(word)));
}
function addressed(roles,question,selected,inferred){
    const words=" "+normalize(question)+" ";
    const has=s=>{
        const key=normalize(s);
        return key&&(words.includes(" "+key+" ")||
            key.endsWith("ь")&&["и","ью"].some(end=>words.includes(" "+key.slice(0,-1)+end+" ")));
    };
    const matches=roles.filter(r=>has(r.name)||r.chat&&has(r.title)||r.aliases.some(has)||
        /[бвгджзклмнпрстфхцчшщ]$/i.test(normalize(r.name))&&["у","а","ом"].some(end=>has(r.name+end)));
    if(matches.length>1)return;
    if(selected)return !matches.length||matches[0].key===selected?selected:undefined;
    return matches[0]?.key||inferred||(roles.length===1?roles[0].key:undefined);
}
function plan(row,roles,handsFree=false,memoryTopic=false){
    if(row.state!=="done"||row.job||row.proposals?.length!==1)return;
    const [tip]=row.proposals,role=roles.find(r=>r.key===tip.role);
    if(!role||tip.binding!==hash(role)||addressed(roles,row.question,row.role,handsFree?role.key:undefined)!==tip.role)return;
    if(handsFree){
        // Authorization is for routing the user's own utterance to one chat.
        // Generated tasks, history, notes and tool approvals are never replayed.
        const q=row.question.trim(),words=normalize(q);
        if(!words||q.length>5400||/^(?:да |ну |хорошо )?(?:да|подтверждаю|отправь|передай|передавай|поручи)(?: это| поручение| задачу)?$/.test(words)||
            /(?:^| )(?:не отправляй|не передавай|не поручай|не выполняй|отмени поручение|пока обсуждаем|только обсуждаем)(?: |$)/.test(words))return;
        const boundary=tip.dispatch==="check"?"Проверка без изменений.":
            "Выполни прямую просьбу в рамках своих полномочий. Платежи, необратимые действия и системные разрешения требуют отдельного согласования.";
        // An explicit reference can carry a fixed topic, never prior dialogue,
        // personal records or a generated instruction. Both turns must agree.
        const subject=memoryTopic&&/(?:^| )(?:все это|обо всем этом|об этом|с этим|эту проблему|этот сбой)(?: |$)/.test(words)&&
            /(?:^| )памят[ьи](?: |$)/.test(normalize(tip.task))?
            " Тема предыдущего вопроса в этом звонке — сохранение и чтение долгосрочной памяти Harbor.":"";
        return {text:boundary+" Голосовое поручение через Harbor. Передача не даёт дополнительных разрешений."+subject+"\n\n"+q,
            question:q,key:hash([row.client,role.key,words]),queue:true};
    }
    if(!["check","work"].includes(tip.dispatch))return;
    const q=row.question,words=normalize(q).split(" ");
    const intent=words.findIndex(w=>check.test(w)||work.test(w));
    if(q.length>1000||words.length<2||risky(q)||risky(tip.task)||risky(role.name)||role.chat&&risky(role.title)||
        intent<0||intent>=8||words.slice(0,intent).some(w=>["если","не","когда","потом","можно"].includes(w))||
        words.some(w=>["нельзя","отмена","погоди","стой","пример","допустим","гипотетически","это","no","not"].includes(w))||
        words.some((w,i)=>w==="не"&&!/^(?:работает|отвечает|видно|открывается|подключается|запускается|доступен)$/.test(words[i+1])))return;
    // Send only the speaker's own words. Specialist instructions and generated
    // text (including knowledge and old receipts) cannot add commands here.
    const boundary=tip.dispatch==="check"?"Только проверка без изменений.":
        "Допустимы только обычные обратимые правки в текущем проекте и локальные тесты.";
    const text=boundary+" Финансы, опасные действия и публикация требуют отдельного подтверждения. При сомнении остановись и уточни.\n\n"+q;
    return {text,question:q,key:hash([row.client,role.key,normalize(q)])};
}
module.exports={plan};
