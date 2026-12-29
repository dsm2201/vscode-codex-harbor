"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {peerNames}=require("../lib/windowDock");
test("a warm launch shows chats once, never on a resize, old request or invalid input",async t=>{
    const fs=require("node:fs"),path=require("node:path"),delay=require("node:timers/promises").setTimeout;
    const folder=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"dock-")),file=path.join(folder,"show-chats.id");
    const write=s=>fs.writeFileSync(file,s);
    let seen=0;
    write("a".repeat(32));
    const watcher=require("../lib/windowDock").watchLaunch(()=>{seen++;},file);
    t.after(()=>{watcher.dispose();fs.rmSync(folder,{recursive:true,force:true});});
    write("a".repeat(32));await delay(650);
    write("invalid");await delay(650);
    assert.equal(seen,0);
    write("b".repeat(32));
    for(let i=0;i<20&&!seen;i++)await delay(100);
    assert.equal(seen,1);
    write("b".repeat(32));await delay(650);
    write("c".repeat(32));fs.utimesSync(file,new Date(1),new Date(1));await delay(650);
    assert.equal(seen,1);
});
test("dock accepts two distinct RDP peer names and preserves their order",()=>{
    assert.equal(peerNames(["Device-1","Device_2"]),"Device-1,Device_2");
    for(const invalid of [[],["a"],["a","A"],["a","b","c"],["other","-v"],["host","localhost"],["x","a,b"],["host","a b"],["../file","x"]])
        assert.throws(()=>peerNames(invalid));
});
