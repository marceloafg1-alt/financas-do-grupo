/* Finanças do Grupo: funciona sem internet depois da primeira visita */
const V='fg-v18';
const ARQ=['./','./index.html','./manifest-v2.webmanifest','./logo/icon-192.png','./logo/icon-512.png','./logo/icon.svg','./logo/apple-touch-icon.png'];
self.addEventListener('install',e=>{ e.waitUntil(caches.open(V).then(c=>c.addAll(ARQ)).then(()=>self.skipWaiting())); });
self.addEventListener('activate',e=>{ e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==V).map(k=>caches.delete(k)))).then(()=>self.clients.claim())); });
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET') return;
  const u=new URL(e.request.url);
  if(u.origin==='https://www.gstatic.com'&&u.pathname.startsWith('/firebasejs/')){
    e.respondWith(caches.match(e.request).then(m=>m||fetch(e.request).then(r=>{ if(r&&r.ok){ const c=r.clone(); caches.open(V).then(x=>x.put(e.request,c)); } return r; })));
    return;
  }
  if(u.origin!==location.origin) return;
  const net=fetch(e.request).then(r=>{ if(r&&r.ok){ const c=r.clone(); caches.open(V).then(x=>x.put(e.request,c)); } return r; }).catch(()=>null);
  e.waitUntil(net);
  e.respondWith(caches.match(e.request,{ignoreSearch:e.request.mode==='navigate'}).then(m=>m||net.then(r=>r||caches.match('./index.html'))));
});
self.addEventListener('push',e=>{
  let title='Grupo Liv';
  let body='Nova movimentação financeira no grupo';
  let data={};
  if(e.data){
    try{
      const j=e.data.json();
      if(j.notification){
        title=j.notification.title||title;
        body=j.notification.body||body;
      }else{
        title=j.title||title;
        body=j.body||body;
      }
      data=j.data||{};
    }catch(_){
      body=e.data.text()||body;
    }
  }
  const opts={
    body:body,
    icon:'logo/icon-192.png',
    badge:'logo/icon-192.png',
    vibrate:[120,60,120],
    data:data,
    tag:data.tag||('fg-'+Date.now()),
    renotify:true
  };
  e.waitUntil(self.registration.showNotification(title,opts));
});
self.addEventListener('notificationclick',e=>{ e.notification.close(); e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(l=>{ for(const c of l){ if('focus' in c) return c.focus(); } return self.clients.openWindow('./'); })); });
