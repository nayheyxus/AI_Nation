/* Verified Phase A hardware artwork and topology, adapted for CC. */
(function(){
"use strict";
const ORDER=UltraBrainPlanner.ORDER, MODELS=UltraBrainPlanner.MODELS;
const M = {
  desktop:{name:'DESKTOP',gpu:'NVIDIA RTX 3080 Ti',gpuS:'RTX 3080 Ti',mem:'12 GB GDDR6X VRAM',memS:'12 GB VRAM',arch:'DISCRETE VRAM',kind:'discrete',
    cap:12,planCap:10.5,reserve:1.0,color:'#3fd3ff',tier:'RESEARCH PAIR',form:'Tower workstation',
    note:'Dedicated GPU memory on the card. Host system RAM is a separate pool and is not counted toward GPU capacity.'},
  msi:{name:'MSI',gpu:'NVIDIA RTX 3080 Laptop GPU',gpuS:'RTX 3080 Laptop',mem:'8 GB VRAM',memS:'8 GB VRAM',arch:'DISCRETE VRAM',kind:'discrete',
    cap:8,planCap:6.6,reserve:1.0,color:'#7f9cff',tier:'RESEARCH PAIR',form:'Laptop',
    note:'Dedicated laptop GPU memory under laptop-class power and thermal limits. Host RAM is separate and not pooled.'},
  x1:{name:'X1',gpu:'AMD Radeon 890M (integrated)',gpuS:'Radeon 890M iGPU',mem:'64 GB shared system memory',memS:'64 GB shared',arch:'SHARED MEMORY',kind:'shared',
    cap:64,planCap:24,reserve:8,color:'#5fe3c4',tier:'FUTURE CANDIDATE',form:'Compact PC',
    note:'Integrated GPU draws on system RAM. The usable GPU share depends on firmware/driver allocation and OS load — not measured. Bandwidth is system-RAM class, not GDDR.'},
  mac:{name:'MAC',gpu:'Apple M1 GPU',gpuS:'Apple M1',mem:'16 GB unified memory',memS:'16 GB unified',arch:'UNIFIED MEMORY',kind:'unified',
    cap:16,planCap:10,reserve:4,color:'#c9d6ea',tier:'FUTURE CANDIDATE',form:'Compact desktop',
    note:'CPU and GPU share one unified pool. The OS limits how much can be wired for GPU use — the exact ceiling is not measured here.'}
};
const GEO = {
  desktop:{x:30, y:30, w:300,h:250,big:true, port:[330,155]},
  msi:    {x:670,y:30, w:300,h:250,big:true, port:[670,155]},
  x1:     {x:150,y:340,w:250,h:178,big:false,port:[400,430]},
  mac:    {x:600,y:340,w:250,h:178,big:false,port:[600,430]},
};
const CORE = [500,272];

let state, current, target, observed;
const g1=v=>v.toFixed(1);
const parts=()=>current.parts;
const alloc=()=>current;
const hopKB=k=>MODELS[k].d*2/1024;
function bez(a,b){
  const c=CORE, k=.45;
  const c1=[a[0]+(c[0]-a[0])*k, a[1]+(c[1]-a[1])*k], c2=[b[0]+(c[0]-b[0])*k, b[1]+(c[1]-b[1])*k];
  const mid=[.125*a[0]+.375*c1[0]+.375*c2[0]+.125*b[0], .125*a[1]+.375*c1[1]+.375*c2[1]+.125*b[1]];
  return {d:`M${a[0]} ${a[1]} C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${b[0]} ${b[1]}`, mid};
}
function hub(a){
  const c=CORE, dx=c[0]-a[0];
  return `M${a[0]} ${a[1]} C${a[0]+dx*.55} ${a[1]} ${c[0]-dx*.2} ${c[1]} ${c[0]} ${c[1]}`;
}
function conduit(d, color, cls){
  return `<g class="conduit ${cls}">
    <path d="${d}" class="c-base"/>
    <path d="${d}" class="c-rib" stroke="${color}"/>
    <path d="${d}" class="c-sheath" stroke="${color}"/>
    <path d="${d}" class="c-flow" stroke="${color}" filter="url(#glow)"/>
    <path d="${d}" class="c-flow2" stroke="#eaf7ff"/>
  </g>`;
}
function chip(k,x,y,w,h,on){
  const m=M[k], c=m.color; let s=`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" class="bay"/>`;
  if(m.kind==='discrete'){
    const r=h*.34, fx=x+r+9, fy=y+h/2;
    for(let i=0;i<8;i++) s+=`<line x1="${x+4}" y1="${y+6+i*(h-12)/7}" x2="${x+2*r+14}" y2="${y+6+i*(h-12)/7}" stroke="#121c24"/>`;
    s+=`<circle cx="${fx}" cy="${fy}" r="${r}" fill="#060a0d" stroke="#22303b"/>`;
    s+=`<g class="${on&&state.anim?'spin':''}" style="transform-origin:${fx}px ${fy}px">`;
    for(let i=0;i<7;i++){const a=i/7*Math.PI*2; s+=`<path d="M${fx} ${fy} Q${fx+Math.cos(a+.5)*r*.7} ${fy+Math.sin(a+.5)*r*.7} ${fx+Math.cos(a)*r*.9} ${fy+Math.sin(a)*r*.9}" stroke="${c}" stroke-opacity="${on?.45:.15}" fill="none" stroke-width="1.6"/>`;}
    s+=`</g><circle cx="${fx}" cy="${fy}" r="${r*.24}" fill="#0c141a" stroke="${c}" stroke-opacity="${on?.6:.2}"/>`;
    const n=m.cap/2, gx=x+2*r+22, gw=x+w-8-gx, cols=n/2, cw=(gw-(cols-1)*4)/cols, chH=(h-22)/2;
    for(let i=0;i<n;i++){const cx=gx+(i%cols)*(cw+4), cy=y+8+Math.floor(i/cols)*(chH+6);
      s+=`<rect x="${cx}" y="${cy}" width="${cw}" height="${chH}" rx="2" fill="${c}" fill-opacity="${on?.22:.06}" stroke="${c}" stroke-opacity="${on?.5:.15}"/>`;}
  } else {
    const dx=x+6, dy=y+6, dw=w-12, dh=h-26;
    s+=`<rect x="${dx}" y="${dy}" width="${dw}" height="${dh}" rx="4" fill="#0a1116" stroke="${c}" stroke-opacity="${on?.45:.15}"/>`;
    s+=`<rect x="${dx+4}" y="${dy+4}" width="${dw*.42}" height="${dh-8}" rx="2" fill="#ffffff08" stroke="#2a3843"/>`;
    s+=`<rect x="${dx+dw*.5}" y="${dy+4}" width="${dw*.46}" height="${dh-8}" rx="2" fill="${c}" fill-opacity="${on?.2:.06}" stroke="${c}" stroke-opacity="${on?.55:.15}"/>`;
    s+=`<text x="${dx+4+dw*.21}" y="${dy+dh/2+3}" text-anchor="middle" class="m-cap">CPU</text>`;
    s+=`<text x="${dx+dw*.73}" y="${dy+dh/2+3}" text-anchor="middle" class="m-cap" style="fill:${c}">GPU</text>`;
    s+=`<rect x="${x+6}" y="${y+h-15}" width="${w-12}" height="9" rx="2" fill="${c}" fill-opacity="${on?.16:.05}" stroke="${c}" stroke-opacity="${on?.4:.12}"/>`;
    s+=`<line x1="${dx+dw*.25}" y1="${dy+dh}" x2="${dx+dw*.25}" y2="${y+h-15}" stroke="#2a3843"/><line x1="${dx+dw*.73}" y1="${dy+dh}" x2="${dx+dw*.73}" y2="${y+h-15}" stroke="${c}" stroke-opacity=".4"/>`;
  }
  return s;
}
function deco(k,x,y,w,h,c,on){
  let s='';
  if(k==='desktop'){
    for(let i=0;i<11;i++) s+=`<rect x="${x+w-11}" y="${y+48+i*15}" width="5" height="9" rx="1" fill="#05080a" stroke="#1d2933"/>`;
    s+=`<rect x="${x+1}" y="${y+46}" width="2" height="${h-92}" fill="${c}" opacity="${on?.7:.15}"/>`;
  } else if(k==='msi'){
    s+=`<rect x="${x+24}" y="${y-7}" width="${w-48}" height="7" rx="3" fill="#0d141a" stroke="#22303b"/>`;
    s+=`<path d="M${x-8} ${y+h} L${x+w+8} ${y+h} L${x+w-4} ${y+h+8} L${x+4} ${y+h+8} Z" fill="#0b1116" stroke="#22303b"/>`;
    s+=`<line x1="${x+w/2-30}" y1="${y+h+4}" x2="${x+w/2+30}" y2="${y+h+4}" stroke="${c}" stroke-opacity="${on?.6:.15}" stroke-width="2"/>`;
  } else if(k==='x1'){
    for(let i=0;i<4;i++) s+=`<rect x="${x-3}" y="${y+50+i*16}" width="5" height="9" rx="1" fill="#0b1116" stroke="#2a3843"/>`;
    s+=`<line x1="${x+20}" y1="${y+h-3}" x2="${x+w-20}" y2="${y+h-3}" stroke="${c}" stroke-opacity="${on?.5:.12}" stroke-width="1.5"/>`;
  } else {
    s+=`<ellipse cx="${x+w/2}" cy="${y+h+2}" rx="${w*.32}" ry="3" fill="#0b1116" stroke="#22303b"/>`;
  }
  return s;
}
function machineSVG(k,a){
  const m=M[k], g=GEO[k], on=state.parts[k], sel=state.sel===k, p=a.per[k], mdl=MODELS[state.model];
  const {x,y,w,h}=g, c=m.color, rx=k==='mac'?24:(k==='x1'?10:14);
  let s=`<g role="button" tabindex="0" aria-label="${m.name} details" class="machine ${on?'on':'off'} ${sel?'sel':''} ${observed[k]?.availability==='UNAVAILABLE'?'unavailable':''}" data-m="${k}" style="--mc:${c}">`;
  s+=`<rect x="${x-7}" y="${y-7}" width="${w+14}" height="${h+14}" rx="${rx+6}" class="halo"/>`;
  s+=deco(k,x,y,w,h,c,on);
  s+=`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="url(#chassis)" class="shell"/>`;
  s+=`<rect x="${x+4}" y="${y+4}" width="${w-8}" height="${h-8}" rx="${Math.max(rx-3,2)}" fill="none" stroke="#ffffff07"/>`;
  s+=`<circle cx="${x+20}" cy="${y+24}" r="4" class="led"/>`;
  s+=`<text x="${x+32}" y="${y+29}" class="m-name">${m.name}</text>`;
  s+=`<text x="${x+w-(k==='desktop'?18:14)}" y="${y+28}" text-anchor="end" class="m-tier">${on ? (observed[k]?.availability || 'UNKNOWN') : 'INACTIVE'}</text>`;
  const cw=g.big?122:86, ch=g.big?80:58, cy=y+42;
  s+=chip(k,x+16,cy,cw,ch,on);
  const tx=x+16+cw+12;
  s+=`<text x="${tx}" y="${cy+14}" class="m-gpu">${m.gpuS}</text>`;
  s+=`<text x="${tx}" y="${cy+30}" class="m-arch">${m.arch}</text>`;
  s+=`<text x="${tx}" y="${cy+46}" class="m-mem">${g.big?m.mem:m.memS}</text>`;
  if(g.big) s+=`<text x="${tx}" y="${cy+62}" class="m-cap">${m.kind==='discrete'?'host RAM separate · not pooled':''}</text>`;

  // layer residency (big chassis only)
  if(g.big){
    const ly=y+138, lw=w-32-(k==='desktop'?6:0), L=mdl.layers, cwid=lw/L;
    s+=`<text x="${x+16}" y="${ly-6}" class="m-cap">PLANNED LAYERS · ${mdl.label}</text>`;
    for(let i=0;i<L;i++){
      const own = on && p && i>=p.layers[0] && i<=p.layers[1];
      s+=`<rect x="${(x+16+i*cwid).toFixed(1)}" y="${ly}" width="${Math.max(cwid-1,.8).toFixed(1)}" height="20" rx="1" fill="${own?c:'#121b22'}" fill-opacity="${own?.85:1}"/>`;
    }
  }
  // memory bar (pool capacity scale)
  const by=y+h-48, bx=x+16, bw=w-32-(k==='desktop'?6:0), sc=bw/m.cap;
  const res=on&&p?p.reserve:0, wv=on&&p?p.w:0, kv=on&&p?p.kv:0;
  s+=`<rect x="${bx}" y="${by}" width="${bw}" height="12" rx="2" fill="#0a1015" stroke="#1d2a34"/>`;
  let cx=bx; const seg=(v,fill,op)=>{const ww=Math.min(v*sc, bx+bw-cx); if(ww>0){s+=`<rect x="${cx}" y="${by+1}" width="${ww}" height="10" fill="${fill}" fill-opacity="${op}"/>`; cx+=ww;}};
  seg(res,'url(#hatch)',1); seg(wv,c,.85); seg(kv,c,.38);
  const pl=bx+Math.min(m.planCap,m.cap)*sc;
  s+=`<line x1="${pl}" y1="${by-3}" x2="${pl}" y2="${by+15}" stroke="#f0b44c" stroke-dasharray="2 2"/>`;
  s+=`<text x="${bx}" y="${by-5}" class="m-read">${on&&p?(g.big?`W ~${g1(wv)} · KV ~${g1(kv)} · RES ~${g1(res)} GiB`:`W ~${g1(wv)} · KV ~${g1(kv)} GiB`):`${m.cap} GiB POOL`}</text>`;
  s+=`<text x="${bx+bw}" y="${by-5}" text-anchor="end" class="m-cap">${g.big?'plan ':''}~${m.planCap} GiB ┆</text>`;
  const role = !on ? (g.big?'NOT IN ILLUSTRATION':'IDLE') : (state.mode==='indep' ? 'FULL MODEL COPY' : `${p.role} · L${p.layers[0]}–L${p.layers[1]}`);
  s+=`<text x="${bx}" y="${y+h-16}" class="m-role" style="${on?'':'fill:#4b5e6d'}">${role}</text>`;
  s+= on&&p&&!p.fits ? `<text x="${bx+bw}" y="${y+h-16}" text-anchor="end" class="m-warn">EXCEEDS PLAN</text>`
                      : `<text x="${bx+bw}" y="${y+h-16}" text-anchor="end" class="m-stat">${g.big?'LINK · ':''}${observed[k]?.synthetic ? 'SYNTHETIC' : 'PLAN ONLY'}</text>`;
  return s+'</g>';
}
function renderTopology(){
  const ps=parts(), a=alloc(state.mode,state.model,ps,state.ctx), [cx,cy]=CORE;
  let s=`<defs>
    <linearGradient id="chassis" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#151e27"/><stop offset=".5" stop-color="#0e151b"/><stop offset="1" stop-color="#090e12"/></linearGradient>
    <filter id="glow" filterUnits="userSpaceOnUse" x="0" y="0" width="1000" height="540"><feGaussianBlur stdDeviation="2.6" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
    <pattern id="hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="#141c23"/><line x1="0" y1="0" x2="0" y2="5" stroke="#3d4e5c" stroke-width="2"/></pattern>
    <radialGradient id="coreG"><stop offset="0" stop-color="#3fd3ff" stop-opacity=".32"/><stop offset=".6" stop-color="#3fd3ff" stop-opacity=".05"/><stop offset="1" stop-color="#3fd3ff" stop-opacity="0"/></radialGradient>
    <pattern id="grid" width="25" height="25" patternUnits="userSpaceOnUse"><path d="M25 0H0V25" fill="none" stroke="#0d161d"/></pattern>
  </defs>
  <rect width="1000" height="540" fill="url(#grid)"/>`;

  // hub links (core ↔ every machine)
  const multi = state.mode==='pipe';
  ORDER.forEach(k=>{
    const on=state.parts[k]; let cls='dormant';
    if(on){
      cls='ready';
      if(state.anim){
        if(state.mode==='indep') cls='flow';
        else if(a.stages[0]===k || a.stages[a.stages.length-1]===k) cls='flow'+(multi?' multi':'');
      }
    }
    s+=conduit(hub(GEO[k].port), M[k].color, cls);
  });
  // stage chain (activation bridges)
  const labels=[];
  if(state.mode!=='indep'){
    for(let i=0;i<a.stages.length-1;i++){
      const A=a.stages[i], B=a.stages[i+1], b=bez(GEO[A].port, GEO[B].port);
      s+=conduit(b.d, M[A].color, state.anim?'flow'+(multi?' multi':''):'ready');
      const position = B==='msi' ? [500,202] : A==='msi' ? [805,318] : A==='mac' ? [500,410] : [500,202];
      labels.push({position, pair: M[A].name+' → '+M[B].name});
    }
  }
  // core
  const coreLbl = state.mode==='indep' ? 'INDEPENDENT PLAN' : (state.mode==='pipe' ? 'PIPELINE PLAN' : 'LAYER PLAN');
  s+=`<g class="core ${state.anim?'live':''}">
    <circle cx="${cx}" cy="${cy}" r="110" fill="url(#coreG)"/>
    <circle cx="${cx}" cy="${cy}" r="60" fill="#071017" stroke="#1f3340" stroke-width="1.5"/>
    <circle cx="${cx}" cy="${cy}" r="52" fill="none" stroke="#3fd3ff" stroke-opacity=".5" stroke-dasharray="14 6 2 6" class="ring1"/>
    <circle cx="${cx}" cy="${cy}" r="44" fill="none" stroke="#7f9cff" stroke-opacity=".35" stroke-dasharray="3 5" class="ring2"/>
    <text x="${cx}" y="${cy-4}" text-anchor="middle" class="core-t">ULTRABRAIN</text>
    <text x="${cx}" y="${cy+11}" text-anchor="middle" class="core-s">${coreLbl}</text>
    <text x="${cx}" y="${cy+24}" text-anchor="middle" class="core-d">CONCEPT · NOT RUNNING</text>
  </g>`;
  // machines + ports
  ORDER.forEach(k=>{ s+=machineSVG(k,a); });
  ORDER.forEach(k=>{ const [px,py]=GEO[k].port, on=state.parts[k];
    s+=`<circle cx="${px}" cy="${py}" r="7" class="port ${on?'on':''}" style="--mc:${M[k].color}"/><circle cx="${px}" cy="${py}" r="2.5" fill="${on?M[k].color:'#2c3c48'}"/>`; });
  // activation labels
  const kb=hopKB(state.model);
  labels.forEach(({position:[lx,ly],pair})=>{
    s+=`<g class="c-label"><rect x="${lx-113}" y="${ly-30}" width="226" height="30" rx="5"/>
      <text x="${lx}" y="${ly-17}" text-anchor="middle">${pair} · ~${kb.toFixed(1)} KiB/token</text>
      <text x="${lx}" y="${ly-6}" text-anchor="middle" class="s">fp16 activation · latency NOT MEASURED</text></g>`;
  });
  // overlays
  s+=`<text x="500" y="22" text-anchor="middle" class="ovl" fill="${state.anim?'#f0b44c':'#4b5e6d'}">${state.anim?'◆ ILLUSTRATION — NOT LIVE TRAFFIC':'STATIC PLAN VIEW'}</text>`;
  if(state.mode==='pipe') s+=`<text x="500" y="38" text-anchor="middle" class="ovl" fill="#ff9a62">EXPERIMENTAL — OVERLAP NOT VERIFIED</text>`;
  if(!ps.length) s+=`<text x="500" y="370" text-anchor="middle" class="ovl" fill="#7d93a5">SELECT AT LEAST ONE PARTICIPANT</text>`;
  target.innerHTML=s;
}


window.UltraBrainTopology={hardware:M,render(el,s,plan,obs){state=s;current=plan;target=el;observed=obs;for(const k of ORDER){M[k].planCap=s.budgets[k];M[k].reserve=s.reserves[k];}renderTopology();}};
})();
