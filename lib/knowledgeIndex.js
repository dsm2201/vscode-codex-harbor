"use strict";

// Only approved, already validated fragments reach this index. No personal
// vault crawler, embeddings service, query log or persistent SQLite sidecar.
const stops=new Set("это этот как где при для из что чем про или там мне нас надо нужно пожалуйста можешь наша наши найди покажи какой когда какому есть уже тебя меня если было были будет быть сделать проверь на по во за со об от ли мы да до ты же ну the and with what please show find".split(" "));
// Common names from Russian speech recognition. Mapping both queries and
// indexed text keeps the in-memory and SQLite paths equivalent.
const aliases=[
    [/^харбор(?:а|у|е|ом)?$/,"harbor"],[/^кодекс(?:а|у|е|ом)?$/,"codex"],
    [/^обси[дт]иан(?:а|у|е|ом)?$/,"obsidian"],[/^телеграмм?(?:а|у|е|ом)?$/,"telegram"],
    [/^(?:гитхаб|гитхуб)(?:а|у|е|ом)?$/,"github"],[/^(?:тейлскейл|тейлскейлс)(?:а|у|е|ом)?$/,"tailscale"],
    [/^виндоус$/,"windows"],[/^рдп$/,"rdp"],[/^сет(?:и|ью|ей|ях|ь|ев(?:ой|ая|ые|ого|ую))$/,"сеть"],[/^связ(?:и|ью|ь|ей|ях)$/,"связь"]
];
function stem(token){
    const alias=aliases.find(([re])=>re.test(token));
    if(alias)return alias[1];
    return token.length>5?token.replace(/(?:иями|ами|ого|его|ому|ыми|ими|ах|ям|ом|ов|ия|ий|ие|ая|ые|ый|ой|ую|ам|ях|ем|ии|ей|[аеиоуыюя])$/,""):token;
}
function words(value){
    const tokens=String(value||"").normalize("NFKC").toLowerCase().replace(/ё/g,"е").match(/[\p{L}\d]+/gu)||[];
    return [...new Set(tokens.filter(w=>w.length>=2&&w.length<=64&&!stops.has(w)).map(stem))];
}
const evidence=d=>["decision","incident"].includes(d.kind);
// Directory boilerplate ("Связь из справочника ...") must never make every
// project a match for a network issue. Keep concrete names and approved facts.
const field=d=>[d.title,d.topic,d.key,d.tags,evidence(d)?d.body:""].filter(Boolean).join(" ");
function link(a,b){
    if(!a||!b||a===b)return;
    if(!a.links.includes(b.id))a.links.push(b.id);
    if(!b.links.includes(a.id))b.links.push(a.id);
}
// Keep backlinks and explicitly shared terms. Avoid quadratic comparisons and
// avoid treating all decisions in one project as related to one another.
function relate(rows){
    const map=new Map(rows.map(d=>[d.id,d])),terms=new Map(),titles=new Map();
    const common=/^(?:изменен|провер|включен|отключен|текущ|рабоч|решен|должн|выбран|причин|повторн|ограничен|правильн|необходим|устройств|сверять|сохранен|набор$)/;
    for(const d of rows){
        for(const id of d.links.slice())link(d,map.get(id));
        if(!evidence(d))continue;
        titles.set(d.id,new Set(words(d.title)));
        for(const w of words(d.title+" "+d.body).filter(w=>w.length>=5&&!common.test(w))){
            if(!terms.has(w))terms.set(w,[]);
            if(terms.get(w).length<10)terms.get(w).push(d);
        }
    }
    const pairs=new Map();
    for(const [term,list] of terms){
        if(list.length>9)continue;
        for(const a of list)for(const b of list)if(a.id<b.id){
            const key=a.id+"|"+b.id;
            const v=pairs.get(key)||{a,b,count:0,sharedTitle:false};
            if(titles.get(a.id).has(term)&&titles.get(b.id).has(term))v.sharedTitle=true;
            v.count++;pairs.set(key,v);
        }
    }
    for(const {a,b,count,sharedTitle} of [...pairs.values()].sort((a,b)=>b.count-a.count)){
        if(count>=(a.topic===b.topic?2:3)&&sharedTitle&&a.links.length<6&&b.links.length<6)link(a,b);
    }
    for(const d of rows)d.links=d.links.filter(k=>map.has(k)&&k!==d.id).sort();
    return rows;
}
function graphFor(rows,hits){
    const visible=new Map(rows.map(x=>[x.id,x]));
    const nodes=[],seen=new Set(),edges=[];
    const put=(d,step)=>{
        if(!d||seen.has(d.id)||nodes.length>=24)return;
        seen.add(d.id);
        nodes.push({id:d.id,title:d.title,kind:d.kind,step});
    };
    for(const d of hits.slice(0,8))put(d,d.via?1:0);
    for(const d of hits.slice(0,8))for(const id of d.links.slice(0,6))put(visible.get(id),1);
    for(const d of nodes.slice())for(const id of visible.get(d.id)?.links.slice(0,3)||[])put(visible.get(id),2);
    for(const d of nodes)for(const id of visible.get(d.id)?.links||[])
        if(d.id<id&&seen.has(id))edges.push([d.id,id]);
    return {nodes,edges};
}
class KnowledgeIndex{
    constructor(rows,{sqlite=true}={}){
        this.rows=rows;
        this.docs=rows.map(d=>({d,terms:words(field(d)),heading:words([d.title,d.key,d.topic,d.tags].join(" ")),title:words(d.title)}));
        if(!sqlite)return;
        try{
            const {DatabaseSync}=require("node:sqlite");
            this.db=new DatabaseSync(":memory:");
            this.db.exec("CREATE VIRTUAL TABLE notes USING fts5(terms, tokenize='unicode61')");
            const insert=this.db.prepare("INSERT INTO notes(rowid,terms) VALUES (?,?)");
            this.docs.forEach(({terms},i)=>insert.run(i+1,terms.join(" ")));
            this.match=this.db.prepare("SELECT rowid FROM notes WHERE notes MATCH ?");
        }catch{this.close();}
    }
    close(){this.db?.close();this.db=null;this.match=null;}
    search(query,{topics,limit=8,context=false,focus}={}){
        const terms=words(String(query).slice(0,6000)).slice(0,24);
        const subject=terms.filter(t=>!["проект","специалист","найти","помоги","вопрос"].includes(t));
        const tokens=subject.length?subject:terms;
        const permitted=d=>!topics||!!d.topic&&topics.includes(d.topic);
        const rows=this.rows.filter(permitted),allowed=new Set(rows.map(x=>x.id));
        const byId=new Map(rows.map(d=>[d.id,d]));
        const count=Math.max(1,Math.min(16,Number(limit)||8));
        let subset=this.docs;
        const key=w=>w.length>=4?w.slice(0,Math.max(4,w.length-1)):w;
        if(focus)subset=this.docs.filter(({d})=>d.id===focus);
        else if(tokens.length&&this.match){
            try{subset=this.match.all(tokens.map(w=>'"'+key(w)+'"*').join(" OR ")).map(m=>this.docs[Number(m.rowid)-1]);}
            catch{this.close();}
        }
        const scores=[];
        for(const {d,terms,heading,title} of subset){
            if(!allowed.has(d.id))continue;
            let score=0;
            for(const w of tokens){
                const matches=t=>t===w||w.length>=4&&t.startsWith(key(w));
                score+=title.includes(w)?8:heading.includes(w)?5:terms.includes(w)?4:heading.some(matches)?3:terms.some(matches)?1:0;
            }
            if(tokens.length&&tokens.every(w=>title.includes(w)))score+=title.length===tokens.length?12:5;
            if(tokens.length&&d.kind==="project"&&tokens.every(w=>title.includes(w)||heading.includes(w)))score+=5;
            if(focus||score||!context&&!tokens.length)scores.push({d,score});
        }
        scores.sort((a,b)=>b.score-a.score||(b.d.updated||0)-(a.d.updated||0)||a.d.id.localeCompare(b.d.id));
        // Prefer an unambiguous named project to records elsewhere that only
        // happen to contain a similar short word. Leave cross-project searches
        // and the unrestricted interactive result list intact.
        const named=context&&tokens.length?scores.filter(({d})=>d.kind==="project"&&
            [words(d.title),words(d.topic)].some(name=>name.length===tokens.length&&tokens.every(w=>name.includes(w)))):[];
        const project=named.length===1?named[0].d:null;
        const hits=[],seen=new Set(),fragments=new Set();
        const take=(d,via)=>{
            if(!d||seen.has(d.id)||!allowed.has(d.id)||hits.length>=count)return;
            seen.add(d.id);
            if(context&&evidence(d)){
                const fragment=d.body.replace(/\s+/g," ").toLowerCase();
                if(fragments.has(fragment))return;
                fragments.add(fragment);
            }
            const hit={...d,links:d.links.filter(k=>allowed.has(k)),via};
            delete hit.tags;
            if(context||topics)delete hit.edit;
            hits.push(hit);
        };
        for(const {d} of scores){
            if(project&&d.topic!==project.topic&&!(d.kind==="specialist"&&d.links.includes(project.id)))continue;
            take(d);
            if(hits.length>=count)break;
        }
        const direct=hits.slice(0,3),max=Math.min(count,hits.length+2);
        if(tokens.length||focus)for(const d of direct){
            for(const id of d.links.slice(0,8)){
                if(hits.length>=max)break;
                const child=byId.get(id);
                // A related note can help navigation, but its body is sent to
                // the model only for a matching project or an explicit link.
                if(child&&evidence(child)&&(!context||d.kind==="project"||child.edit?.links?.includes(d.id)||byId.get(d.id)?.edit?.links?.includes(child.id)))
                    take(child,d.id);
            }
        }
        // A bounded view of actual links for the advisor. Never traverse
        // through a project that the selected specialist cannot see.
        if(context)for(const d of hits){
            const keys=new Set(),relations=[];
            const include=x=>{
                if(!x||keys.has(x.id)||x.id===d.id||relations.length>=6||
                    !["project","specialist","place","device"].includes(x.kind))return;
                keys.add(x.id);
                relations.push({kind:x.kind,title:x.title});
                if(x.kind==="device"||x.kind==="project"&&d.kind!=="device")
                    for(const k of x.links){
                        const next=byId.get(k);
                        if(next?.kind==="place"||x.kind==="project"&&next?.kind==="device")include(next);
                    }
            };
            for(const id of d.links)include(byId.get(id));
            d.relations=relations;
        }
        return {hits,graph:graphFor(rows,hits)};
    }
}
module.exports={words,relate,graphFor,KnowledgeIndex};
