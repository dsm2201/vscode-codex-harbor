'use strict';
// This factory also runs from stdin on the peer. Keep it self-contained.
// A native record stores exact UTF-8 bytes, including BOM and line endings.
// Never evaluate a skill, expand environment variables or follow file links.
module.exports=function nativePackages({check,slug,digest,detectSecret}){
  const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
  const limit=192*1024,maxFiles=64;
  const order=(x,y)=>x.name<y.name?-1:x.name>y.name?1:0;
  function location(p,folder){
    const stat=fs.lstatSync(p);
    const canonical=fs.realpathSync.native(p);
    check(!stat.isSymbolicLink()&&(folder?stat.isDirectory():stat.isFile()&&stat.nlink===1)&&
      path.relative(canonical,path.resolve(p))==='','Ссылка или неподдерживаемый тип файла');
    return stat;
  }
  function allowed(name,dir=false){
    check(typeof name==='string'&&name.length<=200,'Слишком длинное имя');
    const parts=name.split('/');
    check(parts.length<=6&&parts.every(n=>/^[\p{L}\d_][\p{L}\d_. -]*$/u.test(n)&&
      !/[. ]$/.test(n)&&!/^(?:con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(n)),'Проверьте имена и скрытые файлы');
    const refs=parts[0]==='references';
    if(dir)check(name==='agents'||refs,'В папке есть дополнительные каталоги. Нужна проверка');
    else check(name==='SKILL.md'||name==='agents/openai.yaml'||refs&&parts.length>1&&/\.(?:md|txt|json|ya?ml)$/i.test(name),
      'Есть дополнительные файлы вне поддерживаемого формата. Нужна проверка');
    check(!/(?:^|\/)(?:auth|credentials?|tokens?|secrets?|passwords?|cookies?|private|accounts?)(?:\.|$)/i.test(name),'Проверьте служебные файлы');
  }
  function scan(dir){
    let size=0,count=0;
    const files=[];
    function walk(parent,relative){
      location(parent,true);
      for(const entry of fs.readdirSync(parent,{withFileTypes:true})){
        check(++count<=100,'Слишком много объектов в папке');
        const name=relative+entry.name,file=path.join(parent,entry.name);
        check(!entry.isSymbolicLink(),'Обнаружена ссылка');
        allowed(name,entry.isDirectory());
        if(entry.isDirectory()){walk(file,name+'/');continue;}
        size+=location(file,false).size;
        check(files.length<maxFiles&&size<=limit,'Пакет превышает лимит');
        const bytes=fs.readFileSync(file),text=bytes.toString('utf8');
        check(bytes.equals(Buffer.from(text)),'Ожидается текст UTF-8');
        files.push({name,text});
      }
    }
    walk(dir,'');
    return files.sort(order);
  }
  function scalar(value){
    const raw=value.trim();
    if(raw.startsWith('"')){
      try{const parsed=JSON.parse(raw);if(typeof parsed==='string')return parsed;}catch{}
      throw Error('Проверьте кавычки в заголовке');
    }
    if(raw.startsWith("'")){
      check(/^'(?:[^']|'')*'$/.test(raw),'Проверьте кавычки в заголовке');
      return raw.slice(1,-1).replaceAll("''","'");
    }
    check(!/^[\[\]{}*!&]/.test(raw),'Неподдерживаемое поле заголовка');
    return raw.replace(/\s+#.*$/,'').trim();
  }
  function markdown(id,raw){
    const text=raw.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
    const match=/^---[ \t]*\n([\s\S]*?)\n---[ \t]*\n([\s\S]+)$/.exec(text);
    check(match&&match[1].length<=8192,'Нужен корректный заголовок SKILL.md');
    const keys=new Map(),lines=match[1].split('\n');
    for(let i=0;i<lines.length;i++){
      const m=/^(name|description):[ \t]*(.*)$/.exec(lines[i]);
      if(!m)continue;
      check(!keys.has(m[1]),'Повтор поля заголовка');
      let value=m[2];
      if(/^[|>][-+]?\s*$/.test(value)){
        const block=[];
        while(i+1<lines.length&&/^(?:\s|$)/.test(lines[i+1]))block.push(lines[++i].trim());
        value=block.join(' ').trim();
      }else value=scalar(value);
      keys.set(m[1],value);
    }
    check(keys.get('name')===slug(id),'Имя в SKILL.md отличается от имени папки');
    const description=keys.get('description');
    check(description,'Нет описания навыка');
    const body=match[2].trim(),title=(body.match(/^#\s+([^\n]+)/)?.[1]||id).trim();
    return {title,description,body};
  }
  function validate(id,files){
    check(Array.isArray(files)&&files.length>0&&files.length<=maxFiles,'Неполный пакет');
    let size=0,previous;
    const seen=new Set();
    for(const f of files){
      check(f&&Object.keys(f).sort().join(' ')==='name text'&&typeof f.text==='string','Некорректный файл пакета');
      allowed(f.name);
      const key=f.name.normalize('NFC').toLowerCase();
      check(!seen.has(key)&&(!previous||order(previous,f)<0),'Повтор или неверный порядок файлов');
      seen.add(key);previous=f;
      size+=Buffer.byteLength(f.text);
      check(size<=limit&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\u202a-\u202e\u2066-\u2069]/.test(f.text)&&
        Buffer.from(f.text).toString('utf8')===f.text,'Нужны текстовые файлы до 192 КиБ');
      detectSecret(f.name+'\n'+f.text);
      check(!/(?:gh[pousr]_|github_pat_|sk-(?:proj-)?)[\w-]{16,}|(?:^|\s)Bearer\s+[\w.-]{12,}|\beyJ[\w-]{12,}\.[\w-]{10,}\.[\w-]+|(?:access[_-]?token|password|api[_-]?key|secret|authorization|client[_-]?secret)["']?\s*[:=]\s*["']?[\w.-]{5,}/im.test(f.text),
        'В файлах возможны конфиденциальные данные');
    }
    const main=files.find(f=>f.name==='SKILL.md');
    check(main,'Отсутствует SKILL.md');
    return markdown(id,main.text);
  }
  function fields(id,dir,sources){
    const files=scan(dir);
    return {id,...validate(id,files),files,sources};
  }
  function preview(files){
    return files.map(f=>'--- '+f.name+' ---\n'+f.text).join('\n\n');
  }
  // Stage a complete tree outside the scanned skills roots. A receiver must
  // re-check both metadata and files before replacing the previous revision.
  function install(dir,state,item,previous,persist){
    validate(item.id,item.files);
    location(state,true);
    const expected=previous?.files;
    const token=crypto.randomUUID(),stage=path.join(state,'incoming-'+token);
    const old=path.join(state,'previous-'+token);
    const exact=p=>digest(scan(p))===digest(item.files);
    const unchanged=p=>digest(scan(p))===digest(expected);
    check(!expected||expected.every(x=>item.files.some(y=>x.name===y.name)),'В новой версии отсутствует файл. Проверьте копии');
    fs.mkdirSync(stage,{mode:0o700});
    let moved=false,installed=false,done=false;
    try{
      for(const f of item.files){
        const dest=path.join(stage,...f.name.split('/'));
        check(path.relative(stage,dest).split(path.sep)[0]!=='..','Недопустимый путь');
        fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});
        location(path.dirname(dest),true);
        fs.writeFileSync(dest,f.text,{flag:'wx',mode:0o600});
      }
      check(exact(stage),'Ошибка проверки временной копии');
      if(expected){
        check(unchanged(dir),'Папка изменилась во время обмена');
        fs.renameSync(dir,old);moved=true;
        check(unchanged(old),'Папка изменилась во время обмена');
      }
      check(!fs.lstatSync(dir,{throwIfNoEntry:false}),'Папка уже занята');
      fs.renameSync(stage,dir);installed=true;
      check(exact(dir),'Ошибка проверки установленной копии');
      persist();done=true;
    }catch(e){
      if(installed&&exact(dir))fs.renameSync(dir,stage);
      if(moved&&!fs.existsSync(dir))fs.renameSync(old,dir);
      throw e;
    }finally{
      // Only remove files we wrote and verified. Preserve unexpected edits.
      const clean=(folder,files)=>{
        try{
          if(!fs.existsSync(folder)||digest(scan(folder))!==digest(files))return;
          const dirs=new Set([folder]);
          for(const f of files){
            const name=path.join(folder,f.name);
            for(let d=path.dirname(name);d!==folder;d=path.dirname(d))dirs.add(d);
            fs.unlinkSync(name);
          }
          for(const d of [...dirs].sort((a,b)=>b.length-a.length))fs.rmdirSync(d);
        }catch{}
      };
      clean(stage,item.files);
      if(done&&moved)clean(old,expected);
    }
  }
  return {scan,validate,fields,install,preview,location,allowed};
};
