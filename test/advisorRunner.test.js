"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),{EventEmitter}=require("node:events");
const {PassThrough}=require("node:stream");
const {run}=require("../lib/advisorRunner");

const result={answer:"Проверено",sources:[],proposals:[]};
const completed={type:"turn.completed"};
const reply={type:"item.completed",item:{type:"agent_message",text:JSON.stringify(result)}};
const events=rows=>rows.map(x=>JSON.stringify(x)).join("\n");
function stub(t){
    const c=new EventEmitter();
    let closed=false;
    const finish=code=>{
        if(closed)return;
        closed=true;
        c.stderr.end();
        c.stdout.end(()=>setImmediate(()=>c.emit("close",code)));
    };
    c.stdin=new PassThrough();c.stdout=new PassThrough();c.stderr=new PassThrough();
    c.kill=()=>{c.killed=true;finish(null);};
    c.launch=(file,argv,opts)=>{c.info={file,argv,...opts};return c;};
    c.end=(raw,code=0)=>{c.stdout.write(raw);finish(code);};
    t.after(()=>finish(null));
    return c;
}
const params={choice:{model:"demo",effort:"medium"},home:process.cwd(),prompt:"Только тест, без инструментов."};
test("AI runs once, receives only stdin, selected profile and a guarded schema in a scratch directory",async t=>{
    const child=stub(t);
    const p=run(params,child.launch,"codex-test");
    const {cwd,argv,env,file,windowsHide,shell}=child.info;
    assert.equal(file,"codex-test");
    assert.equal(shell,false);
    assert.ok(windowsHide&&!argv.join(" ").includes(params.prompt));
    assert.equal(env.CODEX_HOME,params.home);
    assert.ok(!env.OPENAI_API_KEY&&!env.NODE_OPTIONS&&!env.GITHUB_TOKEN);
    assert.notEqual(cwd,params.home);
    assert.deepEqual(fs.readdirSync(cwd),["output.json"]);
    assert.equal(child.stdin.read().toString(),params.prompt);
    assert.equal(argv[argv.indexOf("--sandbox")+1],"read-only");
    assert.equal(argv[argv.indexOf("--web-search")+1],"disabled");
    for(const arg of ["--ephemeral","--ignore-user-config","--no-read-memories","--no-subagents","--output-schema"])
        assert.ok(argv.includes(arg));
    for(const feature of ["shell_tool","unified_exec","apps","plugins","hooks","computer_use","code_mode"])
        assert.equal(argv[argv.indexOf(feature)-1],"--disable");
    const bytes=Buffer.from(events([{type:"item.completed",item:{type:"error",message:"Code Mode is unavailable because code-mode host is disabled."}},
        {type:"turn.started"},reply,completed]));
    for(const ch of bytes)child.stdout.write(Buffer.from([ch]));
    child.end("");
    assert.deepEqual(await p,result);
    assert.ok(!fs.existsSync(cwd));
});
test("no partial answer on an interrupted, oversized, malformed or unexpected tool response",async t=>{
    for(const input of [events([reply]),events([{type:"turn.failed"},reply,completed]),"{broken\n",
        events([{type:"item.started",item:{type:"command_execution"}},reply,completed]),
        events([{type:"item.completed",item:{type:"error",message:"private details"}},reply,completed])," ".repeat(524289)]){
        const child=stub(t);
        const waiting=run(params,child.launch,"codex-test");
        child.end(input);
        await assert.rejects(waiting,/^Error: response$/);
        assert.equal(fs.existsSync(child.info.cwd),false);
    }
    const controller=new AbortController(),child=stub(t);
    const pending=run({...params,signal:controller.signal},child.launch,"codex-test");
    controller.abort();
    await assert.rejects(pending);
    assert.ok(child.killed);
    assert.throws(()=>run({...params,signal:controller.signal},()=>assert.fail(),"codex-test"),/unavailable/);
    await assert.rejects(run(params,()=>{throw Error("private details");},"codex-test"),/^Error: launch$/);
});
