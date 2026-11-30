// 2026-11-30 13:00 송찬영 [AI] 카톡 투표처럼 다시 만듦. 원본은 맨 아래 주석
(function(root){
 const API=(root.AUTOWORK_SHARE_API||'').replace(/\/$/,'');
 const qs=s=>document.querySelector(s), embedded=root.parent!==root;
 const label=iso=>new Date(iso).toLocaleString('ko-KR',{month:'numeric',day:'numeric',weekday:'short',hour:'numeric',minute:'2-digit'});
 const say=m=>{qs('#status').textContent=m||'';};
 const store={get(k,d){try{return JSON.parse(localStorage.getItem(k))??d;}catch(e){return d;}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v));}catch(e){}}};
 let picks=[];   // 만들기 화면 후보 시작 시각(ISO)
 function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
 async function api(path,opts={}){if(!API)throw Error('공유 API 주소가 아직 설정되지 않았습니다.');const r=await fetch(API+path,{...opts,headers:{'content-type':'application/json',...(opts.headers||{})}});const x=await r.json();if(!r.ok)throw Error(x.error||'요청 실패');return x;}
 const pageUrl=hash=>location.origin+location.pathname+'#'+hash;
 const toApp=(d,slot)=>root.parent.postMessage({type:'autowork-appointment',title:d.title,location:d.location||'',start:slot.start,end:slot.end},'*');

 /* 만들기 */
 function renderPicks(){qs('#slot-list').innerHTML=picks.map((s,i)=>'<span class="chip">'+escapeHtml(label(s))+'<button type="button" data-del="'+i+'" aria-label="빼기">✕</button></span>').join('')||'<small class="muted">날짜·시간을 고르고 [+ 후보]를 누르세요 (2개 이상)</small>';}
 function addPick(){const d=qs('#slot-date').value,t=qs('#slot-time').value;if(!d||!t)return;const s=new Date(d+'T'+t+':00').toISOString();if(!picks.includes(s)){picks.push(s);picks.sort();}renderPicks();say('');}
 async function create(){
  const title=qs('#title').value.trim();if(!title||picks.length<2)throw Error('제목과 후보를 두 개 이상 넣어 주세요.');
  const len=Number(qs('#slot-len').value)*60000;
  const out=await api('/api/appointments',{method:'POST',body:JSON.stringify({title,location:qs('#location').value.trim(),notes:'',timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,slots:picks.map(s=>({start:s,end:new Date(Date.parse(s)+len).toISOString()}))})});
  const hash='id='+encodeURIComponent(out.id)+'&organizer='+encodeURIComponent(out.organizerToken)+'&guest='+encodeURIComponent(out.guestToken);
  store.set('share-mine',[{title,hash,at:Date.now()},...store.get('share-mine',[])].slice(0,20));   // 만든 사람 링크는 여기서 기억 - 따로 챙길 필요 없음
  picks=[];history.replaceState(null,'','#'+hash);await route();say('만들었어요. [카톡으로 보내기]를 눌러 링크를 보내세요.');
 }
 function renderMine(){const m=store.get('share-mine',[]);qs('#mine').innerHTML=m.length?'<label>내가 만든 투표</label>'+m.map(x=>'<a href="#'+escapeHtml(x.hash)+'">'+escapeHtml(x.title)+'</a>').join(''):'';}

 /* 보내기 - 폰은 공유 시트(카톡 선택), PC 는 링크 복사 */
 async function sendLink(url,title){
  if(navigator.share&&/iPhone|iPad|Android/i.test(navigator.userAgent)){try{await navigator.share({title,text:'['+title+'] 되는 시간에 투표해 주세요',url});return;}catch(e){if(e.name==='AbortError')return;}}
  try{await navigator.clipboard.writeText(url);say('링크를 복사했어요. 카톡 대화방에 붙여넣으세요.');}catch(e){prompt('이 링크를 복사해 보내세요',url);}
 }

 /* 투표 화면 - 링크 받은 사람과 만든 사람이 같이 씀. 만든 사람만 [확정] */
 async function loadRoom(id,guest,org){
  const data=await api('/api/appointments/'+encodeURIComponent(id),{headers:{authorization:'Bearer '+(guest||org)}});
  const room=qs('#room');let h='<h2>'+escapeHtml(data.title)+'</h2>'+(data.location?'<p class="muted">📍 '+escapeHtml(data.location)+'</p>':'');
  if(data.confirmed){
   room.innerHTML=h+'<div class="done">확정 · <b>'+escapeHtml(label(data.confirmedSlot.start))+'</b></div><a class="btn" href="'+API+'/api/appointments/'+encodeURIComponent(id)+'.ics">아이폰 캘린더에 추가 (.ics)</a>'+(embedded?'<button class="btn" id="to-app">AutoSetup 달력에 추가</button>':'');
   if(embedded)qs('#to-app').onclick=e=>{toApp(data,data.confirmedSlot);e.target.textContent='AutoSetup 달력에 보냈어요';};return;
  }
  const votes=data.votes||data.slots.map(()=>[]),max=Math.max(1,...votes.map(v=>v.length));
  const prior=store.get('share-response-'+id,null);
  h+='<p class="muted">'+(guest?'되는 시간을 모두 눌러 주세요 · ':'')+(data.voters||0)+'명 참여</p>';
  h+=data.slots.map((s,i)=>'<div class="opt'+(prior&&prior.choices&&prior.choices[i]==='yes'?' on':'')+'" data-i="'+i+'"><div class="bar" style="width:'+Math.round(votes[i].length/max*100)+'%"></div><span class="ck"></span>'
   +(org?'<button class="cf" data-confirm="'+i+'">확정</button>':'')+'<span class="n">'+votes[i].length+'</span><span>'+escapeHtml(label(s.start))+'</span>'
   +(votes[i].length?'<small class="who">'+escapeHtml(votes[i].join(', '))+'</small>':'')+'</div>').join('');
  if(guest)h+='<label>내 이름<input id="guest-name" maxlength="80" value="'+escapeHtml((prior&&prior.name)||store.get('share-name',''))+'"></label><button class="btn main" id="submit-response">'+(prior?'투표 고치기':'투표하기')+'</button>';
  if(org&&guest)h+='<button class="btn" id="send">카톡으로 보내기</button>';
  if(org)h+='<p class="muted">가장 많은 시간 옆 [확정]을 두 번 누르면 확정돼요.</p>';
  room.innerHTML=h;
  room.querySelectorAll('.opt').forEach(o=>o.onclick=e=>{if(e.target.dataset.confirm===undefined&&guest)o.classList.toggle('on');});
  room.querySelectorAll('[data-confirm]').forEach(b=>b.onclick=async()=>{
   if(b.dataset.armed!=='1'){b.dataset.armed='1';b.textContent='한 번 더';return;}
   const slot=data.slots[Number(b.dataset.confirm)];
   try{await api('/api/appointments/'+encodeURIComponent(id)+'/confirm',{method:'POST',headers:{authorization:'Bearer '+org},body:JSON.stringify({start:slot.start,end:slot.end})});if(embedded)toApp(data,slot);await loadRoom(id,guest,org);say(embedded?'확정하고 AutoSetup 달력에 저장했어요.':'확정했어요.');}catch(x){say(x.message);}
  });
  if(qs('#send'))qs('#send').onclick=()=>sendLink(pageUrl('id='+encodeURIComponent(id)+'&guest='+encodeURIComponent(guest)),data.title);
  if(guest)qs('#submit-response').onclick=async()=>{
   const name=qs('#guest-name').value.trim();if(!name)return say('이름을 적어 주세요.');
   const choices=data.slots.map((_,i)=>room.querySelector('.opt[data-i="'+i+'"]').classList.contains('on')?'yes':'no');
   try{const r=await api('/api/appointments/'+encodeURIComponent(id)+'/responses',{method:'POST',headers:{authorization:'Bearer '+guest},body:JSON.stringify({name,choices,editToken:localStorage.getItem('share-edit-'+id)})});
    localStorage.setItem('share-edit-'+id,r.editToken);store.set('share-response-'+id,{name,choices});store.set('share-name',name);await loadRoom(id,guest,org);say('투표했어요.');}catch(x){say(x.message);}
  };
 }

 async function route(){
  const q=new URLSearchParams(location.hash.slice(1)),id=q.get('id'),guest=q.get('guest'),org=q.get('organizer');
  const inRoom=!!(id&&(guest||org));qs('#create').hidden=inRoom;qs('#room').hidden=!inRoom;
  if(!inRoom)return renderMine();
  try{await loadRoom(id,guest,org);}catch(e){say(e.message);}
 }
 function init(){
  const prefill=new URLSearchParams(location.search),q=new URLSearchParams(location.hash.slice(1));
  qs('#title').value=q.get('title')||prefill.get('title')||'';
  const d=prefill.get('date')||new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);qs('#slot-date').value=d;
  const sel=qs('#slot-time');for(let m=7*60;m<=22*60;m+=30){const t=String(m/60|0).padStart(2,'0')+':'+String(m%60).padStart(2,'0');sel.add(new Option(t,t,false,t==='19:00'));}
  qs('#add-slot').onclick=addPick;
  qs('#slot-list').onclick=e=>{if(e.target.dataset.del!==undefined){picks.splice(Number(e.target.dataset.del),1);renderPicks();}};
  qs('#create-event').onclick=()=>create().catch(e=>say(e.message));
  if(q.get('title'))history.replaceState(null,'',location.pathname+location.search);   // 제목 미리채움 꼬리는 지움
  renderPicks();addEventListener('hashchange',()=>{say('');route();});route();
 }
 if(typeof document!=='undefined')init(); if(typeof module!=='undefined')module.exports={escapeHtml};
})(typeof window!=='undefined'?window:globalThis);

/* (원본, 2026-11-30 송찬영 [AI]) 카톡 투표 방식 전 share.js
(function(root){
 const API=(root.AUTOWORK_SHARE_API||'').replace(/\/$/,'');
 const qs=s=>document.querySelector(s);
 function slotRow(){const d=document.createElement('div');d.className='slot';d.innerHTML='<label>시작<input type="datetime-local" required></label><label>종료<input type="datetime-local" required></label>';return d;}
 async function api(path,opts={}){if(!API)throw Error('공유 API 주소가 아직 설정되지 않았습니다.');const r=await fetch(API+path,{...opts,headers:{'content-type':'application/json',...(opts.headers||{})}});const x=await r.json();if(!r.ok)throw Error(x.error||'요청 실패');return x;}
 async function create(){const title=qs('#title').value.trim(), rows=[...document.querySelectorAll('.slot')], slots=rows.map(r=>({start:new Date(r.children[0].querySelector('input').value).toISOString(),end:new Date(r.children[1].querySelector('input').value).toISOString()}));if(!title||slots.length<2)throw Error('약속 이름과 후보 시간 두 개 이상을 입력하세요.');const out=await api('/api/appointments',{method:'POST',body:JSON.stringify({title,location:qs('#location').value,notes:qs('#notes').value,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,slots})});const base=location.origin+location.pathname;const guest=base+'#id='+encodeURIComponent(out.id)+'&guest='+encodeURIComponent(out.guestToken), organizer=base+'#id='+encodeURIComponent(out.id)+'&organizer='+encodeURIComponent(out.organizerToken);qs('#result').hidden=false;qs('#result').innerHTML='<h2>공유 링크</h2><p>참여 링크: <a href="'+guest+'">열기</a></p><button data-copy="'+guest+'">참여 링크 복사</button><p>주최자 전용 링크: <a href="'+organizer+'">관리 화면</a></p><button data-copy="'+organizer+'">주최자 링크 복사</button>';qs('#create').hidden=true;}
 async function loadRoom(id,token,organizer){qs('#create').hidden=true;const data=await api('/api/appointments/'+encodeURIComponent(id),{headers:{authorization:'Bearer '+token}});const card=qs('#result');card.hidden=false;card.innerHTML='<h2>'+escapeHtml(data.title)+'</h2><p>'+escapeHtml(data.location||'')+'</p><p>'+escapeHtml(data.notes||'')+'</p>'+(data.confirmed?'<h3>확정된 일정</h3><p>'+new Date(data.confirmedSlot.start).toLocaleString()+'</p><a href="'+API+'/api/appointments/'+encodeURIComponent(id)+'.ics">아이폰 캘린더에 추가 (.ics)</a>':'<div id="room"></div>');
  // (원본, 2026-11-30 송찬영 [AI]) if(data.confirmed)return;
  // 2026-11-30 12:00 송찬영 [AI] AutoSetup 앱 안(iframe)에서 열렸으면 「AutoSetup 달력에 추가」 - 앱에 알려 그 날짜 할 일로 저장
  if(data.confirmed){if(root.parent!==root){const b=document.createElement('button');b.textContent='AutoSetup 달력에 추가';b.style.marginLeft='10px';b.onclick=()=>{root.parent.postMessage({type:'autowork-appointment',title:data.title,location:data.location||'',start:data.confirmedSlot.start,end:data.confirmedSlot.end},'*');b.textContent='추가 요청함';};card.append(b);}return;}
  if(organizer){const x=await api('/api/appointments/'+encodeURIComponent(id)+'/organizer',{headers:{authorization:'Bearer '+token}});const room=qs('#room');room.innerHTML='<h3>응답</h3>'+x.responses.map(r=>'<p>'+escapeHtml(r.name)+': '+r.choices.join(', ')+'</p>').join('')+x.appointment.slots.map(s=>'<button data-confirm="'+escapeHtml(s.start)+'" data-end="'+escapeHtml(s.end)+'">확정: '+new Date(s.start).toLocaleString()+'</button>').join('');return;}
  const room=qs('#room'), slots=data.slots.map((s,i)=>'<label><input type="radio" name="slot'+i+'" value="yes"> '+new Date(s.start).toLocaleString()+' 가능</label><label><input type="radio" name="slot'+i+'" value="maybe"> 미정</label><label><input type="radio" name="slot'+i+'" value="no"> 불가</label>').join('');room.innerHTML='<label>이름<input id="guest-name" maxlength="80"></label>'+slots+'<button id="submit-response">응답 보내기</button>';
  const prior=JSON.parse(localStorage.getItem('share-response-'+id)||'null');if(prior){qs('#guest-name').value=prior.name||'';prior.choices?.forEach((c,i)=>{const radio=document.querySelector('input[name="slot'+i+'"][value="'+c+'"]');if(radio)radio.checked=true;});}
  qs('#submit-response').onclick=async()=>{const choices=data.slots.map((_,i)=>document.querySelector('input[name="slot'+i+'"]:checked')?.value||'maybe'),name=qs('#guest-name').value;const saved=localStorage.getItem('share-edit-'+id);const response=await api('/api/appointments/'+encodeURIComponent(id)+'/responses',{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify({name,choices,editToken:saved})});localStorage.setItem('share-edit-'+id,response.editToken);localStorage.setItem('share-response-'+id,JSON.stringify({name,choices}));room.innerHTML='<p>응답을 저장했습니다. 주최자에게만 응답이 보입니다.</p>';};
 }
 function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
 // (원본, 2026-11-30 송찬영 [AI]) ...inputs.forEach((i,n)=>i.value=new Date(d.getTime()+(n%2?60:0)*60000).toISOString().slice(0,16));}
 // 2026-11-30 11:50 송찬영 [AI] toISOString 은 UTC 라 09:00 이 00:00 으로 채워짐 -> 시차만큼 더해 로컬 시각으로
 async function init(){qs('#slots').append(slotRow(),slotRow());const prefill=new URLSearchParams(location.search),q=new URLSearchParams(location.hash.slice(1));qs('#title').value=q.get('title')||prefill.get('title')||'';if(prefill.has('date')){const d=new Date(prefill.get('date')+'T09:00:00'), inputs=[...document.querySelectorAll('.slot input[type="datetime-local"]')];inputs.forEach((i,n)=>{const t=d.getTime()+(n%2?60:0)*60000;i.value=new Date(t-new Date(t).getTimezoneOffset()*60000).toISOString().slice(0,16);});}qs('#add-slot').onclick=()=>qs('#slots').append(slotRow());qs('#create-event').onclick=()=>create().catch(e=>qs('#status').textContent=e.message);const id=q.get('id'),guest=q.get('guest'),organizer=q.get('organizer');if(id&&(guest||organizer)){try{await loadRoom(id,guest||organizer,!!organizer);}catch(e){qs('#status').textContent=e.message;}}document.addEventListener('click',async e=>{if(e.target.dataset.copy){await navigator.clipboard.writeText(e.target.dataset.copy);e.target.textContent='복사됨';}if(e.target.dataset.confirm){try{const q=new URLSearchParams(location.hash.slice(1));await api('/api/appointments/'+encodeURIComponent(q.get('id'))+'/confirm',{method:'POST',headers:{authorization:'Bearer '+q.get('organizer')},body:JSON.stringify({start:e.target.dataset.confirm,end:e.target.dataset.end})});location.reload();}catch(x){qs('#status').textContent=x.message;}}});}
 if(typeof document!=='undefined')init(); if(typeof module!=='undefined')module.exports={slotRow,escapeHtml};
})(typeof window!=='undefined'?window:globalThis);
*/
