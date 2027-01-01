'use strict'
// A local view of the current call. No audio samples, captions or node names are persisted.
;(()=>{
  const byId=id=>document.getElementById('call-'+id)
  const dialog=document.getElementById('call'),scene=byId('scene'),pins=byId('points')
  const wave=byId('wave'),map=byId('links'),toggle=byId('map')
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  const tau=Math.PI*2
  const mint='#5bfbd5',blue='#6dbaff',iris='#ab99ff'
  const colors={device:blue,project:iris,specialist:'#ab9aff',place:'#68dfff',decision:'#45e8f7',incident:'#f3b77b',home:mint,chat:mint}
  // Six legible anchors with a separate hit area for each caption. Less prominent
  // nodes use the remaining tracks. Only supplied edges are drawn.
  const places=[[.5,.48,.5,.576],[.23,.245,.21,.165],[.765,.23,.785,.15],
    [.16,.595,.17,.67],[.834,.57,.83,.646],[.46,.804,.46,.88]]
  const sparse={
    2:[[.33,.63,.33,.74],[.7,.32,.7,.23]],
    3:[places[0],[.22,.25,.23,.165],[.78,.71,.77,.803]],
    4:[places[0],[.18,.32,.195,.227],[.805,.31,.81,.217],[.53,.81,.53,.9]],
    5:[places[0],places[1],places[2],[.196,.72,.21,.805],[.808,.72,.8,.805]]
  }
  const pathKey='hd.callMap.v1'
  let on=true,frame=0,last=0,active=false,level=0,peak=0,mode='',key='',picked='',opened=0,select
  let points=[],edges=[],displayed
  try{on=localStorage.getItem(pathKey)!=='off'}catch{}
  function ctx(canvas){
    const w=canvas.clientWidth,h=canvas.clientHeight
    if(!w||!h)return
    const scale=Math.min(2.5,devicePixelRatio||1)
    if(canvas.width!==Math.round(w*scale)||canvas.height!==Math.round(h*scale)){
      canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale)
    }
    const c=canvas.getContext('2d')
    if(!c)return
    c.setTransform(canvas.width/w,0,0,canvas.height/h,0,0)
    c.clearRect(0,0,w,h)
    return {c,w,h}
  }
  function ribbon(t){
    const area=ctx(wave)
    if(!area)return
    const {c,w,h}=area
    const still=['muted','lost','wait'].includes(mode),speaking=mode==='speaking'
    const a=still ? .055:Math.min(.337,(speaking ? .256:.222)+level*.145)
    const shades=still?['#9aaabd','#7a91b9']:[mint,'#709cff']
    c.globalCompositeOperation='lighter'
    for(let i=0;i<20;i++){
      const n=i/19,primary=i===0||i===19
      const color=shades[+(n>.49)]
      c.globalAlpha=(primary ? .69:.165+.14*Math.abs(n-.5))*(still ? .55:1)
      c.lineWidth=primary?1.12:.72
      c.strokeStyle=color
      c.beginPath()
      for(let x=0;x<=w;x+=2){
        const u=x/w
        const env=Math.max(0,Math.sin(u*Math.PI))**.34
        const phase=u*(2.5+n*.25)*tau+t*(still ? .34:1.55)+n*3.1
        const y=h/2+h*a*env*(.96*Math.sin(phase)+.25*Math.sin(u*19-t*1.7+n*2)+.18*Math.cos(8*u+n*3+t))
        if(x)c.lineTo(x,y)
        else c.moveTo(x,y)
      }
      c.stroke()
      if(primary){c.lineWidth=4;c.globalAlpha*=.09;c.stroke()}
    }
    c.globalAlpha=1
    c.globalCompositeOperation='destination-in'
    const fade=c.createLinearGradient(0,0,w,0)
    for(const [x,a] of [[0,0],[.12,1],[.88,1],[1,0]])fade.addColorStop(x,'rgba(0,0,0,'+a+')')
    c.fillStyle=fade;c.fillRect(0,0,w,h)
    c.globalCompositeOperation='source-over'
  }
  function dot(c,x,y,r,color){
    c.fillStyle=color;c.beginPath();c.arc(x,y,r,0,tau);c.fill()
  }
  function light(c,x,y,r,color,strength){
    const wash=c.createRadialGradient(x,y,0,x,y,r)
    wash.addColorStop(0,color);wash.addColorStop(.38,color+'5b');wash.addColorStop(1,color+'00')
    c.globalAlpha=strength;c.fillStyle=wash;c.fillRect(x-r,y-r,2*r,2*r);c.globalAlpha=1
  }
  function chart(t,age){
    const area=ctx(map)
    if(!area)return
    const {c,w,h}=area
    c.scale(w/390,h/390)
    c.globalCompositeOperation='lighter'
    // Slow, dotted guide orbits are visually separate from solid data links.
    for(let i=0;i<3;i++){
      c.lineWidth=.82;c.strokeStyle=i===1?'#64aefd92':'#489de98e'
      c.beginPath();c.setLineDash(i===2?[1,5]:[1,3]);c.lineDashOffset=-t*(2+i)
      const rx=184-i*8,ry=79+i*23,angle=(i-1)*.52+.08*Math.sin(t*.25+i)
      c.ellipse(195,184,rx,ry,angle,0,tau)
      c.stroke()
      // Tiny ticks move along the guide ellipses, distinct from actual pins.
      for(let j=0;j<4;j++){
        const k=t*(i===0?-.093:.08)+tau*j/4+i
        const u=Math.cos(k)*rx,v=Math.sin(k)*ry
        const x=195+Math.cos(angle)*u-Math.sin(angle)*v,y=184+Math.sin(angle)*u+Math.cos(angle)*v
        light(c,x,y,5,blue,.25)
        dot(c,x,y,1,'#73ffe7a0')
      }
    }
    c.setLineDash([])
    for(let i=0;i<58;i++){
      const r=35+((i*71)%146),angle=i*2.39+t*.018
      dot(c,195+Math.cos(angle)*r,186+Math.sin(angle)*r*.91,.38+i%3*.16,'#68deff41')
    }
    for(const p of points){
      const f=p.major?1.5:6
      const k=p.major?0:t*.045*(p.i%2?1:-1)
      p.x=p.major?p.px:195+Math.cos(p.angle+k)*p.radius
      p.y=p.major?p.py:187+Math.sin(p.angle+k)*p.radius*.93
      p.x+=f*Math.sin(t*.62+p.i*3)
      p.y+=f*Math.cos(t*.49+p.i)
      p.visible=reduced.matches?1:Math.min(1,Math.max(0,(age-p.i*.022)*3))
    }
    for(const edge of edges){
      const {a,b,i}=edge,f=Math.min(a.visible,b.visible)
      if(!f)continue
      const hot=picked?a.id===picked||b.id===picked:a.i===0||b.i===0
      const dx=b.x-a.x,dy=b.y-a.y
      const arc=points.length<=4&&a.i!==0&&b.i!==0
      const bend=arc?-.34:(.23+.085*Math.sin(i*7))*(i%2?1:-1)
      const x1=a.x+.45*dx-dy*bend,y1=a.y+.45*dy+dx*bend
      const x2=a.x+.6*dx+(arc?-1:1)*dy*bend,y2=a.y+.6*dy-(arc?-1:1)*dx*bend
      c.beginPath();c.moveTo(a.x,a.y);c.bezierCurveTo(x1,y1,x2,y2,b.x,b.y)
      const g=c.createLinearGradient(a.x,a.y,b.x,b.y)
      g.addColorStop(0,a.color);g.addColorStop(.5,hot?'#80deff':'#4c94cc');g.addColorStop(1,b.color)
      c.globalAlpha=f*(hot ? .86:picked ? .12:arc ? .7:.36)
      c.lineWidth=hot?1.14:.65;c.strokeStyle=g;c.stroke()
      if(hot){
        c.globalAlpha=f*.09;c.lineWidth=4;c.stroke()
        if(!reduced.matches){
          const k=(t*.19+i*.382)%1,j=1-k
          const at=(a,b,c,d)=>j*j*j*a+3*j*j*k*b+3*j*k*k*c+k*k*k*d
          const x=at(a.x,x1,x2,b.x),y=at(a.y,y1,y2,b.y)
          light(c,x,y,6,'#79e4ff',.42);dot(c,x,y,1.15,'#cdfaff')
        }
      }
      c.globalAlpha=1
    }
    for(const p of points){
      const {x,y,color,major}=p,center=p.i===0
      if(!p.visible)continue
      const r=(center?10:major?5.8:1.5+.45*Math.sin(p.i+t))*p.visible
      if(center||p.id===picked){
        const spin=t*.27
        light(c,x,y,72,color,.22)
        for(let i=0;i<3;i++){
          c.beginPath();c.arc(x,y,18+7*i+Math.sin(t*1.7+i)*1.5,spin,spin+tau)
          c.strokeStyle=color+(i===2?'ae':'72');c.lineWidth=.65
          if(i===2)c.setLineDash([.9,3.8])
          c.stroke();c.setLineDash([])
        }
      }
      light(c,x,y,major?r*6:10,color,major ? .68:.46)
      c.globalCompositeOperation='source-over'
      dot(c,x,y,r*1.36,color+'55')
      dot(c,x,y,r,color)
      c.globalCompositeOperation='lighter'
      if(major)dot(c,x,y,r*.69,'#efffff78')
    }
    c.globalCompositeOperation='source-over'
  }
  function focus(id){
    picked=picked===id?'':id
    const node=points.find(p=>p.id===picked)
    for(const [i,b] of Array.from(pins.children).entries())
      b.setAttribute('aria-pressed',String(points[i]?.id===picked))
    byId('selected').textContent=node?node.title:''
    schedule()
  }
  map.onclick=e=>{
    const rect=map.getBoundingClientRect()
    if(!rect.width)return
    const x=(e.clientX-rect.left)*390/rect.width,y=(e.clientY-rect.top)*390/rect.height
    const distance=p=>Math.hypot(p.x-x,p.y-y)
    const hit=points.filter(p=>distance(p)<(p.major?25:13)).sort((a,b)=>distance(a)-distance(b))[0]
    focus(hit?.id||'')
  }
  function layout(graph){
    if(displayed===graph||!Array.isArray(graph?.nodes)||!Array.isArray(graph.edges))return
    displayed=graph
    const next=JSON.stringify(graph)
    if(key===next)return
    key=next
    const ids=new Map()
    pins.replaceChildren()
    const previous=picked
    picked=''
    for(const row of graph.nodes.slice(0,24)){
      if(!row||typeof row.id!=='string'||!row.id||ids.has(row.id)||typeof row.title!=='string'||!row.title.trim())continue
      const {id,kind}=row,title=row.title.trim().slice(0,140),i=ids.size
      const major=i<places.length
      const point={id,i,title,major,angle:i*2.39,radius:83+(i*29%90),
        color:!i?mint:Object.hasOwn(colors,kind)?colors[kind]:i%2?blue:iris}
      ids.set(id,point)
      if(!major)continue
      const [x,y,tx,ty]=(sparse[graph.nodes.length]||places)[i]
      point.px=x*390;point.py=y*390
      const label=document.createElement('button'),span=document.createElement('span')
      label.type='button'
      span.textContent=title
      if(title.split(/\s+/).some(word=>word.length>13))span.className='call-long'
      label.append(span)
      label.style.left=tx*100+'%'
      label.style.top=ty*100+'%'
      label.setAttribute('aria-label',title)
      label.setAttribute('aria-controls','call-selected')
      label.onclick=()=>focus(id)
      pins.append(label)
    }
    points=Array.from(ids.values())
    edges=[]
    for(const pair of graph.edges.slice(0,100)){
      if(!Array.isArray(pair))continue
      const a=ids.get(pair[0]),b=ids.get(pair[1])
      if(a&&b&&a!==b)edges.push({a,b,i:edges.length})
    }
    opened=performance.now()
    focus(ids.get(previous)?.major?previous:'')
  }
  function reset(){
    pins.replaceChildren()
    byId('selected').textContent=''
    points=[];edges=[];picked=key='';displayed=null
    map.width=0
  }
  function paint(now){
    frame=0
    if(!active||!dialog.open||document.hidden)return
    if(!reduced.matches&&now-last<32){schedule();return}
    last=now
    const t=reduced.matches?0:now/1000
    level+=(peak-level)*.28
    ribbon(t)
    if(on)chart(t,(now-opened)/1000)
    if(!reduced.matches)schedule()
  }
  function schedule(){
    if(!frame&&active&&dialog.open&&!document.hidden)frame=requestAnimationFrame(paint)
  }
  function pause(){
    active=false
    cancelAnimationFrame(frame)
    frame=last=0
  }
  function display(){
    scene.hidden=!on
    dialog.toggleAttribute('data-no-map',!on)
    toggle.setAttribute('aria-pressed',String(on))
    toggle.setAttribute('aria-label',on?'Скрыть карту':'Показать карту')
    if(!on)reset()
    schedule()
  }
  toggle.onclick=()=>{
    on=!on
    try{localStorage.setItem(pathKey,on?'on':'off')}catch{}
    display()
    select?.(on)
  }
  reduced.addEventListener('change',schedule)
  new ResizeObserver(schedule).observe(scene)
  new ResizeObserver(schedule).observe(wave)
  window.harborStage={
    get enabled(){return on},
    open(change){
      select=change
      active=true
      display()
    },
    render(state,graph,energy){
      if(!active)return
      if(on&&graph)layout(graph)
      peak=Math.max(0,Math.min(1,Number(energy)||0))
      if(mode!==state){mode=state;schedule()}
    },
    pause,
    dispose(){
      pause()
      reset()
      wave.width=0
      level=peak=0;mode=''
      select=undefined
    }
  }
})()
