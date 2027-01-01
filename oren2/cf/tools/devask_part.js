/* Connecting a new device with the parent's approval. On /pair the new device asks (a tap, never just opening a page) and shows a short number; a parent's device gets a
   push, shows the same number and answers once. An approved device gets the same cookie as one connected with the family code (fam_part.js).
   A parent's "no" also stops that address from asking for an hour. Only a parent's device answers, sees the list and disconnects: a connected device on which the family code was typed with "parent's device" marked (famPair). The code
   is also the way back after a lost phone: the new phone becomes a parent's device and disconnects the old one.
   GET  /api/dev         -> {on,parent,ready,ask} for every device; for a parent's device also {asks,devs,push,mail}
   POST /api/dev/ask     -> {num,left}: one open request per browser, kept in a cookie page script cannot read
   POST /api/dev/poll    -> {st}: new (waits), ok (connected now, with the cookie), no, old
   POST /api/dev/answer  {id,ok}   POST /api/dev/off {dev}   POST /api/dev/sub {endpoint}   (a parent's device only)
   Mail (secrets RESEND_KEY + ALERT_EMAIL; without them nothing is sent): a device was connected; many failed tries; a connected device in a new country. The last two at most once a day each. */
const DA_OPEN=3e5,DA_CLAIM=9e5,DA_MAX={who:8,whoOpen:4,open:8,all:20,push:5,pushDay:15},DA_TRIES=10,DA_NO=3;let daReady=false;
async function daInit(env){await famInit(env);if(daReady||!env.DB||!env.DB.exec)return;
 try{await env.DB.exec("CREATE TABLE IF NOT EXISTS famask(id TEXT PRIMARY KEY,k TEXT,num INTEGER,kind TEXT,cc TEXT,who TEXT,at INTEGER,st TEXT,dev TEXT,pushed INTEGER);CREATE TABLE IF NOT EXISTS famadm(dev TEXT PRIMARY KEY,at INTEGER,ep TEXT);CREATE TABLE IF NOT EXISTS famgeo(dev TEXT,cc TEXT,at INTEGER,PRIMARY KEY(dev,cc));");}catch(e){return;}daReady=true;}
const daQ=(env,q,...a)=>env.DB.prepare(q).bind(...a),daN=r=>r&&r.meta&&r.meta.changes||0;
const daHex=n=>famHex(crypto.getRandomValues(new Uint8Array(n)));
const daCc=req=>{const c=String(req.cf&&req.cf.country||req.headers.get('cf-ipcountry')||'').toUpperCase();return /^[A-Z][A-Z0-9]$/.test(c)&&c!=='XX'?c:'';};
/* what the browser says it is: fixed words only, so a request cannot carry a text of its own to the parent's phone */
function daKind(req){const a=req.headers.get('user-agent')||'';
 if(/iPad/.test(a))return 'אייפד';if(/iPhone/.test(a))return 'אייפון';if(/Android/.test(a))return /Mobile/.test(a)?'טלפון אנדרואיד':'טאבלט אנדרואיד';
 if(/Windows/.test(a))return 'מחשב Windows';if(/Macintosh/.test(a))return 'מחשב Mac';if(/CrOS/.test(a))return 'מחשב Chromebook';if(/Linux/.test(a))return 'מחשב Linux';return 'מכשיר לא מזוהה';}
/* one caller = one address; for IPv6 its /64, which is what one home gets */
function daNet(req){let ip=req.headers.get('cf-connecting-ip')||'';
 if(ip.includes(':')){const [a,b]=ip.split('::'),h=a?a.split(':'):[],t=b?b.split(':'):[];if(b!==undefined)while(h.length+t.length<8)h.push('0');ip=h.concat(t).slice(0,4).map(x=>x.replace(/^0+(?=.)/,'')).join(':');}
 return ip;}
async function daParent(req,env){const dev=await famDev(req,env);if(!dev)return null;await daInit(env);return await daQ(env,'SELECT 1 AS x FROM famadm WHERE dev=?',dev).first()?dev:null;}
/* ctx: the answer does not wait for a push or a mail; they never fail the request */
const daCtx=new WeakMap();/* request -> its ctx, for famDev, which has only the request */
const daBg=(ctx,p)=>{p=Promise.resolve(p).catch(()=>{});if(ctx&&ctx.waitUntil){ctx.waitUntil(p);return null;}return p;};
const daSig=()=>typeof AbortSignal!=='undefined'&&AbortSignal.timeout?AbortSignal.timeout(5000):undefined;

/* ---------- mail ---------- */
async function daMail(env,origin,kind,lines){if(!env.RESEND_KEY||!env.ALERT_EMAIL||!env.DB)return true;await dbInit(env);
 const day=new Date().toISOString().slice(0,10),k='fam_mail_'+kind,again='again '+new Date().toISOString().slice(0,13);
 if(kind!=='new'&&!daN(await daQ(env,'INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE meta.v<>excluded.v AND meta.v<>?',k,day,again).run()))return false;
 let st='0';
 for(let i=0;i<2&&st!=='ok';i++)try{const r=await fetch('https://api.resend.com/emails',{method:'POST',headers:{authorization:'Bearer '+env.RESEND_KEY,'content-type':'application/json'},signal:daSig(),
  body:JSON.stringify({from:'onboarding@resend.dev',to:[env.ALERT_EMAIL],subject:{new:'מכשיר חדש חובר למשחק',tries:'הרבה ניסיונות חיבור למשחק',geo:'מכשיר מחובר נכנס ממדינה אחרת'}[kind],
   text:lines.concat('','הרשימה, וכפתור ניתוק לכל מכשיר: '+origin+'/pair').join('\n')})});st=r.ok?'ok':String(r.status);}catch(e){}
 if(st==='ok')return true;
 await dbPut(env,'fam_mail_bad',Date.now());/* the parent's page says for a week that a mail was not sent */
 if(kind!=='new')await daQ(env,'UPDATE meta SET v=? WHERE k=?',again,k).run();}/* not sent: tried again in another hour, not with every request */

const daNewMail=(env,origin,kind,cc,how)=>daMail(env,origin,'new',['מכשיר חדש חובר: '+kind+(cc?' ('+cc+')':''),how,'אם זה לא היית אתה, נתק אותו.']);
const daTryMail=(env,origin)=>daMail(env,origin,'tries',['היו הרבה ניסיונות חיבור שלא הצליחו.','אם זה לא היית אתה, אין צורך לאשר כלום.']);
/* after a wrong family code or a refused caller (famPair) */
async function daTries(env,origin){const r=await daQ(env,'SELECT count(*) AS n FROM famtry WHERE at>?',Date.now()-36e5).first();if(r&&+r.n>=DA_TRIES)await daTryMail(env,origin);}
/* every request of a connected device; a country this worker already looked up is not asked again for an hour. The first country is only noted. A mail that was not sent
   takes the note back, so a later request tries again */
const daGeo=new Map();
async function daSeen(req,env,dev){const cc=daCc(req),g=dev+cc,now=Date.now();if(!cc||now-(daGeo.get(g)||0)<36e5)return;if(daGeo.size>500)daGeo.clear();daGeo.set(g,now);await daInit(env);
 const had=await daQ(env,'SELECT count(*) AS n FROM famgeo WHERE dev=?',dev).first();
 if(!daN(await daQ(env,'INSERT OR IGNORE INTO famgeo(dev,cc,at) VALUES(?,?,?)',dev,cc,Date.now()).run())||!+had.n)return;
 const d=await daQ(env,'SELECT label FROM famdev WHERE dev=?',dev).first();
 if(!(await daMail(env,new URL(req.url).origin,'geo',['המכשיר "'+(d&&d.label||'')+'" נכנס ממדינה שלא נכנס ממנה קודם: '+cc])))await daQ(env,'DELETE FROM famgeo WHERE dev=? AND cc=?',dev,cc).run();}
const daCame=async(env,dev,cc)=>{if(cc)try{await daQ(env,'INSERT OR IGNORE INTO famgeo(dev,cc,at) VALUES(?,?,?)',dev,cc,Date.now()).run();}catch(e){}};/* only a note: never fails a connection */

/* ---------- push ---------- */
/* every parent's device; limited in number however many requests arrive (the request itself still shows on the parent's page) */
async function daPush(env,origin,id){if(!env.VAPID_PUBLIC_KEY||!env.VAPID_PRIVATE_KEY)return;const now=Date.now();
 if(!daN(await daQ(env,'UPDATE famask SET pushed=?1 WHERE id=?2 AND (SELECT count(*) FROM famask WHERE pushed>?3)<?4 AND (SELECT count(*) FROM famask WHERE pushed>?5)<?6',now,id,now-36e5,DA_MAX.push,now-864e5,DA_MAX.pushDay).run()))return;
 const L=(await daQ(env,'SELECT a.dev,a.ep FROM famadm a JOIN famdev d ON d.dev=a.dev WHERE a.ep IS NOT NULL').all()).results||[];
 await Promise.all(L.filter(x=>ppEp(x.ep)).map(async x=>{try{const r=await fetch(x.ep,{method:'POST',headers:{authorization:await ppVapid(env,x.ep,origin),ttl:'300',urgency:'high','content-length':'0'},signal:daSig()});
  if(r.status===404||r.status===410)await daQ(env,'UPDATE famadm SET ep=NULL WHERE dev=? AND ep=?',x.dev,x.ep).run();}catch(e){}}));}
/* for the service worker (parentPush, /api/pp/pending): the newest open request, only to a parent's device */
async function daPending(req,env){if(!env.DB||!env.FAMILY_SIGN||!(await daParent(req,env)))return null;
 const r=await daQ(env,"SELECT num,kind,at FROM famask WHERE st='new' AND at>? ORDER BY at DESC LIMIT 1",Date.now()-DA_OPEN).first();
 return r?{at:r.at,dv:{t:'מכשיר חדש מבקש להתחבר',x:r.kind+', מספר '+r.num}}:null;}

/* ---------- the routes ---------- */
const daAskOf=req=>{const m=/(?:^|;\s*)__Host-ask=([a-f0-9]{32})\.([a-f0-9]{64})(?:;|$)/.exec(req.headers.get('cookie')||'');return m?{id:m[1],k:m[2]}:null;};
const daCookie=(v,age)=>'__Host-ask='+v+'; Max-Age='+age+'; Path=/; Secure; HttpOnly; SameSite=Strict';
const daHd=(...c)=>{const h=new Headers(JH);for(const x of c)h.append('set-cookie',x);return h;};
/* the approved device goes into the list at once, so it can be disconnected also before it picked up its answer; off (a disconnect) is never undone by it */
async function daMake(env,origin,id,ctx){const r=await daQ(env,"INSERT OR IGNORE INTO famdev(dev,label,paired,seen) SELECT dev,kind,?2,?2 FROM famask WHERE id=?1 AND st='ok' RETURNING dev,label",id,Date.now()).first();if(!r)return;
 const a=await daQ(env,'SELECT cc FROM famask WHERE id=?',id).first().catch(()=>null),cc=a&&a.cc||'';await daBg(ctx,daCame(env,r.dev,cc).then(()=>daNewMail(env,origin,r.label,cc,'אושר במכשיר של הורה.')));}
/* this browser's own request */
async function daMine(req,env){const a=daAskOf(req);if(!a)return null;return daQ(env,'SELECT id,num,kind,cc,at,st,dev FROM famask WHERE id=? AND k=? AND at>?',a.id,await sha(a.k),Date.now()-DA_CLAIM).first();}
const daLeft=r=>Math.max(0,Math.ceil((r.at+DA_OPEN-Date.now())/1000));
async function devApi(req,env,u,ctx){const p=u.pathname,now=Date.now();
 if(!env.DB||!env.FAMILY_SIGN)return J({error:'not ready'},503);await daInit(env);
 if(p==='/api/dev'){if(req.method!=='GET')return J({error:'method'},405);
  const dev=await famDev(req,env),par=dev&&await daParent(req,env),mine=dev?null:await daMine(req,env);
  const o={on:!!dev,parent:!!par,ready:!!(await daQ(env,'SELECT 1 AS x FROM famadm a JOIN famdev d ON d.dev=a.dev LIMIT 1').first()),ask:mine&&(mine.st==='ok'||(mine.st==='new'&&daLeft(mine)>0))?{num:mine.num,left:daLeft(mine)}:null};
  if(par){o.asks=(await daQ(env,"SELECT id,num,kind,cc,at FROM famask WHERE st='new' AND at>? ORDER BY at",now-DA_OPEN).all()).results||[];
   o.asks=o.asks.map(x=>({id:x.id,num:x.num,kind:x.kind,cc:x.cc,left:daLeft(x)}));
   o.devs=((await daQ(env,'SELECT d.dev,d.label,d.paired,d.seen,a.dev AS adm,a.ep FROM famdev d LEFT JOIN famadm a ON a.dev=d.dev ORDER BY d.seen DESC').all()).results||[]).map(x=>{if(x.dev===par)o.push=!!x.ep;return {dev:x.dev,label:x.label,paired:x.paired,seen:x.seen,parent:!!x.adm,me:x.dev===par};});
   const m=await daQ(env,"SELECT v FROM meta WHERE k='fam_mail_bad'").first();o.mail=m&&now-m.v<6048e5?+m.v:0;}
  return J(o);}
 if(!/^\/api\/dev\/(ask|poll|answer|off|sub)$/.test(p))return J({error:'not found'},404);
 if(req.method!=='POST')return J({error:'method'},405);if(req.headers.get('origin')!==u.origin)return J({error:'origin'},403);
 if(p==='/api/dev/ask'){if(await famDev(req,env))return J({error:'connected'},409);
  if(!(await daQ(env,'SELECT 1 AS x FROM famadm a JOIN famdev d ON d.dev=a.dev LIMIT 1').first()))return J({error:'no parent'},409);
  const old=await daMine(req,env);if(old&&old.st==='new'&&daLeft(old)>0)return J({num:old.num,left:daLeft(old)});
  await daQ(env,'DELETE FROM famask WHERE at<?',now-864e5).run();
  const id=daHex(16),k=daHex(32),who=(await sha('ask|'+daNet(req))).slice(0,16),M=DA_MAX,kind=daKind(req);
  /* one statement counts and stores, so requests sent at the same moment cannot pass the limits together; the number is not one that waits already */
  const num=await daQ(env,`INSERT INTO famask(id,k,num,kind,cc,who,at,st,dev) SELECT ?1,?2,n.num,?3,?4,?5,?6,'new',?7 FROM
   (WITH RECURSIVE c(num) AS (SELECT 10 UNION ALL SELECT num+1 FROM c WHERE num<99) SELECT num FROM c WHERE num NOT IN (SELECT num FROM famask WHERE at>?8) ORDER BY random() LIMIT 1) n
   WHERE (SELECT count(*) FROM famask WHERE who=?5 AND at>?9)<?10 AND (SELECT count(*) FROM famask WHERE who=?5 AND st='new' AND at>?8)<?11
   AND NOT EXISTS(SELECT 1 FROM famask WHERE who=?5 AND st='no' AND at>?9) AND (SELECT count(*) FROM famask WHERE st='new' AND at>?8)<?12 AND (SELECT count(*) FROM famask WHERE at>?9)<?13 RETURNING num`,
   id,await sha(k),kind,daCc(req),who,now,daHex(16),now-DA_OPEN,now-36e5,M.who,M.whoOpen,M.open,M.all).first();
  if(!num){const c=await daQ(env,'SELECT count(*) AS n,sum(who=?) AS w FROM famask WHERE at>?',who,now-36e5).first();if(+c.n>=M.all||+c.w>=M.who)await daBg(ctx,daTryMail(env,u.origin));return J({error:'later'},429);}
  await daBg(ctx,daPush(env,u.origin,id));
  return new Response(JSON.stringify({num:num.num,left:DA_OPEN/1000}),{headers:daHd(daCookie(id+'.'+k,DA_CLAIM/1000))});}
 if(p==='/api/dev/poll'){const on=!!(await famDev(req,env)),r=on?null:await daMine(req,env),end=st=>new Response(JSON.stringify({st}),{headers:daHd(daCookie('',0))});
  if(on)return end('ok');/* connected already (another tab, or the code): keeps its own cookie */if(!r)return end('old');if(r.st==='new')return daLeft(r)>0?J({st:'new',num:r.num,left:daLeft(r)}):end('old');if(r.st==='no')return end('no');
  /* approved: the device row was named when it asked, so an answer that was lost on the way is given again, and a device disconnected meanwhile stays disconnected */
  if(r.st==='ok')await daMake(env,u.origin,r.id,ctx);/* normally there since the answer */
  if(!(await daQ(env,'SELECT 1 AS x FROM famdev WHERE dev=?',r.dev).first()))return end('old');
  return new Response('{"st":"ok"}',{headers:daHd(await famCookie(env,r.dev),daCookie('',0))});}
 /* from here: a parent's device only */
 const par=await daParent(req,env);if(!par)return J({error:'parent'},403);
 let b=null;try{b=await req.json();}catch(e){}if(!b||typeof b!=='object')return J({error:'bad request'},400);
 if(p==='/api/dev/answer'){if(typeof b.ok!=='boolean'||typeof b.id!=='string')return J({error:'bad request'},400);
  if(!daN(await daQ(env,"UPDATE famask SET st=? WHERE id=? AND st='new' AND at>? AND EXISTS(SELECT 1 FROM famadm a JOIN famdev d ON d.dev=a.dev WHERE a.dev=?)",b.ok?'ok':'no',b.id,now-DA_OPEN,par).run()))return J({error:'gone'},409);
  if(b.ok)await daMake(env,u.origin,b.id,ctx);else{const n=await daQ(env,"SELECT count(*) AS n FROM famask WHERE st='no' AND at>?",now-864e5).first();if(+n.n>=DA_NO)await daBg(ctx,daTryMail(env,u.origin));}
  return J({ok:true});}
 if(p==='/api/dev/off'){const d=typeof b.dev==='string'?b.dev:'';if(d===par)return J({error:'this device'},409);
  const S=q=>daQ(env,q,d).run(),a=await daQ(env,'SELECT ep FROM famadm WHERE dev=?',d).first();await S("UPDATE famask SET st='off' WHERE dev=?");await S('DELETE FROM famadm WHERE dev=?');await S('DELETE FROM famgeo WHERE dev=?');
  const n=daN(await S('DELETE FROM famdev WHERE dev=?'));await ppDrop(env,d,a&&a.ep).catch(()=>{});/* a lost phone gets no lock request either; a failure here never stops the disconnect */return n?J({ok:true}):J({error:'not found'},404);}
 const ep=String(b.endpoint||'');if(ep.length>500||!ppEp(ep))return J({error:'bad endpoint'},400);
 await daQ(env,'UPDATE famadm SET ep=NULL WHERE ep=? AND dev<>?',ep,par).run();await daQ(env,'UPDATE famadm SET ep=? WHERE dev=?',ep,par).run();return J({ok:true});}
