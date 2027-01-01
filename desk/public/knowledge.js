'use strict'
;(()=>{
  const kinds={home:'Карта',place:'Группа',decision:'Решение',incident:'Событие',project:'Проект',device:'Устройство',specialist:'Специалист'}
  const modes=[['Сбалансированный · до max','balanced'],['Экономный · до medium','economy'],
    ['Углублённый · до ultra','thorough'],['Длительные задачи · до persistent','persistent']]
  const captions={balanced:'Авто',economy:'Экономный',thorough:'Углублённый',persistent:'Длительные задачи'}
  function picker({rpc,box,node,button,label,notice},host,choice,{inherit=false,compact=false}={}){
    const select=node('select','of-model'),effort=node('select','of-effort')
    select.setAttribute('aria-label','Выбор модели')
    effort.setAttribute('aria-label','Усилие')
    const root=box(select,effort)
    root.classList.add('of-picker')
    let items=[],generation=0,waiting=false
    const reset=current=>{
      generation++;items=[];waiting=false
      select.replaceChildren()
      if(inherit)select.add(new Option('Как в чате',''))
      for(const [text,auto] of modes)select.add(new Option((compact?'':'Авто · ')+text,'@'+auto))
      if(current?.model){
        select.add(new Option(current.model,current.model))
        items.push({model:current.model,efforts:[current.effort],defaultEffort:current.effort})
      }
      select.add(new Option('Выбрать вручную…','@list'))
      select.value=current?.model||(current?.auto?'@'+current.auto:inherit?'':'@balanced')
      fill(current?.effort)
    }
    function fill(value){
      effort.replaceChildren()
      const m=items.find(r=>r.model===select.value)
      effort.hidden=!m
      for(const key of m?.efforts||[])effort.add(new Option(key,key))
      if(m)effort.value=m.efforts.includes(value)?value:m.efforts.includes(m.defaultEffort)?m.defaultEffort:m.efforts[0]
      select.title=select.selectedOptions[0]?.text||''
      root.classList.toggle('of-two',!!m)
    }
    reset(choice)
    select.onchange=async()=>{
      if(select.value!=='@list')return fill()
      const n=++generation
      select.disabled=waiting=true
      try{
        const id=host()
        const data=await rpc({op:'models',host:id})
        if(n!==generation||id!==host())return
        const options=data.models.filter(m=>m.efforts?.length)
        if(!options.length)throw Error('Список моделей пуст.')
        items=options
        for(const x of [...select.options])if(x.value&&!x.value.startsWith('@'))x.remove()
        select.querySelector('[value="@list"]')?.remove()
        for(const m of items)select.add(new Option(m.label||m.model,m.model))
        select.add(new Option('Обновить список…','@list'))
        select.value=(items.find(m=>m.preferred)||items[0]).model
        fill()
        waiting=false
        root.dispatchEvent(new Event('change'))
      }catch(e){if(n===generation){notice(e.message);reset(choice)}}
      finally{if(n===generation)waiting=false;select.disabled=false}
    }
    return {root,reset,read(){
      if(waiting||select.value==='@list')throw Error('Сначала дождитесь списка моделей.')
      if(!select.value)return null
      return select.value.startsWith('@')?{auto:select.value.slice(1)}:{model:select.value,effort:effort.value}
    }}
  }
  function create(h){
    const {view,rpc,node,box,button,field,label,options,phone,notice,active,get}=h
    let token=0
    const card=()=>node('article','of-card')
    const check=(title,yes)=>{
      const x=node('input');x.type='checkbox';x.checked=!!yes
      const l=label(title,x);l.className='of-bell'
      return {x,l}
    }
    function editor(s,d,related=[]){
      const f=card(),topic=field('Например, office',d?.topic||related[0]?.topic||''),key=field('Например, printer',d?.key)
      topic.disabled=key.disabled=!!d
      const set=node('datalist')
      set.id='of-topics'
      for(const value of [...new Set([...s.topics,'home','office'])])set.append(new Option(value,value))
      topic.setAttribute('list',set.id)
      const parts=['Что помогло','Почему возникла проблема','Как проверили'].map((title,i)=>{
        const x=node('textarea')
        x.maxLength=220;x.rows=2;x.value=d?.edit?.fields?.[i]||''
        return {x,l:label(title,x)}
      })
      const links=d?.edit?.links||related.map(x=>x.id)
      f.append(node('h3','',d?'Изменить событие':'Новое событие'),node('small','','Тема и ключ пишутся латиницей с дефисами. Для каждого поля нужно от 4 до 220 знаков. Без команд и личных данных.'),
        set,box(label('Тема',topic),label('Ключ',key)),...parts.map(i=>i.l))
      if(links.length)f.append(node('small','','Связи · '+(related[0]?.title||links.length)))
      f.append(box(button('Сохранить событие',async()=>{
        await rpc({op:'event',topic:topic.value.trim(),key:key.value.trim(),fields:parts.map(i=>i.x.value.trim()),links,expected:d?.edit?.expected})
        if(active('knowledge')){notice('Событие сохранено в локальной базе.');await render(key.value)}
      },'of-accent'),button('Отмена',()=>render())))
      view.replaceChildren(f);view.scrollTop=0
    }
    function settings(s){
      const p=node('details','of-card of-setup')
      p.open=!s.configured||!s.enabled
      p.append(node('summary','','Хранилище и источники'))
      if(phone){
        p.append(node('p','','Настраивается на компьютере, который обслуживает этот вход. Телефон не получает путь к папке.'))
        return p
      }
      if(s.path){
        p.append(node('p','of-path',s.path),node('small','','При первом запуске откройте эту папку в Obsidian как хранилище.'))
        const buttons=box(button('Показать папку',()=>rpc({op:'vaultReveal'})))
        if(s.enabled)buttons.append(button('Открыть в Obsidian',()=>rpc({op:'vaultOpen'})))
        p.append(buttons)
      }else p.append(node('p','','Выберите родительскую папку вне проектов. В новой папке Harbor Knowledge появятся только выбранные решения, связи и события.'))
      const choices=(s.available||[]).map(row=>({...row,...check((row.title?row.title+' · ':'')+row.topic+' · '+row.devices.join(', ')+' · '+(row.count||'справочник'),s.selected?.includes(row.topic))}))
      const places=[...new Set(choices.flatMap(c=>c.devices))].sort().map(device=>({device,input:field('Группа, например офис',s.places?.find(x=>x.device===device)?.place)}))
      if(s.configured&&places.length)p.append(node('strong','','Группы устройств'),...places.map(({device,input})=>label(device,input)))
      const group=node('div','of-checks')
      group.append(...choices.map(i=>i.l))
      p.append(node('strong','','Источники'),box(button('Только с решениями',()=>choices.forEach(c=>c.x.checked=!!c.count)),button('Выбрать все',()=>choices.forEach(c=>c.x.checked=true)),button('Снять все',()=>choices.forEach(c=>c.x.checked=false))),
        group,node('small','','Справочные карточки связывают проект с устройствами. Обновляются только проверенные решения из выбранных навыков. Снятие отметки исключает источник из поиска, файлы остаются на диске.'))
      if(s.configured)p.append(node('small','','Настройка Obsidian относится только к этому компьютеру. Поиск с доверенного телефона тоже может вывести карту на его экран.'))
      const controls=box(button(s.configured?s.enabled?'Применить':'Включить':'Создать хранилище',async()=>{
        await rpc({op:s.configured?'vaultSettings':'vaultCreate',enabled:true,topics:choices.filter(c=>c.x.checked).map(c=>c.topic),
          places:places.map(({device,input})=>({device,place:input.value.trim()}))})
        if(active('knowledge'))await render()
      },'of-accent'))
      if(s.sourceError){
        controls.firstChild.disabled=true
        p.append(node('p','of-warning','Список навыков недоступен. Действующие привязки сохранены. Проверьте раздел «Навыки».'))
      }
      if(s.enabled)controls.append(button('Выключить базу знаний',async()=>{
        await rpc({op:'vaultSettings',enabled:false})
        if(active('knowledge'))await render()
      }))
      p.append(controls)
      if(s.visual&&s.enabled&&s.animated)p.append(node('small','','На этом компьютере выбран модуль Harbor Knowledge Map.'))
      else if(s.visual&&s.enabled)p.append(node('small','','Встроенная доска Canvas работает без модуля. Для анимации добавьте модуль, перезапустите Obsidian и включите Harbor Knowledge Map в сторонних плагинах этого хранилища.'),
        button('Добавить анимацию в Obsidian',async()=>{
          const result=await rpc({op:'vaultMap'})
          if(result.installed)notice('Проверьте список сторонних плагинов этого хранилища в Obsidian.')
        }))
      return p
    }
    async function render(initial='',focus=''){
      const id=++token,valid=()=>id===token&&active('knowledge')
      const [s,display]=await Promise.all([rpc({op:'knowledge'}),rpc({op:'mapView'})])
      if(!valid())return
      const intro=node('div','of-row of-library')
      intro.append(node('strong','',s.enabled?s.decisions+' решений и событий':'База знаний выключена'))
      if(s.enabled){
        intro.append(node('small','',s.count+' заметок'))
        if(!phone)intro.append(button('Обновить',async()=>{await rpc({op:'vaultRefresh'});if(valid())await render()}))
        intro.append(button('Событие +',()=>editor(s)))
      }
      view.replaceChildren(intro)
      if(s.offline)view.append(node('p','of-warning','Хранилище недоступно. Показан последний локальный снимок, если он есть.'))
      if(s.issues?.length){
        const errors=node('details','of-card')
        errors.append(node('summary','','Проверить · '+s.issues.length),...s.issues.map(x=>node('p','',x)))
        view.append(errors)
      }
      if(!s.enabled){view.append(settings(s));return}
      const search=field('Проект, устройство или решение',initial)
      const filter=node('select')
      options(filter,get().roles.map(r=>[r.name,r.key]),'Все темы')
      filter.setAttribute('aria-label','Темы специалиста')
      const results=node('div','of-results')
      const local=check('Карта здесь',display.show)
      const external=check('Поиск в Obsidian',s.visual)
      const switches=box(local.l)
      switches.classList.add('of-map-options')
      if(!phone||s.visual)switches.append(external.l)
      else switches.append(node('small','','Obsidian на ПК выключен'))
      external.x.onchange=async()=>{
        external.x.disabled=true
        try{
          if(external.x.checked&&!phone)await rpc({op:'vaultSettings',visual:true})
          else await rpc({op:'hideObsidian'})
          if(valid())await render(search.value)
        }catch(e){external.x.checked=s.visual;notice(e.message)}
        finally{external.x.disabled=false}
      }
      local.x.onchange=async()=>{
        local.x.disabled=true
        try{
          display.show=(await rpc({op:'mapView',show:local.x.checked})).show
          if(valid())await lookup(false)
        }catch(e){local.x.checked=display.show;notice(e.message)}
        finally{local.x.disabled=false}
      }
      let seq=0
      async function lookup(visual=true,target){
        const attempt=++seq,text=search.value
        const data=await rpc({op:'lookup',text,role:filter.value,visual,focus:target||undefined})
        if(!valid()||seq!==attempt||text!==search.value)return
        const hits=data.hits
        results.replaceChildren()
        if(data.visualError)notice('Карта не открылась. Проверьте доступность Obsidian и сохранность доски.')
        if(!hits.length)return results.append(node('p','of-empty','Ничего не найдено. Проверьте тему или измените запрос.'))
        const scene=node('div','of-orbit'),items=new Map()
        const go=id=>{
          const el=items.get(id)
          if(el){el.open=true;el.scrollIntoView({block:'nearest'});return}
          const entry=data.graph.nodes.find(d=>d.id===id)
          if(entry){search.value=entry.title;lookup(false,id).catch(e=>notice(e.message))}
        }
        if(display.show){
          results.append(scene)
          window.harborOrbit(scene,data.graph,go)
        }
        for(const d of hits){
          const x=node('details','of-card of-note')
          const title=node('summary','',d.title)
          title.prepend(node('small','',kinds[d.kind]+(d.topic?' · '+d.topic:'')+(d.via?' · по связи':'')+'  '))
          x.append(title,node('p','',d.body))
          const links=box()
          if(!phone)links.append(button('В Obsidian',()=>rpc({op:'vaultOpen',id:d.id})))
          if(d.edit)links.append(button('Изменить',()=>editor(s,d)))
          else links.append(button('Связать с событием',()=>editor(s,null,[d])))
          x.append(links)
          items.set(d.id,x)
          results.append(x)
        }
        if(target&&items.has(target))go(target)
      }
      search.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();lookup().catch(e=>notice(e.message))}}
      filter.onchange=()=>lookup(false).catch(e=>notice(e.message))
      const history=node('details','of-card')
      history.append(node('summary','','История обновлений'),node('small','',s.engine+' · совпадений между темами '+s.duplicates))
      for(const row of s.history||[])history.append(node('p','',new Date(row.at).toLocaleString('ru-RU')+' · обновлено '+row.count))
      view.append(box(search,button('Найти',()=>lookup(),'of-accent')),box(filter,node('small','',s.engine)),switches,settings(s),history,results)
      await lookup(false,focus)
    }
    return {render,reset(){token++}}
  }
  window.harborKnowledge={create,picker,captions}
})()
