/* #1614 Family devices. A parent connects each device once on /pair with the family code (secret FAMILY_CODE); the device then carries a
   signed cookie __Host-fam=v1.<device>.<HMAC(FAMILY_SIGN, v1.<device>)> (HttpOnly: page script never sees it), sent with every family save.
   The family save lives in its own table famsave (it follows saves until the switch is on). meta fam_enforce: '1' = only connected devices read or write the
   family save, the play log and the sync reports; otherwise every device works as before and the save is also written to saves (the way back).
   Tables famsave(id,data,updated), famdev(dev,label,paired,seen), famtry(k,at) (pairing tries, for the hourly limit), famuse (devices in use, famUse); meta fam_enforce, fam_enforce_at,
   fam_anon (last family write from a device that is not connected), fam_copy (size of the last copy from saves). */
const FAM_AGE=34560000;let famReady=false;
async function famInit(env){if(famReady||!env.DB||!env.DB.exec)return;await dbInit(env);
 try{await env.DB.exec("CREATE TABLE IF NOT EXISTS famsave(id TEXT PRIMARY KEY,data TEXT,updated INTEGER);CREATE TABLE IF NOT EXISTS famdev(dev TEXT PRIMARY KEY,label TEXT,paired INTEGER,seen INTEGER);CREATE TABLE IF NOT EXISTS famtry(k TEXT,at INTEGER);CREATE TABLE IF NOT EXISTS famuse(dev TEXT PRIMARY KEY,kind TEXT,ua TEXT,ok INTEGER,seen INTEGER);");}catch(e){return;}famReady=true;}/* #6120 refused setup: see dbInit */
const famHex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');
async function famSig(env,dev){const k=await crypto.subtle.importKey('raw',new TextEncoder().encode(String(env.FAMILY_SIGN)),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 return famHex(await crypto.subtle.sign('HMAC',k,new TextEncoder().encode('v1.'+dev)));}
async function famCookie(env,dev){return '__Host-fam=v1.'+dev+'.'+(await famSig(env,dev))+'; Max-Age='+FAM_AGE+'; Path=/; Secure; HttpOnly; SameSite=Strict';}
/* -> the device id of a connected device (valid signature and still in famdev), else null. #6120 a failed lookup throws (the routes answer 503 and the game tries
   again): null would tell a connected device it is not connected, and it would stop syncing. The last-seen time is only a note: a refused write changes nothing */
async function famDev(req,env){if(!env.FAMILY_SIGN||!env.DB)return null;
 const m=/(?:^|;\s*)__Host-fam=v1\.([a-f0-9]{32})\.([a-f0-9]{64})(?:;|$)/.exec(req.headers.get('cookie')||'');if(!m)return null;
 if((await sha(await famSig(env,m[1])))!==(await sha(m[2])))return null;
 await famInit(env);const r=await env.DB.prepare('SELECT seen FROM famdev WHERE dev=?').bind(m[1]).first();if(!r)return null;
  const now=Date.now();if(now-(+r.seen||0)>36e5)try{await env.DB.prepare('UPDATE famdev SET seen=? WHERE dev=?').bind(now,m[1]).run();}catch(e){}await daBg(daCtx.get(req),daSeen(req,env,m[1]));return m[1];}
/* #6257 which devices use the family save (switch off): a game page names itself in x-game-dev (<random id>.<kind>, the server copy: server); a page from before
   that is noted on upload by its paired device ID or, when anonymous, by browser. An anonymous browser note can represent another device, so keep it when a device
   connects. ok=1 = a connected device whose upload is stored (what it held is up;
   the server copy only reads, so its connected read counts). Written only when it changes, else once an hour; a refused note never fails the request. */
async function famUse(req,env,dev){if(!env.DB)return;try{await famInit(env);const m=/^([a-z0-9]{4,24})(?:\.(phone|tablet|desktop))?$/.exec(req.headers.get('x-game-dev')||''),put=req.method==='PUT';
 if(!put&&(!m||(dev&&m[1]!=='server')))return;
 const ua=(await sha(req.headers.get('user-agent')||'')).slice(0,12);
 const key=m?m[1]:dev?'paired:'+dev:'ua:'+ua;
 await env.DB.prepare('INSERT INTO famuse(dev,kind,ua,ok,seen) VALUES(?,?,?,?,?) ON CONFLICT(dev) DO UPDATE SET kind=excluded.kind,ok=excluded.ok,seen=excluded.seen WHERE famuse.ok<>excluded.ok OR famuse.seen<excluded.seen-3600000')
  .bind(key,m&&m[2]||'',ua,dev?1:0,Date.now()).run();}catch(e){}}
/* #6120 the switch cannot be read: throws, so nothing is served (503), and no device is told that it is not connected */
async function famEnforced(env){if(!env.DB)return false;await dbInit(env);const r=await env.DB.prepare('SELECT v FROM meta WHERE k=?').bind('fam_enforce').first();return !!r&&r.v==='1';}
async function famEver(env){const r=await env.DB.prepare('SELECT v FROM meta WHERE k=?').bind('fam_enforce_at').first();return !!(r&&r.v);}
async function famOk(req,env){return !(await famEnforced(env))||!!(await famDev(req,env));}
/* The family save. Until the switch was first turned on (meta fam_enforce_at, written by the owner's script): saves stays the family save
   (old deployments still write there) and famsave follows it (a differing famsave is replaced; the history trigger keeps the replaced
   version). From then on famsave is the family save, also when the switch is turned off again. Switch off: writes go to saves, then famsave;
   switch on: famsave only.
   #6143 any other id (the connector's TEST save) is not the family save: it stays in saves, where the TEST page reads and writes it (api below), whatever the switch says. */
async function famRead(env,enf,fid=MCP_FAM){if(!env.DB||fid!==MCP_FAM)return kvGet(env,fid);await famInit(env);
 const r=await env.DB.prepare('SELECT data FROM famsave WHERE id=?').bind(fid).first(),cur=r?r.data:null;
 if(cur!=null&&(enf||await famEver(env)))return cur;
 const old=await kvGet(env,fid);if(old==null)return cur;
 if(old!==cur)try{await env.DB.prepare('INSERT INTO famsave(id,data,updated) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated=excluded.updated').bind(fid,old,Date.now()).run();
  await dbPut(env,'fam_copy','ok '+old.length);}catch(e){}/* #6120 a refused copy never fails the read: the save is in hand, the next read copies again */
 return old;}
async function famWrite(env,t,enf,fid=MCP_FAM){if(!env.DB)return kvPut(env,fid,t);await famInit(env);if(!enf)await dbPut(env,fid,t);
 await env.DB.prepare('INSERT INTO famsave(id,data,updated) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated=excluded.updated').bind(fid,t,Date.now()).run();}
/* #6120 stores t only while the family save is still cur (the text famRead gave), in one statement: false = another request stored a save in between and nothing
   was written, so no write lands on a version it has not seen. The table that famRead takes as the family save decides; the other one (switch off) only
   follows it, so a refused copy there does not fail a save that is stored. */
async function famSwap(env,cur,t,enf,fid=MCP_FAM){if(!env.DB){await kvPut(env,fid,t);return true;}await famInit(env);
 const fam=fid===MCP_FAM,T=fam&&(enf||await famEver(env))?'famsave':'saves',ins=x=>'INSERT INTO '+x+'(id,data,updated) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated=excluded.updated',now=Date.now();
 if(!(await env.DB.prepare(ins(T)+' WHERE '+T+'.data IS ? RETURNING id').bind(fid,t,now,cur).first()))return false;
 if(fam&&!enf)try{await env.DB.prepare(ins(T==='saves'?'famsave':'saves')).bind(fid,t,now).run();}catch(e){}
 return true;}
/* #1681 an old page (no per-field stamps ft) never replaces a copy that has them: its change stays on its device and is merged after it reloads */
function famStale(o,cur){if(o.ft&&typeof o.ft==='object')return false;let c=null;try{c=JSON.parse(cur);}catch(e){}return !!(c&&c.ft&&typeof c.ft==='object');}
const famOld=()=>J({error:'old build',why:'upload without field stamps over a copy with them'},409);
/* #4474 a restored save carries a restore stamp (rst, ms). An upload with an older stamp (a device that still holds the newer save) never replaces it:
   409, the device pulls (the game adopts the restored save) and uploads again */
function famRestored(o,cur){let c=null;try{c=JSON.parse(cur);}catch(e){}return !!c&&(+c.rst||0)>(+o.rst||0);}
/* #5772 only the restore route raises the stamp, and it picks the value itself: an upload with a higher one is refused and changes nothing, so no upload can shut the other
   devices out. A device that replaced its save (a backup import, a full reset) sends it to that route: famRef.set in core.html */
const famRst=cur=>{try{return +JSON.parse(cur).rst||0;}catch(e){return 0;}};
const famRaise=()=>J({error:'stamp',why:'only a restore raises the restore stamp'},409);
const famGone=()=>J({error:'restored',why:'upload older than a restore of the family save'},409);
/* #6120 an upload whose settings are older than the stored ones was made before a newer settings change (a pause or message of the connector): 409, the device
   pulls, merges and uploads again. A copy with a newer restore stamp (a backup import, #4492) replaces the whole save, its settings too. */
function famOldSet(o,cur){let c=null;try{c=JSON.parse(cur);}catch(e){}return !!(c&&c.set)&&(+c.setT||0)>(+o.setT||0)&&(+c.rst||0)>=(+o.rst||0);}
const famChanged=()=>J({error:'changed',why:'the family save changed after this device read it'},409);
function famBody(t){if(t.length>300000)return J({error:'too big'},413);try{const o=JSON.parse(t);if(!o||typeof o!=='object'||o.v!==4)throw 0;return o;}catch(e){return J({error:'bad json'},400);}}
/* #5772 test saves are small and do not stay: at most SMOKE_MAX characters each, the newest SMOKE_KEEP, for a day; no earlier versions of them are kept (save_hist is for
   the family save). Any other row of saves is never touched here. */
const SMOKE_MAX=40000,SMOKE_KEEP=200;let smokeAt=0;
async function smokeTidy(env,id){if(!env.DB)return;try{await env.DB.prepare("DELETE FROM save_hist WHERE src='saves' AND id=?").bind(id).run();
 const n=await env.DB.prepare('SELECT count(*) AS n FROM saves').first(),now=Date.now();if((+n.n||0)<=SMOKE_KEEP&&now-smokeAt<36e5)return;smokeAt=now;
 const is="id NOT IN (?1,?2) AND CASE WHEN json_valid(data) THEN json_extract(data,'$.smoke') END IS NOT NULL";
 const gone=((await env.DB.prepare('DELETE FROM saves WHERE '+is+' AND (updated<?3 OR id NOT IN (SELECT id FROM saves WHERE '+is+' ORDER BY updated DESC,id LIMIT ?4)) RETURNING id').bind(MCP_FAM,MCP_TEST_FAM,now-864e5,SMOKE_KEEP).all()).results||[]).map(x=>x.id);
 if(gone.length)await env.DB.prepare("DELETE FROM save_hist WHERE src='saves' AND id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(gone)).run();}catch(e){}}
/* /api/save/<id>: the family save (MCP_FAM) by the rules above; any other id is a test save of the live checks and the tour (marked smoke),
   or an old per-device save that a device reads once to merge it */
/* #6867 the family save is served on the main address only: the address of a single deployment (<id>.oren-game.pages.dev) answers 403. Same rule as ONE_DEPLOY in core.html */
const oneDeploy=u=>/^(?!pr-\d+\.)[^.]+\.oren-game\.pages\.dev$/.test(u.hostname),famAway=()=>J({error:'address',why:'the family save is served on the main address only'},403);
async function api(req,env,id,u){if(!/^[a-f0-9]{32}$/.test(id))return J({error:'bad id'},400);
 if(id===MCP_FAM&&oneDeploy(u))return famAway();
 const enf=await famEnforced(env),dev=await famDev(req,env);
 if(id===MCP_FAM){if(enf&&!dev)return J({error:'device'},401);
  const hd=Object.assign({},JH);if(env.FAMILY_SIGN&&env.DB)hd['x-fam-dev']=dev?'1':'0';if(dev)hd['set-cookie']=await famCookie(env,dev);
  if(req.method==='GET'){const v=await famRead(env,enf);if(!enf)await famUse(req,env,dev);const sf=await sfGet(env,MCP_FAM);if(sf)hd['x-sync-fail']=String(sf);return new Response(v||'{}',{status:v?200:404,headers:hd});}
  if(req.method==='PUT'){if(req.headers.get('origin')!==u.origin)return J({error:'origin'},403);
   let t=await req.text();const o=famBody(t),now=Date.now();if(o instanceof Response)return o;
   if(+o.upT>now){o.upT=now;t=JSON.stringify(o);}/* #6121 the upload time of a device clock set ahead: server time, like the failure time (sfPut) it is compared with */
   try{const cur=await famRead(env,enf);if(famRestored(o,cur))return famGone();if(famStale(o,cur))return famOld();if(cur!=null&&(+o.rst||0)>famRst(cur))return famRaise();if(famOldSet(o,cur)||!(await famSwap(env,cur,t,enf)))return famChanged();}catch(e){return J({error:'store',why:String(e&&e.message||e).slice(0,200)},503);}/* e.g. the daily write limit: the game shows the real reason (#129) */
   if(!dev&&env.DB)try{await dbPut(env,'fam_anon',Date.now());}catch(e){}
   if(!enf)await famUse(req,env,dev);
   return new Response('{"ok":true}',{headers:hd});}
  if(req.method==='DELETE')return J({error:'only smoke saves'},403);
  return J({error:'method'},405);}
 if(req.method==='GET'){const v=await kvGet(env,id);let o=null;try{o=JSON.parse(v);}catch(e){}
  if(v!=null&&enf&&!dev&&!(o&&o.smoke))return J({error:'device'},401);return new Response(v||'{}',{status:v!=null?200:404,headers:JH});}
 if(req.method==='PUT'){const t=await req.text(),o=famBody(t);if(o instanceof Response)return o;if(!o.smoke)return J({error:'only smoke saves'},403);if(t.length>SMOKE_MAX)return J({error:'too big'},413);
  try{if(famStale(o,await kvGet(env,id)))return famOld();await kvPut(env,id,t);await smokeTidy(env,id);}catch(e){return J({error:'store',why:String(e&&e.message||e).slice(0,200)},503);}return new Response('{"ok":true}',{headers:JH});}
 if(req.method==='DELETE'){/* live smoke check (#150) cleans up its test save; only a save marked smoke can be removed */
  let o=null;try{o=JSON.parse(await kvGet(env,id));}catch(e){}if(!o||!o.smoke)return J({error:'only smoke saves'},403);
  if(env.DB){await dbInit(env);await env.DB.prepare('DELETE FROM saves WHERE id=?').bind(id).run();await smokeTidy(env,id);}if(env.SAVES.delete)await env.SAVES.delete(id);
  return J({ok:true});}
 return J({error:'method'},405);}
/* POST /api/pair {code,label,parent}: the right family code connects this browser (new device row + cookie); parent:true makes it a parent's device (devask_part.js), also
   when it is connected already: then its row stays. At most 10 wrong codes an hour per
   caller and 100 an hour in all; the limit only stops new connections, never a connected device. */
async function famPair(req,env,u,ctx){if(req.method!=='POST')return J({error:'method'},405);
 if(req.headers.get('origin')!==u.origin)return J({error:'origin'},403);
 if(!env.DB||!env.FAMILY_CODE||!env.FAMILY_SIGN)return J({error:'not ready'},503);
 let o=null;try{o=await req.json();}catch(e){}
 const code=String(o&&o.code||'').replace(/\D/g,''),label=String(o&&o.label||'').replace(/[\u0000-\u001f<>&"']/g,'').trim().slice(0,24)||'device';
 await famInit(env);const now=Date.now(),who=(await sha('pair|'+daNet(req))).slice(0,16);
 /* #5772 one statement counts and takes the try before the code is compared, so tries sent at the same moment cannot pass the limit together; a right code gives its try back */
 const T=await env.DB.prepare('INSERT INTO famtry(k,at) SELECT ?1,?2 WHERE (SELECT count(*) FROM famtry WHERE at>?3 AND k=?1)<10 AND (SELECT count(*) FROM famtry WHERE at>?3)<100').bind(who,now,now-36e5).run();
 if(!(T&&T.meta&&T.meta.changes>0)){await daBg(ctx,daTries(env,u.origin));return J({error:'later'},429);}
 if(!code||(await sha(code))!==(await sha(String(env.FAMILY_CODE).replace(/\D/g,'')))){
  await env.DB.prepare('DELETE FROM famtry WHERE at<?').bind(now-36e5).run();await daBg(ctx,daTries(env,u.origin));
  return J({error:'code'},403);}
 await env.DB.prepare('DELETE FROM famtry WHERE rowid=(SELECT rowid FROM famtry WHERE k=? AND at=? LIMIT 1)').bind(who,now).run();
 const par=!!(o&&o.parent===true),had=await famDev(req,env),dev=had||famHex(crypto.getRandomValues(new Uint8Array(16)));await daInit(env);
 if(!had)await env.DB.prepare('INSERT INTO famdev(dev,label,paired,seen) VALUES(?,?,?,?)').bind(dev,label,now,now).run();
 const up=par&&daN(await daQ(env,'INSERT OR IGNORE INTO famadm(dev,at) VALUES(?,?)',dev,now).run())>0;
 await daCame(env,dev,daCc(req));/* its own waiting request is over: it must not replace this connection */const ask=await daMine(req,env).catch(()=>null);if(ask)await daQ(env,"UPDATE famask SET st='off' WHERE id=? AND st='new'",ask.id).run().catch(()=>{});
 if(!had||up)await daBg(ctx,daNewMail(env,u.origin,daKind(req),daCc(req),par?'חובר בקוד המשפחה, כמכשיר של הורה.':'חובר בקוד המשפחה.'));
 return new Response('{"ok":true}',{headers:daHd(await famCookie(env,dev),daCookie('',0))});}
/* GET /pair: the parent's page, by what this device is: not connected = one button that asks (a number to compare); connected; a parent's device = answers, the list,
   notifications. The family code is folded away at the bottom. Parent-facing Hebrew, no kid screen links here. Everything from the server is written as text, never as HTML. */
const PAIR=`<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>חיבור מכשיר</title>
<style>body{font-family:system-ui,Arial;margin:0;padding:16px;background:#f6f2e8;color:#222;font-size:17px}main{max-width:420px;margin:auto}h1{font-size:22px}h2{font-size:19px;margin:24px 0 8px}[hidden]{display:none!important}label{display:block;margin:14px 0 4px}#c,select{width:100%;box-sizing:border-box;font-size:20px;padding:10px;border:1px solid #bbb;border-radius:10px;background:#fff}#c{letter-spacing:3px;direction:ltr;text-align:center}button{margin-top:12px;width:100%;font-size:20px;border:0;border-radius:12px;background:#2f7fb3;color:#fff;padding:12px;cursor:pointer}button.q{background:#fff;color:#222;border:1px solid #bbb}button:disabled{opacity:.6}.num{font-size:72px;font-weight:700;text-align:center;letter-spacing:4px;margin:8px 0}.box{background:#fff;border-radius:12px;padding:14px;margin:10px 0}.box p{margin:4px 0}.row{display:flex;align-items:center;gap:10px}.row>div{flex:1}.row button{width:auto;margin:0;font-size:16px;padding:10px 14px}.s{color:#555;font-size:15px}.ck{display:flex;gap:10px;align-items:flex-start}.ck input{width:24px;height:24px;flex:none;margin:0}details{margin-top:28px}summary{cursor:pointer;padding:8px 0}#m{min-height:24px}#bk{font-size:16px;color:#22658f}</style>
<main><h1 id="h">חיבור המכשיר למשחק</h1>
<section id="new" hidden><p id="np">לוחצים על הכפתור, ומאשרים בטלפון של ההורה.</p><button id="ask">חיבור המכשיר</button></section>
<section id="wait" hidden><p>המספר של המכשיר הזה:</p><div class="num" id="num"></div><p>בטלפון של ההורה: בודקים שמופיע אותו מספר, ולוחצים "אישור". אם לא הגיעה התראה, פותחים שם את הדף הזה.</p></section>
<section id="on" hidden><p>המכשיר הזה מחובר.</p></section>
<section id="par" hidden><div id="asks"></div><button id="push" class="q" hidden>קבלת התראה כשמכשיר מבקש להתחבר</button><h2>המכשירים המחוברים</h2><div id="devs"></div><p class="s" id="mail" hidden></p></section>
<p id="m" role="status"></p>
<details id="code"><summary>יש לי את קוד המשפחה</summary><form id="f"><label for="c">קוד המשפחה</label><input id="c" inputmode="numeric" autocomplete="off" required>
<div id="nw"><label for="n">שם המכשיר</label><select id="n"><option>טאבלט</option><option>מחשב</option><option>טלפון</option><option>מכשיר אחר</option></select></div>
<label class="ck"><input type="checkbox" id="p"><span>זה מכשיר של הורה: הוא מאשר ומנתק מכשירים. לא לסמן במכשיר של ילדים.</span></label>
<button>חיבור</button></form></details><p><a id="bk" href="/">חזרה למשחק</a></p></main>
<script>const $=x=>document.getElementById(x),say=t=>{$('m').textContent=t;};let S={},timer=0,turn=0,vk=null;
const post=async(p,b)=>{try{return await fetch(p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b||{})});}catch(e){return null;}};
const el=(t,x,c)=>{const e=document.createElement(t);if(x)e.textContent=x;if(c)e.className=c;return e;};
const land=c=>{try{return new Intl.DisplayNames(['he'],{type:'region'}).of(c);}catch(e){return c;}};
const when=t=>new Date(t).toLocaleString('he-IL',{dateStyle:'short',timeStyle:'short'});
const show=id=>{for(const x of ['new','wait','on','par'])$(x).hidden=x!==id;};
const again=(f,ms)=>{clearTimeout(timer);timer=setTimeout(f,ms);};
const done=()=>{say('המכשיר מחובר. המשחק נפתח...');setTimeout(()=>{location.href='/';},1200);};
const wait=n=>{show('wait');$('num').textContent=n;again(poll,3000);};
async function poll(){const me=turn,r=await post('/api/dev/poll');if(me!==turn)return;let j=null;try{j=r&&r.ok&&await r.json();}catch(e){}
if(!j)return again(poll,5000);if(j.st==='new')return wait(j.num);if(j.st==='ok'){clearTimeout(timer);return done();}
show('new');say(j.st==='no'?'הבקשה לא אושרה.':'הזמן עבר. אפשר לבקש שוב.');}
$('ask').onclick=async()=>{const b=$('ask');b.disabled=true;say('');const r=await post('/api/dev/ask');b.disabled=false;
if(r&&r.ok){const j=await r.json();return wait(j.num);}
if(r&&r.status===409)return load();say(!r?'אין חיבור לאינטרנט. נסו שוב.':r.status===429?'יותר מדי בקשות. נסו שוב מאוחר יותר, או עם קוד המשפחה.':'החיבור עוד לא זמין.');};
const act=async(b,p,o,bad)=>{b.disabled=true;const r=await post(p,o);say(!r?'אין חיבור לאינטרנט. בודקים ברשימה אם זה נשמר.':r.ok?'':bad);drawn='';await load();};
let drawn='';function parent(){const k=JSON.stringify([S.asks.map(a=>a.id),S.devs]);$('mail').hidden=!S.mail;$('mail').textContent='אימייל מ-'+when(S.mail)+' לא נשלח.';pushLook();if(k===drawn)return;drawn=k;const A=$('asks'),D=$('devs');A.textContent='';D.textContent='';
for(const a of S.asks){const x=el('div','','box ask');x.append(el('p',a.kind+' מבקש להתחבר'+(a.cc?' ('+land(a.cc)+')':'')),el('div',a.num,'num'),el('p','לאשר רק אם המספר הזה מופיע עכשיו על המכשיר החדש.'));
const y=el('button','אישור'),n=el('button','לא לאשר','q');y.onclick=()=>{if(!y.sure){y.sure=1;y.textContent='כן, על המכשיר החדש כתוב '+a.num;return;}act(y,'/api/dev/answer',{id:a.id,ok:true},'הבקשה כבר לא בתוקף.');};n.onclick=()=>act(n,'/api/dev/answer',{id:a.id,ok:false},'הבקשה כבר לא בתוקף.');x.append(y,n);A.append(x);}
for(const d of S.devs){const x=el('div','','box row'),t=el('div');t.append(el('p',d.label+(d.me?' (המכשיר הזה)':'')),el('p',(d.parent?'מכשיר של הורה. ':'')+'חובר: '+when(d.paired)+'. נראה לאחרונה: '+when(d.seen),'s'));x.append(t);
if(!d.me){const b=el('button','ניתוק','q');b.onclick=()=>{if(!b.sure){b.sure=1;b.textContent='לנתק?';setTimeout(()=>{b.sure=0;b.textContent='ניתוק';},5000);return;}act(b,'/api/dev/off',{dev:d.dev},'הניתוק לא הצליח. נסו שוב.');};x.append(b);}D.append(x);}
for(const b of A.querySelectorAll('button')){b.disabled=true;setTimeout(()=>{b.disabled=false;},600);}}/* a list that just moved takes no tap meant for the line before */
const canPush=()=>!!(navigator.serviceWorker&&window.PushManager&&window.Notification);
async function pushLook(){let sub=null;if(!vk)try{vk=(await(await fetch('/api/pp/key')).json()).key;}catch(e){}if(canPush())try{const g=await navigator.serviceWorker.getRegistration('/');sub=g&&await g.pushManager.getSubscription();}catch(e){}$('push').hidden=!canPush()||!!(S.push&&sub&&Notification.permission==='granted');}
$('push').onclick=async()=>{const b=$('push');b.disabled=true;say('');let ok=false;try{const k=vk;/* read before the tap: some browsers allow the question only right after it */
if(k&&await Notification.requestPermission()==='granted'){await navigator.serviceWorker.register('/sw.js');const g=await navigator.serviceWorker.ready,s=atob(k.replace(/-/g,'+').replace(/_/g,'/'));
const sub=await g.pushManager.getSubscription()||await g.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:Uint8Array.from(s,c=>c.charCodeAt(0))});const r=await post('/api/dev/sub',{endpoint:sub.endpoint});ok=!!(r&&r.ok);}}catch(e){}
b.disabled=false;say(ok?'התראות פועלות.':'ההתראות לא הופעלו. בודקים שההתראות מותרות לאתר הזה בהגדרות הדפדפן.');if(ok)load();};
async function load(){let r=null,j=null;clearTimeout(timer);const me=++turn;try{r=await fetch('/api/dev',{cache:'no-store'});if(r.ok)j=await r.json();}catch(e){r=null;}if(me!==turn)return;if(j)S=j;
if(!r||!r.ok){if(!S.parent){$('code').open=true;say(r?'החיבור עוד לא זמין.':'אין חיבור לאינטרנט. נסו שוב.');}return again(load,15000);}
$('h').textContent=S.parent?'המכשירים של המשפחה':'חיבור המכשיר למשחק';$('nw').hidden=S.on;$('code').hidden=S.parent;
if(S.parent){show('par');parent();again(load,10000);}else if(S.on)show('on');else if(S.ask)wait(S.ask.num);
else{show('new');$('ask').hidden=!S.ready;$('np').textContent=S.ready?'לוחצים על הכפתור, ומאשרים בטלפון של ההורה.':'קודם מחברים את הטלפון של ההורה, עם קוד המשפחה.';if(!S.ready)$('code').open=true;}}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)($('wait').hidden?load:poll)();});
$('f').onsubmit=async e=>{e.preventDefault();const par=$('p').checked;if(S.on&&!par)return say('המכשיר הזה כבר מחובר.');say('מתחבר...');turn++;clearTimeout(timer);const r=await post('/api/pair',{code:$('c').value,label:$('n').value,parent:par});
if(r&&r.ok){$('c').value='';if(par){$('code').open=false;say('');return load();}return done();}
if(!$('wait').hidden)poll();say(!r?'אין חיבור לאינטרנט. נסו שוב.':r.status===403?'הקוד לא נכון.':r.status===429?'יותר מדי ניסיונות. נסו שוב בעוד שעה.':'החיבור עוד לא זמין.');};
$('n').selectedIndex=/iPad|Android(?!.*Mobile)/.test(navigator.userAgent)?0:/Mobile/.test(navigator.userAgent)?2:1;load();</script></html>`;

/* #4474 Earlier versions of the family save (save_hist, src famsave: 0010): GET /api/savehist lists them by date (a number and a time only, never content);
   POST /api/savehist/restore {hid} keeps the current save first (a new history entry, so the restore can be undone from the same list), then makes the chosen
   version the family save with a restore stamp rst (the largest so far + at least now). Same device rule as the family save itself. {save} instead of {hid} (#5772): the
   device's own save after a backup import or a full reset, by the same steps; rstBy keeps the stamp that device had given it, so if the answer is lost the device knows its
   own save in the family copy (mergeIn in core.html). At most HIST_DAY kept versions a day (the hourly history makes 24), so restores in a loop cannot fill the database. */
const HIST_DAY=60;
async function famHist(req,env,u){if(oneDeploy(u))return famAway();if(!env.DB)return J({error:'no database'},503);if(!(await famOk(req,env)))return J({error:'device'},401);await famInit(env);
 if(u.pathname==='/api/savehist'){if(req.method!=='GET')return J({error:'method'},405);
  const r=await env.DB.prepare("SELECT hid,at FROM save_hist WHERE src='famsave' AND id=? ORDER BY at DESC,hid DESC LIMIT 60").bind(MCP_FAM).all();
  return J({list:(r.results||[]).map(x=>({h:x.hid,at:x.at}))});}
 if(u.pathname!=='/api/savehist/restore')return J({error:'not found'},404);if(req.method!=='POST')return J({error:'method'},405);
 if(req.headers.get('origin')!==u.origin)return J({error:'origin'},403);
 let b=null,o=null;try{b=await req.json();}catch(e){}
 if(b&&b.save){o=famBody(JSON.stringify(b.save));if(o instanceof Response)return o;o.rstBy=+o.rst||0;}else{
 const hid=b&&Number.isInteger(b.hid)?b.hid:0;if(!hid)return J({error:'hid'},400);
 const h=await env.DB.prepare("SELECT data FROM save_hist WHERE hid=? AND src='famsave' AND id=?").bind(hid,MCP_FAM).first();if(!h)return J({error:'not found'},404);
 try{o=JSON.parse(h.data);}catch(e){}if(!o||typeof o!=='object'||o.v!==4)return J({error:'unreadable'},422);delete o.rstBy;}
 const now=Date.now();let rst=0;
 try{const enf=await famEnforced(env),cur=await famRead(env,enf);o.rst=rst=Math.max(now,famRst(cur)+1);if(+o.upT>now)o.upT=now;/* #6121 as in the plain upload */
  if(cur!=null){/* the current save first; one statement counts and keeps it */const K=await env.DB.prepare("INSERT INTO save_hist(src,id,data,at) SELECT 'famsave',?1,?2,?3 WHERE (SELECT count(*) FROM save_hist WHERE src='famsave' AND id=?1 AND at>?4)<?5").bind(MCP_FAM,cur,now,now-864e5,HIST_DAY).run();
   if(!(K&&K.meta&&K.meta.changes>0))return J({error:'later'},429);}
  await famWrite(env,JSON.stringify(o),enf);}catch(e){return J({error:'store',why:String(e&&e.message||e).slice(0,200)},503);}
 return J({ok:true,rst});}
