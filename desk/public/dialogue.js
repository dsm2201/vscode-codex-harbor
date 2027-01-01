'use strict'
;(()=>{
  const finished=x=>['done','failed','stopped'].includes(x?.state)
  const time=at=>new Date(at).toLocaleString('ru-RU',{hour:'2-digit',minute:'2-digit',day:'numeric',month:'short'})
  function create(h){
    const {view,rpc,node,box,button,field,label,phone,notice,active,get,talk,show,line,role,hostName,openNote,preview}=h
    const chooser=window.harborKnowledge.picker(h,()=>get().hosts.find(x=>x.local)?.id||'local',{auto:'balanced'},{compact:true})
    const use=node('input')
    use.type='checkbox'
    const knowledge=label('Знания',use);knowledge.className='of-bell'
    const more=node('details','of-options')
    more.append(node('summary','','Настройки ответа'),chooser.root,knowledge,
      node('small','','Ответы используют лимиты Codex на этом ПК. В контекст попадут карточки специалистов, последние реплики этого диалога и до шести заметок при включённых знаниях. Личные факты можно настроить во вкладке «Память».'))
    let seen='',rows=[],older,lastAsked,inflight,reading=false,sending=false,discuss,selected,modeSeq=0
    const controls=box(more)
    const context=node('div','of-chat-context')
    controls.append(context)
    const current=()=>rows.at(-1)
    let autoSend=false
    function dispatch(on){autoSend=on;title()}
    function title(){
      const pref=chooser.read()
      more.querySelector('summary').textContent=[pref.auto?window.harborKnowledge.captions[pref.auto]:pref.model,pref.effort,use.checked?'Знания':null,autoSend?'Автоотправка':null].filter(Boolean).join(' · ')
    }
    function status(){
      const item=current()
      if(!item||finished(item))return ''
      return (item.state==='looking'?'Проверяю профиль и ищу материалы':'Готовлю ответ')+' · '+Math.max(0,Math.floor((Date.now()-item.at)/1000))+' с'
    }
    function say(text){if(talk?.active)talk.say(text)}
    function inProgress(){return !!current()&&!finished(current())}
    function updateClock(){
      const text=status()
      if(active('chat')){
        const clock=view.querySelector('.of-pulse')
        if(clock)clock.textContent=text
      }
    }
    const change=async()=>{
      const n=++modeSeq
      const {enabled,offline}=await rpc({op:'knowledge',summary:true})
      if(n!==modeSeq||!active('chat'))return
      use.disabled=!enabled
      if(selected==null)use.checked=!!enabled
      else use.checked=enabled&&selected
      knowledge.firstChild.textContent=enabled?(offline?'Знания · снимок':'Знания'):'Знания выключены'
      title()
    }
    use.onchange=()=>{selected=use.checked;title()}
    chooser.root.addEventListener('change',()=>{try{title()}catch{}})
    function discussJob(job){
      discuss=job
      context.replaceChildren(button('Ответ · '+job.name+'  ×',()=>{discuss=null;context.replaceChildren()}))
      line.placeholder='Что уточнить по этому ответу?'
      line.focus()
    }
    function leave(){
      modeSeq++
      discuss=null
      context.replaceChildren()
      more.open=false
    }
    function render(scroll=false){
      if(!active('chat'))return
      const atEnd=scroll||view.scrollHeight-view.clientHeight-view.scrollTop<65
      const parts=[],jobs=get().jobs
      if(older)parts.push(button('Предыдущие сообщения',async()=>{
        const key=older,extra=await rpc({op:'conversation',before:key})
        if(!active('chat')||key!==older)return
        const height=view.scrollHeight,top=view.scrollTop
        rows=[...extra.rows,...rows];older=extra.older
        render();view.scrollTop=top+view.scrollHeight-height
      }))
      if(!rows.length){
        const intro=node('section','of-welcome')
        intro.append(node('div','of-emblem','H'),node('h2','','Чем помочь?'),
          node('p','','Можно спросить о прошлых решениях или поручить работу специалистам. Перед отправкой в чат я покажу текст и компьютер.'))
        const ideas=box()
        if(!get().roles.length)ideas.append(button('Добавить специалиста',()=>show('roles'),'of-accent'))
        else ideas.append(button('Кто за что отвечает?',()=>{line.value='Кто из специалистов за что отвечает?';line.focus()}))
        ideas.append(button('Поиск по знаниям',()=>show('knowledge')))
        intro.append(ideas)
        parts.push(intro)
      }
      for(const row of rows){
        const turn=node('article','of-turn')
        turn.append(node('div','of-you',row.question))
        const header=box(node('strong','','Harbor'),node('small','',time(row.at)))
        if(row.selection){
          const tag=node('small','of-why',[row.selection.auto?'Авто':null,row.selection.model,row.selection.effort].filter(Boolean).join(' · '))
          tag.title=row.selection.reason
          header.append(tag)
        }
        turn.append(header)
        if(row.answer){
          const reply=h.response(row.answer)
          reply.classList.add(row.state==='failed'?'of-warning':'of-response')
          turn.append(reply)
          if(row.selection)turn.append(node('small','',row.selection.reason+(row.offline?' · локальный снимок':'')))
          for(const d of row.refs||[])turn.append(button('↗ '+d.title,()=>openNote(d),'of-cite'))
          for(const tip of row.proposals||[]){
            const specialist=get().roles.find(r=>r.key===tip.role)
            const job=jobs.find(j=>j.id===tip.id)
            const proposal=node('section','of-card of-proposal')
            proposal.append(node('strong','',tip.name+(specialist?' · '+hostName(specialist.host):'')),node('p','',job?.automatic?'Автоотправка · '+row.question:tip.task))
            if(job){
              const status=job.state==='done'?'Ответ получен':h.states[job.state]
              proposal.append(node('strong','of-result',status))
              if(job.answer)proposal.append(h.response(job.answer))
              else if(job.activity)proposal.append(node('small','',job.activity))
              proposal.append(button('К поручению',()=>show('jobs')))
            }
            else if(specialist&&Date.now()-row.at<=86400000)proposal.append(button('Проверить поручение',()=>preview(tip)))
            else proposal.append(node('small','','Предложение устарело'))
            turn.append(proposal)
          }
        }else turn.append(box(node('small','of-pulse',status()),button('Остановить ответ',()=>stop(row.id))))
        parts.push(turn)
      }
      const top=view.scrollTop
      view.replaceChildren(...parts)
      view.scrollTop=atEnd?view.scrollHeight:top
    }
    async function read(force=false){
      if(reading||!active('chat')&&!inflight)return
      reading=true
      try{
        const data=await rpc({op:'conversation',since:force?'':seen})
        if(!h.alive())return
        if(!data.same){
          const first=!seen
          seen=data.revision
          const overlap=data.older?rows.findIndex(r=>r.id===data.rows[0]?.id):-1
          if(overlap>0)rows=[...rows.slice(0,overlap),...data.rows]
          else {rows=data.rows;older=data.older}
          render(first||current()?.id===lastAsked)
        }
        if(inflight){
          const item=rows.find(x=>x.id===inflight)
          if(finished(item)){
            inflight=null
            const tips=item.proposals||[]
            const suffix=tips.length===1?' Скажи «проверить поручение», чтобы открыть его.':tips.length?' Выбери поручение на экране.':''
            say(item.answer+suffix)
          }
        }
        updateClock()
      }finally{reading=false}
    }
    async function enter(){
      render(true)
      await Promise.all([change(),read(true)])
    }
    async function stop(id=current()?.id){
      if(!id||finished(current()))return
      await rpc({op:'stopAnswer',id})
      await read(true)
    }
    async function ask(text){
      if(sending||!text.trim())return
      if(inProgress()){notice(status());say(status());return}
      sending=true
      try{
        const nonce=crypto.randomUUID()
        const choice=chooser.read()
        notice('Проверяю профиль…')
        const r=await rpc({op:'ask',nonce,text,choice,role:role.value,knowledge:use.checked,job:discuss?.id})
        if(!h.alive())return
        inflight=lastAsked=r.id
        if(active('chat')){
          if(line.value===text)line.value=''
          leave()
          line.placeholder='Спроси Harbor или опиши задачу'
          notice('')
        }
        say('Проверяю.')
        await read(true)
      }catch(e){notice(e.message);say(e.message)}
      finally{sending=false}
    }
    function voice(text){
      if(/^(останови ответ|остановить ответ|хватит думать)$/.test(text)&&inProgress()){
        void stop().catch(e=>notice(e.message));return true
      }
      if(/^(проверить поручение|проверь поручение|открой поручение|передай|отправить)$/.test(text)){
        const tips=current()?.proposals
        if(tips?.length===1)void preview(tips[0])
        else say('Выбери поручение на экране.')
        return true
      }
      return false
    }
    if(!phone)more.append(button('Очистить диалог',async()=>{
      if(inProgress())return notice('Сначала дождитесь ответа.')
      await rpc({op:'clearDialog',revision:seen});await read(true)
    }))
    function voiceOptions(){
      if(sending||inProgress())throw Error('Сначала дождитесь ответа Harbor или остановите его.')
      return {choice:chooser.read(),role:role.value,knowledge:use.checked&&!use.disabled,job:discuss?.id}
    }
    async function reviewVoice(id){
      const {rows}=await rpc({op:'conversation'})
      if(!h.alive())return
      const row=rows?.find(x=>x.id===id&&x.state==='done')
      if(row?.proposals?.length===1)return preview(row.proposals[0])
      show('chat')
      notice(row?.proposals?.length?'Выберите поручение в диалоге.':'Откройте актуальный диалог и проверьте поручение.')
    }
    return {controls,read,enter,leave,ask,discussJob,render,status,voice,voiceOptions,reviewVoice,more,dispatch}
  }
  window.harborDialogue={create}
})()
