"use strict";
const {validMode}=require("./modelPolicy");
const {topicOk,safe,detectSecret}=require("./knowledgeSource");
function plain(value,size){
    if(value==null||value==="")return "";
    if(typeof value!=="string"||value.length>size||!safe(value)||/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]|(?:[a-z]:\\|https?:\/\/|@)|(?:password|пароль|secret|токен|token|key)\s*[:=]/i.test(value))
        throw Error("unsafe");
    detectSecret(value);
    return value.trim().replace(/\s+/g," ");
}
function preference(choice){
    if(choice==null)return null;
    if(validMode(choice.auto))return {auto:choice.auto};
    if([choice.model,choice.effort].every(s=>typeof s==="string"&&/^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,89}$/.test(s)))return {model:choice.model,effort:choice.effort};
    throw Error("preference");
}
function card(p){
    const topics=p.topics??[];
    if(!Array.isArray(topics)||topics.length>48||!topics.every(topicOk))throw Error("topics");
    return {description:plain(p.description,440),boundaries:plain(p.boundaries,360),instructions:plain(p.instructions,540),
        topics:[...new Set(topics)],choice:preference(p.choice)};
}
function overview(roles){
    return roles.map((r,i)=>{
        const {description,boundaries,instructions,topics}=card(r);
        return {specialist:"s"+(i+1),name:plain(r.name,48),keywords:r.aliases.map(s=>plain(s,64)),
            description,boundaries,instructions,topics,...(r.chat?{chat:r.title,device:r.chat.device,project:r.chat.project,
                skills:r.chat.skills,experience:r.chat.learned,previous:r.chat.versions,experienceSources:r.chat.external}:{})};
    });
}
module.exports={plain,preference,card,overview};
