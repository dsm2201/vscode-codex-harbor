const test = require("node:test");
const assert = require("node:assert/strict");
const {sessionEvent} = require("../bin/session-failure");
const {recoveryPair, unchanged, sharedHistory} = require("../dist/recovery");
const source = {id:"one",name:"Primary",enabled:true,email:"source@example.invalid"};
const dsm = {id:"two",name:"backup",enabled:true,email:"target@example.invalid"};
const live = {accountId:source.id, runtimeId:"here",phase:"idle",activeTurns:false,startedAt:1,authFailure:{at:2,accountId:"one",issue:"revoked"}};
const pair=(accounts=[source,dsm],state=live,selected="one",waiting=false)=>recoveryPair(accounts,state,selected,waiting);
test("three BACKUP aliases, current source and stale confirmation guards",()=>{
  for(const name of ["Backup","backup","BACKUP"]) assert.equal(pair([source,{...dsm,name}]).target.id,dsm.id);
  assert.ok(unchanged(pair(),pair()));
  assert.ok(pair(undefined,{...live,accountId:undefined}));
  assert.equal(pair(undefined,{...live,accountId:"two"}),undefined);
  assert.ok(!unchanged(pair(),pair(undefined,{...live,runtimeId:"different"})));
  assert.ok(!unchanged(pair(),pair(undefined,{...live,authFailure:undefined})));
  assert.ok(!unchanged(pair(),pair([source,{...dsm,email:"new@example.invalid"}])));
  for(const p of [pair([source]),pair([source,dsm,{...dsm,id:"three",name:"Backup"}]),pair([source,{...dsm,name:"BACKUP backup"}]),
    pair([source,{...dsm,enabled:false}]),pair([source,{...dsm,importStatus:"needsLogin"}]),pair([{...source,name:"Other"},dsm]),
    pair(undefined,{...live,activeTurns:true}),pair(undefined,{...live,phase:"switching"}),pair(undefined,live,"another"),
    pair(undefined,live,"one",true),pair(undefined,{...live,authFailure:{...live.authFailure,issue:"limited"}})]) assert.equal(p,undefined);
});
test("reject non-shared history",async()=>{
  assert.equal(await sharedHistory(pair(),""),false);
});
test("diagnose only final backend auth errors and never inspect successful histories",()=>{
  const error={message:"Your refresh token was revoked."};
  assert.equal(sessionEvent({method:"turn/completed",params:{turn:{status:"failed",error}}}),"revoked");
  assert.equal(sessionEvent({method:"error",params:{error,willRetry:false}}),"revoked");
  assert.equal(sessionEvent({method:"error",params:{error,willRetry:true}}),undefined);
  assert.equal(sessionEvent({method:"item/completed",params:{error}}),undefined);
  assert.equal(sessionEvent({method:"turn/completed",params:{turn:{status:"completed",items:[error]}}}),"clear");
  assert.equal(sessionEvent({error},"thread/read"),undefined);
  assert.equal(sessionEvent({error:{message:"refresh_token_invalidated"}},"turn/start"),"revoked");
  assert.equal(sessionEvent({error:{message:"refresh token expired"}},"account/read"),"expired");
  assert.equal(sessionEvent({error:{message:"empty refresh_token"}},"account/read"),"login");
  assert.equal(sessionEvent({error:{message:"refresh_token is missing"}},"turn/start"),"login");
  assert.equal(sessionEvent({error:{message:"403 forbidden: empty refresh_token"}},"turn/start"),undefined);
  for(const message of ["429 too many requests", "403 Forbidden", "offline", "network timeout", "quota", "auth server error 503"])
    assert.equal(sessionEvent({error:{message}},"turn/start"),undefined);
});
