/* ================= Estado ================= */
const LS = 'questboard_v1';
const DAYS = ['Domingo','Segunda','Terça','Quarta','Quinta','Sexta','Sábado'];
const XP_PRI = {Alta:50,'Média':30,Baixa:20};
const DONE_RE = /realizad|feito|conclu|done|finaliz/i;

let S = load();
function load(){
  const d = JSON.parse(localStorage.getItem(LS)||'{}');
  return Object.assign({
    write:false, hideFinal:true,
    tasks:[], boardName:'', lastSync:null, cols:{},
    extras:[],        // {id,name,min,createdAt,doneAt}
    plans:{},         // key -> {start, min}
    active:null,      // {key,name,source,pri,plannedStart,plannedMin,startedAt}
    sessions:[],      // concluídas
    snapshots:{},     // weekKey -> [{id,name,day,pri,done}]
    xp:0
  }, d);
}
function save(){ localStorage.setItem(LS, JSON.stringify(S)); }

/* ================= Utilidades ================= */
const $ = s => document.querySelector(s);
const esc = s => String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad = n => String(n).padStart(2,'0');
function fmtClock(sec){ const s=Math.abs(Math.round(sec)); const h=Math.floor(s/3600),m=Math.floor(s%3600/60),r=s%60; return (sec<0?'-':'')+(h?h+':':'')+pad(m)+':'+pad(r); }
function fmtMin(m){ m=Math.round(m); return m>=60? Math.floor(m/60)+'h'+(m%60?pad(m%60):'') : m+' min'; }
function weekStart(d=new Date()){ const x=new Date(d); x.setHours(0,0,0,0); const wd=(x.getDay()+6)%7; x.setDate(x.getDate()-wd); return x; }
function weekKey(d){ const w=weekStart(d); return w.getFullYear()+'-'+pad(w.getMonth()+1)+'-'+pad(w.getDate()); }
function dayKey(d){ d=new Date(d); return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate()); }
function toLocalInput(d){ d=new Date(d); return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+pad(d.getHours())+':'+pad(d.getMinutes()); }
function toast(msg){ const el=document.createElement('div'); el.innerHTML=msg; $('#toast').appendChild(el); setTimeout(()=>el.remove(),3500); }
function confetti(){ const c=['#7c5cff','#21d4a1','#ffd34d','#ff4d6d','#4dc3ff']; for(let i=0;i<60;i++){ const e=document.createElement('div'); e.className='confetti'; e.style.left=Math.random()*100+'vw'; e.style.background=c[i%c.length]; e.style.animationDuration=(1.5+Math.random()*1.8)+'s'; e.style.animationDelay=Math.random()*.4+'s'; document.body.appendChild(e); setTimeout(()=>e.remove(),4000);} }
function beep(){ try{ const a=new (window.AudioContext||window.webkitAudioContext)(); [660,880,990].forEach((f,i)=>{ const o=a.createOscillator(),g=a.createGain(); o.frequency.value=f; o.connect(g); g.connect(a.destination); g.gain.setValueAtTime(.15,a.currentTime+i*.15); g.gain.exponentialRampToValueAtTime(.001,a.currentTime+i*.15+.14); o.start(a.currentTime+i*.15); o.stop(a.currentTime+i*.15+.15); }); }catch(e){} }
function notify(t,b){ beep(); if('Notification' in window && Notification.permission==='granted') new Notification(t,{body:b}); }

/* Duração: "15 min", "1h", "1h30", "14h às 16h", "2 horas" */
function parseDur(t){
  if(!t) return 30; t=String(t).toLowerCase();
  const r = t.match(/(\d{1,2})(?:h|:)(\d{2})?\s*(?:às|as|a|-|até)\s*(\d{1,2})(?:h|:)(\d{2})?/);
  if(r){ const a=+r[1]*60+(+r[2]||0), b=+r[3]*60+(+r[4]||0); if(b>a) return b-a; }
  let m=0; const h=t.match(/(\d+(?:[.,]\d+)?)\s*h/); if(h) m+=parseFloat(h[1].replace(',','.'))*60;
  const hm=t.match(/h\s*(\d{2})/); if(hm) m+=+hm[1];
  const mi=t.match(/(\d+)\s*m/); if(mi && !hm) m+=+mi[1];
  return m||30;
}
/* Horário sugerido a partir de "14h às 16h" */
function parseStartHour(t){ const r=String(t||'').match(/(\d{1,2})(?:h|:)(\d{2})?\s*(?:às|as|a|-|até)/i); return r?[+r[1],+r[2]||0]:null; }

/* ================= Servidor (o token do Monday fica no Worker) ================= */
async function api(path, body){
  const r = await fetch(path,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})});
  if(r.status===401){ location.href='/login'; throw new Error('Sessão expirada'); }
  const d = await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(d.error||('HTTP '+r.status));
  return d;
}
function findCol(cols, re, type){ return (cols.find(c=>re.test(c.title)&&(!type||c.type===type))||{}).id; }

async function sync(){
  $('#syncInfo').textContent='Sincronizando...';
  try{
    const b = await api('/api/board');
    const cols = {
      status: findCol(b.columns,/^status$/i,'status')||findCol(b.columns,/status/i),
      pri: findCol(b.columns,/prioridade|priority/i),
      day: findCol(b.columns,/^dia$|day/i),
      dur: findCol(b.columns,/dura|tempo|hor[aá]rio/i),
      type: findCol(b.columns,/^tipo$|type/i),
    };
    S.cols=cols; S.boardName=b.name;
    S.tasks = b.items.map(it=>{
      const v=id=>(it.column_values.find(c=>c.id===id)||{}).text||'';
      const status=v(cols.status);
      return {id:it.id,name:it.name,group:it.group?.title||'',status,pri:v(cols.pri),day:v(cols.day)||it.group?.title||'',dur:v(cols.dur),type:v(cols.type),
              mondayDone: DONE_RE.test(status)||/finaliz/i.test(it.group?.title||'')};
    });
    S.lastSync=Date.now(); snapshot(); save(); render();
    toast(`🔄 ${S.tasks.length} tarefas carregadas de <b>${esc(b.name)}</b>`);
  }catch(e){ $('#syncInfo').textContent=''; toast('❌ Erro ao sincronizar: '+esc(e.message)); }
}
async function pushDone(taskId){
  if(!S.write) return;
  try{ await api('/api/done',{itemId:taskId}); toast('☁️ Status atualizado no Monday'); }
  catch(e){ toast('⚠️ Não consegui atualizar o Monday: '+esc(e.message)); }
}
function snapshot(){ S.snapshots[weekKey(new Date())] = visibleTasks().map(t=>({id:t.id,name:t.name,day:t.day,pri:t.pri,done:isDone('m'+t.id)})); }

/* ================= Lógica do jogo ================= */
function visibleTasks(){ return S.tasks.filter(t=>!(S.hideFinal && /finaliz/i.test(t.group) && !t.mondayDone)); }
function sessFor(key, wk=weekKey(new Date())){ return S.sessions.find(s=>s.key===key && weekKey(s.endedAt)===wk); }
function isDone(key){
  if(sessFor(key)) return true;
  if(key[0]==='m'){ const t=S.tasks.find(t=>'m'+t.id===key); return !!(t&&t.mondayDone); }
  const e=S.extras.find(e=>'e'+e.id===key); return !!(e&&e.doneAt);
}
function level(xp){ const l=Math.floor(Math.sqrt(xp/100))+1; const a=(l-1)**2*100, b=l**2*100; return {l, p:Math.round((xp-a)/(b-a)*100)}; }
function streak(){
  const days=new Set(S.sessions.map(s=>dayKey(s.endedAt))); let n=0; const d=new Date();
  if(!days.has(dayKey(d))) d.setDate(d.getDate()-1);
  while(days.has(dayKey(d))){ n++; d.setDate(d.getDate()-1); }
  return n;
}
function infoOf(key){
  if(key[0]==='m'){ const t=S.tasks.find(t=>'m'+t.id===key); return t&&{name:t.name,source:'monday',pri:t.pri,min:parseDur(t.dur),dur:t.dur,taskId:t.id}; }
  const e=S.extras.find(e=>'e'+e.id===key); return e&&{name:e.name,source:'extra',pri:'extra',min:e.min};
}

function startQuest(key, plannedStart, plannedMin){
  if(S.active){ toast('⚠️ Termine ou desista da missão atual primeiro'); return; }
  const i=infoOf(key); if(!i) return;
  const p=S.plans[key];
  S.active={key,name:i.name,source:i.source,pri:i.pri,taskId:i.taskId,
    plannedStart: plannedStart ?? p?.start ?? Date.now(), plannedMin: plannedMin ?? p?.min ?? i.min, startedAt:Date.now()};
  delete S.plans[key]; save(); render(); toast('⚔️ Missão iniciada: <b>'+esc(i.name)+'</b>');
}
function finishQuest(){
  const a=S.active; if(!a) return;
  const end=Date.now(), spent=(end-a.startedAt)/60000;
  const base = a.source==='extra'?25:(XP_PRI[a.pri]||25);
  const onTime = Math.abs(a.startedAt-a.plannedStart) <= 5*60000;
  const inTime = spent <= a.plannedMin;
  const todayCount = S.sessions.filter(s=>dayKey(s.endedAt)===dayKey(end)).length;
  const combo = Math.min(todayCount*0.1, 0.5);
  let xp = base*(inTime?1.3:0.8)*(1+combo) + (onTime?20:0);
  xp=Math.round(xp);
  S.sessions.push({key:a.key,name:a.name,source:a.source,pri:a.pri,plannedStart:a.plannedStart,plannedMin:a.plannedMin,startedAt:a.startedAt,endedAt:end,spentMin:spent,onTime,inTime,xp});
  if(a.source==='extra'){ const e=S.extras.find(e=>'e'+e.id===a.key); if(e) e.doneAt=end; }
  const before=level(S.xp).l; S.xp+=xp; const after=level(S.xp).l;
  S.active=null; snapshot(); save(); render(); confetti(); beep();
  toast(`🏆 +${xp} XP${onTime?' · ⏱️ pontual':''}${inTime?' · 🎯 no tempo':' · 🐢 estourou'}${combo?` · 🔥 combo x${(1+combo).toFixed(1)}`:''}`);
  if(after>before) setTimeout(()=>toast(`🌟 Subiu para o nível <b>${after}</b>!`),600);
  if(a.taskId) pushDone(a.taskId);
}
function quickDone(key){
  const i=infoOf(key); if(!i) return; const now=Date.now();
  const xp=Math.round((i.source==='extra'?25:(XP_PRI[i.pri]||25))*0.5);
  S.sessions.push({key,name:i.name,source:i.source,pri:i.pri,plannedStart:now,plannedMin:i.min,startedAt:now,endedAt:now,spentMin:0,onTime:false,inTime:true,xp,quick:true});
  if(i.source==='extra'){ const e=S.extras.find(e=>'e'+e.id===key); if(e) e.doneAt=now; }
  S.xp+=xp; delete S.plans[key]; snapshot(); save(); render(); toast(`✔️ Concluída sem cronômetro · +${xp} XP`);
  if(i.taskId) pushDone(i.taskId);
}
function giveUp(){ if(!confirm('Desistir da missão? Nenhum XP será ganho.')) return; S.active=null; save(); render(); toast('🏳️ Missão abandonada'); }

/* ================= Render ================= */
let dayFilter = DAYS[new Date().getDay()]; if(!['Segunda','Terça','Quarta','Quinta','Sexta'].includes(dayFilter)) dayFilter='Todas';
let wkOffset = 0;

function render(){
  const {l,p}=level(S.xp);
  $('#lvlRing').dataset.l=l; $('#lvlRing').style.setProperty('--p',p+'%'); $('#lvlRing').title=`Nível ${l} · ${p}% para o próximo`;
  $('#xpTxt').textContent=S.xp; $('#streakTxt').textContent=streak()+' 🔥';
  $('#todayTxt').textContent=S.sessions.filter(s=>dayKey(s.endedAt)===dayKey(new Date())).length+' ✓';
  $('#boardName').textContent=S.boardName||'';
  $('#syncInfo').textContent=S.lastSync?'Sincronizado '+new Date(S.lastSync).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'}):'';
  renderFilters(); renderTasks(); renderExtras(); renderQuest(); renderSched();
  if(!$('#tab-report').classList.contains('hide')) renderReport();
}
function renderFilters(){
  const opts=['Todas','Segunda','Terça','Quarta','Quinta','Sexta','Pendentes'];
  $('#dayFilters').innerHTML=opts.map(o=>`<button class="sm ${o===dayFilter?'on':''}" data-f="${o}">${o}</button>`).join('');
}
function taskRow(key,name,meta,done){
  const planned=S.plans[key], active=S.active?.key===key;
  return `<div class="task ${done?'done':''}">
    <div><div class="tn">${active?'⚔️ ':''}${esc(name)}</div><div class="meta">${meta}${planned?`<span class="pill" style="background:#3a2c0c;color:var(--warn)">⏰ ${new Date(planned.start).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})}</span>`:''}</div></div>
    <div class="acts">${done?'<span class="pill" style="background:#0f3a2c;color:var(--acc2)">✓ feito</span>':
      `<button class="sm" data-plan="${key}" title="Agendar início">⏰</button><button class="sm pri" data-go="${key}" title="Começar agora">▶</button><button class="sm" data-quick="${key}" title="Marcar feita sem cronômetro">✓</button>`}</div>
  </div>`;
}
function renderTasks(){
  let ts=visibleTasks();
  if(dayFilter==='Pendentes') ts=ts.filter(t=>!isDone('m'+t.id));
  else if(dayFilter!=='Todas') ts=ts.filter(t=>t.day===dayFilter||t.group===dayFilter);
  const ord={Alta:0,'Média':1,Baixa:2};
  ts.sort((a,b)=>isDone('m'+a.id)-isDone('m'+b.id)||(ord[a.pri]??3)-(ord[b.pri]??3));
  $('#taskList').innerHTML = !S.tasks.length ? `<div class="empty">Nenhuma tarefa ainda. Clique em 🔄 Sincronizar Monday.</div>`
    : ts.length? ts.map(t=>taskRow('m'+t.id,t.name,
      `${t.pri?`<span class="pill p-${esc(t.pri)}">${esc(t.pri)}</span>`:''}${t.day?`<span>${esc(t.day)}</span>`:''}${t.dur?`<span>⏱ ${esc(t.dur)}</span>`:''}${t.type?`<span>${esc(t.type)}</span>`:''}<span>+${XP_PRI[t.pri]||25} XP</span>`,
      isDone('m'+t.id))).join('') : `<div class="empty">Nada aqui 🎉</div>`;
}
function renderExtras(){
  const wk=weekKey(new Date());
  const ex=S.extras.filter(e=>!e.doneAt||weekKey(e.doneAt)===wk);
  $('#extraList').innerHTML = ex.length? ex.map(e=>taskRow('e'+e.id,e.name,`<span class="pill p-extra">Extra</span><span>⏱ ${fmtMin(e.min)}</span><span>+25 XP</span>${!e.doneAt?`<a href="#" data-del="${e.id}" style="color:var(--mut)">remover</a>`:''}`,!!e.doneAt)).join('')
    : `<div class="empty">Surgiu algo que não estava no Monday? Adicione aqui e ganhe XP também.</div>`;
}
function renderQuest(){
  const a=S.active;
  if(!a){ $('#questCard').innerHTML=`<h3 style="justify-content:center">🎮 Missão ativa</h3><div class="empty">Nenhuma missão em andamento.<br>Clique em ▶ para começar agora ou ⏰ para agendar o início.</div>`; return; }
  $('#questCard').innerHTML=`<h3 style="justify-content:center">⚔️ Missão em andamento</h3>
    <span class="pill ${a.source==='extra'?'p-extra':'p-'+esc(a.pri)}">${a.source==='extra'?'Extra':esc(a.pri||'Monday')}</span>
    <div class="qname">${esc(a.name)}</div>
    <div class="timer" id="qTimer">00:00</div>
    <div class="bar" id="qBarW"><i id="qBar"></i></div>
    <div class="muted" id="qInfo"></div>
    <div class="row-inline" style="justify-content:center;margin-top:1rem">
      <button class="ok" id="qDone">🏁 Concluir</button><button class="bad" id="qGiveUp">Desistir</button>
    </div>`;
  $('#qDone').onclick=finishQuest; $('#qGiveUp').onclick=giveUp; tick();
}
function renderSched(){
  const keys=Object.keys(S.plans).sort((a,b)=>S.plans[a].start-S.plans[b].start);
  $('#schedList').innerHTML = keys.length? keys.map(k=>{ const i=infoOf(k); if(!i) return ''; return `<div class="sched" data-k="${k}">
     <div><div>${esc(i.name)}</div><small class="muted">${new Date(S.plans[k].start).toLocaleString('pt-BR',{weekday:'short',hour:'2-digit',minute:'2-digit'})} · ${fmtMin(S.plans[k].min)}</small></div>
     <div style="text-align:right"><div class="cd" data-cd="${k}"></div><a href="#" data-unplan="${k}" style="font-size:.75rem;color:var(--mut)">cancelar</a></div></div>`; }).join('')
    : `<div class="empty">Use ⏰ para definir quando cada missão começa.</div>`;
  tick();
}
const notified=new Set();
function tick(){
  const a=S.active;
  if(a && $('#qTimer')){
    const el=(Date.now()-a.startedAt)/1000, left=a.plannedMin*60-el;
    $('#qTimer').textContent=fmtClock(left); $('#qTimer').classList.toggle('over',left<0);
    $('#qBar').style.width=Math.min(100,el/(a.plannedMin*60)*100)+'%'; $('#qBarW').classList.toggle('over',left<0);
    const late=Math.round((a.startedAt-a.plannedStart)/60000);
    $('#qInfo').innerHTML=`Tempo: ${fmtMin(a.plannedMin)} · ${Math.abs(late)<=5?'⏱️ começou no horário (+20 XP)':late>0?`🐌 começou ${fmtMin(late)} atrasado`:'⚡ começou adiantado'}${left<0?' · <b style="color:var(--bad)">tempo estourado!</b>':''}`;
    if(left<0 && !notified.has('over'+a.startedAt)){ notified.add('over'+a.startedAt); notify('⏰ Tempo esgotado','A missão "'+a.name+'" passou do tempo planejado.'); }
  }
  document.querySelectorAll('[data-cd]').forEach(el=>{
    const k=el.dataset.cd, p=S.plans[k]; if(!p) return; const d=(p.start-Date.now())/1000;
    const row=el.closest('.sched');
    if(d<=0){ el.innerHTML=`<button class="sm ok" data-go="${k}">▶ Iniciar</button>`; row.classList.add('ready');
      if(!notified.has(k+p.start)){ notified.add(k+p.start); const i=infoOf(k); notify('⚔️ Hora da missão!',i?i.name:''); toast('⏰ Hora de começar: <b>'+esc(i?.name)+'</b>'); } }
    else el.textContent=fmtClock(d);
  });
}
setInterval(tick,1000);

/* ================= Relatório semanal ================= */
function renderReport(){
  const ref=new Date(); ref.setDate(ref.getDate()+wkOffset*7);
  const wk=weekKey(ref), ws=weekStart(ref), we=new Date(ws); we.setDate(we.getDate()+6);
  $('#wkLabel').textContent=`Semana ${ws.toLocaleDateString('pt-BR',{day:'2-digit',month:'short'})} – ${we.toLocaleDateString('pt-BR',{day:'2-digit',month:'short'})}${wkOffset===0?' (atual)':''}`;
  $('#wkNext').disabled=wkOffset>=0;
  const sess=S.sessions.filter(s=>weekKey(s.endedAt)===wk);
  const snap = wkOffset===0 ? visibleTasks().map(t=>({id:t.id,name:t.name,day:t.day,pri:t.pri,done:isDone('m'+t.id)})) : (S.snapshots[wk]||[]);
  const mSess = sess.filter(s=>s.source==='monday'), xSess=sess.filter(s=>s.source==='extra');
  const doneSet=new Set(mSess.map(s=>s.key));
  const done=snap.filter(t=>t.done||doneSet.has('m'+t.id)), pending=snap.filter(t=>!(t.done||doneSet.has('m'+t.id)));
  const total=snap.length, pct=total?Math.round(done.length/total*100):0;
  const focus=sess.reduce((a,s)=>a+s.spentMin,0), xp=sess.reduce((a,s)=>a+s.xp,0);
  const timed=sess.filter(s=>!s.quick), onTime=timed.filter(s=>s.onTime).length, inTime=timed.filter(s=>s.inTime).length;
  $('#kpis').innerHTML=[
    [`${done.length}/${total}`,'tarefas do Monday feitas'],[pct+'%','conclusão da planilha'],[xSess.length,'extras realizadas'],
    [fmtMin(focus),'tempo focado'],['+'+xp,'XP na semana'],[timed.length?Math.round(onTime/timed.length*100)+'%':'—','começou no horário'],
    [timed.length?Math.round(inTime/timed.length*100)+'%':'—','terminou no tempo']
  ].map(([b,s])=>`<div class="kpi"><b>${b}</b><span>${s}</span></div>`).join('');
  // gráfico
  const per=[...Array(7)].map((_,i)=>{ const d=new Date(ws); d.setDate(d.getDate()+i); const k=dayKey(d); return {lbl:['Seg','Ter','Qua','Qui','Sex','Sáb','Dom'][i],m:mSess.filter(s=>dayKey(s.endedAt)===k).length,x:xSess.filter(s=>dayKey(s.endedAt)===k).length}; });
  const mx=Math.max(1,...per.map(p=>p.m+p.x));
  $('#dayChart').innerHTML=per.map(p=>`<div class="day"><div class="stack" title="${p.m} Monday · ${p.x} extras">
    ${p.m?`<div class="col" style="height:${p.m/mx*100}%"></div>`:''}${p.x?`<div class="col ex" style="height:${p.x/mx*100}%"></div>`:''}</div><small>${p.lbl} · ${p.m+p.x}</small></div>`).join('');
  const sessOf=k=>sess.find(s=>s.key===k);
  $('#rDone').innerHTML=done.length?done.map(t=>{const s=sessOf('m'+t.id); return `<div class="li">✅ ${esc(t.name)}<em>${s?(s.quick?'+'+s.xp+' XP':fmtMin(s.spentMin)+' · +'+s.xp+' XP'):'no Monday'}</em></div>`}).join(''):'<div class="empty">Nada ainda</div>';
  const ord={Alta:0,'Média':1,Baixa:2};
  $('#rPending').innerHTML=pending.length?pending.sort((a,b)=>(ord[a.pri]??3)-(ord[b.pri]??3)).map(t=>`<div class="li">⏳ ${esc(t.name)}<em>${esc(t.day||'')} ${t.pri?`<span class="pill p-${esc(t.pri)}">${esc(t.pri)}</span>`:''}</em></div>`).join(''):'<div class="empty">Tudo feito! 🎉</div>';
  $('#rExtra').innerHTML=xSess.length?xSess.map(s=>`<div class="li">⭐ ${esc(s.name)}<em>${s.quick?'':fmtMin(s.spentMin)+' · '}+${s.xp} XP</em></div>`).join(''):'<div class="empty">Nenhuma extra</div>';
  // conquistas
  const badges=[];
  if(pct===100&&total) badges.push('💯 Semana perfeita');
  if(pct>=75&&pct<100) badges.push('🥈 Quase lá (75%+)');
  if(onTime>=5) badges.push('⏱️ Relógio suíço (5+ pontuais)');
  if(inTime>=5) badges.push('🎯 Sniper (5+ no tempo)');
  if(xSess.length>=3) badges.push('⭐ Vai além (3+ extras)');
  if(focus>=600) badges.push('🧠 10h de foco');
  if(per.slice(0,5).every(p=>p.m+p.x>0)) badges.push('📆 Todos os dias úteis');
  if(done.filter(t=>t.pri==='Alta').length && !pending.some(t=>t.pri==='Alta')) badges.push('🔥 Zerou as prioridades altas');
  $('#rBadges').innerHTML=badges.length?badges.map(b=>`<span class="badge">${b}</span>`).join(''):'<div class="empty">Conclua missões para desbloquear conquistas.</div>';
  $('#wkCopy').onclick=()=>{
    const txt=`📊 Resultado semanal — ${$('#wkLabel').textContent}\n\n`+
      `Feitas: ${done.length}/${total} (${pct}%) · Extras: ${xSess.length} · Foco: ${fmtMin(focus)} · XP: +${xp}\n\n`+
      `✅ FIZ\n${done.map(t=>'- '+t.name).join('\n')||'-'}\n\n⏳ FALTA\n${pending.map(t=>`- ${t.name}${t.pri?' ('+t.pri+')':''}`).join('\n')||'-'}\n\n⭐ EXTRAS\n${xSess.map(s=>'- '+s.name).join('\n')||'-'}`;
    navigator.clipboard.writeText(txt).then(()=>toast('📋 Resumo copiado'));
  };
}

/* ================= Eventos ================= */
let planKey=null;
function openPlan(key){
  const i=infoOf(key); if(!i) return; planKey=key;
  $('#planName').textContent=i.name;
  let st=new Date(Date.now()+15*60000); st.setMinutes(Math.ceil(st.getMinutes()/5)*5,0,0);
  const sh=parseStartHour(i.dur); if(sh){ const d=new Date(); d.setHours(sh[0],sh[1],0,0); if(d>Date.now()) st=d; }
  if(S.plans[key]) st=new Date(S.plans[key].start);
  $('#planStart').value=toLocalInput(st); $('#planMin').value=S.plans[key]?.min||i.min;
  $('#planModal').classList.add('on');
  if('Notification' in window && Notification.permission==='default') Notification.requestPermission();
}
$('#planCancel').onclick=()=>$('#planModal').classList.remove('on');
$('#planSave').onclick=()=>{ const t=new Date($('#planStart').value).getTime(); if(!t) return; S.plans[planKey]={start:t,min:+$('#planMin').value||30}; save(); $('#planModal').classList.remove('on'); render(); toast('⏰ Missão agendada'); };
$('#planNow').onclick=()=>{ $('#planModal').classList.remove('on'); startQuest(planKey, Date.now(), +$('#planMin').value||30); };

document.addEventListener('click',e=>{
  const t=e.target.closest('[data-go],[data-plan],[data-quick],[data-f],[data-del],[data-unplan],[data-tab],[data-tab-link]'); if(!t) return;
  if(t.dataset.go) startQuest(t.dataset.go);
  else if(t.dataset.plan) openPlan(t.dataset.plan);
  else if(t.dataset.quick) quickDone(t.dataset.quick);
  else if(t.dataset.f){ dayFilter=t.dataset.f; render(); }
  else if(t.dataset.del){ e.preventDefault(); S.extras=S.extras.filter(x=>x.id!==t.dataset.del); delete S.plans['e'+t.dataset.del]; save(); render(); }
  else if(t.dataset.unplan){ e.preventDefault(); delete S.plans[t.dataset.unplan]; save(); render(); }
  else if(t.dataset.tab) switchTab(t.dataset.tab);
  else if(t.dataset.tabLink){ e.preventDefault(); switchTab(t.dataset.tabLink); }
});
function switchTab(n){
  document.querySelectorAll('nav [data-tab]').forEach(b=>b.classList.toggle('on',b.dataset.tab===n));
  ['quests','report','config'].forEach(x=>$('#tab-'+x).classList.toggle('hide',x!==n));
  if(n==='report') renderReport();
  if(n==='config'){ $('#cfgWrite').checked=S.write; $('#cfgHideFinal').checked=S.hideFinal; }
}
$('#syncBtn').onclick=sync;
$('#wkPrev').onclick=()=>{wkOffset--;renderReport();};
$('#wkNext').onclick=()=>{if(wkOffset<0){wkOffset++;renderReport();}};
$('#extraForm').onsubmit=e=>{ e.preventDefault(); const n=$('#extraName').value.trim(); if(!n) return;
  S.extras.push({id:Date.now().toString(36),name:n,min:+$('#extraMin').value||30,createdAt:Date.now(),doneAt:null}); $('#extraName').value=''; save(); render(); toast('⭐ Extra adicionada'); };
$('#cfgSave').onclick=()=>{ S.write=$('#cfgWrite').checked; S.hideFinal=$('#cfgHideFinal').checked; save(); switchTab('quests'); render(); toast('✅ Preferências salvas'); };
$('#expBtn').onclick=()=>{ const d={...S}; const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([JSON.stringify(d,null,1)],{type:'application/json'})); a.download='questboard-backup.json'; a.click(); };
$('#impFile').onchange=async e=>{ const f=e.target.files[0]; if(!f) return; try{ const d=JSON.parse(await f.text()); S=Object.assign(load(),d); save(); render(); toast('💾 Backup importado'); }catch(err){ toast('❌ Arquivo inválido'); } };
$('#resetBtn').onclick=()=>{ if(confirm('Zerar XP, histórico e extras? (as preferências são mantidas)')){ Object.assign(S,{sessions:[],extras:[],plans:{},active:null,xp:0,snapshots:{}}); save(); render(); } };

render();
if(!S.lastSync || Date.now()-S.lastSync>10*60000) sync();
