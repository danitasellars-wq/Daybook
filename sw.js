// Daybook reminder service worker — best-effort local notifications.
// Reads reminder config mirrored into IndexedDB by the page (see mirrorReminders()
// in index.html); the page has no other way to hand data to a periodicsync event.
const DB_NAME='daybook_reminders',STORE='kv';
function idbOpen(){return new Promise((resolve,reject)=>{const req=indexedDB.open(DB_NAME,1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(STORE))req.result.createObjectStore(STORE);};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
async function idbGet(key){const db=await idbOpen();return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readonly');const rq=tx.objectStore(STORE).get(key);rq.onsuccess=()=>resolve(rq.result);rq.onerror=()=>reject(rq.error);});}
async function idbSet(key,val){const db=await idbOpen();return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite');tx.objectStore(STORE).put(val,key);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});}
function todayKey(d){return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');}

async function checkAndFire(){
  const state=(await idbGet('state'))||{reminders:[],lastFired:{}};
  const reminders=state.reminders||[];
  const now=new Date(),dk=todayKey(now),mins=now.getHours()*60+now.getMinutes();
  let changed=false;
  // evening calories reminder — the page mirrors whether today's total is already in
  const f=state.food;
  if(f&&f.enabled&&f.logged!==dk&&state.lastFired.food!==dk){
    const t=(f.time||'20:00').split(':').map(Number);
    if(mins>=t[0]*60+t[1]){
      await self.registration.showNotification('Daybook',{body:"Evening check-in: add today's calories eaten so your deficit graph stays up to date.",icon:'icon.svg',tag:'daybook-food',data:{open:'health'}});
      state.lastFired.food=dk;changed=true;
    }
  }
  for(const r of reminders){
    if(!r.enabled)continue;
    if(!(r.days||[]).includes(now.getDay()))continue;
    const parts=(r.time||'20:00').split(':').map(Number);
    if(mins<parts[0]*60+parts[1])continue;
    if(state.lastFired[r.id]===dk)continue;
    await self.registration.showNotification('Daybook',{body:r.label||'Time to write in your journal.',icon:'icon.svg',tag:'daybook-reminder-'+r.id});
    state.lastFired[r.id]=dk;changed=true;
  }
  if(changed)await idbSet('state',state);
}

self.addEventListener('periodicsync',e=>{if(e.tag==='daybook-reminder-check')e.waitUntil(checkAndFire());});
self.addEventListener('sync',e=>{if(e.tag==='daybook-reminder-check')e.waitUntil(checkAndFire());});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  const open=e.notification.data&&e.notification.data.open;
  e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(list=>{
    for(const c of list)if('focus' in c){if(open)c.postMessage({type:'open',view:open});return c.focus();}
    if(clients.openWindow)return clients.openWindow(open?'./?open='+open:'./');
  }));
});
self.addEventListener('message',e=>{if(e.data&&e.data.type==='reminders-state')e.waitUntil(idbSet('state',e.data.state));});
// ── APP SHELL CACHE (stale-while-revalidate) ──
// The app page is answered from the cache straight away (no network wait on open), and a fresh copy is fetched in the background.
// If that copy differs, it replaces the cached one and the page is told, so it can offer a one-tap reload. A new push therefore
// shows up the next time the app is opened, or immediately when 'Update ready' is tapped.
const SHELL='daybook-shell-v1';
const SHELL_URLS=['./','index.html','manifest.json','icon.svg'];
self.addEventListener('install',e=>{
  self.skipWaiting();
  e.waitUntil(caches.open(SHELL).then(c=>Promise.all(SHELL_URLS.map(u=>fetch(u,{cache:'no-cache'}).then(r=>r.ok&&c.put(u,r)).catch(()=>{})))));
});
self.addEventListener('activate',e=>e.waitUntil(
  caches.keys().then(ks=>Promise.all(ks.filter(k=>k.startsWith('daybook-shell-')&&k!==SHELL).map(k=>caches.delete(k)))).then(()=>self.clients.claim())
));
function isShell(url){
  if(url.origin!==self.location.origin)return false;
  const p=url.pathname,base=self.location.pathname.replace(/sw\.js$/,'');
  return p===base||p===base+'index.html'||p===base+'manifest.json'||p===base+'icon.svg';
}
async function revalidate(req,key,cache,notify){
  try{
    const fresh=await fetch(req.url,{cache:'no-cache'});
    if(!fresh||!fresh.ok)return;
    const old=await cache.match(key,{ignoreSearch:true});
    let changed=true;
    if(old){const [a,b]=await Promise.all([old.clone().text(),fresh.clone().text()]);changed=a!==b;}
    if(changed){
      await cache.put(key,fresh.clone());
      if(notify&&old){const cs=await self.clients.matchAll({type:'window'});cs.forEach(c=>c.postMessage({type:'update-ready'}));}
    }
  }catch(e){}
}
self.addEventListener('fetch',e=>{
  const req=e.request;
  if(req.method!=='GET')return;
  const url=new URL(req.url);
  if(!isShell(url))return;
  const key=req.mode==='navigate'?new Request(self.registration.scope+'index.html'):req;
  e.respondWith((async()=>{
    const cache=await caches.open(SHELL);
    const hit=await cache.match(key,{ignoreSearch:true});
    if(hit){e.waitUntil(revalidate(req,key,cache,req.mode==='navigate'));return hit;}
    try{
      const net=await fetch(req);
      if(net&&net.ok)cache.put(key,net.clone());
      return net;
    }catch(err){const any=await cache.match(key,{ignoreSearch:true});if(any)return any;throw err;}
  })());
});
