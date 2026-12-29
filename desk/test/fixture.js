'use strict'
const {EventEmitter}=require('node:events')
const {Host,Desk}=require('../desk')
const user=(id,text)=>({id,type:'userMessage',content:[{type:'text',text}]})
const bot=(id,text)=>({id,type:'agentMessage',text})
class Mock extends EventEmitter{
  constructor(name){
    super()
    this.connected=true
    this.generation=1
    this.calls=[]
    this.writes=[]
    this.name=name
    this.thread={id:'a',cwd:'C:\\test\\'+name,name:'Тестовый проект',source:'vscode',model:'gpt-5.4'}
    this.turns=[{id:'one',status:'completed',items:[user('1','hello'),bot('2','world')]}]
    this.queue=[]
  }
  async open(){this.connected=true}
  disconnect(){this.connected=false;this.generation++;this.emit('disconnect')}
  write(value){this.writes.push(value)}
  notify(method,params,id){this.emit('message',{method,params:{threadId:'a',...params},id})}
  async call(method,p){
    this.calls.push({method,p})
    switch(method){
      case 'thread/list':return {data:[this.thread,{...this.thread,id:'b',name:'Вторая задача'}]}
      case 'thread/read':return {thread:{...this.thread,id:p.threadId}}
      case 'thread/turns/list':return {data:this.turns}
      case 'thread/resume':return {thread:this.resumed||this.thread}
      case 'thread/start':return {thread:{...this.thread,id:'new',cwd:p.cwd}}
      case 'thread/unsubscribe':return {status:'unsubscribed'}
      case 'thread/queue/add':
        this.queue.push({id:'job',input:p.input})
        return {queuedSubmission:{id:'job'}}
      case 'thread/queue/list': return {data:this.queue}
      case 'thread/queue/delete':
        this.queue=this.queue.filter(j=>j.id!==p.queuedSubmissionId)
        return {deleted:true}
      case 'turn/start':
        if(this.fail){this.disconnect();throw Error('connection lost')}
        return {turn:{id:'newturn'}}
      case 'turn/steer':return {turnId:p.expectedTurnId}
      case 'turn/interrupt':return {}
      default:throw Error('unexpected '+method)
    }
  }
}
function create(){
  const specs=['Laptop','PC-B','PC-A'].map((name,i)=>({name,id:'m'+i,local:i===0}))
  return new Desk(specs,spec=>new Host(spec,new Mock(spec.name)))
}
module.exports={create,user,bot,Mock}
