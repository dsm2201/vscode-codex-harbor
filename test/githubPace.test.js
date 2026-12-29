"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {pace,limit,response,slot,gitFailure}=require("../lib/githubPace");
const {execFile}=require("node:child_process");
const exec=require("node:util").promisify(execFile);
function fake(t){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"pace-"));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    let time=1700000000000;
    const clock=()=>time,tick=ms=>{time+=ms;};
    return {dir,clock,tick,send:(action,kind="read")=>pace(dir,kind,action,{clock,wait:tick,host:""}),
        state:()=>JSON.parse(fs.readFileSync(path.join(dir,"github-pace.json")))};
}
test("roles have different slots and never schedule in the past",()=>{
    for(const n of [0,10,1100,2200,3456,30000000]){
        const v=["work-a","work-b","work-c"].map(h=>slot(n,h)).sort((a,b)=>a-b);
        assert.ok(v[0]>=n&&v[2]<n+3300);assert.equal(v[1]-v[0],1100);assert.equal(v[2]-v[1],1100);
    }
});
test("retry-after, reset, date, ordinary 403 and Git error classification",()=>{
    const now=1700000000000;
    assert.equal(limit(403,{},"Resource not accessible",now),undefined);
    assert.throws(()=>response(403,{},"denied"),e=>!e.limit&&e.message==="github-403");
    assert.equal(limit(429,{"retry-after":"31"},"",now).until,now+32000);
    assert.equal(limit(403,{"retry-after":new Date(now+14000).toUTCString()},"",now).until,now+15000);
    assert.equal(limit(403,{"x-ratelimit-remaining":"0","x-ratelimit-reset":"1700000750","retry-after":"30"},"",now).until,now+751000);
    assert.ok(limit(200,{"x-ratelimit-remaining":"0"}));
    assert.throws(()=>gitFailure("fatal: The requested URL returned error: 429"),/github-rate-limit/);
    assert.throws(()=>gitFailure("fatal: The requested URL returned error: 403"),/github-403/);
});
test("cooldown survives callers, does not retry POST, normal requests wait and secrets stay out",async t=>{
    const f=fake(t);
    let writes=0;
    const post=()=>f.send(()=>{writes++;response(403,{},"You have created too many repositories, too quickly. SECRET",f.clock());},"create");
    await assert.rejects(post(),e=>e.retryAt===f.clock()+3600000);
    await assert.rejects(post(),/github-create-limit/);
    assert.equal(writes,1);
    const start=f.clock();
    assert.equal(await f.send(()=>99),99);assert.equal(f.clock()-start,1500);
    assert.ok(!JSON.stringify(f.state()).includes("SECRET"));
});
test("fallback doubles after repeated secondary rate limits and prevents all callers",async t=>{
    const f=fake(t);
    for(const delay of [60000,120000,240000]){
        await assert.rejects(f.send(()=>response(403,{},"secondary rate limit",f.clock())),e=>e.retryAt===f.clock()+delay);
        await assert.rejects(f.send(()=>assert.fail("no request"),"push"),/github-rate-limit/);
        f.tick(delay);
    }
    assert.equal(await f.send(()=>12),12);
});
test("successful last request arms pause for the next job, expired dead lock is recovered",async t=>{
    const f=fake(t);
    const lock=path.join(f.dir,"github-pace.lock");fs.mkdirSync(lock);
    fs.utimesSync(lock,new Date(0),new Date(0));
    await f.send(pause=>pause(limit(200,{"x-ratelimit-remaining":"0","x-ratelimit-reset":"1700000120"},"",f.clock())));
    await assert.rejects(f.send(()=>assert.fail()),e=>e.retryAt===1700000121000);
});
test("two independent node processes share one local queue, even after a slow operation",async t=>{
    const f=fake(t),mod=require.resolve("../lib/githubPace");
    const code="require(process.argv[1]).pace(process.argv[2],'push',async()=>{const a=Date.now();await new Promise(r=>setTimeout(r,150));console.log(JSON.stringify([a,Date.now()]))})";
    const times=(await Promise.all([0,1].map(()=>exec(process.execPath,["-e",code,mod,f.dir],{windowsHide:true}))))
        .map(r=>JSON.parse(r.stdout)).sort((a,b)=>a[0]-b[0]);
    assert.ok(times[1][0]>times[0][1]&&times[1][0]-times[0][0]>=1400);
});
