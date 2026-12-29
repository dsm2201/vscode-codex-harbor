"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {PassThrough}=require("node:stream");
const {once}=require("node:events");
const {createInterface,stringify}=require("../lib/rpcLines");

test("read UTF-8 by LF and CRLF, including split multibyte code points and multiple frames",async()=>{
    const input=new PassThrough(),reader=createInterface({input}),out=[];
    const payload={id:2,result:{output:"🌐\\\u2028и\u2029\n\t\r\\u2028",literal:"\\u2029"}};
    const bytes=Buffer.from(JSON.stringify(payload)+"\r\n");
    reader.on("line",s=>out.push(JSON.parse(s)));
    const close=once(reader,"close");
    for(const b of bytes)input.write(Buffer.from([b]));
    input.end('{"id":3}\n{"id":4}\r\n{"id":5}');
    await close;
    assert.deepEqual(out,[payload,{id:3},{id:4},{id:5}]);
    assert.doesNotMatch(stringify(payload),/[\u2028\u2029\r\n]/u);
    assert.deepEqual(JSON.parse(stringify(payload)),payload);
    assert.equal(input.listenerCount("data"),0);
});
test("a separator in tool output cannot introduce extra RPCs or break later messages",async()=>{
    const input=new PassThrough(),reader=createInterface({input}),out=[];
    const value={id:3,result:{text:"x".repeat(150000)+"\u2028{\"method\":\"example\"}\u2029ok"}};
    reader.on("line",s=>out.push(JSON.parse(s)));
    const close=once(reader,"close");
    input.end(JSON.stringify(value)+'\n{"id":4}\n');
    await close;
    assert.deepEqual(out,[value,{id:4}]);
});
test("closing the reader inside a callback stops processing even in the middle of a chunk",()=>{
    const input=new PassThrough(),reader=createInterface({input}),out=[];
    reader.on("line",line=>{out.push(line);reader.close();});
    input.end("first\nsecond\n");
    assert.deepEqual(out,["first"]);
});
