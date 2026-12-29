"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {Catalog}=require("../lib/deskCatalog");
const {createHome}=require("../lib/deskHome");
const {rpcError}=require("../desk/connections");
const profile={id:"account",home:"C:/private",email:"name@example.invalid"};
const thread={host:"local",id:randomUUID(),title:"Local",project:"Demo",cwd:"C:/private/work",updatedAt:123};
test("short-lived local bridge waits for its own profile, with no SSH, pin expansion or model checks",async t=>{
    const catalog=Object.create(Catalog.prototype);
    const spec={local:true,id:"local",durable:true,start:()=>assert.fail("persistent process"),profile:()=>selection,
        startList(){
            assert.equal(selection,profile);starts++;
            const code=[
                'const out=(id,result)=>console.log(JSON.stringify({id,result}));',
                'require("node:readline").createInterface({input:process.stdin}).on("line",s=>{',
                'const {id,method,params}=JSON.parse(s);if(id==null)return;',
                'if(method==="initialize")return out(id,{});',
                'if(method==="thread/list"&&params.archived===false)return out(id,{data:[JSON.parse(process.argv[1])]});',
                'if(method==="account/read"&&!params.refreshToken)return out(id,{account:null,requiresOpenaiAuth:true});',
                'if(method==="thread/read")return out(id,{thread:JSON.parse(process.argv[1])});',
                'process.exit(1);});'
            ].join("\n");
            return require("node:child_process").spawn(process.execPath,["-e",code,JSON.stringify(thread)],{windowsHide:true});
        }};
    let selection,starts=0,page;
    Object.assign(catalog,{devices:[spec,{local:false,id:"peer",start:()=>assert.fail("SSH")}],
        assertCurrent(){},bridges:new Set()});
    t.after(()=>catalog.close());
    setTimeout(()=>{selection=profile;},15);
    const required=await catalog.home(spec,null,(p,a)=>{page=p;assert.equal(a,profile);});
    assert.equal(page.data[0].id,thread.id);assert.equal(required,true);
    await catalog.verify(page.data,true);
    assert.equal(starts,2);assert.equal(catalog.bridges.size,0);
    await assert.rejects(catalog.home(catalog.devices[1],null,()=>{}));
});
function fixture(auth,history=[thread]){
    const spec={local:true,id:"local",profile:()=>profile};
    const h={id:spec.id,name:"This PC",local:true,spec,data:[]},calls=[];
    const catalog=Object.create(Catalog.prototype);
    catalog.devices=[spec];catalog.assertCurrent=()=>{};
    catalog.read=async (target,fn,quick)=>{
        assert.equal(target,spec);assert.equal(quick,true);
        return fn(async (method,p)=>{
            calls.push([method,p]);
            if(method==="thread/list"){
                assert.equal(p.archived,false);assert.equal(p.useStateDbOnly,true);
                return {data:history,nextCursor:p.cursor?null:"more"};
            }
            if(method==="thread/read")return {thread};
            if(method==="account/read")return auth();
            throw Error("Unexpected RPC");
        },null,spec.profile());
    };
    const messages=[],tabs=[],selection=[],starts=[];
    const panel={active:true,visible:true};
    const state={catalog,h,column:2,live:true};
    const view=createHome({state:()=>state,panel,send:m=>messages.push(m),refresh(){},lock(){},
        selected:t=>selection.push(t),showTab:async(t,i,current)=>{if(current())tabs.push([t.id,i]);return current();},
        health:{signIn:p=>starts.push(p)}});
    return {view,state,panel,calls,messages,tabs,selection,starts};
}
test("history is interactive before profile checks, is local and contains no archived or private data",async()=>{
    let finish;
    const pending=new Promise(r=>{finish=r;});
    const v=fixture(()=>pending,[thread,{...thread,id:randomUUID(),archived:true},{...thread,id:randomUUID(),ephemeral:true}]);
    const listing=v.view.load();
    await new Promise(r=>setImmediate(r));
    assert.equal(v.state.h.data.length,1);assert.equal(v.messages.at(-1).loading,false);
    assert.deepEqual(v.calls.map(c=>c[0]),["thread/list","account/read"]);
    assert.doesNotMatch(JSON.stringify(v.messages),/private|example\.invalid/);
    await assert.rejects(v.view.handle({type:"direct",id:randomUUID()}));
    await v.view.handle({type:"open",items:[thread]});
    assert.equal(v.tabs.length,0);
    await Promise.all([0,1].map(()=>v.view.handle({type:"direct",id:thread.id,host:"other"})));
    assert.deepEqual(v.tabs,[[thread.id,1]]);assert.equal(v.selection.length,1);
    assert.equal(v.calls.filter(c=>c[0]==="thread/read").length,1);
    finish({account:{type:"apiKey"}});await listing;
    await v.view.handle({type:"more"});assert.equal(v.state.h.data.length,1);assert.equal(v.state.h.next,null);
    assert.equal(v.calls.filter(c=>c[0]==="account/read").length,1);
});
test("wrong profile, lost focus or an unavailable chat keep the chooser and do not open anything",async()=>{
    for(const mode of ["changed","focus","error","stale"]){
        const v=fixture(()=>({}));await v.view.load();
        v.state.catalog.verify=async()=>{
            if(mode==="changed")v.state.h.spec.profile=()=>({...profile,id:"second"});
            if(mode==="focus")v.panel.active=false;
            if(mode==="error")throw Error("Unavailable");
            if(mode==="stale")v.state.live=false;
        };
        await v.view.handle({type:"direct",id:thread.id});
        assert.equal(v.tabs.length,0);assert.equal(v.selection.length,0);
    }
});
test("archive preview and back are read-only, only an explicit continuation can restore and open a tab",async()=>{
    const v=fixture(()=>({})),{catalog,h}=v.state;
    const group="a".repeat(64),id=randomUUID(),old={...thread,id,archived:true,family:{depth:0,group,leftAt:1712345678000}};
    catalog.home=async(spec,cursor,publish)=>{
        publish({data:[{...thread,family:{depth:1,group}}],next:"page2"},profile);
        publish({data:[old]},profile);
    };
    const reads=[];
    catalog.version=async(spec,p,t,cursor,restore=false)=>{
        assert.equal(spec,h.spec);assert.equal(p,profile);assert.equal(t.id,id);
        reads.push([cursor,restore]);
        return {messages:[{user:false,text:"Hello"}],next:cursor?null:"earlier"};
    };
    catalog.verify=async([t])=>{assert.equal(t.archived,false);};
    await v.view.load();
    assert.equal(h.data.find(t=>t.id===thread.id).versions,1);assert.equal(h.next,"page2");
    const click=type=>v.view.handle({type,id});
    await click("resume");assert.equal(reads.length,0);
    await click("direct");await click("earlier");await click("earlier");
    await click("back");await click("resume");assert.equal(v.tabs.length,0);
    assert.deepEqual(reads,[[null,false],["earlier",false]]);
    await click("direct");
    await click("resume");
    assert.deepEqual(reads.at(-1),[null,true]);assert.deepEqual(v.tabs,[[id,1]]);
    assert.equal(reads.filter(r=>r[1]).length,1);
});
test("profile changes and loss of focus during preview cannot reveal or restore a previous version",async()=>{
    for(const mode of ["profile","focus","closed"]){
        const v=fixture(()=>({})),{catalog,h}=v.state;
        await v.view.load();
        h.data[0].prior=true;h.data[0].archived=true;
        let calls=0;
        catalog.version=async()=>{
            calls++;
            if(mode==="profile")h.spec.profile=()=>({...profile,id:"another"});
            if(mode==="focus")v.panel.active=false;
            if(mode==="closed")v.state.live=false;
            return {messages:[{text:"private"}]};
        };
        for(const type of ["direct","resume"])await v.view.handle({type,id:thread.id});
        assert.equal(calls,1);assert.equal(v.tabs.length,0);
        assert.equal(v.messages.some(m=>m.type==="version"),false);
    }
});
test("device flow only offered on explicit sign-out or a credential rejection",async()=>{
    for(const message of ["request expired","cursor token expired","authentication timeout","SSH publickey authentication failed","429 please sign in",
        "usage limit reached","403 forbidden","502 network","connection reset","thread not found","401 unauthorized","refresh_token_revoked","authentication required"]){
        const v=fixture(()=>{throw rpcError({message});});await v.view.load();
        const auth=["401 unauthorized","refresh_token_revoked","authentication required"].includes(message);
        assert.equal(!!v.messages.at(-1).login,auth,message);
        await v.view.handle({type:"login",profile:"foreign"});
        assert.deepEqual(v.starts,auth?[profile]:[]);
    }
    for(const flag of [null,undefined,false,true]){
        const v=fixture(()=>({account:null,requiresOpenaiAuth:flag}));await v.view.load();
        assert.equal(!!v.messages.at(-1).login,flag===true);
    }
});
test("a late diagnosis does not appear on the next list",async()=>{
    let release;
    const v=fixture(()=>new Promise(r=>{release=r;}));
    const job=v.view.load();await new Promise(r=>setImmediate(r));
    v.state.h={...v.state.h};release({account:null,requiresOpenaiAuth:true});await job;
    assert.equal(v.messages.some(m=>m.login),false);
});
