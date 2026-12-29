"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {columnTransfer}=require("../lib/columnTransfer");
function fixture(){
    const key=randomUUID(),next=randomUUID(),host="local",h={id:host,data:[],spec:{id:host}};
    const tab=id=>({input:{uri:{scheme:"openai-codex",authority:"route",path:"/local/"+id}}});
    const old=tab(key),group={viewColumn:1,activeTab:old,tabs:[old]},ops=[],read=[],closed=[];
    let active=key;
    const mock={workspace:{isTrusted:true,getConfiguration:()=>({get:()=>!s.disabled})},
        window:{tabGroups:{activeTabGroup:group,close(t,keepFocus){closed.push({t,keepFocus});}},setStatusBarMessage(){}},Uri:{from:x=>x},
        commands:{executeCommand(...a){ops.push(a);active=next;group.activeTab=tab(next);group.tabs.push(group.activeTab);}}};
    const s={rows:[h],catalog:{assertCurrent(){},async read(spec,fn){
        assert.equal(spec,h.spec);
        return fn((m,p)=>{
            read.push(m);
            if(m==="handoff/archivePrevious"){
                assert.deepEqual(p,{threadId:key,next,cwd:"D:/it/App"});
                if(s.lost)throw Error("timeout");
                if(s.changed)active=key;
                return {archived:!s.refused,threadId:s.wrong?next:key,next};
            }
            assert.equal(p.includeTurns,false);
            if(s.switched)active=randomUUID();
            return {thread:{id:p.threadId,cwd:p.threadId===next&&s.mismatch?"D:/it/Other":"D:/it/App",
                status:{type:s.busy?"active":"idle"}}};
        });
    }}};
    const run=columnTransfer(mock,{state:()=>s,all:()=>[group],get:()=>[],idAt:()=>active,deviceOf:()=>h,
        connected:t=>t.id===next&&!s.disconnected,
        archived:(h,key)=>{h.data=h.data.filter(t=>t.id!==key);},
        item:id=>h.data.find(t=>t.id===id),save(){},capture(){},refresh(){}});
    return {h,s,key,next,old,read,ops,closed,go:()=>run({host,key,next,state:"done"},s.manual)};
}
test("a fresh tab missing from the picker follows once after reading both threads",async()=>{
    const f=fixture();
    await Promise.all([f.go(),f.go()]);
    assert.deepEqual(f.read,["thread/read","thread/read","handoff/archivePrevious"]);
    assert.equal(f.ops.length,1);assert.deepEqual(f.h.data.map(t=>t.id),[f.next]);
    assert.deepEqual(f.closed,[{t:f.old,keepFocus:true}]);
    assert.equal(f.ops[0][1].path,"/local/"+f.next);
});
test("pinned or dirty tabs, opt-out and opening a previous link skip archiving",async()=>{
    for(const mode of ["isDirty","isPinned","disabled","manual"]){
        const f=fixture();f.s[mode]=f.old[mode]=true;
        assert.ok(await f.go());assert.equal(f.read.length,2);
        assert.equal(f.closed.length,0);assert.equal(f.h.data.length,2);
    }
});
test("no close or retry on a lost, negative or mismatched archive reply or switched tab",async()=>{
    for(const mode of ["lost","wrong","refused","changed"]){
        const f=fixture();f.s[mode]=true;
        assert.ok(await f.go());assert.equal(f.read.length,3);
        assert.equal(f.closed.length,0);assert.equal(f.h.data.length,mode==="changed"?1:2);
    }
});
test("the destination must connect while its tab is still current",async()=>{
    const f=fixture();f.s.disconnected=true;
    const pending=f.go();
    setTimeout(()=>{f.s.picker=true;},20);
    assert.ok(await pending);assert.equal(f.read.length,2);assert.equal(f.closed.length,0);
});
test("no follow across projects, into an active turn, or after a quick tab switch",async()=>{
    for(const mode of ["busy","switched","mismatch"]){
        const f=fixture();f.s[mode]=true;
        assert.equal(await f.go(),false);assert.equal(f.ops.length,0);assert.equal(f.h.data.length,0);
    }
});
