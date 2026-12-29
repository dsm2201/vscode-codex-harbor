'use strict';
const fs=require('node:fs');
const {check,digest,alias}=require('./store');
const {runNode}=require('./transport');
const {group}=require('./automation');
const git=require('./devSync');

function reportProgram(peer,members){
  alias(peer);members.forEach(alias);
  const load=(key,file)=>'register('+JSON.stringify(key)+',function(module,require){\n'+fs.readFileSync(require.resolve(file),'utf8')+'\n});\n';
  return 'const modules={};function register(id,fn){const m={exports:{}};fn(m,key=>modules[key]||require(key));modules[id]=m.exports;}\n'+
    load('./native','./native')+load('./store','./store')+load('../../lib/skillRoutes','../../lib/skillRoutes')+load('./devSync','./devSync')+
    'const peer='+JSON.stringify(peer)+',members='+JSON.stringify(members)+';\n'+rawRemainder();
}
function rawRemainder(){
  return [
    "const store=modules['./store'].createStore(),group=store.local('harbor'),cfg=store.config();",
    "if(group?.version!==1||peer!==cfg.device||group.device!==peer||!group.auto||!group.peers.every(p=>cfg.peers.includes(p))||JSON.stringify([peer,...group.peers].sort())!==JSON.stringify(members))throw Error('group');",
    "const roots=['C:/it','D:/it','E:/Work/it','D:/Work/it','C:/Work/it',require('node:path').join(require('node:os').homedir(),'it')];",
    "modules['./devSync'].snapshot(roots).then(v=>process.stdout.write(JSON.stringify(v)));"
  ].join('\n');
}
async function compare(store,rows,send=runNode){
  const cfg=group(store,true).store.config();
  const snapshots=await Promise.all(cfg.peers.map(async peer=>{
    try{
      const answer=JSON.parse(await send(peer,reportProgram(peer,cfg.members),45000));
      check(Array.isArray(answer)&&answer.length<=192,'Проверьте размер ответа');
      return {peer,answer};
    }catch{return {peer};}
  }));
  for(const row of rows){
    if(row.error)continue;
    try{
      const key=digest((await git.origin(row.cwd)).toLowerCase().replace(/\.git$/,''));
      row.others=snapshots.map(({peer,answer})=>({peer,...(answer?git.match(answer,key):{error:'Нет ответа'})}));
    }catch{row.others=[{peer:'origin',error:'Проверьте адрес GitHub'}];}
  }
  return rows;
}
module.exports={compare,reportProgram};
