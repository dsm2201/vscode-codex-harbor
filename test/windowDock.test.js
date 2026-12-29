"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {peerNames}=require("../lib/windowDock");
test("dock accepts two distinct RDP peer names and preserves their order",()=>{
    assert.equal(peerNames(["Device-1","Device_2"]),"Device-1,Device_2");
    for(const invalid of [[],["a"],["a","A"],["a","b","c"],["other","-v"],["host","localhost"],["x","a,b"],["host","a b"],["../file","x"]])
        assert.throws(()=>peerNames(invalid));
});
