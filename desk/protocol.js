'use strict'
const {randomUUID}=require('node:crypto')
const {rpcError}=require('./connections')
const trim=(v,n=32000)=>String(v??'').slice(0,n)
const idOf=t=>t?.id
const clip=(v,n)=>{const s=String(v??'');return s.length>n?s.slice(0,n)+' …':s}
const inputText=parts=>(parts||[]).map(part=>part.type==='text'?part.text:
  ['image','localImage'].includes(part.type)?'〔Изображение〕':part.type==='skill'?'$'+part.name:
  part.type==='mention'?'@'+part.name:'〔Вложение〕').join('\n')
function metadata(t){
  if(!t?.id)throw Error('Не удалось определить чат.')
  return {id:t.id,title:clip((t.name||t.preview||'Новый чат').replace(/\s+/g,' '),145),
    cwd:trim(t.cwd,1500),updatedAt:t.updatedAt,model:trim(t.model,100),source:typeof t.source==='string'?t.source:''}
}
function displayItem(item,turnId,position){
  const key=turnId+'/'+(item.id||position)
  switch(item.type){
    case 'harborCall':return {key:'call/'+item.id,role:'call',text:item.text}
    case 'userMessage':return {key,role:'user',text:clip(inputText(item.content),26000)}
    case 'agentMessage':case 'plan':
      return {key,role:'assistant',text:clip(item.text,52000),phase:item.phase}
    case 'fileChange':{
      const names=(item.changes||[]).slice(0,6).map(c=>trim(c.path,230)).join(', ')
      return {key,role:'activity',text:names?'Файлы · '+names:'Изменение файлов'}
    }
    case 'commandExecution':return {key,role:'activity',text:item.status==='failed'?'Ошибка команды':'Команда',kind:'command'}
    case 'mcpToolCall':case 'dynamicToolCall':
      return {key,role:'activity',text:trim(item.tool||item.name||'Вызов инструмента',120)}
    case 'webSearch':return {key,role:'activity',text:'Поиск в интернете'}
    case 'contextCompaction':return {key,role:'activity',text:'Контекст сокращён'}
    case 'collabAgentToolCall':return {key,role:'activity',text:'Работа с агентами'}
    default:return null
  }
}
// Explicitly project only user-visible text. No raw calls, tool results,
// credentials, instructions or internal reasoning go into the HTTP response.
function messages(turn,detail=false){
  const items=[]
  for(const [index,entry] of (turn.items||[]).entries()){
    const item=displayItem(entry,turn.id,index)
    if(!item||!item.text||(!detail&&item.role==='activity'))continue
    items.push(item)
  }
  return items
}
function squash(items){
  const result=[]
  for(const item of items){
    const last=result.at(-1)
    if(item.kind==='command'&&last?.kind==='command'){
      last.count=(last.count||1)+1
      last.text='Команды · '+last.count
    }else result.push({...item})
  }
  return result
}
function question(m,turnId){
  const p=m.params||{}
  const meta={token:randomUUID(),turnId:p.turnId||turnId,kind:'approval',title:'Нужно подтверждение',details:''}
  switch(m.method){
    case 'item/commandExecution/requestApproval':
      meta.title='Запустить команду?'
      meta.details=[p.cwd,p.command,p.networkApprovalContext?.host,p.reason].filter(Boolean).join('\n')
      meta.allow=!!p.command && (!p.availableDecisions||p.availableDecisions.includes('accept'))
      break
    case 'item/fileChange/requestApproval':
      meta.title='Разрешить изменение файлов?'
      meta.details=[p.grantRoot,p.reason].filter(Boolean).join('\n')
      meta.allow=!!meta.details
      break
    case 'item/tool/requestUserInput':
      meta.title='Codex ждёт ответа'
      meta.kind='questions'
      meta.questions=(p.questions||[]).map(q=>({id:q.id,label:q.question,secret:q.isSecret,
        options:(q.options||[]).map(o=>({label:o.label,description:o.description}))}))
      break
    case 'item/permissions/requestApproval':
      meta.title='Запрос дополнительных разрешений'
      meta.details=[p.cwd,p.reason,JSON.stringify(p.permissions,null,2)].filter(Boolean).join('\n')
      meta.allow=true
      break
    case 'mcpServer/elicitation/request':
      meta.title='Запрос подключённого сервиса'
      meta.details=trim(p.message,1000)+'\nЭту форму можно отклонить. Для ввода данных откройте исходный клиент.'
      meta.allow=false
      break
    default:return null
  }
  if(meta.details.length>10000){
    meta.allow=false
    meta.details='Запрос слишком длинный для подтверждения. Отклоните запрос и уточните задачу.'
  }
  return {meta,method:m.method,rpcId:m.id,permissions:p.permissions}
}
function decision(q,p){
  const yes=p.accept===true
  if(q.meta.kind==='questions'){
    const answers=Object.create(null)
    for(const field of q.meta.questions){
      const answer=trim(p.answers?.[field.id],6000).trim()
      if(!answer)throw Error('Заполните все ответы.')
      answers[field.id]={answers:[answer]}
    }
    return {answers}
  }
  if(typeof p.accept!=='boolean'||(yes&&!q.meta.allow))throw Error('Не удалось подтвердить действие.')
  if(q.method==='item/permissions/requestApproval')return {permissions:yes?q.permissions:{},scope:'turn'}
  if(q.method==='mcpServer/elicitation/request')return {action:'decline'}
  return {decision:yes?'accept':'decline'}
}
module.exports={metadata,messages,squash,question,decision,displayItem,trim,idOf,rpcError}
