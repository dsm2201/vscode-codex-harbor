"use strict";
// A single app-server can have several local and SSH readers. Voice signalling
// belongs to exactly one connection. Nothing here is written to chat history.
const prefix="thread/realtime/";
const {sameFolder}=require("./deskActivity");
const activity={commandExecution:"command",fileChange:"files",webSearch:"search",
    dynamicToolCall:"tool",mcpToolCall:"tool",reasoning:"thinking"};
const busy="Уже идёт звонок. Завершите его на первом устройстве.";
const offline="Звонок завершён. Проверьте подключение и откройте звонок заново.";
const unsupported="Codex не открыл голосовой сеанс. Обновите Codex и проверьте вход через ChatGPT.";
const failure=message=>({error:message});
function issue(message){
    if(/usage.limit|quota|rate.limit|429/i.test(message))return "Достигнут лимит голоса. Проверьте лимиты Codex.";
    if(/unauthori[sz]ed|401|sign in/i.test(message))return "Проверьте вход через ChatGPT на выбранном компьютере.";
    if(/timeout|network|connection|transport/i.test(message))return "Связь с голосовым сервисом прервалась.";
    return unsupported;
}
class DeskVoice {
    constructor(owner){
        this.owner=owner;
        this.recent=new Set();
    }
    owns(key){return !!this.current&&this.current.key===key;}
    allowed(s,key){
        const o=this.owner;
        return s.ready&&s.chats.has(key)&&o.metadata.has(key)&&!o.binding.has(key)&&!o.archiving.has(key)&&
            !o.restoring.has(key)&&!o.migration?.reserved(key)&&!o.memory?.moves.has(key)&&
            !o.memory?.summaries.has(key)&&!o.runtime?.broken&&!o.runtime?.switching;
    }
    async request(s,p){
        const {op,threadId:key,callId}=p;
        if(!s.mobile||!key||typeof callId!=="string"||!/^[a-f0-9-]{36}$/i.test(callId))return failure(offline);
        const v=this.current;
        if(op==="stop"||op==="pulse"){
            if(s.hungUp?.id===callId&&s.hungUp.key===key)return {ended:true};
            if(!v||v.socket!==s||v.id!==callId||v.key!==key)return failure(offline);
            if(op==="stop"){this.stop(v);return {stopped:true};}
            if(v.closing)return failure(v.error||offline);
            if(this.owner.runtime?.broken){
                this.stop(v);
                return failure("Файлы Codex недоступны. После восстановления проверьте чат перед новым звонком.");
            }
            this.touch(v);
            return {live:true,activity:v.activity,user:v.user,assistant:v.assistant,last:v.last};
        }
        if(!this.allowed(s,key))return failure("Откройте чат ещё раз после завершения обновления или переноса.");
        if(v)return failure(busy);
        const cwd=this.owner.metadata.get(key).cwd;
        if(!sameFolder(p.cwd,cwd))return failure("Папка чата изменилась. Откройте его заново.");
        if(this.owner.migration&&!this.owner.migration.voiceLocal(key,cwd))
            return failure("У этого чата удалённая папка. Выберите чат на компьютере с файлами.");
        if([...this.owner.requests.values()].some(r=>r.key===key))
            return failure("Сначала ответьте на запрос в чате.");
        if(op==="check")return {voice:1};
        if(op!=="start"||this.recent.has(callId)||typeof p.sdp!=="string"||p.sdp.length>65536||
           !/^v=0\r?\n/.test(p.sdp)||!/^m=audio /m.test(p.sdp)||!/^m=application /m.test(p.sdp))return failure(offline);
        this.recent.add(callId);
        if(this.recent.size>256)this.recent.delete(this.recent.values().next().value);
        const call=this.current={socket:s,key,id:callId};
        const ready=new Promise(resolve=>{call.resolve=resolve;});
        call.timer=setTimeout(()=>this.stop(call,offline),20000).unref();
        // An ACK precedes negotiation. Require the answer and start event too.
        void this.owner.call(prefix+"start",{threadId:key,version:"v3",outputModality:"audio",
            includeStartupContext:false,transport:{type:"webrtc",sdp:p.sdp}}).then(()=>{
            call.accepted=true;
            this.ready(call);
        },error=>{
            if(error.rejected)this.finish(call,unsupported);
            else this.stop(call,offline);
        });
        return ready;
    }
    ready(v){
        if(v!==this.current||v.closing||!v.resolve||!v.accepted||!v.started||!v.answer)return;
        v.resolve({sdp:v.answer});
        v.resolve=null;
        v.answer=null;
        this.owner.calls?.mark(v);
        this.touch(v);
    }
    touch(v){
        clearTimeout(v.timer);
        v.timer=setTimeout(()=>this.stop(v),16000).unref();
    }
    finish(v,message=offline){
        if(this.current!==v)return;
        clearTimeout(v.timer);
        this.owner.calls?.mark(v,true);
        this.current=null;
        v.resolve?.(failure(message));
        v.resolve=null;
    }
    stop(v,message=offline){
        if(v!==this.current||v.closing)return;
        v.closing=true;
        this.owner.calls?.mark(v,true);
        v.error=message;
        v.resolve?.(failure(message));
        v.resolve=null;
        clearTimeout(v.timer);
        // Keep the reservation until closed. Never cancel a delegated turn.
        v.timer=setTimeout(()=>this.finish(v),8000).unref();
        void this.owner.call(prefix+"stop",{threadId:v.key}).catch(()=>{});
    }
    leave(s,key){
        const v=this.current;
        if(v?.socket===s&&(!key||v.key===key))this.stop(v);
    }
    // Preserve native IDE realtime use, without leaking a mobile call to it.
    raw(s,method,key){
        if(s.mobile)return false;
        if(method===prefix+"start"){
            if(this.current||!key||!s.chats.has(key))return false;
            this.current={socket:s,key,native:true};
        }
        return !this.owns(key)||this.current.socket===s;
    }
    rejected(s,key){
        const v=this.current;
        if(v?.native&&v.socket===s&&v.key===key)this.finish(v);
    }
    event(m,key,tell){
        const v=this.current;
        const voice=m.method.startsWith(prefix);
        if(!v||v.key!==key)return voice;
        const p=m.params;
        if(!voice){
            if(m.method==="thread/closed"||m.method==="thread/archived")this.stop(v);
            if(m.method==="turn/started"||m.method==="turn/completed")v.activity=null;
            if(m.method==="item/started"&&activity[p.item?.type])v.activity=activity[p.item.type];
            if(m.method==="item/completed"&&activity[p.item?.type]===v.activity)v.activity=null;
            return false;
        }
        if(v.native&&this.owner.clients.has(v.socket))tell(v.socket,m);
        const kind=m.method.slice(prefix.length);
        if(kind==="closed"){this.finish(v);return true;}
        if(kind==="error"){this.stop(v,issue(p.message));return true;}
        if(v.native||v.closing)return true;
        if(kind==="started"){
            if(p.version!=="v3"){this.stop(v,unsupported);return true;}
            v.started=true;
        }
        if(kind==="sdp"&&v.resolve&&typeof p.sdp==="string"&&p.sdp.length<=65536)v.answer=p.sdp;
        if(kind==="transcript/done"&&p.role==="user"&&require("./callLog").endCommand(p.text)){
            v.socket.hungUp={id:v.id,key};
            this.stop(v);
            return true;
        }
        if(kind==="transcript/done"&&["user","assistant"].includes(p.role)&&typeof p.text==="string"){
            v[p.role]=p.text.trim().slice(-420);
            v.last=p.role;
        }
        this.ready(v);
        return true;
    }
}
module.exports={DeskVoice};
