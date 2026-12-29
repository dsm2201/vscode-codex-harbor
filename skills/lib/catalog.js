'use strict';
// On-demand public directory. The webview never supplies a URL or receives
// remote instructions. Names are used only for display and fixed review links.
const {check}=require('./store');
const endpoint='https://raw.githubusercontent.com/openai/plugins/main/.agents/plugins/marketplace.json';
const maxBytes=256*1024;
const categories=new Map([
  ['Developer Tools','Разработка'],['Security','Безопасность'],['Productivity','Продуктивность'],
  ['Communication','Общение'],['Education & Research','Обучение и исследования'],
  ['Creativity','Творчество'],['Finance','Финансы'],['Business & Operations','Бизнес'],
  ['Scientific Research','Наука'],['Data & Analytics','Данные и аналитика']
]);
const valid=s=>typeof s==='string'&&s.length<=64&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s);
function directory(manifest){
  const entries=manifest?.plugins;
  check(manifest?.name==='openai-curated'&&Array.isArray(entries)&&entries.length<=1000,'Неверный формат каталога');
  const items=[],names=new Set();
  for(const entry of entries){
    const name=entry?.name;
    if(!valid(name)||names.has(name)||entry.policy?.installation!=='AVAILABLE'||
       entry.source?.source!=='local'||entry.source.path!=='./plugins/'+name||
       (entry.policy.products!==undefined&&(!Array.isArray(entry.policy.products)||!entry.policy.products.includes('CODEX'))))continue;
    names.add(name);
    items.push({name,category:categories.get(entry.category)||'Другие'});
  }
  check(items.length,'В каталоге нет подходящих записей');
  return items.sort((a,b)=>a.name.localeCompare(b.name,'en'));
}
async function request(fetcher=globalThis.fetch){
  const reply=await fetcher(endpoint,{method:'GET',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
    signal:AbortSignal.timeout(10000),headers:{accept:'application/json'}});
  check(reply.ok&&Number(reply.headers.get('content-length')||0)<=maxBytes,'Каталог недоступен');
  let bytes=0;
  const chunks=[];
  for await(const part of reply.body){
    bytes+=part.byteLength;
    check(bytes<=maxBytes,'Превышен размер каталога');
    chunks.push(part);
  }
  return directory(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}
function catalog(vscode,read=request){
  let state={items:[],busy:false};
  async function handle(msg,refresh){
    check(vscode.workspace.isTrusted,'Откройте доверенное окно');
    if(msg.type==='catalogOpen'){
      const name=msg.name;
      check(valid(name)&&state.items.some(p=>p.name===name),'Выберите запись каталога');
      return vscode.env.openExternal(vscode.Uri.parse('https://github.com/openai/plugins/tree/main/plugins/'+name));
    }
    check(msg.type==='catalogRead','Неизвестная команда');
    if(state.busy)return;
    state={...state,busy:true,error:false};
    try{
      refresh();
      const items=await read();
      state={items,at:Date.now(),busy:false};
    }catch{state={...state,busy:false,error:true};}
    refresh();
  }
  return {state:()=>state,handle};
}
module.exports={directory,request,catalog};
