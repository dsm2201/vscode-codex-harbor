'use strict';
// A local inventory of technology markers. Do not send project names, paths,
// source code, environment values or searches to the catalog.
const fs=require('node:fs'),path=require('node:path');
const {safeFile,same}=require('../../lib/skillRoutes');

function recommend(map,catalog=[]){
  const found=new Map();
  // Match new catalog entries as they appear, even if Harbor has no built-in
  // mapping for this package. Avoid generic names shared between plugins.
  const packages=new Map(),skip=new Set(['core','cli','node','index','test','tools','utils','config','auth','build','types','client','server','web','apps','sdk','plugin','docs','api']);
  const names=new Set();
  for(const entry of catalog){
    if(entry.unsupported)continue;
    const name=entry.id;
    if(names.has(name))packages.set(name,null);
    else packages.set(name,entry.plugin+'/'+name);
    names.add(name);
  }
  for(const project of map.routes){
    if(!project.learn||project.copy||project.muted||project.suggest===false||project.ambiguous)continue;
    const cwd=project.cwd;
    try{
      if(!same(fs.realpathSync.native(cwd),cwd))continue;
      const has=name=>safeFile(path.join(cwd,name),1024*1024);
      const read=name=>safeFile(path.join(cwd,name))?fs.readFileSync(path.join(cwd,name),'utf8'):'';
      let pkg={};
      try{pkg=JSON.parse(read('package.json'))||{};}catch{}
      const deps=new Set([pkg.dependencies,pkg.devDependencies,pkg.peerDependencies].flatMap(x=>
        x&&typeof x==='object'?Object.keys(x):[]));
      const dep=(...ids)=>ids.some(id=>deps.has(id));
      const python=read('requirements.txt')+'\n'+read('pyproject.toml');
      const use=(key,reason,points=4)=>{
        if(!found.has(key))found.set(key,{score:0,projects:[],reasons:[]});
        const entry=found.get(key);
        if(!entry.projects.includes(cwd)){entry.score+=points;entry.projects.push(cwd);}
        if(!entry.reasons.includes(reason))entry.reasons.push(reason);
      };
      for(const dependency of deps){
        if(!/^[a-z][a-z0-9-]{2,62}$/.test(dependency)||skip.has(dependency))continue;
        const key=packages.get(dependency);
        if(key)use(key,'Зависимость '+dependency,7);
      }
      const web=dep('react','vue','vite','svelte','next','@angular/core')||has('index.html')||
        has('public/index.html')||has('web/index.html')||has('frontend/package.json')||
        has('ui/index.html')||has('ui/harbor.html')||has('static/index.html')||has('templates/index.html');
      if(web||dep('playwright','@playwright/test','cypress')||/\bplaywright\b/i.test(python)){
        use('build-web-apps/frontend-testing-debugging',web?'Веб-интерфейс':'Браузерные тесты',6);
      }
      if(web)use('build-web-apps/frontend-app-builder','Веб-интерфейс');
      if(dep('next'))use('vercel/nextjs','Next.js',8);
      if(dep('stripe','@stripe/stripe-js')||/\bstripe\b/i.test(python))use('build-web-apps/stripe-best-practices','Stripe',8);
      if(dep('openai')||/\bopenai\b/i.test(python))use('openai-developers/openai-api-troubleshooting','OpenAI SDK',8);
      if(dep('@openai/agents')||/\bopenai-agents\b/i.test(python))use('openai-developers/agents-sdk','Agents SDK',8);
      if(dep('wrangler')||has('wrangler.toml')||has('wrangler.jsonc'))use('cloudflare/workers-best-practices','Cloudflare Workers',8);
      if(dep('expo'))use('expo/upgrading-expo','Expo',8);
      if(dep('d3','chart.js','recharts'))use('build-web-data-visualization/data-visualization','Графики',8);
      if(/\b(?:pandas|polars|duckdb)\b/i.test(python))use('data-analytics/analyze-data-quality','Табличные данные',6);
      if(/\b(?:jupyter|ipykernel)\b/i.test(python))use('data-analytics/jupyter-notebooks','Jupyter',8);
      if(has('Package.swift'))use('build-macos-apps/swiftpm-macos','Swift Package Manager',6);
      if(has('.circleci/config.yml'))use('circleci/config','CircleCI',8);
      if(has('.git/HEAD'))use('superpowers/using-git-worktrees','Репозиторий Git',1);
      if(pkg.scripts?.test||has('pytest.ini')||/\bpytest\b/.test(python))
        use('superpowers/verification-before-completion','Есть автоматические тесты',2);
    }catch{ /* A temporarily unavailable project cannot block the other projects. */ }
  }
  for(const entry of found.values()){
    const projects=entry.projects;
    entry.count=projects.length;
    entry.projects=projects.slice(0,3).map(cwd=>path.basename(cwd));
  }
  return found;
}
module.exports={recommend};
