'use strict'
// One renderer for the Obsidian view and the Harbor search panel. Coordinates
// are independent of labels. Animate the reveal, never fabricate extra edges.
;(()=>{
  const paint={decision:'#76d4ba',incident:'#f8bf77',specialist:'#f28da5',project:'#ae9bfc',device:'#70bff2',place:'#e7a5e5',home:'#d3e2f5'}
  const kinds={decision:'Решение',incident:'Событие',specialist:'Специалист',project:'Проект',device:'Устройство',place:'Группа',home:'Карта'}
  let serial=0
  function orbit(root,graph,open,large=false){
    root.replaceChildren()
    const nodes=graph?.nodes?.slice(0,24)||[]
    if(!nodes.length)return
    const doc=root.ownerDocument,win=doc.defaultView
    const quiet=win.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const svg=(tag,attr,parent)=>{
      const item=doc.createElementNS('http://www.w3.org/2000/svg',tag)
      for(const [k,v] of Object.entries(attr))item.setAttribute(k,String(v))
      parent.append(item)
      return item
    }
    const width=large?1040:500,height=large?610:270,cx=width/2,cy=height/2
    const scene=svg('svg',{viewBox:[0,0,width,height].join(' '),width:'100%',height:'100%',role:'group','aria-label':'Связи результатов поиска'},root)
    const uid='harbor-orbit-'+(++serial)
    const defs=svg('defs',{},scene)
    const backdrop=svg('radialGradient',{id:uid},defs)
    svg('stop',{offset:'0%','stop-color':'#1c344b'},backdrop)
    svg('stop',{offset:'100%','stop-color':'#101925'},backdrop)
    const panel=svg('rect',{width,height,rx:16,fill:'url(#'+uid+')'},scene)
    if(large){
      const grid=svg('pattern',{id:uid+'-grid',width:24,height:24,patternUnits:'userSpaceOnUse'},defs)
      svg('circle',{cx:12,cy:12,r:1,fill:'#8196b0',opacity:.23},grid)
      svg('rect',{width,height,rx:16,fill:'url(#'+uid+'-grid)','pointer-events':'none'},scene)
    }
    const points=new Map(),edges=[],rings=[nodes.slice(0,1),nodes.slice(1,8),nodes.slice(8)],single=nodes.length<=8
    const draw=(el,frames,options)=>{
      if(!quiet&&el.animate)el.animate(frames,{...options,fill:'backwards',easing:'cubic-bezier(.19,.8,.29,1)'})
    }
    for(const [i,ring] of rings.entries()){
      const rx=[0,single?.33:.215,.424][i]*width,ry=[0,single?.346:.22,.418][i]*height
      if(i&&ring.length){
        const ringLine=svg('ellipse',{cx,cy,rx,ry,fill:'none',stroke:'#364a61','stroke-dasharray':'3 7'},scene)
        draw(ringLine,[{strokeDashoffset:i===2?-185:185,opacity:0},{strokeDashoffset:0,opacity:1}],{duration:2800})
      }
      ring.forEach((n,j)=>{
        const angle=(j+(i===2?.35:0))*Math.PI*2/ring.length-Math.PI/2
        points.set(n.id,{x:cx+rx*Math.cos(angle),y:cy+ry*Math.sin(angle),n,i,j})
      })
    }
    for(const [from,to] of graph.edges.slice(0,100)){
      const a=points.get(from),b=points.get(to)
      if(!a||!b)continue
      const line=svg('line',{x1:a.x,x2:b.x,y1:a.y,y2:b.y,stroke:'#739ac0','stroke-opacity':'.32','stroke-width':1.2,pathLength:1},scene)
      draw(line,[{strokeDasharray:'1',strokeDashoffset:1,opacity:0},{strokeDasharray:'1',strokeDashoffset:0,opacity:1}],{duration:720,delay:Math.max(a.i,b.i)*250})
      if(!quiet&&large&&(!a.i||!b.i)){
        const p=a.i?a:b
        const trail=svg('path',{d:['M',cx,cy,'L',p.x,p.y].join(' '),'pointer-events':'none',opacity:0,stroke:'#b6f9fc','stroke-width':2.8,'stroke-linecap':'round'},scene)
        const len=Math.hypot(p.x-cx,p.y-cy)
        trail.setAttribute('stroke-dasharray','16 '+len)
        draw(trail,[{strokeDashoffset:16,opacity:0},{opacity:1,offset:.12},{strokeDashoffset:-len,opacity:0}],{duration:1000,delay:650+p.i*120+p.j*75})
      }
      edges.push({from,to,line})
    }
    const items=new Map()
    const note=doc.createElement('button')
    note.type='button'
    note.className='harbor-orbit-note'
    function select(id){
      const p=points.get(id)
      note.textContent=(kinds[p.n.kind]||'Заметка')+' · '+p.n.title
      note.onclick=()=>open(p.n.id)
      for(const edge of edges){
        const on=edge.from===id||edge.to===id
        edge.line.setAttribute('stroke',on?'#63e1c4':'#739ac0')
        edge.line.setAttribute('stroke-opacity',on?'.85':'.18')
      }
      for(const [key,item] of items)item.setAttribute('stroke-opacity',key===id?'1':'.2')
    }
    for(const [id,p] of points){
      const {x,y,n,i,j}=p,color=paint[n.kind]||paint.home,r=(large?1.5:1)*(i===0?12:i===1?8:5)
      const g=svg('g',{transform:'translate('+x+' '+y+')',role:'button',tabindex:'0','aria-label':n.title,cursor:'pointer'},scene)
      const dot=svg('g',{},g)
      svg('title',{},dot).textContent=n.title
      svg('circle',{r:Math.max(r*2,large?18:22),fill:'transparent'},dot)
      const halo=svg('circle',{r:r*1.95,fill:color,'fill-opacity':'.13',stroke:color,'stroke-width':1.3},dot)
      items.set(id,halo)
      svg('circle',{r,fill:color},dot)
      if(!i&&large){
        const arc=svg('circle',{r:r*2.35,fill:'none',stroke:color,'stroke-width':1.8,'stroke-linecap':'round','stroke-dasharray':'48 56 3 26'},dot)
        draw(arc,[{transform:'rotate(-300deg)',opacity:0},{transform:'rotate(0deg)',opacity:1}],{duration:2650,delay:180})
      }
      if(large||i<2&&single||!i){
        const text=svg('text',{y:Math.round(y>height*.83?-r*2-6:r*2+14),'text-anchor':'middle',fill:'#e5edf8','font-size':large?14:13,'font-family':'system-ui',stroke:'#101925','stroke-width':4,'paint-order':'stroke', 'stroke-linejoin':'round'},dot)
        const max=large?i===0?32:i===1?21:15:i===0?19:13
        text.textContent=n.title.length>max?n.title.slice(0,max-1)+'…':n.title
      }
      const dx=cx-x,dy=cy-y
      draw(dot,[{transform:'translate('+dx+'px,'+dy+'px) scale(.1)',opacity:0},
        {transform:'translate('+(dx*.3+dy*.17)+'px,'+(dy*.3-dx*.17)+'px) scale(.8)',opacity:.7},
        {transform:'translate(0,0) scale(1)',opacity:1}],{duration:940,delay:i*230+j*35})
      g.addEventListener('mouseenter',()=>select(id))
      g.addEventListener('focus',()=>select(id))
      g.addEventListener('click',()=>{select(id);open(id)})
      g.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();open(id)}})
    }
    panel.addEventListener('click',()=>select(nodes[0].id))
    select(nodes[0].id)
    if(large){
      const legend=doc.createElement('div')
      legend.className='harbor-map-legend'
      for(const kind of Object.keys(kinds)){
        if(!nodes.some(n=>n.kind===kind))continue
        const key=doc.createElement('span')
        key.style.color=paint[kind];key.textContent='●  '+kinds[kind]
        legend.append(key)
      }
      root.append(legend)
    }
    root.append(note)
  }
  if(typeof module==='object'&&module.exports)module.exports=orbit
  else window.harborOrbit=orbit
})()
