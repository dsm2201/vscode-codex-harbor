"use strict";
// Maintainer command. Only a clean, reviewed main branch can be published.
const fs=require("node:fs"),path=require("node:path"),{execFileSync}=require("node:child_process");
const assert=require("node:assert/strict"),{createHash}=require("node:crypto");
const {base,run}=require("../lib/snapshots");
const {pace,response}=require("../lib/githubPace");
const {verify,links,latest,installRelease,newer}=require("../lib/releases");
const {version,publisher,name}=require("../package.json");
const root=path.resolve(__dirname,".."),tag="v"+version,repository="dsm2201/vscode-codex-harbor";
const dir=path.join(root,"release"),file="codex-handoff-"+version+".vsix";
const git=(...args)=>run(root,args,undefined,90000);
const hash=bytes=>"sha256:"+createHash("sha256").update(bytes).digest("hex");
function clean(){
    assert.equal(publisher+"."+name,"dsm2201.codex-handoff");
    assert.equal(git("branch","--show-current"),"main");
    assert.equal(git("remote","get-url","--push","origin"),links.repo+".git");
    assert.equal(git("status","--porcelain"),"","Commit reviewed changes before releasing.");
    assert.match(version,/^\d+\.\d+\.\d+$/);
    return git("rev-parse","HEAD");
}
function checkVersion(bytes,signature){
    assert.equal(signature.length,384);
    return verify(version,bytes,signature);
}
async function request(method,route,body){
    const upload=Buffer.isBuffer(body);
    const host=upload?"uploads.github.com":"api.github.com";
    return pace(base(),"publish",async pause=>{
        const reply=run(root,["credential","fill"],"protocol=https\nhost=github.com\nusername=dsm2201\n\n",15000);
        const token=reply.match(/^password=(.+)$/m)?.[1];
        if(!token)throw Error("GitHub sign-in is required");
        const result=await fetch("https://"+host+"/repos/"+repository+route,{
            method,redirect:"error",signal:AbortSignal.timeout(60000),
            headers:{Authorization:"Bearer "+token,Accept:"application/vnd.github+json","User-Agent":"Harbor-Release",
                "Content-Type":upload?"application/octet-stream":"application/json"},
            body:upload?body:body&&JSON.stringify(body)
        });
        const data=await result.json();
        pause(response(result.status,result.headers,data.message));
        return data;
    });
}
// GitHub uses temporary untagged URLs while a new tag is still in draft.
// Only draft metadata can have such a URL. Never follow it or pass it to the updater.
function checkDraft(staged,bytes,sig){
    assert.ok(staged.draft===true&&staged.tag_name===tag&&staged.prerelease===false);
    assert.equal(staged.assets.length,2);
    const prefix=links.releases+"/download/";
    let folder;
    for(const [name,content] of [[file,bytes],[file+".sig",sig]]){
        const asset=staged.assets.find(a=>a.name===name);
        assert.ok(asset);
        const url=asset.browser_download_url;
        assert.ok(url.startsWith(prefix)&&url.endsWith("/"+name));
        const key=url.slice(prefix.length,-name.length-1);
        assert.ok(key===tag||/^untagged-[a-f0-9]+$/.test(key));
        if(folder)assert.equal(key,folder);
        folder=key;
        assert.equal(asset.state,"uploaded");assert.equal(asset.size,content.length);assert.equal(asset.digest,hash(content));
    }
}
// The public latest endpoint can cache the previous release for a minute.
async function publicVersion(query=latest,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))){
    for(let i=0;;i++){
        let candidate;
        try{candidate=await query("0.0.0");}
        catch(e){if(e.reason!=="missing"||i>=4)throw e;}
        if(candidate?.version===version)return candidate;
        if(i>=4||(candidate&&newer(candidate.version,version)))throw Error("Check the latest public tag before retrying verification.");
        await wait([5000,10000,20000,30000][i]);
    }
}
module.exports={checkDraft,publicVersion};
async function release(){
    const resume=process.argv[2]==="--resume";
    const commit=clean();
    const notes=fs.readFileSync(path.join(root,"CHANGELOG.md"),"utf8").split(/^## /m).find(s=>s.startsWith(version+"\n")||s.startsWith(version+"\r\n"))?.split("\n").slice(1).join("\n").trim();
    assert.ok(notes&&notes.length<5000,"Missing release notes");
    const exec=(cmd,args)=>execFileSync(cmd,args,{cwd:root,windowsHide:true,stdio:"inherit"});
    if(!process.env.npm_execpath)throw Error("Use npm run release");
    if(!resume)exec(process.execPath,[process.env.npm_execpath,"run","build"]);
    // The Windows launcher tests start several child processes per fixture.
    const testArgs=require("../package.json").scripts.test.split(" ");
    assert.deepEqual(testArgs.slice(0,2),["node","--test"]);
    exec(process.execPath,["--test","--test-concurrency=4",...testArgs.slice(2)]);
    exec(process.execPath,["scripts/audit.js"]);
    if(!resume)exec(path.join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe"),["-NoProfile","-NonInteractive","-File",path.join(root,"scripts/sign.ps1")]);
    const bytes=fs.readFileSync(path.join(dir,file)),sig=fs.readFileSync(path.join(dir,file+".sig"));
    checkVersion(bytes,sig);
    const info=await request("GET","");
    assert.equal(info.full_name,repository);
    assert.equal(info.private,false);
    assert.equal(info.permissions?.push,true);
    assert.equal(clean(),commit);
    await pace(base(),"push",()=>git("push","origin",commit+":refs/heads/main"));
    const branch=await request("GET","/commits/main");
    assert.equal(branch.sha,commit);
    const releases=await request("GET","/releases?per_page=100");
    let draft=releases.find(r=>r.tag_name===tag);
    if(resume){
        assert.ok(draft?.draft&&Number.isSafeInteger(draft.id)&&/^[a-f0-9]{40}$/.test(draft.target_commitish),"Cannot resume without the original draft");
        checkDraft(draft,bytes,sig);
        if(draft.target_commitish!==commit){
            git("merge-base","--is-ancestor",draft.target_commitish,commit);
            const changes=git("diff","--name-only",draft.target_commitish,commit).split("\n");
            assert.ok(changes.every(f=>["scripts/release.js","test/releaseDraft.test.js"].includes(f)),"Package inputs changed. A new draft is required.");
            draft=await request("PATCH","/releases/"+draft.id,{tag_name:tag,target_commitish:commit,draft:true});
        }
    }
    if(!draft)draft=await request("POST","/releases",{tag_name:tag,target_commitish:commit,name:"Codex Harbor "+version,body:notes,draft:true,prerelease:false});
    assert.ok(draft.draft&&draft.tag_name===tag&&draft.target_commitish===commit&&Number.isSafeInteger(draft.id),"Existing version or draft points to a different commit.");
    const route="/releases/"+draft.id;
    for(const [name,content] of [[file,bytes],[file+".sig",sig]]){
        const asset=draft.assets.find(a=>a.name===name)||await request("POST",route+"/assets?name="+encodeURIComponent(name),content);
        assert.equal(asset.state,"uploaded");assert.equal(asset.size,content.length);assert.equal(asset.digest,hash(content));
    }
    const staged=await request("GET",route);
    assert.ok(staged.draft&&staged.tag_name===tag&&staged.target_commitish===commit);
    assert.equal(staged.assets.length,2);
    assert.equal(staged.body.replaceAll("\r\n","\n"),notes.replaceAll("\r\n","\n"));
    checkDraft(staged,bytes,sig);
    const published=await request("PATCH",route,{tag_name:tag,target_commitish:commit,draft:false,make_latest:"true"});
    assert.equal(published.draft,false);
    console.log("Published",published.html_url);
    await verifyPublic(bytes);
}
async function verifyPublic(bytes=fs.readFileSync(path.join(dir,file))){
    const candidate=await publicVersion();
    await installRelease(candidate,dir,async temp=>{
        assert.equal(hash(fs.readFileSync(temp)),hash(bytes));
        console.log("Verified public download and signature",hash(bytes));
    });
}
if(require.main===module){
    (process.argv[2]==="--verify"?verifyPublic():release()).catch(err=>{console.error(err.message);process.exitCode=1;});
}
