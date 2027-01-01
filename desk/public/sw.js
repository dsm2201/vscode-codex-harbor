'use strict'
// No offline copies of HTML, conversations, screenshots or API responses.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()))
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()))
self.addEventListener('fetch',event=>{
  if(event.request.mode!=='navigate'||new URL(event.request.url).origin!==self.location.origin)return
  event.respondWith(fetch(event.request).catch(()=>new Response(
    '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<title>Codex Harbor</title><body style="font:18px/1.5 system-ui;background:#112738;color:white;padding:10vh 8vw">'+
    '<h2>Harbor недоступен</h2><p>Проверь Tailscale и подключение к интернету. На основном ПК должно быть открыто окно Harbor.</p>'+
    '<a style="color:#76eed5" href="/">Подключиться снова</a></body></html>',
    {headers:{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store'}})))
})
self.addEventListener('push',event=>{
  let data
  try{data=event.data.json()}catch{return}
  const text={done:'Ответ готов',failed:'Задание завершилось с ошибкой',question:'Codex ждёт ответа',test:'Уведомления включены',
    storageGoal:'Свободного места меньше заданного запаса. Откройте «Компьютеры → Хранилище» в Harbor.',
    storageLow:'Свободно меньше 15% места. Откройте «Компьютеры → Хранилище» в Harbor.',
    storageCritical:'Свободно меньше 10% места. Проверьте хранилище в Harbor.'}
  if(!Object.hasOwn(text,data?.kind))return
  const storage=data.kind.startsWith('storage')
  const slot=!storage&&[0,1,2].includes(data.slot)?data.slot:null
  const ref=!storage&&typeof data.event==='string'&&/^[a-f0-9]{32}$/.test(data.event)?data.event:null
  event.waitUntil(self.registration.showNotification('Codex Harbor',{
    body:text[data.kind],icon:'/harbor-192.png',tag:'harbor-'+(ref??slot??(storage?'storage':'test')),data:{slot,ref}
  }))
})
self.addEventListener('notificationclick',event=>{
  event.notification.close()
  const slot=event.notification.data?.slot
  const ref=event.notification.data?.ref
  const exact=typeof ref==='string'&&/^[a-f0-9]{32}$/.test(ref)
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({type:'window'})
    if(windows.length){
      windows[0].postMessage(exact?{type:'openEvent',ref}:{type:'openSlot',slot})
      return windows[0].focus()
    }
    return self.clients.openWindow(exact?'/#event-'+ref:[0,1,2].includes(slot)?'/#slot-'+slot:'/')
  })())
})
