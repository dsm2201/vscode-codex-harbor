"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {checkDraft}=require("../scripts/release");
const {select,links}=require("../lib/releases");
const {version}=require("../package.json");
const tag="v"+version,file="codex-handoff-"+version+".vsix";
const bytes=Buffer.from("synthetic package"),sig=Buffer.alloc(384);
function fixture(folder){
    const assets=[[file,bytes],[file+".sig",sig]].map(([name,value])=>({
        name,state:"uploaded",size:value.length,browser_download_url:links.releases+"/download/"+folder+"/"+name,
        digest:"sha256:"+createHash("sha256").update(value).digest("hex")
    }));
    return {draft:true,tag_name:tag,prerelease:false,assets};
}
test("a draft accepts matching temporary asset URLs but the public updater rejects them",()=>{
    const draft=fixture("untagged-ba12cd34");
    checkDraft(draft,bytes,sig);
    checkDraft(fixture(tag),bytes,sig);
    assert.throws(()=>select({...draft,draft:false},"0.0.0"));
    assert.throws(()=>checkDraft({...draft,draft:false},bytes,sig));
    assert.throws(()=>checkDraft(draft,bytes,Buffer.alloc(384,1)));
});
test("reject draft URL substitution, mixed folders, extra assets and different package content",()=>{
    for(const folder of ["untagged-abc/other","untagged-../",tag+"0","untagged-xy"])assert.throws(()=>checkDraft(fixture(folder),bytes,sig));
    const draft=fixture("untagged-ba12cd34");
    draft.assets[0]=fixture("untagged-bbbbbbbb").assets[0];
    assert.throws(()=>checkDraft(draft,bytes,sig));
    const copy=fixture(tag);
    copy.assets[0].browser_download_url=copy.assets[0].browser_download_url.replace("github.com","example.invalid");
    assert.throws(()=>checkDraft(copy,bytes,sig));
    const extra=fixture(tag);
    extra.assets.push(extra.assets[0]);
    assert.throws(()=>checkDraft(extra,bytes,sig));
    assert.throws(()=>checkDraft(fixture(tag),Buffer.alloc(bytes.length),sig));
});
