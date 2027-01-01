'use strict'
;(()=>{
  const rubles=value=>Number(value).toLocaleString('ru-RU',{style:'currency',currency:'RUB'})
  function parse(text){
    const value=text.trim().replace(/^(?:(?:харбор|harbor)[, ]+)?(?:(?:добавь|запиши|внеси) )?(?:расход|потратил[а]?)[ ,:]+/iu,'')
    const match=value.match(/\d+(?:[.,]\d{1,2})?\s*(?:₽|рубл(?:ей|я|ь)|руб\.?)?/iu)
    const name=value.replace(match?.[0]||'',' ').replace(/^[ .,]+|[ .,]+$/g,'').replace(/^(?:купил[а]?|на|за) +/iu,'').trim()
    return {name,amount:match?.[0].match(/[\d,.]+/)?.[0]||''}
  }
  function fill(view,text){
    const {name,amount}=parse(text)
    const inputs=view.querySelectorAll('input')
    if(!inputs.length)return
    inputs[0].value=name
    inputs[1].value=amount
  }
  async function render({rpc,view,model,box,node,field,label,button,options,phone,notice,refresh,show}){
    const head=node('article','of-card'),form=node('article','of-card'),history=node('div','of-results')
    const name=field('Что купили?'),amount=field('Сумма'),date=field('Дата')
    name.maxLength=90;amount.inputMode='decimal';date.type='date'
    const actions=box(),preview=node('div','of-results')
    let revision=0
    const reset=()=>{revision++;preview.replaceChildren();notice('')}
    name.oninput=amount.oninput=date.oninput=reset
    form.append(node('h3','','Новый расход'),label('Покупка',name),box(label('Сумма, ₽',amount),label('Дата',date)),actions,preview)
    head.append(node('small','','Проверяю подключение…'))
    view.replaceChildren(head,form,history)
    const status=await rpc({op:'financeStatus'})
    if(!view.contains(head))return
    const {connected}=status
    date.value=status.today
    head.replaceChildren(node('h3','',connected?status.label:'Google Таблицы'))
    if(connected)head.append(node('small','',status.template+' · '+status.block+' · Расходы в рублях'))
    else head.append(node('p','',phone?'Для записи подключи Google в оркестраторе на основном ПК Harbor. Здесь можно проверить черновик.':
      'Выбери JSON клиента OAuth для настольного приложения. В браузере разреши доступ к одной таблице. Нужен отдельный блок из четырёх столбцов с заголовками «Дата», «Расход», «Сумма», «Harbor ID».'))
    if(!phone)head.append(button(connected?'Отключить':'Подключить Google',async()=>{
      await rpc({op:connected?'forgetGoogle':'connectGoogle'})
      if(view.contains(head))show('money')
    },connected?'':'of-accent'))
    actions.append(button(connected?'Проверить':'Показать пример',async()=>{
      reset()
      const rev=revision
      const value=await rpc({op:'financePreview',name:name.value,amount:amount.value,date:date.value})
      if(rev!==revision||!view.contains(form))return
      const row=node('article','of-card')
      row.append(node('strong','',value.demo?'Пример · без записи':value.label+' · '+value.a1),
        node('p','',value.date+' · '+value.name+' · '+rubles(value.amount)))
      if(!value.demo)row.append(button('Записать в таблицу',async()=>{
        if(rev!==revision)return
        reset()
        notice('Проверяю результат записи…')
        const result=await rpc({op:'financeConfirm',id:value.id})
        await refresh()
        if(view.contains(form)){show('money');notice(result.activity)}
      },'of-accent'))
      preview.append(row)
      row.scrollIntoView({block:'nearest'})
    },'of-accent'))
    if(connected)actions.append(button('Итог месяца',async()=>{
      const rev=revision
      const stats=await rpc({op:'financeStats',date:date.value})
      if(rev===revision)notice(date.value.slice(0,7)+' · '+stats.count+' записей · '+rubles(stats.total))
    }))
    for(const j of model.jobs.filter(j=>j.expense)){
      const item=node('article','of-card')
      item.append(node('strong','',j.text),node('small','',j.activity),node('small','','Harbor ID · '+j.id))
      if(connected&&j.state!=='done')item.append(button('Проверить без повтора',async()=>{
        const result=await rpc({op:'financeCheck',id:j.id})
        await refresh();if(view.contains(item)){show('money');notice(result.activity)}
      }))
      if(connected&&j.state==='done'&&!j.reversed){
        const check=node('div','of-results')
        item.append(button('Исправить расход',async()=>{
          const preview=await rpc({op:'financeReverse',id:j.id})
          check.replaceChildren(node('p','',preview.label+' · '+preview.a1+' · '+preview.original+' · '+rubles(preview.amount)),
            node('small','','Добавится строка отмены. Исходная запись останется. Затем введи верный расход. Изменения в Life Admin Pro нужно проверить отдельно.'),
            box(button('Подтвердить отмену',async()=>{
              check.replaceChildren()
              const result=await rpc({op:'financeConfirm',id:preview.id})
              await refresh()
              if(view.contains(item)){show('money');notice(result.activity)}
            },'of-danger'),button('Назад',()=>check.replaceChildren())))
          check.scrollIntoView({block:'nearest'})
        }),check)
      }
      if(connected&&j.state==='done'&&!j.relayed&&!j.reversed){
        const select=node('select')
        options(select,model.roles.map(r=>[r.name+' · '+r.title+' · '+r.host,r.key]),'Специалист Life Admin Pro')
        select.setAttribute('aria-label','Специалист Life Admin Pro')
        item.append(node('small','','Второй шаг по желанию. Передай данные покупки специалисту и проверь его ответ в поручениях.'),select,
          button('Поручить запись в Life Admin Pro',async()=>{
            if(!select.value)return notice('Выбери специалиста с правилами учёта.')
            const role=select.value
            const result=await rpc({op:'financeRelay',id:j.id,role})
            await refresh()
            if(view.contains(item)){show('jobs');notice(result.name+' · '+(result.activity||'Проверь результат в чате.'))}
          }))
      }
      history.append(item)
    }
  }
  window.harborMoney={render,fill,parse}
})()
