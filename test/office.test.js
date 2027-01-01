"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {randomUUID}=require("node:crypto"),{EventEmitter}=require("node:events");
const {Office,route}=require("../lib/office");
const {Desk,Host}=require("../desk/desk");
function fixture(t){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),"office-"));
    const profile={id:"test",home:root};
    const specs=["local","other"].map((id,i)=>({id,name:id,local:i===0,durable:true,profile:()=>profile}));
    const calls=[],notices=[];
    class Fake extends EventEmitter{
        connected=true;generation=1;active=null;cwd=root;pin="b".repeat(64);
        open(){if(!this.connected)throw Error("offline");}
        async call(method,p){
            calls.push([method,p]);
            const thread={id:this.next||p.threadId,cwd:this.cwd,name:"chat"};
            if(method==="handoff/specialist")return {...thread,active:this.active,profile:this.pin,title:"chat"};
            if(method==="handoff/attach")return {active:this.active,protocol:1};
            if(method==="thread/read"||method==="thread/resume")return {thread};
            if(method==="turn/start"){
                this.active=randomUUID();
                if(this.drop)throw Error("lost");
                return {turn:{id:this.active}};
            }
            if(method==="turn/steer")return {turnId:this.active};
            if(method==="thread/queue/add")return {queuedSubmission:{id:"queued"}};
            if(method==="thread/queue/list")return {data:[]};
            if(method==="thread/turns/list")return {data:this.history||[]};
            throw Error(method);
        }
        finish(id,answer,receipt){
            const turnId=this.active,items=[{id:"reply",type:"agentMessage",text:answer,phase:"final_answer"}];
            if(receipt)items.unshift({type:"userMessage",clientId:receipt,id:"q",content:[]});
            this.emit("message",{method:"turn/completed",params:{threadId:id,turn:{id:turnId,status:"completed",items}}});
            this.active=null;
        }
    }
    const desk=new Desk(specs,s=>new Host(s,new Fake()));
    const office=new Office(root,desk,job=>notices.push(job.state));
    t.after(()=>{office.dispose();fs.rmSync(root,{recursive:true,force:true});});
    const invoke=(op,p={},client="device")=>office.handle({op,...p},client,()=>true);
    const bind=(name,host="local",aliases="помощь")=>invoke("bind",{name,host,id:randomUUID(),aliases});
    return {desk,root,profile,office,invoke,bind,calls,notices,a:desk.hosts.get("local").bridge,b:desk.hosts.get("other").bridge};
}
test("office routes by whole phrases, never guesses competing specialists",async t=>{
    const {invoke,bind,calls}=fixture(t);
    const one=await bind("Сеть"),two=await bind("Сервис","other");
    assert.equal((await invoke("draft",{text:"Нужна помощь"})).choose.length,2);
    assert.deepEqual(route([one,two],"соцсеть"),[]);
    assert.equal((await invoke("draft",{text:"Сеть, помощь"})).role.key,one.key);
    assert.ok(!calls.some(([m])=>m==="turn/start"));
});
test("parallel requests, live answer matching, steering, push and reopen without a second send",async t=>{
    const {invoke,bind,a,b,desk,calls,notices,root}=fixture(t);
    const one=await bind("Сеть"),two=await bind("Сервис","other");
    const drafts=await Promise.all([one,two].map(r=>invoke("draft",{role:r.key,text:"Проверь",notify:true})));
    const [x,y]=await Promise.all(drafts.map(d=>invoke("submit",{id:d.id})));
    assert.equal(x.state,"running");assert.equal(y.state,"running");
    const next=await invoke("draft",{role:one.key,follow:x.id,text:"Только чтение"});
    assert.equal(next.action,"steer");
    await invoke("submit",{id:next.id});
    b.finish(two.id,"result B");a.finish(one.id,"result A");
    const read=new Office(root,desk);
    const jobs=read.snapshot(()=>true).jobs;
    assert.equal(jobs.find(j=>j.id===y.id).answer,"result B");
    assert.equal(jobs.find(j=>j.id===x.id).answer,"result A");
    assert.equal(notices.length,2);
    assert.equal(calls.filter(([m])=>m==="turn/start").length,2);
    assert.equal(calls.filter(([m])=>m==="turn/steer").length,1);
    assert.equal(calls.filter(([m])=>m==="turn/interrupt").length,0);
    read.dispose();
});
test("profile, project, thread and device boundaries fail closed before submit",async t=>{
    const {a,profile,invoke,bind,calls}=fixture(t);
    const r=await bind("Сеть");
    const x=await invoke("draft",{role:r.key,text:"тест"});
    await assert.rejects(invoke("submit",{id:x.id},"elsewhere"));
    a.cwd="changed";
    await assert.rejects(invoke("submit",{id:x.id}));
    profile.id="different";
    await assert.rejects(invoke("state"));
    assert.ok(!calls.some(([m])=>m==="turn/start"));
});
test("unknown acknowledgement is journalled once and recovery only reads",async t=>{
    const {invoke,bind,a,calls,office}=fixture(t);
    const r=await bind("Сеть");
    a.drop=true;
    const d=await invoke("draft",{role:r.key,text:"Проверь"});
    const both=await Promise.allSettled([invoke("submit",d),invoke("submit",d)]);
    assert.equal(both.filter(x=>x.status==="fulfilled").length,1);
    const j=office.storage.get(d.id);
    assert.equal(j.state,"unknown");
    a.history=[{id:a.active,status:"completed",items:[{type:"userMessage",clientId:d.id},{type:"agentMessage",text:"Готово"}]}];
    await office.recover(j,()=>true);
    assert.equal(office.storage.get(d.id).answer,"Готово");
    assert.equal(calls.filter(([m])=>m==="turn/start").length,1);
});
test("office keeps approvals manual, stops before a stale turn, reports a failed turn, never cancels on hang-up",async t=>{
    const {invoke,bind,a,calls,office}=fixture(t);
    const role=await bind("Сервис");
    const start=await invoke("call");
    const draft=await invoke("draft",{role:role.key,text:"Проверь"});
    const job=await invoke("submit",draft);
    a.emit("message",{id:12,method:"item/commandExecution/requestApproval",
        params:{threadId:role.id,turnId:a.active,itemId:"q",command:"example"}});
    assert.equal(office.storage.get(job.id).state,"question");
    await invoke("call",{end:start.id});
    await assert.rejects(invoke("call",{end:start.id}));
    assert.equal(office.storage.get(job.id).state,"question");
    a.emit("message",{method:"serverRequest/resolved",params:{threadId:role.id,requestId:12}});
    const next=await invoke("draft",{role:role.key,follow:job.id,text:"Только проверь"});
    a.emit("message",{method:"turn/completed",params:{threadId:role.id,turn:{id:a.active,status:"failed",items:[]}}});
    a.active=null;
    assert.equal(office.storage.get(job.id).state,"failed");
    await assert.rejects(invoke("submit",next));
    assert.deepEqual(calls.filter(([m])=>m.startsWith("turn/")).map(([m])=>m),["turn/start"]);
});
test("disconnected peer never falls back to local, old preview cannot be used after role removal",async t=>{
    const {invoke,bind,b,calls}=fixture(t);
    const role=await bind("Remote","other");
    const draft=await invoke("draft",{role:role.key,text:"Проверь"});
    b.connected=false;
    await assert.rejects(invoke("draft",{role:role.key,text:"Проверь"}));
    b.connected=true;
    await invoke("remove",{key:role.key});
    await assert.rejects(invoke("submit",draft));
    assert.ok(!calls.some(([m])=>m==="turn/start"));
});

test("queue receipt cannot attach a previous reply, follow the confirmed next chat",async t=>{
    const {invoke,bind,a,office}=fixture(t);
    const role=await bind("Почта");
    a.next=randomUUID();
    a.active=randomUUID();
    const d=await invoke("draft",{role:role.key,text:"Вторая задача"});
    assert.equal(d.moved,true);
    assert.equal(d.action,"queue");
    assert.equal((await invoke("submit",d)).state,"queued");
    a.finish(a.next,"предыдущий");
    assert.equal(office.storage.get(d.id).state,"queued");
    a.active=randomUUID();
    a.emit("message",{method:"turn/started",params:{threadId:a.next,turn:{id:a.active}}});
    a.finish(a.next,"новый",d.id);
    assert.equal(office.storage.get(d.id).answer,"новый");
});
