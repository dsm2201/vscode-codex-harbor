"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{randomUUID,randomBytes}=require("node:crypto");
const {Exchange,hash,block,size}=require("../lib/exchange");
const {upload,download}=require("../lib/chatFiles");
function fixture(t){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-files-"));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const e=new Exchange(root),a={},id=randomUUID(),other=randomUUID();
    const call=(p,client=a,threadId=id)=>e.handle(client,{...p,threadId});
    return {call,other,a,dir:call({op:"list"}).dir};
}
test("explicit chat file transfer is chunked, checked, scoped and exclusive",async t=>{
    const {call,other,a,dir}=fixture(t),data=randomBytes(2*block+9),name="Проверка 2.zip";
    const file=await upload(call,name,data);
    assert.equal(file,path.join(dir,name));
    assert.deepEqual(await download(call,call({op:"list"}).files[0]),data);
    assert.deepEqual(call({op:"list"},a,other).files,[]);
    await assert.rejects(upload(call,name,data));
    assert.deepEqual(fs.readFileSync(file),data);
    fs.linkSync(file,path.join(dir,"link.txt"));
    assert.deepEqual(call({op:"list"}).files,[]);
    assert.throws(()=>call({op:"read",name,offset:0}));
});
test("interrupted or tampered files never commit, and retries cannot write twice",t=>{
    const {call,dir}=fixture(t),data=Buffer.from("one"),name="a.txt";
    const begin={op:"begin",name,digest:hash(data),bytes:3};
    for(const n of ["..\\a.txt","dir/a.txt","file.ps1","a.lnk","CON.txt","x.txt:other","abc\u202e.txt",".env"])
        assert.throws(()=>call({...begin,name:n}));
    assert.throws(()=>call({...begin,bytes:size+1}));
    const append={op:"append",offset:0,token:call(begin).token,part:data.toString("base64")};
    assert.throws(()=>call(append,{}));
    assert.throws(()=>call({...append,offset:3}));
    assert.throws(()=>call({...append,part:"YWJj"}));
    assert.deepEqual(fs.readdirSync(dir),[]);
    assert.throws(()=>call(append));
    append.token=call(begin).token;
    call(append);
    assert.throws(()=>call(append));
});
