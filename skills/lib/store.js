'use strict';

// This module also runs from stdin on the SSH peer. It has no third-party imports.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

function check(ok, message) { if (!ok) throw new Error(message); }
function slug(s) {
  check(typeof s === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) && s.length <= 64 &&
    !/^(?:con|nul|prn|aux|com\d|lpt\d)$/i.test(s), 'Недопустимое имя навыка');
  return s;
}
function alias(s) {
  check(typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(s) && !['constructor','prototype'].includes(s), 'Недопустимое имя компьютера');
  return s;
}
function clean(s, n = 250) {
  check(typeof s === 'string' && s.trim() && s.length <= n && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s), 'Проверьте длину и формат текста');
  return s;
}
function detectSecret(s) {
  const pattern = /-----BEGIN [^-]*PRIVATE KEY-----|(?:sk-(?:proj-)?|github_pat_|ghp_|AKIA)[a-zA-Z0-9_-]{16,}|\b\d{6,}:[a-zA-Z0-9_-]{25,}|\w+:\/\/[^\s/:]+:[^\s@/]+@|(?:api[_-]?key|токен|token|password|passwd|secret|пароль|authorization)["']?\s*[:=]\s*["']?(?:bearer\s+)?[^\s"',}]{6,}/i;
  check(!pattern.test(s), 'Похоже на секрет. Исключите его из навыка и журнала');
}
function digest(s) { return crypto.createHash('sha256').update(typeof s === 'string' ? s : JSON.stringify(s)).digest('hex'); }
function revision(item) { return item.log.at(-1); }
function ancestor(item, hash) { return item.log.some(l => l.parents.includes(hash)); }
function exact(value, fields) {
  check(value && Object.keys(value).sort().join(' ')===fields,'Неподдерживаемые поля записи');
}
function validate(item) {
  exact(item,'body description id log sources title');
  const {id, title, description, body, sources, log} = item;
  slug(id); clean(title, 100); clean(description, 600);
  check(!/[<>]/.test(description),'Уберите угловые скобки из описания');
  check(typeof body === 'string' && body.trim() && body.length <= 32000 && !/[\x00-\x08\x0b-\x1f\x7f]/.test(body), 'Пустое или некорректное содержание ' + id);
  check(Array.isArray(sources) && sources.length <= 40, 'Проверьте список исходников');
  for (const s of sources) {
    exact(s,'device kind path');
    alias(s.device); clean(s.path, 620); clean(s.kind, 160);
    check(/^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(s.path) && !s.path.includes('://') && !s.path.includes('\x60'), 'Нужен абсолютный локальный путь');
  }
  check(Array.isArray(log) && log.length && log.length <= 1000, 'Нет истории версий');
  for (const l of log) {
    exact(l,'at by note parents version');
    clean(l.note, 500); alias(l.by);
    check(/^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(clean(l.version, 32)) && new Date(l.at).toISOString() === l.at, 'Неверная версия или дата');
    check(Array.isArray(l.parents) && l.parents.length <= 20 && l.parents.every(p => /^[a-f0-9]{64}$/.test(p)), 'Ошибка истории');
  }
  check(Buffer.byteLength(JSON.stringify(item)) <= 512000, 'Слишком большой навык');
  detectSecret(render(item) + '\n' + log.map(l => l.note).join('\n'));
  return item;
}
function render(item) {
  const sources = item.sources.map(s => '- **' + s.device + '** · \x60' + s.path + '\x60 · ' + s.kind).join('\n');
  return '---\nname: ' + item.id + '\ndescription: ' + JSON.stringify(item.description) + '\n---\n\n# ' +
    item.title + '\n\n' + item.body.trim() + (sources ? '\n\n## Где искать исходники\n\n' + sources : '') + '\n';
}
function parseEdit(item, raw) {
  const m = raw.replace(/\r\n/g, '\n').trim().match(/^---\nname: ([\w-]+)\ndescription: (.+)\n---\n\n# (.+)\n\n([\s\S]*)$/);
  check(m && m[1] === item.id, 'Сохраните структуру заголовка и имя навыка');
  const sections = m[4].split('\n\n## Где искать исходники\n\n');
  check(sections.length <= 2, 'Повтор раздела исходников');
  const sources = sections.length === 2 ? sections[1].split('\n').map(line => {
    const src = line.match(/^- \*\*(.+?)\*\* · \x60(.+?)\x60 · (.+)$/);
    check(src, 'Сохраните формат строки с путём');
    return {device:src[1],path:src[2],kind:src[3]};
  }) : [];
  return {id:item.id, title:m[3], description:m[2].startsWith('"') ? JSON.parse(m[2]) : m[2], body:sections[0].trim(), sources};
}
function evolve(fields, by, note, previous = null, others = [], version) {
  const log = previous ? previous.log.slice() : [];
  const parents = [previous,...others].filter(Boolean).map(digest);
  // A merge must also recognise versions held by a device that was offline.
  for (const other of others) for (const l of other.log) {
    if (!log.some(e => JSON.stringify(l) === JSON.stringify(e))) log.push(l);
  }
  const last = [previous,...others].filter(Boolean).map(r => revision(r).version).sort((a,b) => a.localeCompare(b,'en',{numeric:true})).at(-1);
  if (!version) version = last ? last.replace(/\d+$/, x => String(Number(x)+1)) : '1.0.0';
  if (last) check(version.localeCompare(last,'en',{numeric:true}) > 0, 'Укажите более новую версию');
  log.push({version,at:new Date().toISOString(),by,note,parents});
  return validate({...fields, log});
}
function regular(file, directory = false) {
  const st = fs.lstatSync(file,{throwIfNoEntry:false});
  if (!st) return false;
  check(!st.isSymbolicLink() && (directory ? st.isDirectory() : st.isFile() && st.nlink === 1), 'Путь занят или является ссылкой: ' + file);
  return true;
}
function ensure(dir) {
  if (!regular(dir,true)) fs.mkdirSync(dir,{mode:0o700});
  regular(dir,true);
}
function read(file) {
  if (!regular(file)) return null;
  check(fs.statSync(file).size <= 2000000, 'Слишком большой файл');
  return fs.readFileSync(file,'utf8');
}
function atomic(file, data) {
  regular(file);
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(tmp, data, {flag:'wx',mode:0o600});
  try { fs.renameSync(tmp,file); } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}
function createStore(home = os.homedir()) {
  const state = path.join(home,'.share-codex-skills'), agents = path.join(home,'.agents');
  const root = path.join(agents,'skills'), records = path.join(state,'records');
  const configFile = path.join(state,'devices.json'), cacheFile = path.join(state,'inventory.json');
  const skillFile = id => path.join(root,slug(id),'SKILL.md');
  const recordFile = id => path.join(records,slug(id)+'.json');
  function paths() {
    regular(state,true); regular(records,true); regular(agents,true); regular(root,true);
  }
  function config() {
    paths();
    const c = JSON.parse(read(configFile) || 'null') || {device:os.hostname().replace(/[^a-zA-Z0-9_-]/g,'-'),peers:[]};
    alias(c.device);
    check(Array.isArray(c.peers) && c.peers.length <= 12 && c.peers.every(alias) &&
      !c.peers.includes(c.device) && new Set(c.peers).size === c.peers.length, 'Проверьте список SSH-псевдонимов');
    return {device:c.device,peers:c.peers};
  }
  function configure(device, peers) {
    paths(); ensure(state);
    alias(device);
    check(peers.length <= 12 && peers.every(alias) && !peers.includes(device) && new Set(peers).size === peers.length,'Проверьте имена компьютеров');
    atomic(configFile,JSON.stringify({device,peers},null,2)+'\n');
  }
  function current(id) {
    paths();
    const file = skillFile(id);
    const dir = regular(path.dirname(file),true);
    const raw = read(recordFile(id));
    if (raw === null) return {item:null,status:dir?'external':'absent',text:null};
    const item = validate(JSON.parse(raw));
    check(item.id === id, 'Имя файла не совпало');
    const text = read(file);
    return {item,status:text === null ? 'missing' : text.replace(/\r\n/g,'\n') === render(item) ? 'clean':'edited',text};
  }
  function snapshot() {
    const {device} = config();
    const entries = Object.create(null), blocked = Object.create(null);
    const external = new Set();
    if (regular(records,true)) for (const f of fs.readdirSync(records)) {
      if (!/^[a-z0-9-]+\.json$/.test(f)) continue;
      const id = f.slice(0,-5);
      try {
        const {item,status} = current(id);
        if (item) entries[id]=item;
        if (status!=='clean') blocked[id]=status;
      } catch {blocked[id]='invalid';}
    }
    for (const folder of [root,path.join(home,'.codex','skills')]) {
      if (!fs.existsSync(folder)) continue;
      for (const dir of fs.readdirSync(folder,{withFileTypes:true})) {
        try {slug(dir.name);} catch {continue;}
        if (folder===root && (entries[dir.name] || blocked[dir.name])) continue;
        if (dir.isSymbolicLink() || fs.existsSync(path.join(folder,dir.name,'SKILL.md'))) external.add(dir.name);
      }
    }
    return {device,computer:os.hostname(),at:new Date().toISOString(),entries,blocked,external:[...external]};
  }
  function capture(id,note,version,others=[]) {
    const {item,status,text}=current(id);
    check(item && (status==='edited'||(status==='clean' && others.length)), 'Сначала измените и сохраните SKILL.md');
    const next=evolve(parseEdit(item,text),config().device,note,item,others,version);
    return save(next,digest(item),digest(text));
  }
  function save(item, expected, localEdit = null) {
    validate(item);
    const id = item.id;
    paths();
    [state,records,agents,root].forEach(ensure);
    const lock=path.join(state,id+'.lock');
    const fd=fs.openSync(lock,'wx',0o600);
    try {
      const now=current(id);
      check((now.item ? digest(now.item) : null)===expected,'Изменилось после проверки: '+id);
      if (now.item) {
        check(localEdit ? now.text!==null && digest(now.text)===localEdit : now.status==='clean', 'Сохраните правки: '+id);
        check(ancestor(item,expected),'Расхождение версий: '+id);
        const history=path.join(state,'history'); ensure(history);
        const backup=path.join(history,expected+'.json');
        if (!regular(backup)) atomic(backup,JSON.stringify(now.item));
      } else {
        check(now.status==='absent' && !fs.existsSync(path.join(home,'.codex','skills',id,'SKILL.md')), 'Уже есть сторонний навык '+id);
        fs.mkdirSync(path.dirname(skillFile(id)),{mode:0o700});
      }
      const file=skillFile(id);
      check(read(file)===now.text,'Навык изменён одновременно: '+id);
      const next = render(item);
      atomic(file,next);
      try { atomic(recordFile(id),JSON.stringify(item,null,2)+'\n'); }
      catch(err) {
        if (now.text!==null && read(file)===next) atomic(file,now.text);
        throw err;
      }
    } finally {fs.closeSync(fd); fs.unlinkSync(lock);}
    return item;
  }
  function index() {
    const snap=snapshot();
    if (!snap.entries['share-codex-skills'] || snap.blocked['share-codex-skills']) return;
    const refs=path.join(root,'share-codex-skills','references');
    ensure(refs);
    const file=path.join(refs,'catalog.md');
    const header='# ShareCodexSkills · локальный индекс\n';
    const old=read(file);
    check(old===null || old.startsWith(header),'Пользовательский catalog.md сохранён');
    const lines=[header,'Поиск по названию, теме, проекту или машине. Путь к навыку относительно папки skills — <имя>/SKILL.md.',''];
    for (const r of Object.values(snap.entries)) {
      const v=revision(r);
      lines.push('- $'+r.id+' · '+r.title+' · '+v.version+' · '+v.at.slice(0,10)+' · '+r.description+' · '+[...new Set(r.sources.map(s=>s.device))].join(', ')+(snap.blocked[r.id]?' · есть локальные изменения':''));
    }
    const data=lines.join('\n')+'\n';
    if (old!==data) atomic(file,data);
  }
  function apply(changes) {
    const errors=[];
    for(const c of changes) {
      try {save(c.item,c.expected);}
      catch(e) {errors.push({id:c.item.id,message:e.message});}
    }
    index();
    return {errors,snap:snapshot()};
  }
  function cache() {paths(); return JSON.parse(read(cacheFile) || '{}');}
  function remember(items) {
    paths(); ensure(state);
    const memo=cache();
    for(const data of items) {
      alias(data.device);
      memo[data.device]=data;
    }
    atomic(cacheFile,JSON.stringify(memo,null,2));
  }
  // Overrides are machine-local. Never include these in a mesh snapshot.
  const localFile=key=>{
    check(['harbor','harbor-status'].includes(key),'Неверный файл');
    return path.join(state,key+'.json');
  };
  function local(key){
    paths();return JSON.parse(read(localFile(key))||'null');
  }
  function writeLocal(key,value,prior){
    paths();ensure(state);
    const file=localFile(key),lock=file+'.lock',fd=fs.openSync(lock,'wx',0o600);
    try{
      if(prior!==undefined)check(digest(local(key))===digest(prior),'Настройки изменились в другом окне');
      const body=JSON.stringify(value,null,2)+'\n';
      check(Buffer.byteLength(body)<=1500000,'Размер локальных настроек превышен');
      if(read(file)!==body)atomic(file,body);
    }finally{fs.closeSync(fd);fs.unlinkSync(lock);}
  }
  return {state,root,configFile,skillFile,config,configure,snapshot,current,save,index,apply,capture,cache,remember,local,writeLocal};
}

module.exports={check,alias,slug,digest,clean,validate,revision,ancestor,parseEdit,render,evolve,createStore,detectSecret};
