"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {EventEmitter}=require("node:events");
const {PassThrough}=require("node:stream");
const path=require("node:path"),fs=require("node:fs");
const {spawnSync}=require("node:child_process");
const {SessionWatch,parseFrame,watchCommand,classify}=require("../lib/sessionWatch");
const {present,SessionAlerts,aligned}=require("../lib/sessionView");
const {monitor}=require("../lib/sessionPanel");

function child(){
    const c=new EventEmitter();
    for(const name of ["stdin","stdout","stderr"])c[name]=new PassThrough();
    c.kill=()=>{c.exitCode=1;};
    c.hello=()=>c.stdout.write("HANDOFF_SESSION_V1\r\n");
    c.answer=(code="ready")=>c.stdout.write("HDS1 "+code+" 6 rdp\r\n");
    return c;
}
function setup(t){
    let now=100000;
    const history=[],children=[];
    const watch=new SessionWatch({watch(){const c=child();children.push(c);return c;}},v=>history.push(v),()=>now);
    t.after(()=>watch.dispose());
    watch.tick();
    const [c]=children;
    return {watch,history,children,c,step(ms,force=false){now+=ms;watch.tick(force);}};
}
test("a green desktop requires an exact WTS response for a positive session",()=>{
    assert.deepEqual(parseFrame("HDS1 ready 6 rdp"),{code:"ready",session:6,protocol:"rdp"});
    for(const text of ["HDS1 ready 0 rdp","HDS1 signedOut 1 console","HDS1 ready 1 console\nX","HDS1 disconnected 1 rdp",
        "HDS1 ready 4 cmd","HDS1 xyz 1 console","HDS1 signedOut 0 console","HDS1 ready 0002 other"])
        assert.equal(parseFrame(text),undefined,text);
    for(const code of ["disconnected","disconnectedLocked","locked","noShell","unknown","ambiguous"]){
        const id=["unknown","ambiguous"].includes(code)?0:5;
        assert.equal(present(parseFrame("HDS1 "+code+" "+id+" other")).tone,"warn",code);
    }
    for(const code of ["signedOut","access","offline"])assert.equal(present({code}).tone,"bad");
    assert.equal(present({code:"ready"}).tone,"good");
    assert.equal(present({code:"<script>"}).tone,"warn");
    assert.match(present({code:"offline",last:10,at:4000}).meta,/Последний ответ/);
});
test("another unlocked session cannot turn an already running Codex session green",()=>{
    const v=parseFrame("HDS1 ready 6 rdp");
    assert.equal(aligned(v,6),v);
    assert.equal(aligned(v,undefined),v);
    const problem=present(aligned(v,9));
    assert.equal(problem.tone,"warn");
    assert.match(problem.detail,/№ 9/);
    assert.match(problem.summary,/№ 6/);
});
test("fragmented frames, single outstanding poll, immediate refresh and disposal",t=>{
    const {watch,c,step,children,history}=setup(t);
    step(1000,true);
    assert.equal(children.length,1);
    c.stdout.write("HANDOFF_SESS");c.stdout.write("ION_V1\n");
    step(5000,true);
    assert.equal(c.stdin.read().toString(),"?");
    c.stdout.write("HDS1 rea");
    assert.equal(history.length,0);
    c.stdout.write("dy 6 rdp\r\n");
    step(4999);
    assert.equal(c.stdin.read(),null);
    step(1);
    assert.equal(c.stdin.read().toString(),"?");
    c.answer("locked");
    step(1,true);
    c.answer();
    watch.dispose();step(50000,true);c.answer("locked");
    assert.deepEqual(history.map(s=>s.code),["ready","locked","ready"]);
    assert.equal(c.stdin.writableEnded,true);
    assert.equal(children.length,1);
});
test("timeout removes green, late samples cannot restore it, and retry backs off",t=>{
    const {watch,c,step,children}=setup(t);
    c.hello();c.answer();step(5000);step(6600);
    assert.equal(watch.current.code,"offline");
    assert.equal(watch.current.last,100000);
    c.answer();step(1999);
    assert.equal(children.length,1);
    step(1);const next=children[1];
    c.emit("close");next.hello();next.answer("locked");
    assert.equal(watch.current.code,"locked");
    next.stdout.write("garbage\n");
    assert.notEqual(watch.current.code,"ready");
});
test("sleep, clock rollback and oversized frames invalidate observations",t=>{
    const {watch,c,children,step}=setup(t);
    c.hello();c.answer();
    step(20000);
    assert.equal(watch.current.code,"checking");
    assert.equal(c.stdin.writableEnded,true);
    children[1].hello();children[1].answer();step(-1001);
    assert.equal(watch.current.code,"checking");
    children[2].stdout.write("x".repeat(300));
    assert.equal(watch.current.code,"unknown");
});
test("old servers, wrong identity and network failures have separate states",t=>{
    const {watch,c,step,children}=setup(t);
    c.stderr.write("HANDOFF_DESKTOP_UPDATE");c.emit("close");
    assert.equal(watch.current.code,"update");
    step(30000);assert.equal(children.length,1);
    step(1,true);children[1].stderr.write("Permission denied");children[1].emit("close");
    assert.equal(watch.current.code,"access");
    assert.equal(classify("HANDOFF_USER",false),"access");
    assert.equal(classify("Connection timed out",false),"offline");
    assert.equal(classify("",true),"unknown");
    const legacy=new SessionWatch({watch:()=>null},()=>{});
    legacy.tick();assert.equal(legacy.current.code,"unsupported");legacy.dispose();
});
test("status-only command verifies the peer and never starts Codex",()=>{
    const script=Buffer.from(watchCommand({host:"lab",user:"alice",machine:"LAB-1"}).split(" ").at(-1),"base64").toString("utf16le");
    assert.match(script,/HANDOFF_MACHINE/);assert.match(script,/HANDOFF_USER/);
    assert.match(script,/0\.8\.0/);assert.match(script,/HandoffRelay\.exe/);
    assert.match(script,/--watch$/);
    assert.doesNotMatch(script,/accounts\.json|auth\.json|app-server|codex\.exe|Schedule\.Service/);
    assert.throws(()=>watchCommand({host:"lab",user:"';exit"}));
});
test("alerts ignore transient outages, deduplicate a lock and announce recovery once",()=>{
    const a=new SessionAlerts(),feed=(code,ts,on=true)=>a.observe({code},on,ts);
    assert.equal(feed("ready",0),undefined);
    assert.equal(feed("offline",10),undefined);
    assert.equal(feed("ready",1700),undefined);
    assert.equal(feed("locked",2000),undefined);
    assert.equal(feed("locked",6000),"warn");
    assert.equal(feed("disconnectedLocked",40000),undefined);
    assert.equal(feed("checking",45000),undefined);
    assert.equal(feed("locked",48000),undefined);
    assert.equal(feed("locked",58000),undefined);
    assert.equal(feed("ready",61000),"restored");
    assert.equal(feed("ready",71000),undefined);
    assert.equal(feed("offline",80000,false),undefined);
    assert.equal(feed("offline",90000,false),undefined);
    assert.equal(feed("ready",95000),undefined);
});
test("panel refresh uses only status channels and stops monitoring when launcher changes",async t=>{
    let focus,pick,accept,hide,selected,allowed=true,current=true;
    const button={},events=[],c=child();
    const vscode={ThemeColor:class{},ThemeIcon:class{},ConfigurationTarget:{Global:1},
        workspace:{isTrusted:true,getConfiguration:()=>({get:()=>allowed,update:async(k,v)=>{allowed=v;}})},
        window:{onDidChangeWindowState(fn){focus=fn;return {dispose(){}};},createQuickPick(){
            return pick={activeItems:[],selectedItems:[],onDidAccept:f=>accept=f,onDidHide:f=>hide=f,hide:()=>hide(),show(){},dispose(){}};
        }}};
    const m=monitor(vscode,button,{changed:(h,v)=>events.push(v),column:()=>0,select:h=>selected=h,report:e=>{throw e;}});
    t.after(()=>m.dispose());
    const row={name:"PC",id:"a",spec:{watch:()=>c,start:()=>assert.fail("should not start a chat")}};
    m.start({assertCurrent(){if(!current)throw Error();}},[row]);
    c.hello();c.answer();
    m.show();
    assert.match(button.text,/1\/1/);
    assert.match(pick.items[0].description,/RDP/);
    pick.activeItems=[pick.items[2]];await accept();
    assert.equal(allowed,false);
    pick.activeItems=[pick.items[1]];await accept();
    assert.equal(c.stdin.readableLength,2);
    assert.equal(c.stdin.read(2).toString(),"??");
    c.answer("locked");focus({focused:true});
    assert.match(button.text,/0\/1/);
    assert.equal(pick.activeItems[0].key,"refresh");
    pick.activeItems=[pick.items[0]];await accept();assert.equal(selected,row);
    current=false;focus({focused:true});
    assert.equal(events.at(-1).icon,"refresh");
    assert.equal(c.stdin.writableEnded,true);
    assert.doesNotMatch(button.tooltip,/Доступен · RDP/);
});
const exe=path.resolve(__dirname,"../assets/HandoffRelay.exe");
test("installed monitor protocol emits one bounded sample per question mark and stops on invalid bytes",
    {skip:process.platform!=="win32"||!fs.existsSync(exe)},t=>{
    const r=spawnSync(exe,["--watch-local"],{input:"??x?",encoding:"utf8",timeout:6000,windowsHide:true});
    if(r.status===2)return t.skip("No interactive session");
    assert.equal(r.status,0,r.stderr);
    const lines=r.stdout.trim().split(/\r?\n/);
    assert.equal(lines.shift(),"HANDOFF_SESSION_V1");
    assert.equal(lines.length,2);
    for(const line of lines)assert.ok(parseFrame(line));
});
