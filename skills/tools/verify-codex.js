'use strict';
// A fresh local app-server, no user prompt, conversation or inference request.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const readline=require('node:readline');
const state=path.join(os.homedir(),'.share-codex-skills');
const expected=[...new Set(['records','records-native'].flatMap(name=>{
  const dir=path.join(state,name);
  return fs.existsSync(dir)?fs.readdirSync(dir).filter(f=>f.endsWith('.json')).map(f=>f.slice(0,-5)):[];
}))];
function installed(){
  const root=path.join(os.homedir(),'.vscode','extensions');
  if(process.platform!=='win32'||!fs.existsSync(path.join(root,'extensions.json')))return;
  const list=JSON.parse(fs.readFileSync(path.join(root,'extensions.json'),'utf8'));
  const hits=list.filter(x=>x.identifier?.id==='openai.chatgpt'&&/^openai\.chatgpt-[\w.-]+$/.test(x.relativeLocation));
  if(hits.length!==1)return;
  const file=path.join(root,hits[0].relativeLocation,'bin','windows-x86_64','codex.exe');
  if(fs.existsSync(file)&&fs.realpathSync.native(file).toLowerCase()===file.toLowerCase())return file;
}
const exe=installed();
const child=exe ? spawn(exe,['app-server'],{windowsHide:true}):process.platform==='win32' ?
  spawn(process.env.ComSpec,['/d','/c','codex.cmd app-server'],{windowsHide:true}) :
  spawn('codex',['app-server']);
const io=readline.createInterface({input:child.stdout});
child.stderr.resume();
let done=false;
function finish(ok,out){
  if(done)return;
  done=true;
  console.log(JSON.stringify(out)); process.exitCode=ok?0:1;
  child.stdin.end(); clearTimeout(timer);
}
const timer=setTimeout(()=>{finish(false,{message:'Codex timeout'});child.kill();},30000);
child.once('error',e=>finish(false,{message:e.message}));
child.once('close',code=>{if(!done)finish(false,{exit:code});});
function send(obj){child.stdin.write(JSON.stringify(obj)+'\n');}
io.on('line',line=>{
  let msg; try{msg=JSON.parse(line);}catch{return;}
  if(msg.error)return finish(false,{error:msg.error.code});
  if(msg.id===1){
    send({method:'initialized',params:{}});
    send({id:2,method:'skills/list',params:{cwds:[process.cwd(),os.homedir()],forceReload:true}});
  } else if(msg.id===2) {
    const report=msg.result.data.map(d=>{
      const found=d.skills.filter(s=>expected.includes(s.name)&&s.enabled!==false&&s.scope.toLowerCase()==='user');
      return {cwd:d.cwd,skills:new Set(found.map(s=>s.name)).size,missing:expected.filter(id=>!found.some(s=>s.name===id)),errors:d.errors?.length||0};
    });
    finish(expected.length>0&&report.length>0&&report.every(d=>!d.missing.length&&!d.errors),report);
  }
});
send({id:1,method:'initialize',params:{clientInfo:{name:'share_codex_skills_check',title:'ShareCodexSkills',version:'0.1.3'}}});
