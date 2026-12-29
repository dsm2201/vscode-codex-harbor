"use strict";
// Codex app-server speaks WebSocket. Codex exec-server also speaks JSON Lines
// on stdin/stdout. Only this one authenticated local client may use the adapter.
const path=require("node:path"),fs=require("node:fs"),crypto=require("node:crypto");
const {createInterface}=require("node:readline");
const {once}=require("node:events");
const files=["LICENSE","index.js",...["buffer-util","constants","event-target","extension","limiter","permessage-deflate",
    "receiver","sender","stream","subprotocol","validation","websocket-server","websocket"].map(f=>"lib/"+f+".js")];
const limit=64*1024*1024;
const ready="HARBOR_EXEC_STDIO_1";
function library(){
    const bundled=path.join(__dirname,"ws","index.js");
    if(fs.existsSync(bundled))return require(bundled);
    // Development checkout, before the VSIX build.
    return require("ws");
}
function encode(message){
    if(!message||message.length>limit)throw Error("frame");
    const data=Buffer.from(message);
    if(data.length>limit||data.includes(10)||data.includes(13)||data[0]!==123)throw Error("frame");
    return "J"+data.toString("base64")+"\n";
}
function decode(line){
    if(!line.startsWith("J")||line.length>Math.ceil(limit/3)*4+1)throw Error("frame");
    const data=Buffer.from(line.slice(1),"base64");
    if(data[0]!==123||data.length>limit||data.includes(10)||data.includes(13))throw Error("frame");
    return data;
}
function accepts(req,token){
    if(req.url!=="/"||req.headers.origin!==undefined)return false;
    const value=Buffer.from(req.headers.authorization||""),expected=Buffer.from("Bearer "+token);
    return value.length===expected.length&&crypto.timingSafeEqual(value,expected);
}
async function adapter(child){
    const session={id:"harbor-"+crypto.randomBytes(12).toString("hex"),token:crypto.randomBytes(32).toString("hex"),child,alive:true};
    let listener,socket,connected=false,resolveReady,rejectReady;
    const boot=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
    const stop=session.stop=()=>{
        if(!session.alive)return;
        session.alive=false;
        clearInterval(beat);clearTimeout(deadline);
        rejectReady(Error("tunnel"));
        socket?.terminate();listener?.close();
        child.stdin.end();
        setTimeout(()=>{if(child.exitCode==null&&child.signalCode==null)child.kill();},1500).unref();
    };
    const beat=setInterval(()=>{if(child.stdin.writable)child.stdin.write("keep\n");},15000).unref();
    const deadline=setTimeout(stop,18000);
    child.once("error",stop);child.once("exit",stop);
    child.stdin.on("error",stop);child.stdout.on("error",stop);
    const input=createInterface({input:child.stdout,crlfDelay:Infinity});
    input.on("error",stop).on("close",stop).on("line",line=>{
        try{
            if(!connected){
                if(line!==ready)return stop();
                connected=true;resolveReady();return;
            }
            if(!socket||socket.readyState!==1||socket.bufferedAmount>limit)return stop();
            socket.send(decode(line),{binary:false},err=>{if(err)stop();});
        }catch{stop();}
    });
    try{
        await boot;
        const {WebSocketServer}=library();
        // Let the OS choose and bind the local port in the same step. The token
        // is supplied to app-server in process memory, never to the SSH command.
        listener=new WebSocketServer({host:"127.0.0.1",port:0,perMessageDeflate:false,maxPayload:limit,
            verifyClient:({req})=>session.alive&&!socket&&accepts(req,session.token)});
        listener.on("error",stop);
        listener.on("connection",ws=>{
            if(socket||!session.alive)return ws.terminate();
            socket=ws;
            ws.on("close",stop).on("error",stop);
            ws.on("message",data=>{
                try{
                    if(!child.stdin.write(encode(data))){
                        ws.pause();child.stdin.once("drain",()=>ws.resume());
                    }
                }catch{stop();}
            });
        });
        await once(listener,"listening");
        clearTimeout(deadline);
        if(!session.alive)throw Error("tunnel");
        session.url="ws://127.0.0.1:"+listener.address().port;
        return session;
    }catch{stop();throw Error("tunnel");}
}
// Remote endpoint. Only exec-server's JSON protocol is accepted here. No
// listening endpoint, arbitrary executable, forwarded port or network target.
function serveStdio(child){
    let last=Date.now();
    const close=()=>{if(child.exitCode===null)child.kill();};
    child.on("error",()=>process.exit(1));child.on("exit",()=>process.exit(0));
    child.once("spawn",()=>process.stdout.write(ready+"\n"));
    process.on("exit",close);
    for(const io of [child.stdin,child.stdout,process.stdin,process.stdout])io.on("error",close);
    const input=createInterface({input:process.stdin,crlfDelay:Infinity});
    const output=createInterface({input:child.stdout,crlfDelay:Infinity});
    input.on("error",close).on("close",close).on("line",line=>{
        last=Date.now();
        if(line==="keep")return;
        try{
            if(!child.stdin.write(decode(line).toString("utf8")+"\n")){
                input.pause();child.stdin.once("drain",()=>input.resume());
            }
        }catch{close();}
    });
    output.on("error",close).on("line",line=>{
        try{
            if(!process.stdout.write(encode(line))){
                output.pause();process.stdout.once("drain",()=>output.resume());
            }
        }catch{close();}
    });
    setInterval(()=>{if(Date.now()-last>65000)close();},5000).unref();
}
module.exports={adapter,serveStdio,files,accepts,encode,decode};
