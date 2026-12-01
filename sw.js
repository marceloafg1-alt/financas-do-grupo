/* Finanças do Grupo: funciona sem internet depois da primeira visita */
const V='fg-v15';
const ARQ=['./','./index.html','./manifest-v2.webmanifest','./logo/icon-192.png','./logo/icon-512.png','./logo/icon.svg','./logo/apple-touch-icon.png'];
self.addEventListener('install',e=>{ e.waitUntil(caches.open(V).then(c=>c.addAll(ARQ)).then(()=>self.skipWaiting())); });
self.addEventListener('activate',e=>{ e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==V).map(k=>caches.delete(k)))).then(()=>self.clients.claim())); });
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET') return;
  const u=new URL(e.request.url);
  if(u.origin!==location.origin&&!(u.origin==='https://www.gstatic.com'&&u.pathname.startsWith('/firebasejs/'))) return;
  e.respondWith(fetch(e.request).then(r=>{ if(r&&r.ok){ const c=r.clone(); caches.open(V).then(x=>x.put(e.request,c)); } return r; }).catch(()=>caches.match(e.request).then(m=>m||(u.origin===location.origin?caches.match('./index.html'):Response.error()))));
});
self.addEventListener('notificationclick',e=>{ e.notification.close(); e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(l=>{ for(const c of l){ if('focus' in c) return c.focus(); } return self.clients.openWindow('./'); })); });
