'use strict'
;(()=>{
  let current
  const node=(tag,cls='',text='')=>{
    const n=document.createElement(tag);n.className=cls;n.textContent=text;return n
  }
  const time=at=>new Date(at).toLocaleString('ru-RU',{hour12:false})
  const states={sending:'Отправляю',queued:'В очереди',running:'В работе',question:'Нужно решение',done:'Готово',unknown:'Проверь чат',failed:'Ошибка'}
  const pending=j=>['sending','queued','running','question'].includes(j.state)
  function start(root,{rpc,target,phone=false,startCall=false,voice,formatted}){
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
    const notify=node('input'),record=node('span','of-live'),mic=button('Позвонить',()=>dial(),'of-accent')
    const pause=button('Микрофон',()=>talk.pause()),interrupt=button('Перебить',()=>talk.interrupt())
    const submit=button('Далее',()=>page==='chat'?askHarbor(line.value):request(line.value),'of-accent')
    const voiceAvailable=phone||!!(window.SpeechRecognition||window.webkitSpeechRecognition)
    const talk=voiceAvailable?window.officeTalk.create({rpc,hear,info:notice,refresh,
      ask:phone?undefined:async()=>!!(await rpc({op:'voiceConsent'})).allowed,status:s=>{
      record.textContent=s
      mic.textContent=s?'Завершить':'Позвонить'
      mic.className=s?'of-danger':'of-accent'
      pause.hidden=!s
      interrupt.hidden=s!=='Говорю'&&s!=='Включите звук'
      interrupt.textContent=s==='Включите звук'?'Включить звук':'Перебить'
      if(!s)clearReview()
    }}):null
    pause.hidden=interrupt.hidden=true
    const chatLabel=r=>r.chat?r.chat.label+' · '+r.id.slice(-5):r.name
    let renderDirectory
    const hostName=id=>model.hosts.find(h=>h.id===id)?.name||'ПК недоступен'
    const options=(select,items,first)=>{
      const old=select.value
      select.replaceChildren()
      if(first)select.add(new Option(first,''))
      for(const [text,value] of items)select.add(new Option(text,value))
      if(items.some(([,v])=>v===old))select.value=old
    }
    const tabs=[['chat','Диалог'],['jobs','Поручения'],['roles','Специалисты'],['knowledge','Знания'],['personal','Память'],['money','Финансы']]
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
    role.onchange=()=>{
      clearReview();follow=null
      line.placeholder=page==='chat'?'Спроси Harbor или опиши задачу':'Напиши поручение'
    }
    const invalidate=()=>{
      if(page==='jobs'&&(busy||draft||choices)){
        clearReview()
        notice('Параметры изменились. Нажмите «Далее», чтобы проверить поручение.')
      }
    }
    line.oninput=notify.onchange=invalidate
    line.onkeydown=e=>{
      if(!phone&&e.key==='Enter'&&!e.shiftKey&&!e.isComposing){
        e.preventDefault()
        if(!draft)submit.click()
      }
    }
    const active=id=>alive&&page===id
    function response(text){
      const el=formatted?formatted(text):node('p','',text)
      el.classList.add('of-answer')
      return el
    }
    const helpers={active,get:()=>model,alive:()=>alive,view,rpc,node,box,button,field,label,options,phone,notice,talk,show,line,role,hostName,response,states}
    const knowledge=window.harborKnowledge.create(helpers)
    const dialogue=window.harborDialogue.create({...helpers,
      openNote:d=>show('knowledge',{text:d.title,id:d.id}),
      preview:tip=>{
        show('jobs')
        follow=null;role.value=tip.role;line.value=tip.task
        return request(tip.task,tip.role,()=>alive,tip.id)
      }})
    const calls=phone&&voice&&window.harborCall
    const mode=node('select'),automatic=node('input')
    automatic.type='checkbox'
    automatic.setAttribute('aria-label','Автоотправка в звонке')
    const dispatchKey=()=>model.handsFree?'hd.handsFree.'+model.voiceDevice:'hd.voiceDispatch.'+model.dispatchScope
    const autoHelp=node('small')
    function updateMode(){
      automatic.disabled=mode.disabled||mode.value!=='realtime'||!model.dispatchScope||!model.roles.length
      dialogue.dispatch(automatic.checked&&mode.value==='realtime')
    }
    let entering
    if(calls){
      mode.setAttribute('aria-label','Режим звонка')
      mode.add(new Option('Голос Codex · Realtime','realtime'))
      mode.add(new Option('Диктовка и озвучка браузера','browser'))
      try{if(localStorage.getItem('hd.officeVoice.v1')==='browser')mode.value='browser'}catch{}
      if(!calls.supported()){
        mode.value='browser'
        mode.options[0].disabled=true
      }
      mode.onchange=()=>{updateMode();try{localStorage.setItem('hd.officeVoice.v1',mode.value)}catch{}}
      const autoLabel=label('Автоотправка в звонке',automatic)
      autoLabel.className='of-bell'
      automatic.onchange=()=>{
        if(automatic.checked&&!confirm(model.handsFree?'Передавать поручения выбранному специалисту без проверки на экране? Системные разрешения и платежи подтверждаются отдельно.':'Разрешить автоотправку с этого устройства в звонках Realtime?\n\nПроверки и рабочие задачи, включая правки кода, сразу попадут в чат специалиста с его правами. Финансы и опасные действия требуют проверки. Распознавание речи и оценка риска могут ошибаться.'))automatic.checked=false
        try{localStorage.setItem(dispatchKey(),automatic.checked?'on':'off')}
        catch{notice('Выбор действует только до закрытия панели.')}
        updateMode()
      }
      updateMode()
      dialogue.more.append(label('Режим звонка',mode),autoLabel,autoHelp)
    }
    const conversation={
      send:voice,toast:notice,
      openChat:()=>show('chat'),
      openResult:id=>{
        show('jobs')
        const reveal=()=>{
          if(active('jobs'))Array.from(view.children).find(el=>el.dataset.job===id)?.scrollIntoView({block:'nearest'})
        }
        reveal()
        void refresh().then(reveal).catch(()=>{})
      },
      mount:bar=>{
        mode.disabled=true
        updateMode()
        mic.textContent='К звонку'
        head.after(bar)
      },
      review:id=>dialogue.reviewVoice(id).catch(e=>{if(alive)notice(e.message)}),
      ended:()=>{
        mic.textContent='Позвонить'
        mode.disabled=false
        updateMode()
        if(alive)void refresh().catch(()=>{})
      }
    }
    async function dial(){
      if(!alive||document.hidden)return
      if(!calls||mode.value==='browser'||talk.active)return talk.start()
      if(calls.owns(conversation))return calls.officeCall(conversation)
      if(calls.active)return notice('Завершите предыдущий звонок.')
      if(draft||busy)return notice('Проверьте или отмените текущее поручение.')
      // iOS needs the audio context activated in the tap, before any RPC.
      const audio=window.officeTalk.prepareWelcome(rpc)
      try{
        if(page!=='chat')show('chat')
        await entering
        if(!alive||document.hidden||!active('chat')||calls.active||talk.active)return
        notice('')
        const params=dialogue.voiceOptions()
        if(!params.job&&automatic.checked&&!automatic.disabled){
          if(model.handsFree)params.handsFree=true
          else params.dispatchScope=model.dispatchScope
        }
        return calls.officeCall(conversation,params,audio)
      }finally{if(!audio?.claimed)audio?.close()}
    }
    const receivers=box(role,bell,dialogue.controls)
    composer.append(review,receivers,line,box(record,pause,interrupt,submit))
    root.classList.add('of-app')
    root.replaceChildren(head,switcher,banner,view,composer)
    function clearReview(){draft=null;choices=null;review.replaceChildren();sequence++}
    const drafts={jobs:'',chat:''}
    function show(id,note){
      if(page==='jobs'||page==='chat')drafts[page]=draft?.proposal?'':line.value
      if(page==='chat'&&page!==id)dialogue.leave()
      clearReview();notice('')
      renderDirectory=null
      page=id;revision=''
      knowledge.reset()
      composer.hidden=id!=='jobs'&&id!=='chat'
      dialogue.controls.hidden=id!=='chat'
      bell.hidden=id!=='jobs'
      submit.textContent=id==='chat'?'Спросить':'Далее'
      line.placeholder=id==='chat'?'Спроси Harbor или опиши задачу':'Чем заняться? Например, «Помощник, проверь связь»'
      line.value=drafts[id]||''
      follow=null;role.value=''
      options(role,model.roles.map(r=>[chatLabel(r),r.key]),id==='chat'?'Все специалисты':'Автовыбор')
      for(const b of switcher.children)b.setAttribute('aria-pressed',String(b.dataset.page===id))
      view.replaceChildren()
      view.scrollTop=0
      if(id==='roles')rolesPage()
      else if(id==='chat'){
        entering=dialogue.enter()
        entering.catch(e=>{if(alive)notice(e.message)})
      }
      else if(id==='knowledge')knowledge.render(note?.text,note?.id).catch(e=>notice(e.message))
      else if(id==='personal')personalPage().catch(e=>{if(active('personal'))notice(e.message)})
      else if(id==='money')finance().catch(e=>notice(e.message))
      else drawJobs()
    }
    let memoryPage=0
    async function personalPage(){
      const visit=++memoryPage
      const visible=()=>active('personal')&&visit===memoryPage
      const names={name:'Как обращаться',business:'Работа и бизнес',preference:'Предпочтения',habit:'Привычки',interest:'Увлечения',setup:'Техника и программы',project:'Проекты',personal:'О себе'}
      const state=await rpc({op:'personal',operation:'read'})
      if(!visible())return
      function draw(data){
        if(!visible())return
        const title=node('article','of-card of-personal')
        const intro=node('small','','Доступна на этом ПК и доверенных устройствах профиля. Для уточнения фактов специалист может использовать дополнительный запрос к Codex. Переписка хранится отдельно.')
        const list=node('section','of-results')
        const count=node('span','of-tag',(data.enabled?'Включена':'Выключена')+' · '+data.items.length+' из '+data.limit)
        count.dataset.state=data.enabled?'done':data.items.length?'question':''
        const change=async(action,patch={},text='Изменения сохранены')=>{
          const fresh=await rpc({op:'personal',operation:action,revision:data.revision,...patch})
          if(visible()){
            draw(fresh)
            notice(action==='save'&&!fresh.enabled?'Факт сохранён. Чтобы Harbor мог его использовать, включи память.':text)
          }
        }
        const toggle=button(data.enabled?'Выключить память':'Включить память',()=>{
          if(!data.enabled)return change('toggle',{enabled:true},'Память включена для новых сообщений и звонков.')
          tools.replaceChildren(node('strong','','Выключить память?'),
            node('p','','Записи останутся в списке. В новых сообщениях и звонках Harbor перестанет использовать их и запоминать новые факты.'),
            box(button('Отмена',()=>draw(data)),button('Да, выключить',()=>change('toggle',{enabled:false},'Память выключена. Записи сохранены.'),'of-danger')))
        },data.enabled?'':'of-accent')
        const tools=box(toggle,button('Обновить',()=>show('personal')))
        title.append(box(node('strong','','Личная память'),count),
          node('p','',data.enabled?'Использую записи. Устойчивые факты из диалога и звонков передаю специалисту по памяти без уведомлений.':'Не запоминаю новые факты и не использую записи из списка.'),
          tools,intro)
        if(data.review)title.append(node('small','',data.review))
        const support=model.roles.filter(r=>r.chat?.skills?.includes('harbor-memory'))
        if(support.length===1){
          const [r]=support
          title.append(box(button('В чат · '+r.title,()=>target({...r,role:r.key}))),
            node('small','','Чат для вопросов о памяти. Автоматическая запись идёт отдельно и не копирует сюда разговор.'))
        }
        if(calls?.active||talk?.active)title.append(node('small','','Изменения применятся к следующему звонку.'))
        function editor(card,item){
          const kind=node('select')
          options(kind,Object.entries(names).map(([v,k])=>[k,v]))
          kind.value=item?.kind||(data.items.some(x=>x.kind==='name')?'preference':'name')
          const value=node('textarea')
          value.rows=2;value.maxLength=160;value.value=item?.text||''
          value.autocomplete='off'
          const example=()=>{value.placeholder={name:'Только имя',business:'Я занимаюсь дизайном',preference:'Мне удобнее короткие ответы',habit:'Каждое утро я бегаю',interest:'Я увлекаюсь астрономией',setup:'Мой основной редактор — VS Code',project:'Я развиваю проект для учёта книг',personal:'У меня есть собака'}[kind.value]}
          kind.onchange=example;example()
          card.replaceChildren(label('Категория',kind),label('Факт',value),node('small','','До 160 знаков. Не указывай пароли, адреса или реквизиты.'),
            box(button('Сохранить',()=>change('save',{id:item?.id,kind:kind.value,text:value.value.trim()}),'of-accent'),
              button('Отмена',()=>draw(data))))
          value.focus()
        }
        if(data.items.length<data.limit){
          const add=node('div','of-new-fact')
          add.append(button('+ Добавить факт',()=>editor(add)))
          title.append(add)
        }else title.append(node('small','','Память заполнена. Чтобы добавить факт, освободи место.'))
        if(!data.items.length)list.append(node('p','of-empty','Пока нет записей. Например, скажи «Меня зовут Антон» или «Я предпочитаю ответы по пунктам».'))
        for(const item of [...data.items].sort((a,b)=>b.at-a.at)){
          const card=node('article','of-card of-fact')
          card.append(box(node('strong','',item.topic||names[item.kind]),node('small','',(item.manual?'Вручную · ':'')+time(item.at))),
            node('p','',item.text),box(button('Изменить',()=>editor(card,item)),button('Удалить',()=>{
              card.replaceChildren(node('strong','','Удалить из памяти?'),node('p','',item.text),
                node('small','','Исходные сообщения останутся в истории.'),
                box(button('Да, удалить',()=>change('delete',{id:item.id},'Запись удалена из памяти.'),'of-danger'),button('Отмена',()=>draw(data))))
            })))
          list.append(card)
        }
        view.replaceChildren(title,list)
      }
      draw(state)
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
        item.dataset.job=job.id
        badge.dataset.state=job.state
        const title=box(node('strong','',job.name),badge)
        if(job.automatic)title.append(node('small','','Автоотправка'))
        item.append(title,node('small','',(job.host?hostName(job.host)+' · ':'')+time(job.at)),node('p','of-user',job.text))
        if(job.selection)item.append(node('small','',job.selection.model+' · '+job.selection.effort+' · '+job.selection.reason))
        if(job.answer||job.activity)item.append(response(job.answer||job.activity))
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
          if(job.state==='done'&&job.answer&&!job.expense)item.append(button('Обсудить с Harbor',()=>{show('chat');dialogue.discussJob(job)}))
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
        if(calls&&(data.dispatchScope!==previous?.dispatchScope||data.handsFree!==previous?.handsFree)){
          automatic.checked=!!data.handsFree
          try{const saved=localStorage.getItem(dispatchKey());automatic.checked=data.handsFree?saved!=='off':!!data.dispatchScope&&saved==='on'}catch{}
          autoHelp.textContent=data.handsFree?'Режим без кнопок для этого устройства. Harbor сам передаст задачу одному специалисту. При неоднозначности уточнит голосом. Системные разрешения и платежи подтверждаются отдельно.':'Realtime · проверки и работа с кодом. Финансы и опасные действия подтверждаются вручную. После изменения карточек включите заново.'
          updateMode()
        }
        if(renderDirectory&&(rolesChanged||JSON.stringify([data.directory,data.excluded])!==JSON.stringify([previous?.directory,previous?.excluded])))renderDirectory()
        if(rolesChanged)options(role,data.roles.map(r=>[chatLabel(r),r.key]),page==='chat'?'Все специалисты':'Автовыбор')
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
        const jobsChanged=JSON.stringify(data.jobs)!==JSON.stringify(previous?.jobs)
        previous=data
        drawJobs()
        if(active('chat')&&(rolesChanged||jobsChanged))dialogue.render()
        await dialogue.read()
      }
      refreshTask=update().finally(()=>refreshTask=null)
      return refreshTask
    }
    function rolesPage(edit){
      const name=field('Имя специалиста',edit?.name)
      const tags=field('Например, сеть, связь, офис',edit?.aliases?.join(', '))
      const host=node('select'),chat=node('select'),filter=field('Поиск по чатам')
      const description=field('С какими задачами помогает',edit?.description)
      const boundaries=field('Что исключить или уточнить',edit?.boundaries)
      const instructions=node('textarea')
      instructions.value=edit?.instructions||''
      instructions.placeholder='Например, сначала запросить диагностику без изменений'
      instructions.rows=2;instructions.maxLength=540
      description.maxLength=440;boundaries.maxLength=360
      const topics=field('Темы через запятую',edit?.topics?.join(', '))
      const hint=node('small','','Пустой список исключает заметки при выборе этого специалиста.')
      const picker=window.harborKnowledge.picker(helpers,()=>host.value,edit?.choice,{inherit:true})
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
        if(edit&&h===edit.host&&r.data.some(t=>t.id===edit.id))chat.value=edit.id
        results.replaceChildren(r.data.length?chat:node('small','','Нет совпадений. Попробуй другое название.'))
      }
      filter.oninput=()=>{++seq;chat.replaceChildren();results.replaceChildren()}
      host.onchange=()=>{filter.oninput();picker.reset(null)}
      const form=node('article','of-card')
      const details=node('details','of-expertise')
      details.open=!!edit
      details.append(node('summary','','Условия, знания и модель'),label('Границы работы',boundaries),
        label('Подсказка оркестратору',instructions),label('Разрешённые темы',topics),hint,node('strong','','Модель для новых поручений'),picker.root)
      rpc({op:'knowledge',summary:true}).then(data=>{
        if(data.topics?.length)hint.textContent='Доступно · '+data.topics.join(', ')+'. Оставьте пустым для работы без заметок.'
      }).catch(()=>{})
      const open=label('Открывать вкладку в запущенном VS Code на ПК чата',reveal);open.className='of-bell'
      form.append(node('h3','',edit?'Изменить специалиста':'Новый специалист'),label('Имя',name),label('Задачи специалиста',description),label('Ключевые фразы через запятую',tags),label('Компьютер',host),
        box(filter,button('Найти',search)),results,details,open,button('Сохранить',async()=>{
          if(!chat.value||!name.value.trim())return notice('Нужно имя и чат. Нажми «Найти».')
          await rpc({op:'bind',host:host.value,id:chat.value,name:name.value,aliases:tags.value,reveal:reveal.checked,replace:edit?.key,
            revision:edit?.revision,description:description.value,boundaries:boundaries.value,instructions:instructions.value,
            topics:topics.value.split(',').map(t=>t.trim()).filter(Boolean),choice:picker.read()})
          await refresh();show('jobs')
        },'of-accent'))
      renderDirectory=null
      if(edit){
        if(edit.chat){host.disabled=true;filter.disabled=true;filter.parentElement.hidden=true;chat.disabled=true}
        form.append(button('Назад к чатам',()=>rolesPage()))
        view.replaceChildren(form)
      }else{
        const list=node('div','of-directory'),status=node('small'),query=field('Найти чат, компьютер или навык')
        const manual=node('details','of-expertise')
        manual.append(node('summary','','Настроить привязку вручную'),form)
        const tools=box(query,button('Обновить',async()=>{await rpc({op:'rescan'});await refresh()}))
        view.replaceChildren(tools,status,list,manual)
        query.oninput=renderDirectory=()=>{
          const states=Object.entries(model.directory||{})
          const missing=states.filter(([,state])=>state==='offline').map(([key])=>hostName(key))
          status.textContent='Рабочих чатов · '+model.roles.length+(states.some(([,s])=>s==='loading')?' · обновляю…':'')+
            (missing.length?' · проверьте связь и версию Harbor на '+missing.join(', ')+'. Список может быть устаревшим.':'')
          list.replaceChildren()
          const token=query.value.trim().toLowerCase()
          for(const r of model.roles){
            if(token&&![chatLabel(r),r.description,...r.aliases,...r.topics||[],...r.chat?.skills||[],...r.chat?.learned||[]].join(' ').toLowerCase().includes(token))continue
            showCard(list,r)
          }
          if(model.excluded?.length){
            const hidden=node('details','of-expertise')
            hidden.append(node('summary','','Исключены из поручений · '+model.excluded.length))
            for(const r of model.excluded)hidden.append(button('Вернуть · '+chatLabel(r),async()=>{
              await rpc({op:'restoreRole',key:r.key,revision:r.revision});await refresh()
            }))
            list.append(hidden)
          }
        }
        renderDirectory()
      }
      function showCard(list,r){
        const el=node('article','of-card')
        let armed=false
        el.append(node('strong','',r.chat?r.title:r.name),
          node('small','',hostName(r.host)+' · '+(r.chat?(r.chat.project||'Чат')+' · '+r.id.slice(-5):r.title)))
        if(r.chat){
          const info=[r.chat.automatic?'Автоматически':r.name!==r.title?'Имя для обращения · '+r.name:'Настроено вручную']
          if(r.chat.versions)info.push('Прежних версий · '+r.chat.versions)
          if(r.chat.external)info.push('Чатов только для опыта · '+r.chat.external)
          if(r.chat.skills.length)info.push('Навыки проекта · '+r.chat.skills.join(', '))
          if(r.chat.learned.length)info.push('Опыт чата · '+r.chat.learned.join(', '))
          for(const line of info)el.append(node('small','',line))
        }
        el.append(node('p','',r.description),node('small','',r.aliases.join(' · ')),
          box(button('Изменить',()=>rolesPage(r)),button('Убрать',async()=>{
            if(!armed){armed=true;return notice(r.chat?'Нажми «Убрать» ещё раз, чтобы исключить чат из поручений. Его можно вернуть.':'Нажми «Убрать» ещё раз, чтобы удалить привязку. История чата сохранится.')}
            await rpc({op:'remove',key:r.key,revision:r.revision});await refresh();show('roles')
          })))
        list.append(el)
      }
      if(edit&&host.value===edit.host){
        options(chat,[[edit.title+' · '+edit.id.slice(-5),edit.id]])
        results.append(chat)
      }
    }
    async function askHarbor(text){
      if(!text.trim())return
      if(isStatus(text.trim().toLowerCase()))return reportStatus(()=>alive)
      if(/^(?:(?:харбор|harbor)[, ]+)?(?:добавь |запиши |внеси )?(?:расход|потратил|потратила)(?:\s|$)/iu.test(text.trim()))return expenseText(text)
      return dialogue.ask(text)
    }
    async function request(text,forced,still=()=>true,proposal,pick){
      if(!text.trim()||busy)return
      if(!forced&&!role.value&&isStatus(text.trim().toLowerCase())){clearReview();return reportStatus(still)}
      if(/^(?:(?:харбор|harbor)[, ]+)?(?:добавь |запиши |внеси )?(?:расход|потратил|потратила)(?:\s|$)/iu.test(text.trim()))return expenseText(text)
      if(!model.roles.length){show('roles');return talk?.say('Сначала добавь специалиста.')}
      busy=true;submit.disabled=true
      clearReview()
      const n=sequence,original=line.value
      notice('Проверяю чат и профиль…')
      try{
        const result=await rpc({op:'draft',text,role:forced||role.value,follow,notify:notify.checked,proposal,...(pick===undefined?{}:{choice:pick})})
        if(n!==sequence||!alive||!still()||original!==line.value||page!=='jobs')return
        notice('')
        if(result.choose){
          review.append(node('b','','Кому передать?'))
          for(const r of result.choose)review.append(button(r.chat?chatLabel(r):r.name+' · '+hostName(r.host),()=>{
            role.value=r.key;follow=null;return request(text,r.key)
          }))
          talk?.say('Кому передать? '+result.choose.map(r=>r.name).join(', '))
          choices={items:result.choose,text}
          return
        }
        const kind={queue:'В очередь',steer:'Уточнить',send:'Отправить'}[result.action]
        const desc=kind+' · '+(result.role.chat?chatLabel(result.role):result.role.name+' · '+hostName(result.role.host))
        const ok=button(kind,()=>commit(result),'of-accent')
        draft=result
        review.append(node('b','',desc),node('small','',(result.moved?'Продолжение · ':'')+result.role.title),node('p','',result.text))
        if(result.action==='send'){
          const selection=result.selection
          const panel=node('details','of-expertise')
          panel.append(node('summary','',selection?[selection.model,selection.effort,selection.reason].join(' · '):'Как в чате · изменить модель'))
          panel.ontoggle=()=>{
            if(!panel.open||panel.children.length>1)return
            const picker=window.harborKnowledge.picker(helpers,()=>result.role.host,pick===undefined?result.role.choice:pick,{inherit:true})
            picker.root.addEventListener('change',()=>{
              if(result!==draft)return
              result.dirty=true;ok.disabled=true
              notice('Модель изменена. Обновите предложение перед отправкой.')
            })
            panel.append(picker.root,button('Обновить предложение',()=>request(text,result.role.key,still,proposal,picker.read())))
          }
          review.append(panel)
        }else review.append(node('small','','Сохраняется текущая модель чата.'))
        review.append(box(ok,button('Изменить',()=>{
          const text=result.text
          clearReview();line.value=text;line.focus()
        }),button('Отмена',()=>{cancel();notice('Поручение не отправлено.')})))
        talk?.say(desc+'. '+result.text.slice(0,160)+(result.text.length>160?'. Подтверди на экране.':'. Скажи «отправить» или «отмена».'))
      }catch(e){notice(e.message);talk?.say(e.message)}
      finally{busy=false;submit.disabled=false}
    }
    function cancel(){
      if(draft?.proposal&&line.value===draft.text)line.value=''
      role.value='';follow=null;clearReview()
    }
    async function commit(value){
      if(!value||value!==draft||busy)return
      if(value.dirty){talk?.say('Сначала обновите предложение.');return}
      clearReview();notice('Передаю…')
      const text=value.text
      if(line.value===text)line.value=''
      follow=null;role.value=''
      try{
        const job=await rpc({op:'submit',id:value.id})
        const report=job.name+'. '+(job.activity||states[job.state])
        if(alive){
          notice(pending(job)?'':report)
          if(job.state==='failed'&&!line.value)line.value=text
          if(pending(job)){
            submitted.add(job.id)
            if(value.proposal&&calls&&calls.owns(conversation)&&active('jobs'))await calls.officeCall(conversation)
          }
          talk?.say(job.answer||report)
        }
      }catch(e){notice(e.message);talk?.say('Нет подтверждения. Проверь журнал перед повтором.')}
      await refresh()
    }

    const isStatus=words=>/^(что (там|ты делаешь|с задачами)|как дела|статус|почему так долго|ну что там|кто работает)[.!?…]*$/u.test(words)
    async function reportStatus(still){
      await refresh()
      if(!still())return
      if(dialogue.status()){notice(dialogue.status());talk?.say(dialogue.status());return}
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
      if(words==='отмена'||words==='не отправляй'){cancel();return talk.say('Отменено.')}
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
      if(page==='chat'&&dialogue.voice(words))return
      if(/^(уточни|спроси у него|добавь к задаче)/.test(words)){
        const last=model.jobs.find(j=>j.threadId)
        const r=last&&model.roles.find(r=>r.id===last.threadId&&r.host===last.host)
        if(r){if(page!=='jobs')show('jobs');role.value=r.key;follow=last.id}
      }
      if(page==='chat'){line.value=text;void askHarbor(text);return}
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
      if(calls&&calls.owns(conversation))calls.stop()
      document.removeEventListener('visibilitychange',hide)
      window.removeEventListener('pagehide',hide)
      if(current?.root===root)current=null
    }
    function hide(){if(document.hidden)talk?.close('Звонок окончен.')}
    document.addEventListener('visibilitychange',hide)
    window.addEventListener('pagehide',hide)
    current={root,close,talk,get calling(){return !!calls&&calls.owns(conversation)}}
    show('chat')
    refresh().then(()=>{if(startCall&&alive&&talk)mic.click()}).catch(e=>notice(e.message))
    timer=setInterval(()=>{if(alive&&!document.hidden)void refresh().catch(e=>notice(e.message))},2200)
    return close
  }
  window.harborOffice={start,get active(){return !!(current?.talk?.active||current?.calling)},close(){current?.close()}}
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
