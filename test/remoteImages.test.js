"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {RemoteImages,raster,targets}=require("../lib/remoteImages");
const cwd="E:\\work\\projects\\main",file="E:/work/projects/other/preview/phone.png";
const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X2NDWQAAAABJRU5ErkJggg==","base64");
function harness(t,options={}){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"handoff-raster-"));
    const requests=[];
    const create=host=>new RemoteImages(dir,host,async(method,{path:p})=>{
        requests.push({method,path:p});
        if(options.fail)throw Error("offline");
        const isFile=/\.png$/i.test(p);
        if(method==="fs/getMetadata")return {result:{isDirectory:!isFile,isFile,isSymlink:!!options.link,sizeBytes:options.size??png.length}};
        assert.equal(method,"fs/readFile");
        return {result:{dataBase64:(options.bytes||png).toString("base64")}};
    });
    const images=create("aaa");
    t.after(()=>{images.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});});
    return {dir,images,create,requests};
}
const msg=text=>({type:"agentMessage",text});
test("file paths accept screenshots in this project and adjacent preview output only",()=>{
    assert.equal(raster(file,cwd),file.replaceAll("/","\\"));
    assert.equal(raster("./demo%20screen.png",cwd),cwd+"\\demo screen.png");
    assert.equal(raster("file:///E:/work/projects/main/a.jpg",cwd),cwd+"\\a.jpg");
    for(const bad of ["E:/work/projects/other/private.png","D:/windows/system32/a.png","//server/share/test.png",
        "file://evil/path.png","../x.png","E:/work/projects/main/%2e%2e/test.png","photo.png:extra.png",
        "blob.svg","NUL.png","dir /test.png","\\\\?\\E:\\work\\projects\\main\\test.png","https://images.example/file.png"])
        assert.equal(raster(bad,cwd),undefined,bad);
});
test("history rewrites inline images and linked files, preserving code, user prompts and web URLs",async t=>{
    const {dir,images,requests,create}=harness(t);
    const code="\x60![code](private.png)\x60",url="[web](https://img.example/t.png)";
    const i=msg("![Screen]("+file+") [again]("+file+") "+url+" "+code),user={type:"userMessage",text:i.text},other={type:"commandExecution",text:i.text};
    await images.transform({result:{thread:{turns:[{items:[i,user,other]}]}}},cwd,"thread/read");
    assert.equal(user.text,other.text);assert.ok(user.text.includes(file));assert.ok(i.text.includes(url));assert.ok(i.text.includes(code));
    const links=targets(i.text);
    assert.equal(links.length,2);
    assert.equal(links[0].value,links[1].value);
    assert.equal(requests.filter(x=>x.method==="fs/readFile").length,1);
    assert.equal(fs.readFileSync(links[0].value).equals(png),true);
    assert.equal(path.dirname(links[0].value).replaceAll("/","\\"),path.join(dir,"desk-previews","aaa").replaceAll("/","\\"));
    const another=msg("[Shot]("+file+")");
    await create("bbb").render([another],cwd);
    assert.notEqual(targets(another.text)[0].value,links[0].value);
});
test("streamed links split at any position resolve without altering another thread",async t=>{
    const {images}=harness(t);
    const input="Hello ![Demo]("+file+") world!";
    const expected=msg(input);
    await images.render([expected],cwd);
    for(let i=1;i<input.length;i++){
        let output="";
        for(const delta of [input.slice(0,i),input.slice(i)]){
            const m={method:"item/agentMessage/delta",params:{threadId:"first",itemId:"item",delta}};
            await images.transform(m,cwd);
            output+=m.params.delta;
            const another={method:m.method,params:{threadId:"second",itemId:"item",delta:"another"}};
            await images.transform(another,cwd);
            assert.equal(another.params.delta,"another");
        }
        assert.equal(output,expected.text,"split "+i);
    }
});
test("a filename with parentheses survives every streaming split",async t=>{
    const {images}=harness(t);
    const text="![Demo]("+file.replace("phone.png","phone(1).png")+")",expected=msg(text);
    await images.render([expected],cwd);
    assert.notEqual(expected.text,text);
    for(let i=1;i<text.length;i++){
        let out="";
        for(const delta of [text.slice(0,i),text.slice(i)]){
            const m={method:"item/agentMessage/delta",params:{threadId:"x",itemId:"id",delta}};
            await images.transform(m,cwd);
            out+=m.params.delta;
        }
        assert.equal(out,expected.text,"split "+i);
    }
});
test("plain text does not queue or jump ahead of a pending preview on the same thread",async t=>{
    const {images}=harness(t),output=[];
    function send(thread,delta){
        images.forward(thread,cwd,{method:"item/agentMessage/delta",params:{threadId:thread,itemId:"i",delta}},m=>output.push(m.params.delta));
    }
    send("a","first");
    assert.equal(images.queue.size,0);
    send("a","![View]("+file+")");send("a","third");send("b","other");
    assert.deepEqual(output,["first","other"]);
    await images.queue.get("a");
    assert.equal(output.length,4);
    assert.ok(fs.existsSync(targets(output[2])[0].value));
    assert.equal(output.at(-1),"third");
});
test("native image view and generated file paths use a matching local URI",async t=>{
    const {images}=harness(t);
    const view={type:"imageView",path:file,pathUri:"file:///"+file};
    const generated={type:"imageGeneration",savedPath:file,result:"untouched"};
    await images.render([view,generated],cwd);
    assert.ok(fs.existsSync(view.path));
    assert.equal(view.pathUri,require("node:url").pathToFileURL(view.path).href);
    assert.equal(generated.savedPath,view.path);assert.equal(generated.result,"untouched");
});
test("trailing brackets are returned intact before the completed item",async t=>{
    const {images}=harness(t),output=[];
    images.forward("a",cwd,{method:"item/agentMessage/delta",params:{threadId:"a",itemId:"id",delta:"Array []"}},v=>output.push(v));
    images.forward("a",cwd,{method:"item/completed",params:{threadId:"a",item:{type:"agentMessage",id:"id",text:"Array []"}}},v=>output.push(v));
    await images.queue.get("a");
    assert.equal(output.slice(0,-1).map(v=>v.params.delta).join(""),"Array []");
});
test("out of order IO preserves the original message order for that thread",async t=>{
    const {images}=harness(t),output=[];
    const m={method:"item/completed",params:{item:msg("![Only]("+file+")")}};
    images.forward("a",cwd,m,r=>output.push(r.method));
    images.forward("a",cwd,{method:"turn/completed",params:{}},r=>output.push(r.method));
    images.forward("b",cwd,{method:"other",params:{}},r=>output.push(r.method));
    await Promise.all(images.queue.values());
    assert.deepEqual(output,["other","item/completed","turn/completed"]);
});
test("non-images, oversize files, junctions and lost connections cannot expose a same-name local file",async t=>{
    for(const options of [{link:true},{size:8388609},{bytes:Buffer.alloc(png.length,65)},{fail:true}]){
        const {images,requests}=harness(t,options);
        const item=msg("![Photo]("+file+")");
        await images.render([item],cwd);
        const dest=targets(item.text)[0].value;
        assert.match(dest,/unavailable-/);
        assert.equal(fs.existsSync(dest),false);
        if(!options.bytes)assert.ok(!requests.some(r=>r.method==="fs/readFile"));
    }
});
