"use strict";

// Pure and local. The picker never asks a second model to classify a prompt.
// Cap by rank, then intersect with what the *executing account* advertised.
const levels=["none","minimal","low","medium","high","xhigh","max","ultra","persistent"];
const modes=Object.freeze({
    economy:{label:"Экономный",cap:"medium"},
    balanced:{label:"Сбалансированный",cap:"max"},
    thorough:{label:"Углублённый",cap:"ultra"},
    persistent:{label:"Длительные задачи",cap:"persistent"}
});
const validMode=mode=>typeof mode==="string"&&Object.hasOwn(modes,mode);
const inputText=input=>typeof input==="string"?input:(Array.isArray(input)?input:[])
    .filter(x=>x?.type==="text"&&typeof x.text==="string").map(x=>x.text).join("\n");
const hasImages=input=>Array.isArray(input)&&input.some(x=>["image","localImage"].includes(x?.type));
const supports=(model,input)=>!model.modalities||model.modalities.includes("text")&&(!hasImages(input)||model.modalities.includes("image"));
function classify(input){
    const text=inputText(input).slice(0,48000).toLowerCase().replace(/ё/g,"е")
        .replace(/^\s*\$[\w-]+\s*$/gm,"").trim();
    const images=hasImages(input);
    const risk=/миграци|безопасност|необратим|авторизаци|утечк|конфликт|потер[ия]|восстанов[ил]|дубликат|взаимоблок|гонк[аиу]|data loss|security|migrat|deadlock|race condition/.test(text);
    const system=/архитектур|аудит|с нуля|сквозн|рефактор|распределенн|интеграц|синхронизац|нескольк.{0,16}(?:пк|компьютер|сервис)|architect|audit|refactor|distributed|integration|end.to.end/.test(text);
    const build=/реализу|разработ|спроектиру|перепиш|внедри|доработ|исправ|почин|отлад|протестиру|оттестиру|диагностик|первопричин|причин[уы] сбоя|debug|implement|design|diagnos|repair|\bfix\b/.test(text);
    const extended=/полност|комплексн|до конца|поэтапн|от начала|все этапы|с тестами|регресси|многочас|exhaustive|comprehensive|production.ready/.test(text);
    const parts=(text.match(/(?:^|\n)\s*(?:\d+[.)]|[-*])\s/g)||[]).length;
    const multi=parts>=4||text.length>2200||extended;
    if((risk||system)&&multi&&(build||system&&risk))return {tier:4,reason:"Несколько этапов и системные изменения"};
    if(risk||system||multi&&build||text.length>4000)return {tier:3,reason:risk?"Высокая цена ошибки":"Нужна проверка взаимосвязей"};
    if(build||multi||text.length>900)return {tier:2,reason:"Разработка или диагностика"};
    if(!images&&text.length<=160&&/^(?:привет|спасибо|сколько|где (?:находится|лежит)|который час|что там|как дела|статус|покажи|найди|открой|переведи|напомни|список|назови|hello|status|list|find|summari[sz]e|translate)(?:\s|[,.!?]|$)/.test(text))
        return {tier:0,reason:"Короткий запрос"};
    return {tier:1,reason:images?"Есть изображение":"Обычная задача"};
}
function select(models,input,mode="balanced"){
    if(!validMode(mode))throw Error("Проверьте режим автовыбора.");
    const {tier,reason}=classify(input),cap=levels.indexOf(modes[mode].cap);
    const target=Math.min(cap,[2,3,4,5,mode==="persistent"?8:mode==="thorough"?7:6][tier]);
    const quick=tier===0||mode==="economy";
    const choices=[];
    for(const item of Array.isArray(models)?models:[]){
        if(!item||!Array.isArray(item.efforts)||!item.model||!supports(item,input))continue;
        const ranks=levels.map((x,i)=>item.efforts.includes(x)&&i<=cap?i:-1).filter(i=>i>=0);
        if(!ranks.length)continue;
        const rank=ranks.filter(i=>i<=target).at(-1)??ranks[0];
        // Known lightweight families for short tasks. Prefer the account default
        // among equal candidates. Do not select unrelated specialist models by name.
        const small=/(?:^|[-_. ])(?:mini|nano|sol|spark|lite|fast)(?:$|[-_. ])/i.test(item.model);
        const score=Math.abs(target-rank)*10+(small===quick?0:4)+(item.preferred?0:1);
        choices.push({score,model:item.model,effort:levels[rank],reason:reason+(rank!==target?" · доступное усилие":"")});
    }
    const best=choices.sort((a,b)=>a.score-b.score)[0];
    if(!best)throw Error("Не найдено доступной модели в пределах выбранного режима. Проверьте профиль и список моделей.");
    return {model:best.model,effort:best.effort,reason:best.reason,auto:mode};
}
function choose(models,input,choice){
    if(choice?.auto!==undefined)return select(models,input,choice.auto);
    if(!choice||!models.some(m=>m.model===choice.model&&m.efforts?.includes(choice.effort)&&supports(m,input)))
        throw Error("Модель или усилие недоступны на этом компьютере. Обновите список.");
    return {model:choice.model,effort:choice.effort,reason:"Выбрано вручную"};
}
module.exports={levels,modes,validMode,supports,classify,select,choose};
