"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {recoveryTarget}=require("../lib/healthPanel");
const {reason}=require("../lib/diagnose");
const {runtime}=require("../lib/health");
const {copy}=require("../lib/guide");
const from={key:"s",local:true,active:true,profile:"Primary",account:{enabled:true,id:"1"}};
const to={key:"t",local:true,profile:"BACKUP",account:{enabled:true,id:"2"}};
test("local recovery requires an unambiguous enabled BACKUP, actual auth failure and an idle app",()=>{
    const pick=(issue,targets=[from,to],extra={},denied=false)=>recoveryTarget(
        {applied:true,switcher:true,targets,...extra},"s",new Map([["s",{issue,at:Date.now()}],["t",denied?{issue:"revoked"}:null]]));
    for(const issue of ["revoked","expired","login"])assert.equal(pick(issue).target,to);
    for(const issue of ["network","timeout","denied","limited","switchTimeout","stale","mismatch","unknown"])assert.equal(pick(issue),undefined);
    for(const extra of [{busy:true},{applied:false},{switcher:false}])assert.equal(pick("login",undefined,extra),undefined);
    for(const targets of [[from],[from,{...to,local:false}],[{...from,active:false},to],[{...from,local:false},to],
        [from,to,{...to,key:"z",profile:"Backup"}],[from,{...to,waiting:true}]])assert.equal(pick("login",targets),undefined);
    assert.equal(pick("login",undefined,{},true),undefined);
    assert.ok(pick("login",[{...from,active:false,interrupted:true},to]));
    assert.equal(reason("refresh_token_invalidated"),"revoked");
    assert.equal(reason("empty refresh_token"),"login");
    assert.equal(reason("HTTP 403 forbidden: empty refresh_token"),"denied");
    assert.equal(reason("HTTP 429: please sign in"),"limited");
    assert.equal(copy("ru").continueDsm,"Продолжить через резервный профиль");
    assert.equal(copy("en").continueDsm,"Continue with backup profile");
});
test("launcher incident must belong to this runtime and account",t=>{
    const fs=require("node:fs"),path=require("node:path");
    const dir=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"handoff-recovery-"));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const now=Date.now();
    const write=(accountId,at)=>fs.writeFileSync(path.join(dir,"launcher.json"),JSON.stringify({accountId,runtimeId:"r",startedAt:now-50,
        updatedAt:now,authFailure:{at,issue:"revoked",accountId:"1"}}));
    write("1",now);assert.equal(runtime(dir,now).failure.issue,"revoked");
    write("2",now);assert.equal(runtime(dir,now).failure,null);
    write("1",now-1000);assert.equal(runtime(dir,now).failure,null);
});
