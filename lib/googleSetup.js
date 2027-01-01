"use strict";
const http=require("node:http"),fs=require("node:fs"),path=require("node:path");
const {createHash,randomBytes,randomUUID}=require("node:crypto");
const {load,save}=require("./model");
const {OfficeError}=require("./office");
const scope="https://www.googleapis.com/auth/drive.file";
const tokenURL="https://oauth2.googleapis.com/token";
const exe=path.resolve(__dirname,"../assets/HarborTray.exe");
const fail=message=>{throw new OfficeError(message);};
const secret=()=>randomBytes(32).toString("base64url");
const file=office=>path.join(office.storage.dir,"sheets.dat");
function credentials(json){
    const c=json?.installed;
    if(!/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(c?.client_id)||typeof c?.client_secret!=="string"||
        !c.client_secret||c.client_secret.length>512)fail("Выберите JSON OAuth для настольного приложения из Google Cloud.");
    return {client_id:c.client_id,client_secret:c.client_secret};
}
// Keep the credential inside the Windows user's DPAPI boundary. The helper
// accepts input on stdin. The webview, URL and log never see a refresh token.
async function store(office,entry,valid){
    const payload={...entry,scope:office.scope,binding:randomUUID()};
    const sealed=await require("./background").helper(exe,"seal",Buffer.from(JSON.stringify(payload)).toString("base64"));
    office.guard(valid);
    if(!sealed)fail("Windows не сохранила доступ.");
    save(file(office),sealed);
}
async function read(office){
    const f=file(office);
    if(!fs.existsSync(f))return;
    if(!require("./skillRoutes").safeFile(f,65536))fail("Проверьте хранилище доступа к таблице.");
    const raw=await require("./background").helper(exe,"open",load(f));
    const data=JSON.parse(Buffer.from(raw,"base64").toString("utf8"));
    if(data?.scope!==office.scope||!data.binding||!data.refresh_token||!/^[a-zA-Z0-9_-]{10,180}$/.test(data.sheetId))
        fail("Подключите таблицу заново.");
    return data;
}
async function token(body,request=fetch){
    const response=await request(tokenURL,{method:"POST",body:new URLSearchParams(body),
        redirect:"error",signal:AbortSignal.timeout(15000)});
    if(!response.ok)fail("Google не подтвердил доступ. Повторите вход на ПК.");
    const data=await response.json();
    if(!data.access_token||data.scope&&data.scope!==scope)fail("Проверьте выданные права Google.");
    return data;
}
function authUrl(c,redirect,state,verifier){
    return "https://accounts.google.com/o/oauth2/v2/auth?"+new URLSearchParams({
        client_id:c.client_id,response_type:"code",redirect_uri:redirect,prompt:"consent",
        trigger_onepick:"true",mimetypes:"application/vnd.google-apps.spreadsheet",
        access_type:"offline",scope,state,code_challenge_method:"S256",
        code_challenge:createHash("sha256").update(verifier).digest("base64url")});
}
function login(c,launch,ms=180000){
    const state=secret(),verifier=secret();
    return new Promise((resolve,reject)=>{
        let host,redirect,closed=false;
        const finish=(err,data)=>{
            if(closed)return;
            closed=true;clearTimeout(timer);server.close();
            if(err)reject(new OfficeError("Подключение Google отменено или истекло."));
            else resolve(data);
        };
        const server=http.createServer((req,res)=>{
            res.setHeader("Cache-Control","no-store");
            res.setHeader("Referrer-Policy","no-referrer");
            res.setHeader("Content-Security-Policy","default-src 'none'; frame-ancestors 'none'");
            res.setHeader("Content-Type","text/plain; charset=utf-8");
            if(req.method!=="GET"||!host||req.headers.host!==host||!req.url.startsWith("/?")||
                req.socket.remoteAddress!=="127.0.0.1")return res.writeHead(404).end();
            const p=new URLSearchParams(req.url.slice(2));
            if(p.getAll("state").length!==1||p.get("state")!==state||closed)return res.writeHead(403).end();
            const sheetId=p.get("picked_file_ids"),code=p.get("code");
            if(!code||p.has("error")||p.getAll("picked_file_ids").length!==1||
                !/^[a-zA-Z0-9_-]{10,180}$/.test(sheetId||"")){
                res.end("Выбери одну таблицу. Вернись в Harbor для повторной попытки.");return finish(true);
            }
            res.end("Вернись в VS Code, чтобы проверить файл и завершить подключение.");
            finish(false,{sheetId,code,redirect,verifier});
        });
        const timer=setTimeout(()=>finish(true),ms);
        server.once("error",()=>finish(true));
        server.listen(0,"127.0.0.1",async()=>{
            host="127.0.0.1:"+server.address().port;redirect="http://"+host;
            try{if(!await launch(authUrl(c,redirect,state,verifier)))finish(true);}
            catch{finish(true);}
        });
    });
}
async function api(entry,request=fetch,access){
    const auth=access||await token({...credentials({installed:entry}),grant_type:"refresh_token",refresh_token:entry.refresh_token},request);
    if(!/^[\w-]{10,180}$/.test(entry.sheetId))fail("Не выбрана таблица.");
    const base="https://sheets.googleapis.com/v4/spreadsheets/"+entry.sheetId;
    async function send(suffix,body){
        let res;
        try{
            res=await request(base+suffix,{method:body?"POST":"GET",redirect:"error",signal:AbortSignal.timeout(18000),
                headers:{Authorization:"Bearer "+auth.access_token,"Content-Type":"application/json"},
                body:body&&JSON.stringify(body)});
        }catch{fail("Нет ответа от Google. Проверьте соединение и журнал операции.");}
        if(!res.ok)fail("Google Таблицы недоступны. Проверьте разрешения, подключение и лист.");
        return res.json();
    }
    const route=range=>"/values/"+encodeURIComponent(range);
    return {
        book:()=>send("?fields=properties(title),sheets(properties(title))"),
        rows:async range=>(await send(route(range)+"?valueRenderOption=FORMULA")).values||[],
        append:(range,row)=>send(route(range)+":append?valueInputOption=RAW&insertDataOption=OVERWRITE",
            {majorDimension:"ROWS",values:[row]})
    };
}
async function configure(vscode,office,op,valid){
    const w=vscode.window;
    if(op==="forgetGoogle"){
        if(await w.showWarningMessage("Удалить сохранённый вход Google на этом компьютере? Таблица останется у владельца.",{modal:true},"Отключить")==="Отключить"){
            office.guard(valid);
            fs.rmSync(file(office),{force:true});
        }
        return {};
    }
    const [uri]=await w.showOpenDialog({canSelectMany:false,canSelectFolders:false,canSelectFiles:true,
        filters:{"OAuth · Desktop app":["json"]},openLabel:"Выбрать OAuth JSON Google"})||[];
    if(!uri)return {};
    if(!uri||uri.scheme!=="file"||!require("./skillRoutes").safeFile(uri.fsPath,32768))fail("Нужен локальный файл клиента Google.");
    const c=credentials(load(uri.fsPath));
    const flow=await login(c,url=>vscode.env.openExternal(vscode.Uri.parse(url)));
    office.guard(valid);
    const auth=await token({...c,code:flow.code,code_verifier:flow.verifier,redirect_uri:flow.redirect,grant_type:"authorization_code"});
    if(!auth.refresh_token)fail("Нужно разрешить фоновый доступ к выбранной таблице.");
    const entry={...c,sheetId:flow.sheetId,refresh_token:auth.refresh_token};
    const sheets=await api(entry,fetch,auth);
    const book=await sheets.book();
    entry.label=String(book.properties.title).slice(0,120);
    const chosen=await w.showQuickPick(book.sheets.map(s=>s.properties.title),{title:"Лист расходов · "+entry.label});
    if(!chosen)return {};
    const template=await w.showInputBox({title:"Лист или шаблон по месяцам",value:chosen,
        prompt:"Пример {YYYY}-{MM} или {Месяц} {YYYY}. Для одного листа оставьте имя."});
    if(!template)return {};
    const block=await w.showInputBox({title:"Начало блока расходов",value:"A1",prompt:"Четыре заголовка подряд — Дата, Расход, Сумма, Harbor ID"});
    if(!block)return {};
    entry.block=block.trim().toUpperCase();
    entry.template=template.trim();
    const {resolveRange,inspect,today}=require("./finance");
    const range=resolveRange(entry,today());
    if(range.title!==chosen)fail("Для проверки шаблона выберите лист текущего месяца.");
    inspect(await sheets.rows(range.a1));
    const ok=await w.showInformationMessage("Подключить «"+entry.label+"» · "+range.a1+"?",{modal:true,
        detail:"Проверено чтение заголовков. Запись только после подтверждения в Harbor."},"Подключить");
    if(ok==="Подключить")await store(office,entry,valid);
    return {};
}
module.exports={configure,read,api,login,authUrl,credentials,scope};
