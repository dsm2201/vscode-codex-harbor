'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {gzipSync,gunzipSync} = require('node:zlib');
const {runNode} = require('./transport');
const {alias, check, slug, validate, revision, digest, ancestor, evolve} = require('./store');
const {origin} = require('./subscriptions');

// Keep each Windows OpenSSH reply below a single 32 KiB output block.
const PAGE = 24 * 1024, MAX_BYTES = 16 * 1024 * 1024;

function compact(snap) {
  const versions = Object.create(null);
  for(const item of Object.values(snap.entries)) versions[item.id]={version:revision(item).version,hash:digest(item)};
  return {device:snap.device, computer:snap.computer, at:snap.at, versions, blocked:snap.blocked, external:snap.external};
}
function verifySnap(snap, device) {
  check(snap.device===device,'Другое имя узла. Проверьте конфигурацию ' + device);
  alias(device);
  for(const [id,item] of Object.entries(snap.entries)) check(validate(item).id===slug(id),'Не совпадает идентификатор');
  snap.external.forEach(slug);
  Object.keys(snap.blocked).forEach(slug);
  return snap;
}
// Two users may independently enroll identical local folders. Only join
// histories when every file is byte-identical, including policy and references.
function identical(candidates){
  const sorted=[...candidates].sort(([a],[b])=>a.localeCompare(b)).map(([,item])=>item);
  const [first,...rest]=sorted;
  if(!rest.length||!first.files||!rest.every(x=>x.files&&digest(x.files)===digest(first.files)))return;
  const sources=[...new Map(sorted.flatMap(x=>x.sources).map(s=>[digest(s),s])).values()];
  if(sources.length>40)return;
  try{
    const newest=sorted.map(revision).sort((a,b)=>a.at.localeCompare(b.at)).at(-1);
    // Keep provenance only when every copy identifies the same upstream tree.
    // The local subscription and its approval never travel in this record.
    const source=origin(first);
    const common=source&&rest.every(x=>{
      const other=origin(x);
      return other?.plugin===source.plugin&&other.tree===source.tree;
    });
    const author=common?revision(first):newest;
    const merged=evolve({...first,sources},author.by,common?author.note:'Объединены истории одинаковых файлов',first,rest);
    // Derive the same record regardless of polling order or clock skew.
    revision(merged).at=newest.at;
    return [digest(merged),merged];
  }catch{return;}
}
// Resolve by ancestry, not by revision number, timestamp or last writer.
function plan(snapshots) {
  const updates = new Map(), conflicts = [], rows=[];
  const ids = new Set();
  for(const snap of snapshots) {
    verifySnap(snap,snap.device);
    check(!updates.has(snap.device),'Повтор имени '+snap.device);
    updates.set(snap.device,[]);
    for (const id of [...Object.keys(snap.entries), ...Object.keys(snap.blocked)]) ids.add(id);
  }
  for(const id of ids) {
    const held = snapshots.filter(s=>Object.hasOwn(s.blocked,id) || s.external.includes(id));
    const candidates = new Map();
    for(const s of snapshots) if(Object.hasOwn(s.entries,id)) {
      const item=s.entries[id]; candidates.set(digest(item),item);
    }
    const heads=[...candidates].filter(([,item])=>[...candidates.keys()].every(h=>digest(item)===h || ancestor(item,h)));
    if(!held.length&&!heads.length){
      const merged=identical(candidates);
      if(merged)heads.push(merged);
    }
    if (held.length || heads.length!==1) {
      conflicts.push({id,reason:held.length ? held.map(s=>s.device+' · '+(s.blocked[id]||'external')).join(', ') : 'fork'});
      continue;
    }
    const [hash,item] = heads[0];
    for(const s of snapshots) {
      const old = Object.hasOwn(s.entries,id) ? s.entries[id] : null;
      const expected=old ? digest(old) : null;
      if(expected===hash) continue;
      updates.get(s.device).push({item,expected});
      rows.push({device:s.device,id,from:old ? revision(old).version:null,to:revision(item).version});
    }
  }
  return {updates,conflicts,rows};
}

// Only this bundled, fixed program is sent. Incoming data is JSON, never executable code.
function workerSource(packet) {
  const lib='const bundledNative=('+require('./native').toString()+');\n'+fs.readFileSync(path.join(__dirname,'store.js'),'utf8');
  const data=gzipSync(JSON.stringify(packet)).toString('base64');
  return lib+'\nconst PAGE='+PAGE+', MAX_BYTES='+MAX_BYTES+';\n'+
    'const request=JSON.parse(require("node:zlib").gunzipSync(Buffer.from("'+data+'","base64"),{maxOutputLength:MAX_BYTES}).toString("utf8"));\n'+
    String.raw`
const store=createStore();
try {
  const conf=store.config();
  const method=request.method;
  const peer=request.peer;
  alias(peer);
  if(request.members){
    const policy=store.local('harbor');
    check(conf.device===peer && policy?.version===1 && policy.device===peer &&
      Array.isArray(policy.peers) && policy.peers.every(name=>conf.peers.includes(name)) &&
      JSON.stringify([peer,...policy.peers].sort())===JSON.stringify(request.members) &&
      (!request.automatic||policy.auto===true),'Группа Harbor на другом ПК не подтверждена');
  }
  check(conf.device===peer || (!fs.existsSync(store.configFile) && conf.peers.length===0), 'Имя компьютера отличается от псевдонима SSH');
  const snapshotForPeer=()=>({...store.snapshot(),device:peer});
  let value;
  if (method==='read') value=snapshotForPeer();
  else if (method==='apply') {
    // Bootstrap a new peer only on the explicit apply action.
    if (!fs.existsSync(store.configFile)) store.configure(peer,request.group||[]);
    value=store.apply(request.changes);
  } else if (method==='remember') {
    store.remember(request.items);
    value=true;
  } else throw Error('Unknown action');
  const raw=JSON.stringify({value});
  if(Buffer.byteLength(raw)<=PAGE) process.stdout.write(raw);
  else {
    // Only the timestamp varies between reads of an unchanged snapshot.
    const {at,...snap}=method==='apply' ? value.snap : value;
    const json=JSON.stringify(snap);
    check(Buffer.byteLength(json)<=MAX_BYTES,'Библиотека превышает лимит обмена');
    const packed=require('node:zlib').gzipSync(json).toString('base64');
    const offset=request.offset||0;
    const reply=JSON.stringify({at,errors:value.errors,hash:digest(packed),length:packed.length,part:packed.slice(offset,offset+PAGE)});
    check(Buffer.byteLength(reply)<32*1024,'Слишком много ошибок записи. Проверьте состояние устройств');
    process.stdout.write(reply);
  }
} catch (e) {process.stdout.write(JSON.stringify({error:e.message}));}
`;
}
async function ssh(peer, request, send=runNode) {
  const source=workerSource({...request,peer});
  // Split large batches before sending. Each record retains its expected hash.
  if(request.method==='apply' && request.changes.length>1 && Buffer.byteLength(source)>72*1024) {
    const mid=Math.ceil(request.changes.length/2);
    const a=await ssh(peer,{...request,changes:request.changes.slice(0,mid)},send);
    const b=await ssh(peer,{...request,changes:request.changes.slice(mid)},send);
    return {snap:b.snap,errors:[...a.errors,...b.errors]};
  }
  async function receive(program) {
    const output=await send(peer,program);
    let reply;
    try {reply=JSON.parse(output);}
    catch{throw Error('Неожиданный ответ SSH от '+peer);}
    if(reply.error)throw Error(reply.error);
    return reply;
  }
  const first=await receive(source);
  if(Object.hasOwn(first,'value'))return first.value;
  const {length,hash,at}=first;
  check(Number.isSafeInteger(length) && length>0 && length<=2*MAX_BYTES,'Неверный размер ответа SSH');
  const parts=[];
  for(let offset=0;offset<length;offset+=PAGE) {
    // Follow-up requests only read. Never replay a mutation to fetch another page.
    const page=offset===0 ? first : await receive(workerSource({method:'read',peer,offset,members:request.members,automatic:request.automatic}));
    check(page.hash===hash && page.length===length && typeof page.part==='string' &&
      page.part.length===Math.min(PAGE,length-offset),'Библиотека изменилась во время передачи. Обновите список');
    parts.push(page.part);
  }
  const packed=parts.join('');
  check(digest(packed)===hash,'Неполный ответ SSH от '+peer);
  const snap=JSON.parse(gunzipSync(Buffer.from(packed,'base64'),{maxOutputLength:MAX_BYTES}).toString('utf8'));
  snap.at=at;
  return request.method==='apply' ? {snap,errors:first.errors} : snap;
}
async function inspect(store, transport=ssh) {
  const config=store.config();
  const here=store.snapshot();
  const failures=[];
  const peers=await Promise.all(config.peers.map(async peer=>{
    try {return verifySnap(await transport(peer,{method:'read'}),peer);}
    catch(e){failures.push({peer,error:e.message});return null;}
  }));
  const snapshots=[here,...peers.filter(Boolean)];
  store.remember(snapshots.slice(1).map(compact));
  return {config, snapshots,failures,...plan(snapshots)};
}
async function commit(store, preview, transport=ssh) {
  check(JSON.stringify(preview.config)===JSON.stringify(store.config()),'Настройки изменились. Обновите список');
  const {snapshots,updates,conflicts,config}=preview;
  const failures=preview.failures.slice(), applied=[];
  const localDevice=config.device;
  // The confirmation dialog can stay open while a source is edited or a
  // policy is added. Re-check participants that already held these skills.
  // Receivers still check expected hashes inside their write locks.
  const targets=new Map([...updates.values()].flat().map(x=>[x.item.id,digest(x.item)])),stale=new Set();
  const checkSource=async before=>{
    const peer=before.device;
    const held=[...targets.keys()].filter(id=>Object.hasOwn(before.entries,id));
    if(!held.length)return before;
    let current;
    try{
      current=verifySnap(peer===localDevice?store.snapshot():await transport(peer,{method:'read'}),peer);
    }catch(e){
      for(const id of held)stale.add(id);
      failures.push({peer,error:e.message});
      return null;
    }
    for(const id of held){
      const hash=Object.hasOwn(current.entries,id)&&digest(current.entries[id]);
      if(current.blocked[id]||current.external.includes(id)||
          (hash!==digest(before.entries[id])&&hash!==targets.get(id))){
        stale.add(id);
        failures.push({peer,error:id+' · данные изменились после просмотра. Проверьте заново'});
      }
    }
    return current;
  };
  const checked=await Promise.all(snapshots.map(s=>s.device===localDevice?s:checkSource(s)));
  const local=checked.findIndex(s=>s?.device===localDevice);
  if(local!==-1)checked[local]=await checkSource(checked[local]);
  check(JSON.stringify(config)===JSON.stringify(store.config()),'Настройки изменились. Обновите список');
  const result=await Promise.all(checked.filter(Boolean).map(async before=>{
    const peer=before.device;
    const changes=updates.get(peer).filter(({item})=>!stale.has(item.id)&&
      (!Object.hasOwn(before.entries,item.id)||digest(before.entries[item.id])!==targets.get(item.id)));
    if (!changes.length) return before;
    try {
      const group=[localDevice,...config.peers].filter(name=>name!==peer);
      const answer=peer===localDevice ? store.apply(changes) : await transport(peer,{method:'apply',changes,group});
      verifySnap(answer.snap,peer);
      for(const err of answer.errors){
        const already=changes.find(c=>c.item.id===err.id);
        if(already&&answer.snap.entries[err.id]&&!answer.snap.blocked[err.id]&&
           digest(answer.snap.entries[err.id])===digest(already.item))continue;
        failures.push({peer,error:err.id+' · '+err.message});
      }
      for (const c of changes) if (answer.snap.entries[c.item.id] && digest(answer.snap.entries[c.item.id])===digest(c.item) && !answer.snap.blocked[c.item.id]) applied.push(peer+'/'+c.item.id);
      else if (!answer.errors.some(e=>e.id===c.item.id)) failures.push({peer,error:'Нет подтверждения записи '+c.item.id});
      return answer.snap;
    } catch (e){failures.push({peer,error:e.message}); return null;}
  }));
  const online=result.filter(Boolean);
  await Promise.all(online.map(async snap=>{
    const items=online.filter(x=>x.device!==snap.device).map(compact);
    if (snap.device===localDevice) store.remember(items);
    else try{await transport(snap.device,{method:'remember',items});}catch(e){failures.push({peer:snap.device,error:e.message});}
  }));
  return {applied, failures,conflicts,snapshots:online};
}
module.exports={compact,plan,ssh,inspect,commit,workerSource};
