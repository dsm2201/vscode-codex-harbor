'use strict'
;(()=>{
  let current
  const node=(tag,cls='',text='')=>{
    const n=document.createElement(tag);n.className=cls;n.textContent=text;return n
  }
  const time=at=>new Date(at).toLocaleString('ru-RU',{hour12:false})
  const states={sending:'Отправляю',queued:'В очереди',running:'В работе',question:'Нужно решение',done:'Готово',unknown:'Проверь чат',failed:'Ошибка'}
  const pending=j=>['sending','queued','running','question'].includes(j.state)
  function start(root,{rpc,target,phone=false,startCall=false}){
    current?.close()
    let alive=true,model={roles:[],jobs:[],hosts:[]},draft,follow,revision='',page='jobs',previous,sequence=0
    let refreshTask,busy=false,choices
    const submitted=new Set()
    const box=(...nodes)=>{const r=node('div','of-row');r.append(...nodes);return r}
    const button=(label,fn,cls='')=>{
      const b=node('button',cls,label)
      b.type='button'
      b.onclick=async()=>{
        if(b.disabled)return
        b.disabled=true
        try{await fn()}catch(e){if(alive)notice(e.message)}
        finally{b.disabled=false}
      }
      return b
    }
    const field=(title,value='')=>{
      const n=node('input')
      n.placeholder=title;n.setAttribute('aria-label',title);n.value=value;return n
    }
    const label=(title,input)=>{const l=node('label','',title);l.append(input);return l}
    const banner=node('div','of-notice')
    banner.setAttribute('role','status')
    function notice(t){banner.textContent=t||''}
    const head=node('header','of-head'),switcher=node('nav','of-row'),view=node('section','of-body'),composer=node('footer','of-compose')
    const where=node('div','of-hint'),review=node('section','of-review'),role=node('select'),line=node('textarea')
    const notify=node('input'),record=node('span','of-live'),mic=button('Позвонить',()=>talk.start(),'of-accent')
    const pause=button('Микрофон',()=>talk.pause()),interrupt=button('Перебить',()=>talk.interrupt())
    const submit=button('Далее',()=>request(line.value),'of-accent')
    const voiceAvailable=phone||!!(window.SpeechRecognition||window.webkitSpeechRecognition)
    const talk=voiceAvailable?window.officeTalk.create({rpc,hear,info:notice,refresh,
      ask:phone?undefined:async()=>!!(await rpc({op:'voiceConsent'})).allowed,status:s=>{
      record.textContent=s
      mic.textContent=s?'Завершить':'Позвонить'
      mic.className=s?'of-danger':'of-accent'
      pause.hidden=!s;interrupt.hidden=s!=='Говорю'
      if(!s)clearReview()
    }}):null
    pause.hidden=interrupt.hidden=true
    const hostName=id=>model.hosts.find(h=>h.id===id)?.name||'ПК недоступен'
    const options=(select,items,first)=>{
      const old=select.value
      select.replaceChildren()
      if(first)select.add(new Option(first,''))
      for(const [text,value] of items)select.add(new Option(text,value))
      if(items.some(([,v])=>v===old))select.value=old
    }
    const tabs=[['jobs','Поручения'],['roles','Специалисты'],['money','Финансы']]
    for(const [id,title] of tabs){
      const b=button(title,()=>show(id));b.dataset.page=id;switcher.append(b)
    }
    head.append(node('b','','Оркестратор'),where)
    if(talk)head.append(mic)
    line.placeholder='Чем заняться? Например, «Помощник, проверь связь»'
    line.setAttribute('aria-label','Поручение');line.rows=2
    role.setAttribute('aria-label','Выбор специалиста')
    notify.type='checkbox'
    notify.checked=true
    const bell=label('Сообщить о результате',notify);bell.className='of-bell'
    role.onchange=()=>{clearReview();follow=null;line.placeholder='Напиши поручение'}
    line.oninput=()=>{if(draft)clearReview()}
    line.onkeydown=e=>{
      if(!phone&&e.key==='Enter'&&!e.shiftKey&&!e.isComposing){
        e.preventDefault()
        if(!draft)submit.click()
      }
    }
    composer.append(review,box(role,bell),line,box(record,pause,interrupt,submit))
    root.classList.add('of-app')
    root.replaceChildren(head,switcher,banner,view,composer)
    function clearReview(){draft=null;choices=null;review.replaceChildren();sequence++}
    function show(id){
      clearReview();notice('')
      page=id;revision=''
      composer.hidden=id!=='jobs'
      for(const b of switcher.children)b.setAttribute('aria-pressed',String(b.dataset.page===id))
      view.replaceChildren()
      if(id==='roles')rolesPage()
      else if(id==='money')finance().catch(e=>notice(e.message))
      else drawJobs()
    }
    function drawJobs(){
      const key=JSON.stringify([model.jobs,model.roles])
      if(page!=='jobs'||revision===key)return
      const bottom=!revision||view.scrollHeight-view.clientHeight-view.scrollTop<65
      revision=key
      const all=[]
      if(!model.roles.length){
        const intro=node('article','of-card')
        intro.append(node('h3','','Кому поручить задачу?'),
          node('p','','Выбери рабочий чат и дай ему короткое имя. Например, «Помощник» для вопросов о связи. Переписка останется в выбранном чате.'),
          button('Добавить специалиста',()=>show('roles'),'of-accent'))
        all.push(intro)
      }else if(!model.jobs.length)all.push(node('p','of-empty','Назови специалиста или используй одну из его фраз. Перед отправкой увидишь чат и компьютер.'))
      for(const job of [...model.jobs].reverse()){
        if(job.state==='call'){
          all.push(node('p','of-call',job.text+' · '+time(job.at)))
          continue
        }
        const item=node('article','of-card'),badge=node('span','of-tag',states[job.state]||job.state)
        badge.dataset.state=job.state
        const title=box(node('strong','',job.name),badge)
        item.append(title,node('small','',(job.host?hostName(job.host)+' · ':'')+time(job.at)),node('p','of-user',job.text))
        if(job.answer||job.activity)item.append(node('p','of-answer',job.answer||job.activity))
        if(job.expense)item.append(button('К расходам',()=>show('money')))
        const specialist=model.roles.find(r=>r.id===job.threadId&&r.host===job.host)
        if(specialist){
          item.append(box(button('В чат',()=>target({...specialist,role:specialist.key})),
            button(job.canSteer?'Уточнить':'Продолжить',()=>{
              clearReview()
              role.value=specialist.key;follow=job.id;line.focus()
              line.placeholder='Уточнение для '+specialist.name
              notice('Кому · '+specialist.name)
            })))
        }
        all.push(item)
      }
      view.replaceChildren(...all)
      if(bottom)view.scrollTop=view.scrollHeight
    }
    async function refresh(){
      if(refreshTask)return refreshTask
      const update=async()=>{
        const data=await rpc({op:'state'})
        if(!alive)return
        const rolesChanged=JSON.stringify(data.roles)!==JSON.stringify(previous?.roles)
        model=data
        if(rolesChanged)options(role,data.roles.map(r=>[r.name,r.key]),'Автовыбор')
        where.textContent=data.jobs.filter(pending).length+' в работе'
        const spoken=new Set()
        if(previous)for(const j of data.jobs){
          const old=previous.jobs.find(x=>x.id===j.id)
          if((old||submitted.has(j.id))&&old?.state!==j.state&&['done','question','failed','unknown'].includes(j.state)){
            submitted.delete(j.id)
            const message=j.name+'. '+(j.answer||j.activity||states[j.state])
            if(talk?.active&&!spoken.has(message))talk.say(message)
            spoken.add(message)
          }
        }
        previous=data
        drawJobs()
      }
      refreshTask=update().finally(()=>refreshTask=null)
      return refreshTask
    }
    function rolesPage(edit){
      const name=field('Имя специалиста',edit?.name)
      const tags=field('Например, сеть, связь, офис',edit?.aliases?.join(', '))
      const host=node('select'),chat=node('select'),filter=field('Поиск по чатам')
      chat.setAttribute('aria-label','Чат специалиста')
      const reveal=node('input')
      reveal.type='checkbox';reveal.checked=!!edit?.reveal
      options(host,model.hosts.map(h=>[h.name,h.id]))
      if(edit)host.value=edit.host
      const results=node('div','of-results')
      let seq=0
      const search=async()=>{
        const n=++seq,h=host.value
        results.replaceChildren(node('small','','Ищу чаты…'))
        const r=await rpc({op:'list',host:h,search:filter.value})
        if(!alive||seq!==n||h!==host.value)return
        options(chat,r.data.map(t=>[t.title+' · '+t.id.slice(-5),t.id]),'Выбери чат')
        if(edit&&r.data.some(t=>t.id===edit.id))chat.value=edit.id
        results.replaceChildren(r.data.length?chat:node('small','','Нет совпадений. Попробуй другое название.'))
      }
      host.onchange=filter.oninput=()=>{++seq;chat.replaceChildren();results.replaceChildren()}
      const form=node('article','of-card')
      const open=label('Открывать вкладку в запущенном VS Code на ПК чата',reveal);open.className='of-bell'
      form.append(node('h3','',edit?'Изменить специалиста':'Новый специалист'),label('Имя',name),label('Ключевые фразы через запятую',tags),label('Компьютер',host),
        box(filter,button('Найти',search)),results,open,button('Сохранить',async()=>{
          if(!chat.value||!name.value.trim())return notice('Нужно имя и чат. Нажми «Найти».')
          await rpc({op:'bind',host:host.value,id:chat.value,name:name.value,aliases:tags.value,reveal:reveal.checked,replace:edit?.key})
          await refresh();show('jobs')
        },'of-accent'))
      view.replaceChildren(form)
      for(const r of model.roles){
        const el=node('article','of-card')
        let armed=false
        el.append(node('strong','',r.name),node('p','',hostName(r.host)+' · '+r.title),node('small','',r.aliases.join(' · ')),
          box(button('Изменить',()=>rolesPage(r)),button('Убрать',async()=>{
            if(!armed){armed=true;return notice('Нажми «Убрать» ещё раз, чтобы удалить привязку. История чата сохранится.')}
            await rpc({op:'remove',key:r.key});await refresh();show('roles')
          })))
        view.append(el)
      }
      if(edit)search().catch(e=>notice(e.message))
    }
    async function request(text,forced,still=()=>true){
      if(!text.trim()||busy)return
      if(!forced&&!role.value&&isStatus(text.trim().toLowerCase())){clearReview();return reportStatus(still)}
      if(!forced&&!role.value&&/^(?:(?:харбор|harbor)[, ]+)?(?:добавь |запиши |внеси )?(?:расход|потратил|потратила)(?:\s|$)/iu.test(text.trim()))return expenseText(text)
      if(!model.roles.length){show('roles');return talk?.say('Сначала добавь специалиста.')}
      busy=true;submit.disabled=true
      clearReview()
      const n=sequence
      notice('Проверяю чат и профиль…')
      try{
        const result=await rpc({op:'draft',text,role:forced||role.value,follow,notify:notify.checked})
        if(n!==sequence||!alive||!still())return
        notice('')
        if(result.choose){
          review.append(node('b','','Кому передать?'))
          for(const r of result.choose)review.append(button(r.name+' · '+hostName(r.host),()=>{
            role.value=r.key;follow=null;return request(text,r.key)
          }))
          talk?.say('Кому передать? '+result.choose.map(r=>r.name).join(', '))
          choices={items:result.choose,text}
          return
        }
        const kind={queue:'В очередь',steer:'Уточнить',send:'Отправить'}[result.action]
        const desc=kind+' · '+result.role.name+' · '+hostName(result.role.host)
        const ok=button(kind,()=>commit(result),'of-accent')
        draft=result
        review.append(node('b','',desc),node('small','',(result.moved?'Продолжение · ':'')+result.role.title),
          node('p','',text),box(ok,button('Отмена',()=>{clearReview();notice('Поручение не отправлено.')})))
        talk?.say(desc+'. '+text.slice(0,160)+'. Скажи «отправить» или «отмена».')
      }catch(e){notice(e.message);talk?.say(e.message)}
      finally{busy=false;submit.disabled=false}
    }
    async function commit(value){
      if(!value||value!==draft||busy)return
      clearReview();notice('Передаю…')
      const text=value.text
      if(line.value===text)line.value=''
      follow=null
      try{
        const job=await rpc({op:'submit',id:value.id})
        const report=job.name+'. '+(job.activity||states[job.state])
        if(alive){
          notice(pending(job)?'':report)
          if(job.state==='failed'&&!line.value)line.value=text
          if(pending(job))submitted.add(job.id)
          talk?.say(job.answer||report)
        }
      }catch(e){notice(e.message);talk?.say('Нет подтверждения. Проверь журнал перед повтором.')}
      await refresh()
    }

    const isStatus=words=>/^(что (там|ты делаешь|с задачами)|как дела|статус|почему так долго|ну что там|кто работает)[.!?…]*$/u.test(words)
    async function reportStatus(still){
      await refresh()
      if(!still())return
      const running=model.jobs.filter(pending)
      const rows=running.length?running:model.jobs.filter(j=>j.state!=='call').slice(0,2)
      const text=rows.map(j=>j.name+'. '+(j.answer||j.activity||states[j.state])+
        (pending(j)?'. Обновление '+Math.max(0,Math.floor((Date.now()-(j.changed||j.at))/1000))+' секунд назад':'')).join('. ')||'Пока нет поручений.'
      notice(text)
      talk?.say(text)
    }
    async function hear(text,still){
      if(!still())return
      const words=text.toLowerCase().replace(/^((харбор|harbor)[, ]+)/i,'').replace(/[.,!?]+$/,'').trim()
      if(isStatus(words))return reportStatus(still)
      if(/^(сообщи|уведоми)( когда закончишь| о результате)?$/.test(words)){
        notify.checked=true;return talk.say('Для последующих поручений включены уведомления. Проверь разрешения на телефоне.')
      }
      if(words==='отмена'||words==='не отправляй'){choices=null;clearReview();return talk.say('Отменено.')}
      if(draft&&/^(отправить|отправляй|передай|подтверждаю)$/.test(words)){
        if(draft.text.length>160)return talk.say('Длинное поручение подтверди на экране.')
        void commit(draft).catch(e=>notice(e.message));return
      }
      if(choices){
        const r=choices.items.find(i=>i.name.toLowerCase()===words)
        const input=choices.text;choices=null
        if(r){follow=null;return request(input,r.key,still)}
      }
      if(/^(?:добавь |запиши |внеси )?(?:расход|потратил|потратила)(?:\s|$)/u.test(words)){
        return expenseText(text)
      }
      if(/^(уточни|спроси у него|добавь к задаче)/.test(words)){
        const last=model.jobs.find(j=>j.threadId)
        const r=last&&model.roles.find(r=>r.id===last.threadId&&r.host===last.host)
        if(r){role.value=r.key;follow=last.id}
      }
      if(page!=='jobs')show('jobs')
      line.value=text
      void request(text,undefined,still)
    }
    const finance=async()=>window.harborMoney.render({rpc,view,model,box,node,field,label,button,options,phone,notice,refresh,show})
    function expenseText(text){
      show('money')
      window.harborMoney.fill(view,text)
      talk?.say('Проверь сумму и подтверди запись на экране.')
    }
    let timer
    function close(){
      if(!alive)return
      alive=false;clearInterval(timer);talk?.close()
      document.removeEventListener('visibilitychange',hide)
      window.removeEventListener('pagehide',hide)
      if(current?.root===root)current=null
    }
    function hide(){if(document.hidden)talk?.close('Звонок окончен.')}
    document.addEventListener('visibilitychange',hide)
    window.addEventListener('pagehide',hide)
    current={root,close,talk}
    show('jobs')
    refresh().then(()=>{if(startCall&&alive)talk?.start()}).catch(e=>notice(e.message))
    timer=setInterval(()=>{if(alive&&!document.hidden)void refresh().catch(e=>notice(e.message))},2200)
    return close
  }
  window.harborOffice={start,get active(){return !!current?.talk?.active},close(){current?.close()}}
  if(typeof acquireVsCodeApi==='function'){
    const vs=acquireVsCodeApi(),wait=new Map()
    let seq=0
    const rpc=args=>new Promise((resolve,reject)=>{
      const id=++seq
      const timer=setTimeout(()=>{wait.delete(id);reject(Error('Нет подтверждения. Проверь журнал и чат.'))},args.op==='connectGoogle'?300000:100000)
      wait.set(id,{resolve,reject,timer})
      vs.postMessage({...args,seq:id})
    })
    window.addEventListener('message',({data})=>{
      const p=wait.get(data?.seq)
      if(!p)return
      clearTimeout(p.timer);wait.delete(data.seq)
      if(data.error)p.reject(Error(data.error))
      else p.resolve(data.data)
    })
    start(document.getElementById('harbor-office'),{rpc,target:t=>rpc({op:'open',role:t.key,id:t.id})})
  }
})()
