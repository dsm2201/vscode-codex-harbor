"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {createHash}=require("node:crypto");
const {MobileProxy,targets,address,configure,command}=require("../lib/mobileProxy");

const peer={ID:"peer-1",DNSName:"harbor.example.ts.net.",Online:true};
const origin="https://harbor.example.ts.net:18443";
const network=()=>({BackendState:"Running",CurrentTailnet:{MagicDNSSuffix:"example.ts.net"},
    Self:{ID:"desktop-1",DNSName:"pc.example.ts.net.",Online:true},Peer:{key:{...peer}}});
function fixture(t){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-proxy-"));
    const f={dir,allowed:true,info:network(),lookups:0,opened:0,closed:0,calls:[],state:"present"};
    const service=f.service=new MobileProxy({dir,allowed:()=>f.allowed,
        network:async()=>{f.lookups++;return f.info;},
        native:async(op,value)=>{
            f.calls.push(op);
            if(op==="proxy-check"){assert.equal(value,origin);return f.state;}
            assert.equal(op,"proxy-add");
            const bytes=fs.readFileSync(service.file);
            assert.equal(value,origin+"\n"+createHash("sha256").update(bytes).digest("hex").toUpperCase());
            f.state="present";return "added";
        },
        watch:(url,event,exit)=>{
            assert.equal(url,origin);f.opened++;f.event=event;f.exit=exit;
            return ()=>{f.closed++;exit();};
        }});
    f.target=targets(f.info).find(t=>t.id===peer.ID);
    t.after(()=>{service.dispose();fs.rmSync(dir,{recursive:true,force:true});});
    return f;
}
test("mobile proxy is off by default, untrusted workspaces and cancelled invitations cannot enable it",async t=>{
    const f=fixture(t),s=f.service.start();
    assert.equal(await s.check(),"disabled");assert.equal(f.lookups,0);
    assert.equal(f.opened,0);assert.deepEqual(f.calls,[]);
    const ui={showQuickPick:async rows=>rows.at(-1),showWarningMessage:async(_message,options)=>{
        assert.ok(options.modal);assert.ok(options.detail.includes(origin));return undefined;
    }};
    await configure(ui,s);
    assert.equal(s.current(),undefined);assert.deepEqual(f.calls,[]);
    f.allowed=false;
    assert.equal(await s.enable(f.target),"changed");
    assert.equal(fs.existsSync(s.file),false);
});
test("selection requires the exact private MagicDNS suffix and unique peer identity",()=>{
    const info=network();
    assert.equal(address(targets(info)[1].name),origin);
    for(const bad of ["*.example.ts.net","example.ts.net","evil.ts.net","x.example.ts.net:123",
        "x.example.ts.net/q#secret","x.example.ts.net;*","x.example.ts.net.evil","x.y.example.ts.net",
        "x-.example.ts.net","x.\nexample.ts.net","127.0.0.1","https://x.example.ts.net"]){
        assert.equal(targets({...info,Peer:{key:{...peer,DNSName:bad}}}).length,1,bad);
    }
    assert.equal(targets({...info,Peer:{a:peer,b:{...peer,ID:"other"}}}).length,1);
    assert.deepEqual(targets({...info,BackendState:"Stopped"}),[]);
    assert.deepEqual(targets({...info,CurrentTailnet:null}),[]);
});
test("enable pins the user selection, checks again on consent and never stores the full status",async t=>{
    const f=fixture(t),s=f.service;
    const showQuickPick=async rows=>rows.at(-1);
    const consent={showQuickPick,showInformationMessage(){},showWarningMessage:async(_m,_o,yes)=>yes};
    await configure({...consent,showWarningMessage:async(_m,_o,yes)=>{f.info.Peer.key.ID="replacement";return yes;}},s);
    assert.equal(s.current(),undefined);
    f.info=network();f.info.private="private";
    await configure(consent,s);
    assert.deepEqual(f.calls,["proxy-check"]);assert.equal(s.current().id,peer.ID);
    assert.ok(!fs.readFileSync(s.file,"utf8").includes("private"));
    assert.equal(await s.enable(f.target),"changed");
    await configure(consent,s);
    assert.equal(s.current(),undefined);
    assert.deepEqual(f.calls,["proxy-check"]);
});
test("reconnect event coalesces concurrent readers and one exact append restores a lost rule",async t=>{
    const f=fixture(t),s=f.service.start();
    assert.equal(await s.enable(f.target),"present");
    s.sync();assert.equal(f.opened,1);
    f.event("present");f.event("off");f.event("auto");
    assert.equal(f.lookups,2);
    f.state="missing";f.event("missing");f.event("missing");
    assert.deepEqual(await Promise.all([s.check(),s.check()]),["added","added"]);
    assert.equal(await s.check(),"present");
    assert.deepEqual(f.calls,["proxy-check","proxy-check","proxy-add","proxy-check"]);
    assert.equal(s.disable(s.current()),"disabled");assert.equal(f.closed,1);
    f.event("missing");assert.equal(await s.check(),"disabled");
    assert.equal(f.calls.length,4);
});
test("no write after a peer, DNS, tailnet or client change, or while offline",async t=>{
    const f=fixture(t),s=f.service;
    await s.enable(f.target);f.state="missing";
    for(const mutate of [n=>n.Self.ID="other",n=>n.Peer.key.ID="other",n=>n.Peer.key.DNSName="new.example.ts.net.",
        n=>n.CurrentTailnet.MagicDNSSuffix="other.ts.net",n=>n.Peer={},n=>n.BackendState="Stopped"]){
        f.info=network();mutate(f.info);assert.equal(await s.check(),"network");
    }
    f.info=network();f.info.Peer.key.Online=false;
    assert.equal(await s.check(),"offline");
    s.network=async()=>{throw Error("private");};
    assert.equal(await s.check(),"unavailable");assert.ok(!f.calls.includes("proxy-add"));
});
test("PAC, policy, disabled proxy and conflicting changes never lead to a write",async t=>{
    const f=fixture(t),s=f.service;
    await s.enable(f.target);
    for(const state of ["off","auto","policy","changed","unavailable"]){
        f.state=state;assert.equal(await s.check(),state);
    }
    assert.equal(f.lookups,2);assert.ok(!f.calls.includes("proxy-add"));
});
test("disabling, closing or loss of trust during network lookup cancels a stale repair",async t=>{
    for(const stop of [s=>s.disable(s.current()),s=>s.dispose(),(_s,f)=>f.allowed=false]){
        const f=fixture(t),s=f.service.start();
        await s.enable(f.target);f.state="missing";
        s.network=async()=>{stop(s,f);return f.info;};
        assert.equal(await s.check(),"changed");
        assert.ok(!f.calls.includes("proxy-add"));
    }
});
test("settings are per device and stale UI actions cannot undo a new consent",async t=>{
    const f=fixture(t),s=f.service.start();
    await s.enable(f.target);const previous=s.current();
    s.disable(previous);await s.enable(f.target);
    assert.equal(s.disable(previous),"changed");
    f.exit();s.sync();assert.equal(f.opened,2);
    s.retry=0;s.sync();assert.equal(f.opened,3);
    fs.writeFileSync(s.file,JSON.stringify({...previous,format:1,name:"*.example.ts.net"}));
    assert.equal(await s.check(),"unavailable");assert.ok(!f.calls.includes("proxy-add"));
});
test("Windows helper rejects broad rules and malformed permits without changing Windows",{
    skip:process.platform!=="win32"||!fs.existsSync(path.resolve(__dirname,"../assets/HarborTray.exe"))
},async()=>{
    const service=new MobileProxy();
    for(const rule of ["*.ts.net","https://*.example.ts.net:18443",origin+";*",origin+"/","http://test.example.ts.net:18443",origin.replace("18443","443")])
        await assert.rejects(service.native("proxy-check",rule));
    assert.equal(await service.native("proxy-add",origin+"\ninvalid"),"invalid");
    assert.ok(["off","policy","auto","changed","missing","present","unavailable"].includes(await service.native("proxy-check",origin)));
});
test("the proxy command is available outside Desk without enabling mobile access",()=>{
    const entry=require("../package.json").contributes.commands.find(row=>row.command===command);
    assert.equal(entry.enablement,"isWindows && isWorkspaceTrusted");
    for(const name of ["package.nls.json","package.nls.ru.json"])
        assert.ok(require("../"+name)[entry.title.slice(1,-1)]);
});
