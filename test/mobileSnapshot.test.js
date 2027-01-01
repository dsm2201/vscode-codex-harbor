"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {createRequire}=require("node:module");
const bg=require("../lib/background");
const project=path.resolve(__dirname,"..");
const parts=["store","preferences","native","knowledge"].map(name=>"skills/lib/"+name+".js");
function fixture(t){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-stage-"));
    t.after(()=>{if(path.dirname(fs.realpathSync.native(root))===fs.realpathSync.native(os.tmpdir()))
        fs.rmSync(root,{recursive:true,force:true,maxRetries:3});});
    const src=path.join(root,"source"),dest=bg.edition(root,bg.version);
    function write(rel,data="{}"){
        const f=path.join(src,rel);
        fs.mkdirSync(path.dirname(f),{recursive:true});
        fs.writeFileSync(f,data);
    }
    write("package.json",JSON.stringify({name:"codex-handoff",publisher:"dsm2201",version:bg.version}));
    for(const f of ["lib/deskHost.js","lib/standalone.js","lib/background.js","lib/mobileWorkers.js","desk/server.js",
        "profiles/bin/rpc-lines.js","assets/HarborTray.exe","assets/harbor.png","assets/HandoffView.exe","assets/HandoffRelay.exe"])write(f);
    return {root,src,dest,write,stage:()=>bg.install(root,src)};
}
test("a previous installer may leave an entire reader directory out of an otherwise valid edition",t=>{
    const {src,dest,stage,write}=fixture(t);
    write("lib/knowledgeVault.js");
    for(const f of parts)write(f,"// "+f);
    fs.cpSync(src,dest,{recursive:true,filter:f=>path.basename(f)!=="skills"});
    const tray=path.join(dest,"assets/HarborTray.exe"),before=fs.statSync(tray,{bigint:true});
    stage();
    for(const f of parts)assert.equal(fs.readFileSync(path.join(dest,f),"utf8"),"// "+f);
    const repaired=path.join(dest,parts[0]),time=fs.statSync(repaired,{bigint:true}).mtimeNs;
    stage();
    assert.equal(fs.statSync(repaired,{bigint:true}).mtimeNs,time);
    assert.equal(fs.statSync(tray,{bigint:true}).ino,before.ino);
    assert.equal(fs.statSync(tray,{bigint:true}).mtimeNs,before.mtimeNs);
});
test("a conflicting file blocks the repair before any other file is added",t=>{
    const {dest,stage,write}=fixture(t);
    write("lib/skillReaderBundle.js","// bundled");
    stage();
    const missing=path.join(dest,"lib/deskHost.js"),conflict=path.join(dest,"lib/skillReaderBundle.js");
    fs.unlinkSync(missing);
    fs.writeFileSync(conflict,"// changed");
    assert.throws(stage,/файлы/);
    assert.equal(fs.readFileSync(conflict,"utf8"),"// changed");
    assert.ok(!fs.existsSync(missing));
    fs.unlinkSync(conflict);
    stage();
    assert.equal(fs.readFileSync(conflict,"utf8"),"// bundled");
    assert.ok(fs.existsSync(missing));
});
test("reinstalling the same VSIX can change VS Code metadata but cannot change the manifest",t=>{
    const {src,dest,stage}=fixture(t);
    stage();
    const f=path.join(src,"package.json"),data=JSON.parse(fs.readFileSync(f,"utf8"));
    data.__metadata={installedTimestamp:123};
    fs.writeFileSync(f,JSON.stringify(data));
    stage();
    assert.equal(JSON.parse(fs.readFileSync(path.join(dest,"package.json"))).__metadata,undefined);
    data.main="./other.js";
    fs.writeFileSync(f,JSON.stringify(data));
    assert.throws(stage,/файлы/);
});
test("background repair refuses linked parents and hard-linked targets",t=>{
    const {dest,root,stage,write}=fixture(t);
    stage();
    const other=path.join(root,"other"),link=path.join(dest,"desk","public");
    fs.mkdirSync(other);
    fs.symlinkSync(other,link,process.platform==="win32"?"junction":"dir");
    t.after(()=>{if(fs.lstatSync(link,{throwIfNoEntry:false})?.isSymbolicLink())fs.unlinkSync(link);});
    write("desk/public/office.js");
    assert.throws(stage,/файлы/);
    assert.deepEqual(fs.readdirSync(other),[]);
    fs.unlinkSync(link);
    fs.linkSync(path.join(dest,"desk/server.js"),path.join(other,"duplicate"));
    assert.throws(stage,/файлы/);
    assert.equal(fs.existsSync(link),false);
});
test("4.1 layout loads the new advisor, approved sources and search before the editor reloads",t=>{
    const {root,src}=fixture(t),staged=path.join(root,"legacy");
    // The old editor only copies lib/ and desk/ and can quit at this point.
    fs.cpSync(path.join(project,"lib"),path.join(staged,"lib"),{recursive:true});
    fs.cpSync(path.join(project,"desk"),path.join(staged,"desk"),{recursive:true,filter:f=>path.basename(f)!=="test"});
    fs.copyFileSync(path.join(src,"package.json"),path.join(staged,"package.json"));
    const bundle=path.join(staged,"lib/skillReaderBundle.js");
    if(!fs.existsSync(bundle))require("esbuild").buildSync({entryPoints:[path.join(project,"lib/skillReader.js")],
        platform:"node",target:"node20",format:"cjs",bundle:true,outfile:bundle});
    assert.ok(!fs.existsSync(path.join(staged,"skills")));
    const load=createRequire(path.join(staged,"package.json"));
    const {Advisor}=load("./lib/officeAdvisor"),{sources}=load("./lib/knowledgeSource"),{KnowledgeVault}=load("./lib/knowledgeVault");
    assert.equal(typeof Advisor,"function");
    const home=path.join(root,"profile"),cwd=path.join(root,"test-project");
    fs.mkdirSync(home);fs.mkdirSync(cwd);
    const store=require("../skills/lib/store").createStore(home);
    store.configure("test-pc",[]);
    require("../skills/lib/preferences").pin(store,cwd,{skills:["hardware"],learn:true});
    const routes={routes:[{cwd,skills:["hardware"],learn:true}],installed:["hardware"],blocked:[]};
    fs.writeFileSync(path.join(cwd,"PROJECT_CONTEXT.md"),
        "## Решения для Harbor\n- printer | Проверить кабель | Печать недоступна | Напечатана страница\n");
    const id="harbor-notes-hardware";
    assert.deepEqual(require("../skills/lib/knowledge").learn(store,routes).updated,[id]);
    routes.installed.push(id);routes.routes[0].skills.push(id);
    fs.writeFileSync(path.join(store.state,"project-routes.json"),JSON.stringify(routes));
    const items=sources(home);
    assert.deepEqual(items,require("../lib/knowledgeSource").sources(home));
    assert.equal(items.length,1);
    const vault=new KnowledgeVault(path.join(root,"office"),()=>[],()=>items);
    t.after(()=>vault.close());
    vault.enable(path.join(root,"notes"),["hardware"]);
    assert.equal(vault.search("кабель",{context:true}).hits[0].key,"printer");
    assert.equal(load("./lib/specialistCard").plain("Мастер",30),"Мастер");
    assert.throws(()=>load("./lib/specialistCard").plain("token=private",30));
});
