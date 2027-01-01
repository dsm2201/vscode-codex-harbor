"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const path=require("node:path"),fs=require("node:fs"),os=require("node:os");
const {randomUUID}=require("node:crypto");
const {Office}=require("../lib/office");
const {Finance,resolveRange,inspect}=require("../lib/finance");
const google=require("../lib/googleSetup");

const columns=["Дата","Расход","Сумма","Harbor ID"];
const form={date:"2027-01-03",name:"Чипсы",amount:"300,50"};
function mock(t){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"office-test-"));
    const desk={hosts:new Map([["local",{spec:{id:"local",local:true}}]])};
    const office=new Office(dir,desk);
    t.after(()=>{office.dispose();fs.rmSync(dir,{recursive:true,force:true});});
    const v={records:[columns],writes:0,ok:true,entry:{label:"Бюджет",binding:randomUUID(),template:"{Месяц} {YYYY}",block:"F8",refresh_token:"do-not-share"}};
    const source={read:async()=>v.entry,api:async()=>({
        rows:async r=>{assert.equal(r,"'Январь 2027'!F8:I");return v.records;},
        append:async (r,row)=>{v.writes++;v.records.push(row);if(v.timeout)throw Error("no reply");}
    })};
    office.finance=new Finance(office,source);
    return Object.assign(v,{office,rpc:(op,args={},client="trusted")=>office.handle({op,...args},client,()=>v.ok)});
}
test("Finance validates monthly sheet, date, headings, contiguous range and formulas",()=>{
    assert.deepEqual(resolveRange({template:"O'Brien {YYYY}-{MM}",block:"Z5"},form.date),{title:"O'Brien 2027-01",a1:"'O''Brien 2027-01'!Z5:AC"});
    for(const block of ["a1:A4","A0","A-1","!Q2","AAAA1"])assert.throws(()=>resolveRange({template:"x",block},form.date));
    assert.throws(()=>resolveRange({template:"x",block:"A1"},"2026-02-29"));
    for(const r of [[],[["x"]],[columns,[]],[columns,[form.date,"=A1",1,"X"]],[columns,[form.date,"x","=A2",randomUUID()]]])assert.throws(()=>inspect(r));
});
test("Finance confirmation is single use, bound to client, credentials stay private, exact totals",async t=>{
    const v=mock(t),preview=await v.rpc("financePreview",form);
    assert.equal(v.writes,0);
    assert.equal(preview.amount,300.5);
    assert.ok(!JSON.stringify(preview).includes("do-not-share"));
    const id=preview.id;
    await assert.rejects(v.rpc("financeConfirm",{id},"other"));
    const results=await Promise.allSettled([v.rpc("financeConfirm",{id}),v.rpc("financeConfirm",{id})]);
    assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
    assert.equal(v.writes,1);
    assert.deepEqual(v.records[1],[form.date,form.name,300.5,id]);
    assert.equal((await v.rpc("state")).jobs[0].state,"done");
    assert.equal((await v.rpc("financeStats",form)).total,300.5);
    await assert.rejects(v.rpc("financePreview",form));
    for(const amount of ["-1","2.555","1e3","0"])await assert.rejects(v.rpc("financePreview",{...form,amount}));
    await assert.rejects(v.rpc("financePreview",{...form,name:"=cmd"}));
});
test("Finance unknown write is reconciled by reading only. A second relay is blocked",async t=>{
    const v=mock(t);v.timeout=true;
    const {id}=await v.rpc("financePreview",form);
    assert.equal((await v.rpc("financeConfirm",{id})).state,"unknown");
    await assert.rejects(v.rpc("financeRelay",{id,role:"LAP"}));
    assert.equal((await v.rpc("financeCheck",{id})).state,"done");
    const role=randomUUID();
    let sends=0;
    v.office.draft=async p=>{assert.ok(p.text.includes(id));assert.equal(p.role,role);return {id:randomUUID(),action:"send",role:{name:"ЛАП",key:role}};};
    v.office.submit=async key=>{sends++;return {id:key,state:"running"};};
    const results=await Promise.allSettled([v.rpc("financeRelay",{id,role}),v.rpc("financeRelay",{id,role})]);
    assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
    assert.equal(sends,1);assert.equal(v.writes,1);
});
test("Finance rejects revoked sessions, changed credentials, missing sheet and offline writes",async t=>{
    const v=mock(t);
    const {id}=await v.rpc("financePreview",form);
    v.entry.binding=randomUUID();
    await assert.rejects(v.rpc("financeConfirm",{id}));
    v.records=[["unrelated"]];
    await assert.rejects(v.rpc("financePreview",form));
    v.entry=null;
    assert.equal((await v.rpc("financeStatus")).connected,false);
    assert.equal((await v.rpc("financePreview",form)).demo,true);
    await assert.rejects(v.rpc("financeConfirm",{}));
    v.ok=false;
    await assert.rejects(v.rpc("financeStatus"));
    assert.equal(v.writes,0);
});
test("Correction keeps original, inserts a verified reversal once and recalculates monthly total",async t=>{
    const v=mock(t),p=await v.rpc("financePreview",form);
    await v.rpc("financeConfirm",p);
    const reversal=await v.rpc("financeReverse",{id:p.id});
    assert.equal(reversal.amount,-300.5);
    assert.equal(v.writes,1);
    await v.rpc("financeConfirm",reversal);
    assert.equal(v.writes,2);
    assert.equal(v.records[1][2],300.5);
    assert.equal(v.records[2][2],-300.5);
    assert.equal((await v.rpc("financeStats",form)).total,0);
    await assert.rejects(v.rpc("financeReverse",{id:p.id}));
    await assert.rejects(v.rpc("financeReverse",reversal));
    await assert.rejects(v.rpc("financeRelay",{id:p.id,role:randomUUID()}));
    assert.throws(()=>inspect([columns,v.records[2]]));
    assert.throws(()=>inspect([columns,v.records[1],v.records[2],v.records[2].slice(0,3).concat(randomUUID())]));
});

test("Desktop Google sign-in rejects wrong state, requires file selection and requests drive.file alone",async()=>{
    const result=await google.login({client_id:"test"},async url=>{
        const p=new URL(url).searchParams;
        assert.equal(p.get("scope"),google.scope);
        assert.equal(p.get("code_challenge_method"),"S256");
        assert.equal(p.get("trigger_onepick"),"true");
        const redirect=p.get("redirect_uri");
        assert.equal((await fetch(redirect+"/?state=wrong&code=no")).status,403);
        await fetch(redirect+"/?state="+p.get("state")+"&code=test&picked_file_ids=fake_file_123");
        return true;
    },3000);
    assert.equal(result.sheetId,"fake_file_123");
    assert.equal(result.code,"test");
    await assert.rejects(google.login({},async url=>{
        const p=new URL(url).searchParams;
        await fetch(p.get("redirect_uri")+"/?state="+p.get("state")+"&code=test");
        return true;
    },3000));
});
test("Windows OAuth setup round trip using a local callback, mock Sheets and the packaged DPAPI helper",{
    skip:process.platform!=="win32"||!fs.existsSync(path.resolve(__dirname,"../assets/HarborTray.exe"))
},async t=>{
    const v=mock(t),office=v.office,root=office.storage.dir;
    fs.mkdirSync(root,{recursive:true});
    const config=path.join(root,"client.json");
    fs.writeFileSync(config,JSON.stringify({installed:{client_id:"demo.apps.googleusercontent.com",client_secret:"sample-local-only"}}));
    const native=global.fetch;
    t.after(()=>{global.fetch=native;});
    global.fetch=async (url,options)=>{
        const u=new URL(url);
        if(u.hostname==="oauth2.googleapis.com"){
            assert.equal(options.body.get("grant_type"),"authorization_code");
            assert.ok(options.body.get("code_verifier"));
            return Response.json({refresh_token:"sample-token-only",access_token:"testing",scope:google.scope});
        }
        assert.equal(u.hostname,"sheets.googleapis.com");
        assert.equal(options.method,"GET");
        return Response.json(u.pathname.includes("/values/")?{values:[columns]}:
            {properties:{title:"Demo"},sheets:[{properties:{title:"Ledger"}}]});
    };
    const vscode={
        Uri:{parse:x=>x},env:{openExternal:async url=>{
            const p=new URL(url).searchParams;
            const r=await native(p.get("redirect_uri")+"/?state="+p.get("state")+"&code=test&picked_file_ids=fake_sheet_id");
            return r.ok;
        }},
        window:{
            showOpenDialog:async()=>[{scheme:"file",fsPath:config}],
            showInputBox:async p=>p.value,showQuickPick:async p=>p[0],
            showInformationMessage:async()=>"Подключить",showWarningMessage:async()=>"Отключить"
        }
    };
    await google.configure(vscode,office,"connectGoogle",()=>true);
    assert.doesNotMatch(fs.readFileSync(path.join(root,"sheets.dat"),"utf8"),/sample-|demo\.apps|fake_sheet/);
    const entry=await google.read(office);
    assert.equal(entry.template,"Ledger");
    assert.equal(entry.refresh_token,"sample-token-only");
    assert.equal(entry.sheetId,"fake_sheet_id");
    await google.configure(vscode,office,"forgetGoogle",()=>true);
    assert.equal(await google.read(office),undefined);
});

test("Sheets API uses authenticated RAW append without credential in URL or following redirects",async()=>{
    const calls=[];
    const api=await google.api({sheetId:"test_sheet_id"},async (url,options)=>{
        calls.push({url,options});
        return {ok:true,json:async()=>({values:[columns]})};
    },{access_token:"private-bearer"});
    assert.deepEqual(await api.rows("A1:D"),[columns]);
    await api.append("A1:D",["a",2]);
    assert.match(calls[1].url,/valueInputOption=RAW/);
    assert.doesNotMatch(calls[1].url,/private-bearer/);
    assert.equal(calls[1].options.redirect,"error");
    assert.deepEqual(JSON.parse(calls[1].options.body).values,[["a",2]]);
});
