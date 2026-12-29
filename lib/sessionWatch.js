"use strict";
const path=require("node:path");
const {spawn}=require("node:child_process");
const {peer}=require("./model");
const {sshExe,options,ps64}=require("./transport");

const POLL=5000,STARTUP=12000,REPLY=6500,STALE=13000;
const codes=new Set(["ready","locked","disconnected","disconnectedLocked","signedOut","ambiguous","noShell","unknown"]);

function parseFrame(line){
    const m=/^HDS1 ([a-zA-Z]+) (0|[1-9]\d{0,8}) (console|rdp|other)$/.exec(line);
    if(!m||!codes.has(m[1]))return;
    const [,code,id,protocol]=m;
    const hasSession=!["unknown","ambiguous","signedOut"].includes(code);
    if(hasSession!==(id!=="0")||((!hasSession||code.startsWith("disconnected"))&&protocol!=="other"))return;
    return {code,session:Number(id),protocol};
}

function watchCommand(raw){
    const {machine,user,serverKey}=peer(raw);
    // Managed keys run their fixed command and support only this literal token.
    if(serverKey)return "handoff-session-v1";
    const source=[
        "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'",
        machine?"if($env:COMPUTERNAME -ne '"+machine+"'){throw 'HANDOFF_MACHINE'}":"",
        user&&!user.includes("@")?"if($env:USERNAME -ne '"+user+"'){throw 'HANDOFF_USER'}":"",
        "$d=Join-Path $env:USERPROFILE '.vscode\\extensions'",
        "$v=@((Get-Content -LiteralPath (Join-Path $d 'extensions.json') -Raw -Encoding UTF8|ConvertFrom-Json)|Where-Object {$_.identifier.id -in 'dsm2201.codex-handoff','dsm2201.codex-handoff-split'})",
        "if($v.Count -ne 1 -or $v[0].relativeLocation -notmatch '^dsm2201\\.codex-handoff(?:-split)?-(\\d+\\.\\d+\\.\\d+)$' -or [version]$Matches[1] -lt [version]'0.8.0'){throw 'HANDOFF_DESKTOP_UPDATE'}",
        "$tool=Join-Path $d ($v[0].relativeLocation+'\\assets\\HandoffRelay.exe')",
        "if(!(Test-Path -LiteralPath $tool -PathType Leaf)){throw 'HANDOFF_DESKTOP_UPDATE'}",
        "& $tool --watch"
    ].filter(Boolean).join("\n");
    return "powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand "+ps64(source);
}
function remoteWatch(raw,dir){
    const p=peer(raw);
    return spawn(sshExe,[...options(p,dir),watchCommand(p)],{windowsHide:true});
}
function localWatch(){
    return spawn(path.resolve(__dirname,"../assets/HandoffRelay.exe"),["--watch-local"],{windowsHide:true});
}
function classify(err,local){
    const msg=String(err||"");
    if(/HANDOFF_DESKTOP_UPDATE|HANDOFF_DESKTOP_READY|ENOENT/.test(msg))return "update";
    if(/HANDOFF_MACHINE|HANDOFF_USER|host key verification|REMOTE HOST IDENTIFICATION|permission denied|no such identity/i.test(msg))return "access";
    return local?"unknown":"offline";
}

// One bounded, request/response-only stream per device. A dropped sample cannot
// keep a previous green indicator alive, nor can a late response undo a timeout.
class SessionWatch {
    constructor(spec,change,now=Date.now){
        this.spec=spec;
        this.change=change;
        this.now=now;
        this.current={code:"checking"};
        this.attempt=0;
        this.next=0;
    }
    set(value){
        const previous=this.current;
        this.current=value;
        this.change(value,previous);
    }
    stop(){
        const c=this.child;
        this.child=null;
        this.pending=null;
        if(!c)return;
        c.stdin.end();
        if(c.exitCode==null&&c.signalCode==null){
            const timer=setTimeout(()=>{if(c.exitCode==null&&c.signalCode==null)c.kill();},1400);
            timer.unref();
            c.once("close",()=>clearTimeout(timer));
        }
    }
    dispose(){this.disposed=true;this.stop();}
    failed(code){
        if(this.disposed)return;
        this.stop();
        const at=this.now();
        const delay=["update","access"].includes(code)?60000:Math.min(30000,2000*Math.pow(2,Math.min(this.attempt,4)));
        this.attempt++;
        this.next=at+delay;
        this.set({code,at,last:this.current.last});
    }
    tick(force=false){
        if(this.disposed)return;
        const now=this.now();
        if(this.current.last&&this.current.last===this.current.at&&
            (now-this.current.at>STALE||now<this.current.at)){
            this.stop();
            this.set({code:"checking",last:this.current.last});
            force=true;
        }
        if(this.pending){
            if(now>this.pending.until||now<this.pending.from)this.failed(this.problem||classify("",this.spec.local));
            if(this.pending||!force)return;
        }
        if(!force&&now<this.next)return;
        if(!this.child)this.connect();
        else this.ask();
    }
    ask(){
        const from=this.now();
        this.pending={from,until:from+REPLY,kind:"sample"};
        this.child.stdin.write("?");
    }
    connect(){
        const from=this.now();
        this.pending={from,until:from+STARTUP,kind:"hello"};
        this.problem=null;
        let c;
        try{c=this.child=this.spec.watch();}
        catch(e){this.failed(classify(e.code||e.message,this.spec.local));return;}
        if(!c){
            // A card with a forced command must advertise support during normal
            // catalog discovery first. Never start a Codex process just to poll.
            this.pending=null;
            this.next=from+3000;
            if(this.current.code!=="unsupported")this.set({code:"unsupported",at:from});
            return;
        }
        let buffer="",stderr="";
        const live=()=>this.child===c&&!this.disposed;
        const failed=err=>{if(live())this.failed(this.problem||classify(err?.code||stderr,this.spec.local));};
        c.once("error",failed);
        c.once("close",()=>failed());
        for(const stream of [c.stdin,c.stdout,c.stderr])stream.on("error",failed);
        c.stderr.on("data",b=>{
            if(!live())return;
            stderr=(stderr+b.toString()).slice(-2048);
            const cause=classify(stderr,this.spec.local);
            if(["access","update"].includes(cause))this.problem=cause;
        });
        c.stdout.on("data",b=>{
            if(!live())return;
            buffer+=b.toString("utf8");
            if(buffer.length>256)return this.failed("unknown");
            if(!buffer.includes("\n"))return;
            const line=buffer.replace(/\r?\n$/,"");
            buffer="";
            const request=this.pending,at=this.now();
            if(!request||at>request.until||at<request.from)return failed();
            if(request.kind==="hello"){
                if(line!=="HANDOFF_SESSION_V1")return this.failed("update");
                this.ask();
                return;
            }
            const value=parseFrame(line);
            if(!value)return this.failed("unknown");
            this.pending=null;
            this.attempt=0;
            this.next=at+POLL;
            this.set({...value,at,last:at});
        });
    }
}
module.exports={SessionWatch,parseFrame,watchCommand,remoteWatch,localWatch,classify};
