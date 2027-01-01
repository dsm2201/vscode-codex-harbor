'use strict'
// A shortcut can select a target on its paired browser only. The fragment
// contains no host, account, chat, session cookie or imperative text.
;(()=>{
  const parse=hash=>/^call-([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/.exec(hash)?.[1]
  function setup({get,save,device,dialog,modal,body,slots,el,row,btn,toast,call,showTarget,office}){
    const key='shortcuts.v1.'+device
    const list=()=>{const v=get(key,[]);return Array.isArray(v)?v.slice(0,20):[]}
    let ticket=0
    const render=()=>{
      modal('Вызов через Siri')
      body.append(el('p','','На этом устройстве выбери чат. Скопируй ссылку. В «Командах» на iPhone создай команду с действием «Открыть URL», вставь ссылку и назови команду. Произнеси её название для Siri.'))
      body.append(el('small','','Нужны Tailscale, разблокированный iPhone и тот же доверенный браузер. Safari и установленное приложение могут хранить разные ярлыки. Если iOS запросит микрофон, подтверди запуск.'))
      const add=t=>{
        const entries=list()
        if(entries.length>=20)return toast('Удали один из ярлыков.')
        const next={...t,key:crypto.randomUUID()}
        save(key,[next,...entries])
        if(!list().some(i=>i.key===next.key))return toast('Разреши локальное хранилище.')
        render()
      }
      body.append(row(btn('+ Оркестратор',()=>add({office:true,title:'Харбор'}))))
      for(const s of slots)if(s.connected&&s.id&&s.state?.meta?.cwd){
        const {id,host}=s,{title,cwd}=s.state.meta
        body.append(row(btn('+ '+title,()=>add({id,host,title,cwd}))))
      }
      for(const entry of list()){
        const link=location.origin+'/#call-'+entry.key
        const url=el('input')
        url.value=link;url.readOnly=true;url.onclick=()=>url.select()
        const copy=btn('Скопировать',async()=>{
          try{await navigator.clipboard.writeText(link);copy.textContent='Скопировано'}catch{url.select();toast('Скопируй выделенную ссылку.')}
        })
        body.append(el('strong','',entry.title),url,row(copy,btn('Удалить',()=>{
          ++ticket;save(key,list().filter(i=>i.key!==entry.key));render()
        })))
      }
    }
    const launch=async code=>{
      const t=list().find(i=>i.key===code)
      if(!t)return toast('Ярлык недоступен. Создай его в настройках этого браузера.')
      if(window.harborCall.active||window.harborOffice?.active)return toast('Разговор уже идёт.')
      const current=++ticket
      if(t.office)return office(true)
      try{
        await call('checkChat',{host:t.host,threadId:t.id})
        if(current!==ticket||document.hidden)return
        showTarget(t,null,true)
        const s=slots.find(v=>v.host===t.host&&v.id===t.id)
        if(!s)return
        // A pinned card is initially selected twice on cold launch. Pin to its
        // actual target while it loads, and abandon a switch to another chat.
        const stale=()=>current!==ticket||s.host!==t.host||s.id!==t.id||document.hidden||
          window.harborCall.active||window.harborOffice?.active||dialog.open
        for(let i=0;i<100&&(!s.connected||!s.state);i++){
          if(stale())return
          await new Promise(r=>setTimeout(r,150))
        }
        if(stale())return
        if(!s.connected||s.state?.meta?.cwd!==t.cwd||s.state?.meta?.id!==t.id)
          return toast('Цель изменилась. Выбери чат и создай ярлык заново.')
        // Reconfirm the microphone even when this particular chat was called earlier.
        s.startCall?.(true)
      }catch{toast('Чат недоступен. Проверь подключение и привязку ярлыка.')}
    }
    const cancel=()=>{if(document.hidden)++ticket}
    document.addEventListener('visibilitychange',cancel)
    window.addEventListener('hashchange',()=>{
      const code=parse(location.hash.slice(1))
      if(code){history.replaceState(null,'','/');void launch(code)}
    })
    return {render,launch}
  }
  window.harborShortcuts={parse,setup}
})()
