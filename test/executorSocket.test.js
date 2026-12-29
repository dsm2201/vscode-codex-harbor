"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {PassThrough}=require("node:stream");
const {EventEmitter,once}=require("node:events");
const {adapter,encode,decode,accepts}=require("../lib/executorSocket");
const WS=require("ws");
function stub(){
    return Object.assign(new EventEmitter(),{
        stdin:new PassThrough(),stdout:new PassThrough(),exitCode:0,
        kill(){assert.fail("Unexpected process termination");}
    });
}
test("executor framing preserves UTF-8 and binary data inside JSON, rejects line injection",()=>{
    const source=JSON.stringify({id:9,text:"Привет\n\n🌊",data:Buffer.alloc(500000).toString("base64")});
    const frame=encode(source);
    assert.ok(/^J[A-Za-z0-9+/=]+\n$/.test(frame));
    assert.equal(decode(frame.trim()).toString(),source);
    for(const text of ["{}\n{}","x","{}\r",""])assert.throws(()=>encode(text));
    assert.throws(()=>decode("keep"));
    assert.throws(()=>decode("J"+Buffer.from("{}\n{}").toString("base64")));
});
test("local WebSocket requires its unique bearer token, permits a single client and closes with SSH",{timeout:8000},async t=>{
    const child=stub(),pending=adapter(child);
    child.stdout.write("HARBOR_EXEC_STDIO_1\r\n");
    const s=await pending;
    t.after(()=>s.stop());
    assert.match(s.url,/^ws:\/\/127\.0\.0\.1:\d+$/);
    const headers={authorization:"Bearer "+s.token};
    assert.equal(accepts({headers,url:"/other"},s.token),false);
    async function rejected(opts){
        const ws=new WS(s.url,opts);
        const err=await new Promise(resolve=>ws.once("error",resolve));
        assert.match(err.message,/401/);
    }
    await rejected({});
    await rejected({headers:{authorization:"Bearer wrong"}});
    await rejected({headers,origin:"https://example.invalid"});
    const ws=new WS(s.url,{headers});
    await once(ws,"open");
    await rejected({headers});
    const request=JSON.stringify({id:1,method:"environment/info"}),write=once(child.stdin,"data");
    ws.send(request);
    assert.equal(String((await write)[0]),encode(request));
    const reply=JSON.stringify({id:1,result:{folder:"проекты"}});
    const read=once(ws,"message");child.stdout.write(encode(reply));
    const [data,binary]=await read;
    assert.equal(data.toString(),reply);assert.equal(binary,false);
    const closed=once(ws,"close");
    child.emit("exit",1);
    await closed;
    assert.equal(s.alive,false);assert.equal(child.stdin.writable,false);
});
test("an old or incompatible executor never becomes ready",async()=>{
    const child=stub(),pending=adapter(child);
    child.stdout.write("HARBOR_EXEC_READY\n");
    await assert.rejects(pending,/tunnel/);
    assert.equal(child.stdin.writable,false);
});
