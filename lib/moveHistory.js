"use strict";
// Export only text the user can see. Never copy a profile, live database,
// tool output, approvals, system instructions, credentials or pending input.
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const {same,valid}=require("./chatProjects");
const {digest,requireOK}=require("./moveFiles");
const maxBytes=3*1024*1024;
const confidential=/-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-(?:proj-)?)[\w-]{20,}|authorization\s*:\s*bearer\s+\S{16,}/i;
const cleanTitle=t=>String(t.name||t.preview||"Продолжение").replace(/[\x00-\x1f]+/g," ").trim().slice(0,128);
function extract(turn){
    const lines=[];
    for(const item of turn.items||[]){
        if(item.type==="userMessage"){
            const text=(item.content||[]).filter(i=>i.type==="text"&&typeof i.text==="string").map(i=>i.text).join("\n");
            if(text.trim())lines.push({role:"user",text});
        }else if(item.type==="agentMessage"&&item.phase!=="commentary"&&typeof item.text==="string"&&item.text.trim())
            lines.push({role:"assistant",text:item.text});
    }
    return lines;
}
function validate(data){
    requireOK(valid(data?.id)&&typeof data.title==="string"&&data.title.length<=128&&
        Array.isArray(data.turns)&&data.turns.length&&data.turns.length<=3000&&Buffer.byteLength(JSON.stringify(data))<=maxBytes,"history");
    requireOK(!confidential.test(data.title),"sensitive");
    for(const t of data.turns){
        requireOK(valid(t.id)&&Array.isArray(t.lines)&&t.lines.length&&t.lines.length<=300&&Number.isSafeInteger(t.at)&&t.at>0&&t.at<=8640000000000000,"history");
        for(const m of t.lines){
            requireOK(["user","assistant"].includes(m.role)&&typeof m.text==="string"&&m.text.trim(),"history");
            requireOK(!confidential.test(m.text),"sensitive");
        }
    }
    requireOK(data.turns.some(t=>t.lines.some(m=>m.role==="user")),"history");
}
async function messages(call,t){
    const turns=[],seen=new Set(),ids=new Set();
    let cursor=null,size=0,head;
    do{
        const page=await call("thread/turns/list",{threadId:t.id,sortDirection:"desc",limit:12,itemsView:"full",cursor});
        requireOK(Array.isArray(page.data)&&(!page.nextCursor||page.data.length&&!seen.has(page.nextCursor)),"history");
        for(const turn of page.data){
            head??=turn.id;
            requireOK(turn.status!=="inProgress"&&turn.id&&!ids.has(turn.id),"busy");
            ids.add(turn.id);
            const lines=extract(turn);
            if(!lines.length)continue;
            size+=Buffer.byteLength(JSON.stringify(lines));requireOK(size<maxBytes&&turns.length<3000,"history");
            turns.push({id:valid(turn.id)?turn.id:crypto.randomUUID(),at:turn.startedAtMs||turn.completedAtMs||Date.now(),lines});
        }
        cursor=page.nextCursor;seen.add(cursor);
    }while(cursor);
    const data={id:t.id,title:cleanTitle(t),turns:turns.reverse()};
    validate(data);
    return {data,head};
}
const signature=turns=>digest(JSON.stringify(turns.flatMap(t=>t.lines.map(m=>[m.role,m.text]))));
function transcript(data,cwd){
    validate(data);
    // A separate, temporary input for thread/fork. Event rows provide the UI
    // history. Only the recent suffix is also placed into model context.
    const rows=[],now=Date.now();
    const add=(ms,type,payload)=>rows.push(JSON.stringify({timestamp:new Date(ms).toISOString(),type,payload}));
    add(now,"session_meta",{id:data.id,timestamp:new Date(now).toISOString(),cwd,originator:"codex_harbor",cli_version:"2.5.1",source:"vscode"});
    let budget=64000,first=data.turns.length;
    for(let i=first-1;i>=0;i--){
        const size=data.turns[i].lines.reduce((n,m)=>n+m.text.length,0);
        if(budget<size)break;
        budget-=size;first=i;
    }
    for(const [i,t] of data.turns.entries()){
        const turn_id=t.id;
        add(t.at,"event_msg",{type:"task_started",turn_id});
        let answer;
        for(const {role,text} of t.lines){
            const user=role==="user";
            if(i>=first||first===data.turns.length&&i===first-1){
                const content=[{type:user?"input_text":"output_text",text:i>=first?text:text.slice(-Math.floor(64000/t.lines.length))}];
                add(t.at,"response_item",{type:"message",role,content,...(user?{}:{phase:"final_answer"})});
            }
            if(user)add(t.at,"event_msg",{type:"user_message",message:text,images:[],local_images:[],text_elements:[]});
            else{answer=text;add(t.at,"event_msg",{type:"agent_message",message:text,phase:"final_answer"});}
        }
        add(t.at,"event_msg",{type:"task_complete",turn_id,last_agent_message:answer||null});
    }
    return rows.join("\n")+"\n";
}
async function importThread(call,dir,data,cwd,created){
    const file=path.join(dir,crypto.randomUUID()+".jsonl");
    const content=transcript(data,cwd);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(file,content,{flag:"wx",mode:0o600});
    let result;
    try{
        result=await call("thread/fork",{threadId:data.id,path:file,cwd,runtimeWorkspaceRoots:[cwd],ephemeral:false,excludeTurns:true});
    }finally{fs.unlinkSync(file);}
    const t=result.thread;
    requireOK(valid(t?.id)&&t.id!==data.id&&!t.ephemeral&&same(t.cwd,cwd),"import");
    created(t.id);
    await call("thread/name/set",{threadId:t.id,name:data.title});
    const {thread}=await call("thread/read",{threadId:t.id,includeTurns:false});
    requireOK(thread?.id===t.id&&!thread.ephemeral&&same(thread.cwd,cwd)&&cleanTitle(thread)===data.title,"import");
    const copy=await messages(call,thread);
    requireOK(signature(data.turns)===signature(copy.data.turns),"verify");
    return {id:t.id,head:copy.head,cwd,title:data.title};
}
module.exports={messages,signature,importThread,transcript,validate,cleanTitle};
