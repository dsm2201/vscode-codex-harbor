"use strict";
const path=require("node:path"),fs=require("node:fs"),os=require("node:os");
const {spawn}=require("node:child_process");
const {cliPath}=require("./codexInstall");
const schema={
    type:"object",additionalProperties:false,required:["answer","sources","proposals","memory"],
    properties:{
        memory:{type:"array",items:{type:"integer"}},
        answer:{type:"string"},sources:{type:"array",items:{type:"string"}},
        proposals:{type:"array",items:{type:"object",additionalProperties:false,required:["specialist","task","dispatch"],
            properties:{specialist:{type:"string"},task:{type:"string"},dispatch:{type:"string",enum:["check","work","review"]}}}}
    }
};
const disabled=["shell_tool","unified_exec","apps","plugins","remote_plugin","hooks","memories","multi_agent_v2",
    "browser_use","computer_use","code_mode","code_mode_host"];
const restrictions=()=>[...disabled.flatMap(key=>["--disable",key]),"-c","project_doc_max_bytes=0"];
// One ephemeral, read-only Codex invocation. No remote command line,
// shell, shared thread, editable project files or history replay through tools.
function args(file,{model,effort}){
    return ["exec","--ephemeral","--ignore-user-config","--skip-git-repo-check",
        "--sandbox","read-only","--web-search","disabled","--no-read-memories","--no-subagents",
        ...restrictions(),
        "--json","--color","never","--output-schema",file,"--model",model,"--effort",effort,"-"];
}
function environment(home){
    const env={};
    for(const [key,value] of Object.entries(process.env))if(/^(?:systemroot|windir|comspec|path|pathext|temp|tmp|home|userprofile|homedrive|homepath|username|localappdata|appdata|programdata|programfiles(?:\(x86\))?|lang|lc_all|https?_proxy|no_proxy|all_proxy|ssl_cert_file|ssl_cert_dir)$/i.test(key))
        env[key]=value;
    if(home)env.CODEX_HOME=home;
    return env;
}
function run({prompt,choice,home,signal,outputSchema=schema},launch=spawn,bin=cliPath()){
    if(!bin||signal?.aborted||!choice?.model||!choice.effort||home&&!path.isAbsolute(home))throw Error("unavailable");
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-advisor-")),file=path.join(dir,"output.json");
    const clean=()=>{
        // Only the schema is ours. Never traverse a directory populated by a child.
        try{fs.unlinkSync(file);}catch{}
        try{fs.rmdirSync(dir);}catch{}
    };
    return new Promise((resolve,reject)=>{
        let child;
        try{
            fs.writeFileSync(file,JSON.stringify(outputSchema),{flag:"wx",mode:0o600});
            child=launch(bin,args(file,choice),{cwd:dir,env:environment(home),shell:false,windowsHide:true,stdio:"pipe"});
        }catch{clean();reject(Error("launch"));return;}
        let buffer="",answer="",complete=false,failed=false,bytes=0;
        const stop=()=>{failed=true;try{child.kill();}catch{}};
        const timer=setTimeout(stop,180000);
        signal?.addEventListener("abort",stop,{once:true});
        const finish=code=>{
            clearTimeout(timer);
            signal?.removeEventListener("abort",stop);
            clean();
            try{
                if(buffer.trim())event(buffer);
                if(failed||signal?.aborted||code!==0||!complete||!answer)throw Error();
                resolve(JSON.parse(answer));
            }catch{reject(Error("response"));}
        };
        function event(line){
            if(!line.trim())return;
            const e=JSON.parse(line);
            if(["error","turn.failed"].includes(e.type))return stop();
            if(e.type==="turn.completed")complete=true;
            if(!e.item)return;
            // Some CLI builds emit this expected diagnostic before turn.started
            // when the code-mode host is deliberately off. No other error is OK.
            if(e.item.type==="error"&&/^Code Mode is unavailable because code-mode host is disabled\./.test(e.item.message))return;
            if(!["agent_message","reasoning","todo_list"].includes(e.item.type))return stop();
            if(e.type==="item.completed"&&e.item.type==="agent_message")answer=e.item.text;
        }
        child.once("error",()=>{failed=true;});
        child.once("close",finish);
        child.stderr.on("error",stop);child.stderr.resume();
        child.stdout.setEncoding("utf8");
        child.stdout.on("error",stop);
        child.stdout.on("data",chunk=>{
            bytes+=Buffer.byteLength(chunk);
            if(bytes>524288)return stop();
            const lines=(buffer+chunk).split("\n");
            buffer=lines.pop();
            try{for(const line of lines)event(line);}catch{stop();}
        });
        child.stdin.on("error",stop);
        child.stdin.end(prompt,"utf8");
    });
}
module.exports={run,args,environment,schema,restrictions};
