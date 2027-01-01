"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {randomUUID}=require("node:crypto");
const {select,choose,levels}=require("../lib/modelPolicy");
const {prepareTurn,setChoice,getChoice}=require("../lib/deskStatus");
const models=[{model:"general",preferred:true,efforts:levels},{model:"quick-sol",efforts:["low","medium"]}];

test("local classification uses advertised candidates and bounds expensive levels",()=>{
    assert.equal(select(models,"$project\nПокажи список компьютеров").model,"quick-sol");
    assert.equal(select(models,"Чем отличаются эти варианты?").effort,"medium");
    assert.equal(select(models,"Исправь ошибку обновления").effort,"high");
    assert.equal(select(models,"Проведи аудит").effort,"xhigh");
    const q="Полностью спроектируй архитектуру и реализуй миграцию с тестами";
    for(const [mode,effort] of Object.entries({balanced:"max",economy:"medium",thorough:"ultra",persistent:"persistent"}))
        assert.equal(select(models,q,mode).effort,effort);
    assert.equal(select(models,"покажи max ultra persistent").effort,"low");
    assert.equal(select(models,[{type:"image",url:"x"},{type:"text",text:"покажи"}]).effort,"medium");
    assert.equal(select(models.slice(1),q).effort,"medium");
    assert.throws(()=>select([{model:"big",efforts:["ultra","persistent"]}],q));
    assert.throws(()=>select([],q));
    assert.throws(()=>select(models,q,"constructor"));
    assert.throws(()=>choose(models,q,{model:"stale",effort:"high"}));
});
test("the advertised input modalities also constrain automatic and manual photo turns",()=>{
    const list=require("../lib/deskStatus").modelsOf([
        {model:"quick-sol",inputModalities:["text"],isDefault:true},
        {model:"picture",inputModalities:["image","text"]},
        {model:"speech",inputModalities:["audio"]},
        {model:"hidden",hidden:true,inputModalities:["image","text"]}
    ].map(m=>({...m,supportedReasoningEfforts:[{reasoningEffort:"medium"}]})));
    const input=[{type:"localImage",path:"not-read.jpg"},{type:"text",text:"покажи"}];
    assert.equal(select(list,input,"economy").model,"picture");
    const manual={model:"quick-sol",effort:"medium"};
    assert.throws(()=>choose(list,input,manual));
    assert.throws(()=>prepareTurn({input},manual,{models:list},"demo"),/вложения/);
    assert.equal(select(list,"покажи","economy").model,manual.model);
    assert.throws(()=>select(list.slice(2),"покажи"));
});
test("desktop opt-in stays bound to its chat, preserves collaboration settings, never persists input",t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-model-"));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const id=randomUUID(),input=[{type:"text",text:"Исправь тест. CONFIDENTIAL"}];
    const p={input,collaborationMode:{mode:"plan",settings:{model:"stale",developer_instructions:"keep"}}};
    setChoice(dir,"local",id,{auto:"balanced",text:"CONFIDENTIAL"});
    const choice=getChoice(dir,"local",id);
    assert.deepEqual(choice,{auto:"balanced"});
    assert.equal(getChoice(dir,"local",randomUUID()),null);
    const out=prepareTurn(p,choice,{models},"Here");
    assert.deepEqual(out.collaborationMode.settings,{model:"general",reasoning_effort:"high",developer_instructions:"keep"});
    assert.equal(p.collaborationMode.settings.model,"stale");
    assert.equal(prepareTurn(p,{model:"quick-sol",effort:"low"},{models},"Here").model,"quick-sol");
    assert.throws(()=>prepareTurn(p,choice,{models:[]},"Here"));
    setChoice(dir,"local",id,null);
    assert.equal(getChoice(dir,"local",id),null);
});
