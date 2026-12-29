"use strict";
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),assert=require("node:assert/strict");
const {test}=require("node:test");
const {collect,update,safeFile}=require("../lib/snapshots");
const {restore,replicate}=require("../lib/replicas");
function fixture(t){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),"handoff-recovery-")),dir=path.join(root,"project");
    fs.mkdirSync(dir);
    const put=text=>fs.writeFileSync(path.join(dir,"app.js"),text);
    put("before");fs.writeFileSync(path.join(dir,".env"),"never");
    const p={id:"test",dir,repo:"test/private",repoId:15,branch:"checkpoints/example",files:["app.js"],anchor:"app.js",mirrors:["offline","online"]};
    t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4}));
    return {root,dir,put,p};
}
test("dirty files never touch the project index, offline push keeps both commits then retries and restores into a fresh branch",async t=>{
    const {root,dir,put,p}=fixture(t);
    const log=[],send=async(d,p,commit)=>{log.push(commit);if(log.length===1)throw Error("offline");};
    const s=await update(root,p,send,1000);assert.equal(s.issue,"offline");assert.ok(s.commit);assert.ok(!s.confirmed);
    put("after");
    const second=await update(root,p,send,2000);assert.notEqual(s.commit,second.commit);assert.equal(log.length,1);
    const ok=await update(root,p,send,40000);
    assert.equal(ok.confirmed,second.commit);assert.equal(log.length,2);
    await update(root,p,send,50000);assert.equal(log.length,2);
    const dest=restore(p.id,root);
    assert.equal(fs.readFileSync(path.join(dest,"app.js"),"utf8"),"after");
    assert.ok(!fs.existsSync(path.join(dest,".env")));assert.ok(!fs.existsSync(path.join(dir,".git")));
    const again=restore(p.id,root);assert.notEqual(dest,again);
    const delivered=[];
    const deliver=async (alias,meta,bytes)=>{
        delivered.push(alias);assert.ok(bytes.length);assert.equal(meta.commit,second.commit);
        if(alias==="offline")throw Error("offline");
    };
    await replicate(root,p,deliver);await replicate(root,p,deliver);
    assert.deepEqual(delivered.sort(),["offline","online"]);
    const state=JSON.parse(fs.readFileSync(path.join(root,p.id,"replicas.json")));
    assert.equal(state.online.commit,second.commit);assert.ok(state.offline.retryAt>Date.now());
});
test("reject special paths, credential files, binary and missing anchors",t=>{
    const {put,p}=fixture(t);
    for(const f of ["../app.js","C:/app.js","a/.ssh/x.js",".env",".github/workflows/test.js","accounts.json","auth.json","node_modules/app.js","a\\b\\foo.ts","main.js\nX.cs"])
        assert.equal(safeFile(f),false,f);
    put("let password = '"+["word","abc"].join("")+"'");assert.throws(()=>collect(p),/content-check/);
    put("bad\0");assert.throws(()=>collect(p),/content-check/);
    put("ok");assert.throws(()=>collect({...p,anchor:"notfound.js"}),/missing-root/);
});
test("full folder and host together distinguish projects even with identical names",()=>{
    const {grouped}=require("../lib/projects");
    const groups=grouped(["first","second"].map(id=>({id,name:id,data:[{cwd:"D:\\IT\\work"},{cwd:"d:\\it\\WORK"}]})));
    assert.equal(groups.length,2);assert.equal(groups[0].chats.length,2);
});
