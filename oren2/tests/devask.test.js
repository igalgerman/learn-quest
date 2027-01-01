// Connecting a new device with the parent's approval (cf/tools/devask_part.js): who may answer, one answer, expiry, limits, the push and the mail, disconnecting,
// a lost phone; then the page /pair on two browsers. Worker bundle + a real SQLite database with the deploy's migrations.
const L = require('./lib');
const path = require('path'), fs = require('fs'), http = require('http'), { webcrypto } = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const res = []; const ok = (n, c, i = '') => res.push((c ? 'PASS ' : 'FAIL ') + n + (i !== '' ? ' — ' + i : ''));
function fakeD1() {
  const db = new DatabaseSync(':memory:');
  const st = sql => { let a = []; return { bind(...x) { a = x; return this; },
    async run() { const r = db.prepare(sql).run(...a); return { meta: { changes: r.changes } }; },
    async all() { return { results: db.prepare(sql).all(...a) }; }, async first() { return db.prepare(sql).get(...a) || null; } }; };
  return { db, prepare: st, exec: async sql => { db.exec(sql); } };
}
const FAM = 'a0'.repeat(16), UA = { win: 'Mozilla/5.0 (Windows NT 10.0; Win64)', tab: 'Mozilla/5.0 (Linux; Android 14; SM-X200)', tel: 'Mozilla/5.0 (Linux; Android 14; Pixel) Mobile' };
(async () => {
  const m = await import(require('url').pathToFileURL(path.join(L.ROOT, 'cf', 'dist', '_worker.js')).href);
  const kp = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await webcrypto.subtle.exportKey('jwk', kp.privateKey), pub = Buffer.from(await webcrypto.subtle.exportKey('raw', kp.publicKey)).toString('base64url');
  const fresh = (x = {}) => { const DB = fakeD1(), kv = new Map();
    for (const f of fs.readdirSync(path.join(L.ROOT, 'cf', 'migrations')).filter(f => f.endsWith('.sql')).sort()) DB.exec(fs.readFileSync(path.join(L.ROOT, 'cf', 'migrations', f), 'utf8'));
    return Object.assign({ DB, SAVES: { get: async k => kv.get(k) || null, put: async (k, v) => { kv.set(k, v); }, delete: async k => { kv.delete(k); } }, FAMILY_SIGN: 'sign-' + 'k'.repeat(40),
      VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: jwk.d, RESEND_KEY: 'mail-key', ALERT_EMAIL: 'parent@example.test' }, x); };
  const sent = { push: [], mail: [] }; let mailSt = 200, pushSt = 201; const real = globalThis.fetch;
  globalThis.fetch = async (u, o = {}) => { u = String(u && u.url || u);
    if (u.startsWith('https://api.resend.com/')) { sent.mail.push(Object.assign(JSON.parse(o.body), { key: o.headers.authorization })); return new Response('{}', { status: mailSt }); }
    if (u.startsWith('https://fcm.googleapis.com/')) { sent.push.push(u); return new Response('', { status: pushSt }); }
    return real(u, o); };
  const SITE = 'https://game.test';
  /* one browser: keeps its cookies */
  const browser = (env, { ua = UA.win, ip = '1.1.1.1', cc = 'IL' } = {}) => { const jar = {}; const b = { jar, ip, cc, async go(p, body, h = {}) {
    const r = await m.default.fetch(new Request(SITE + p, { method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
      headers: Object.assign({ 'user-agent': ua, 'cf-connecting-ip': b.ip, 'cf-ipcountry': b.cc, cookie: Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ') }, body === undefined ? {} : { origin: SITE }, h) }), env);
    for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split(/=(.*)/s); if (/Max-Age=0;/.test(c)) delete jar[k]; else jar[k] = v; }
    let j = null; try { j = await r.clone().json(); } catch (e) {} return { s: r.status, j, r }; } }; return b; };
  const q = (env, s, ...a) => env.DB.db.prepare(s).get(...a), run = (env, s, ...a) => env.DB.db.prepare(s).run(...a);
  const back = (env, ms) => run(env, 'UPDATE famask SET at=at-?, pushed=pushed-?', ms, ms);

  /* connects a browser: parent = what the owner script does (the request, found by its number, becomes a parent's device), else a parent's "yes" */
  const join = async (env, b, parent) => { await b.go('/api/dev/ask', {}); const id = b.jar['__Host-ask'].split('.')[0];
    if (parent) run(env, 'INSERT INTO famadm(dev,at) SELECT dev,1 FROM famask WHERE id=?', id); run(env, "UPDATE famask SET st='ok' WHERE id=?", id); return b.go('/api/dev/poll', {}); };

  // ---------- who may answer ----------
  { const env = fresh(), phone = browser(env, { ua: UA.tel, ip: '9.9.9.9' }), kid = browser(env, { ua: UA.tab }), pc = browser(env);
    ok('nothing a browser sends makes it a parent device', (await pc.go('/api/dev/ask', { parent: true })).s === 200 && (await pc.go('/api/dev')).j.parent === false && q(env, 'SELECT count(*) n FROM famadm').n === 0 && (await pc.go('/api/pair', { code: '', parent: true })).s === 503); delete pc.jar['__Host-ask']; run(env, 'DELETE FROM famask');
    await join(env, kid); await join(env, phone, true);
    const sp = (await phone.go('/api/dev')).j, sk = (await kid.go('/api/dev')).j, sn = (await pc.go('/api/dev')).j;
    run(env, 'DELETE FROM famask'); sent.mail = []; sent.push = [];
    ok('the owner script makes a parent device, a "yes" only a connected one', sp.parent === true && sk.on === true && sk.parent === false);
    ok('only a parent device is shown requests and devices', sp.devs.length === 2 && !('devs' in sk) && !('asks' in sk) && !('devs' in sn) && !('asks' in sn) && sn.on === false);
    await phone.go('/api/dev/sub', { endpoint: 'https://fcm.googleapis.com/fcm/send/phone1' });
    ok('push address: a child device or an unconnected one cannot add one; only a browser push service is taken', (await kid.go('/api/dev/sub', { endpoint: 'https://fcm.googleapis.com/fcm/send/kid' })).s === 403 && (await pc.go('/api/dev/sub', { endpoint: 'https://fcm.googleapis.com/fcm/send/x' })).s === 403 && (await phone.go('/api/dev/sub', { endpoint: 'https://evil.test/abcdefgh' })).s === 400);
    await pc.go('/pair'); await pc.go('/api/dev'); await pc.go('/api/dev/poll', {});
    ok('opening the page asks nothing and sends nothing', q(env, 'SELECT count(*) n FROM famask').n === 0 && !sent.push.length);
    const a = await pc.go('/api/dev/ask', {}), ac = a.r.headers.get('set-cookie');
    ok('a request: a two-digit number, five minutes, a cookie page script cannot read', a.s === 200 && a.j.num >= 10 && a.j.num <= 99 && a.j.left === 300 && /^__Host-ask=/.test(ac) && /HttpOnly/.test(ac) && /Secure/.test(ac) && /SameSite=Strict/.test(ac));
    ok('one push, to the parent device only', sent.push.join() === 'https://fcm.googleapis.com/fcm/send/phone1');
    ok('asking again gives the same request, no second push', (await pc.go('/api/dev/ask', {})).j.num === a.j.num && sent.push.length === 1 && q(env, 'SELECT count(*) n FROM famask').n === 1);
    const pend = async b => (await b.go('/api/pp/pending?ep=x')).j;
    const d1 = await pend(phone); ok('the service worker of the parent device gets the number and the kind of device', d1.dv && d1.dv.x === 'מחשב Windows, מספר ' + a.j.num, JSON.stringify(d1));
    ok('nobody else gets it', !(await pend(kid)).dv && !(await pend(pc)).dv);
    const id = (await phone.go('/api/dev')).j.asks[0].id;
    ok('waits until it is answered: no cookie before', (await pc.go('/api/dev/poll', {})).j.st === 'new' && !pc.jar['__Host-fam']);
    ok('a child device cannot answer', (await kid.go('/api/dev/answer', { id, ok: true })).s === 403); ok('the asking device cannot answer', (await pc.go('/api/dev/answer', { id, ok: true })).s === 403);
    ok('not from another page, or none', (await phone.go('/api/dev/answer', { id, ok: true }, { origin: 'https://elsewhere.test' })).s === 403 && (await pc.go('/api/dev/ask', {}, { origin: 'null' })).s === 403);
    ok('a broken answer is not an approval', (await phone.go('/api/dev/answer', { id, ok: 'false' })).s === 400 && (await phone.go('/api/dev/answer', { id: 'x', ok: true })).s === 409);
    const n0 = sent.mail.length; ok('approved once; a second answer changes nothing', (await phone.go('/api/dev/answer', { id, ok: true })).s === 200 && (await phone.go('/api/dev/answer', { id, ok: false })).s === 409);
    const spy = browser(env, { ip: '6.6.6.6' }); spy.jar['__Host-ask'] = id + '.' + '0'.repeat(64);
    ok('the approval works only in the browser that asked', (await spy.go('/api/dev/poll', {})).j.st === 'old' && !spy.jar['__Host-fam']);
    ok('a mail about the new device', sent.mail.length === n0 + 1 && sent.mail.at(-1).to[0] === 'parent@example.test' && /מחשב Windows/.test(sent.mail.at(-1).text) && sent.mail.at(-1).key === 'Bearer mail-key');
    ok('approved and not picked up yet: already in the list, can be disconnected', (await phone.go('/api/dev')).j.devs.length === 3);
    const keep = pc.jar['__Host-ask'], c1 = await pc.go('/api/dev/poll', {});
    ok('approved: connected, not a parent device', c1.j.st === 'ok' && !!pc.jar['__Host-fam'] && (await pc.go('/api/dev')).j.on === true && (await pc.go('/api/dev')).j.parent === false);
    const lost = browser(env); lost.jar['__Host-ask'] = keep;
    ok('the answer was lost on the way: the same browser gets the same device again, no second one', (await lost.go('/api/dev/poll', {})).j.st === 'ok' && lost.jar['__Host-fam'] === pc.jar['__Host-fam'] && q(env, 'SELECT count(*) n FROM famdev').n === 3 && sent.mail.length === n0 + 1);
    run(env, "INSERT INTO meta(k,v) VALUES('fam_enforce','1'),('fam_enforce_at','1')");
    const g = b => b.go('/api/save/' + FAM).then(r => r.s), out = browser(env);
    ok('connected devices only: the approved device and the ones connected with the code use the family save, another one does not (save, history, log)', (await g(pc)) !== 401 && (await g(kid)) !== 401 && (await g(out)) === 401 && (await out.go('/api/savehist')).s === 401 && (await out.go('/api/log', { ev: [] })).s === 401 && (await out.go('/api/diag', {})).s === 401);
    const dev = pc.jar['__Host-fam'].split('.')[1], pdev = phone.jar['__Host-fam'].split('.')[1];
    ok('a child device cannot disconnect', (await kid.go('/api/dev/off', { dev })).s === 403); ok('a parent device does not disconnect itself', (await phone.go('/api/dev/off', { dev: pdev })).s === 409);
    ok('disconnected: no family save, and the old request does not bring it back', (await phone.go('/api/dev/off', { dev })).s === 200 && (await g(pc)) === 401 && (await lost.go('/api/dev/poll', {})).j.st === 'old' && (await lost.go('/api/dev')).j.on === false);
    { const thief = browser(env, { ip: '6.6.6.7' }); await thief.go('/api/dev/ask', {}); const tid = (await phone.go('/api/dev')).j.asks[0].id; await phone.go('/api/dev/answer', { id: tid, ok: true });
      await phone.go('/api/dev/off', { dev: q(env, 'SELECT dev FROM famask WHERE id=?', tid).dev }); ok('approved by mistake, disconnected before it picked up its answer: never connected', (await thief.go('/api/dev/poll', {})).j.st === 'old' && !thief.jar['__Host-fam']); }
    await phone.go('/api/pp/' + FAM + '/sub', { endpoint: 'https://fcm.googleapis.com/fcm/send/phone1-lock' });
    const np = browser(env, { ua: UA.tel, ip: '8.8.8.8' }); await join(env, np, true);
    ok('connected already: a late poll changes nothing', (await np.go('/api/dev/poll', {})).j.st === 'ok' && (await np.go('/api/dev')).j.parent === true);
    ok('a lost phone: the new one, approved by the owner script, disconnects the old one, which can do nothing more', (await np.go('/api/dev/off', { dev: pdev })).s === 200 &&  (await phone.go('/api/dev')).j.parent === false && (await g(phone)) === 401);
    sent.push = []; await np.go('/api/pp/' + FAM + '/ask', { i: 'q1', x: 'x' }); ok('the lost phone gets no lock request either', !sent.push.length);
    { const e5 = fresh(), p5 = browser(e5, { ua: UA.tel }), k5 = browser(e5); await join(e5, p5, true); await join(e5, k5); await k5.go('/api/pp/' + FAM + '/sub', { endpoint: 'https://fcm.googleapis.com/fcm/send/k5' });
      e5.SAVES.get = e5.SAVES.put = e5.SAVES.delete = async () => { throw new Error('limit'); }; ok('the notification store fails: the device is still disconnected', (await p5.go('/api/dev/off', { dev: k5.jar['__Host-fam'].split('.')[1] })).s === 200 && (await k5.go('/api/dev')).j.on === false); }
    const kd = kid.jar['__Host-fam']; run(env, 'INSERT INTO famadm(dev,at) VALUES(?,1)', kd.split('.')[1]);
    run(env, 'DELETE FROM famdev WHERE dev=?', kd.split('.')[1]); ok('a parent row of a removed device gives nothing', (await kid.go('/api/dev')).j.parent === false && (await kid.go('/api/dev/answer', { id, ok: true })).s === 403); }

  // ---------- refused, expired, limits ----------
  { const env = fresh(), phone = browser(env, { ua: UA.tel, ip: '9.9.9.9' }); await join(env, phone, true); await phone.go('/api/dev/sub', { endpoint: 'https://fcm.googleapis.com/fcm/send/p' }); run(env, 'DELETE FROM famask');
    const asks = async () => (await phone.go('/api/dev')).j.asks;
    const a = browser(env, { ip: '2.0.0.1' }); await a.go('/api/dev/ask', {}); await phone.go('/api/dev/answer', { id: (await asks())[0].id, ok: false });
    ok('refused: told so, not connected', (await a.go('/api/dev/poll', {})).j.st === 'no' && !a.jar['__Host-fam'] && !a.jar['__Host-ask']);
    const no = async b => { const s = (await b.go('/api/dev/ask', {})).s; await phone.go('/api/dev/answer', { id: (await asks())[0].id, ok: false }); return s; }, a2 = browser(env, { ip: '2.0.0.1' });
    ok('one "no" refuses only that request: another device at home, and the same one, get a number', await no(a2) === 200 && (await a.go('/api/dev/ask', {})).s === 200);
    await phone.go('/api/dev/answer', { id: (await asks())[0].id, ok: false }); const r3 = await a2.go('/api/dev/ask', {}); ok('after three "no" answers that address waits an hour, and is told why; another address does not', r3.s === 429 && r3.j.error === 'refused' && (await browser(env, { ip: '2.0.0.9' }).go('/api/dev/ask', {})).s === 200);
    back(env, 36e5); ok('an hour later it may ask again', (await a2.go('/api/dev/ask', {})).s === 200); run(env, 'DELETE FROM famask');
    const b = browser(env, { ip: '2.0.0.2' }); await b.go('/api/dev/ask', {}); const id = (await asks())[0].id; back(env, 301e3);
    ok('after five minutes: not shown, no answer taken', !(await asks()).length && (await phone.go('/api/dev/answer', { id, ok: true })).s === 409 && (await b.go('/api/dev/poll', {})).j.st === 'old' && !(await phone.go('/api/pp/pending?ep=x')).j.dv);
    const c = browser(env, { ip: '2.0.0.3' }); await c.go('/api/dev/ask', {}); await phone.go('/api/dev/answer', { id: (await asks())[0].id, ok: true }); back(env, 901e3);
    ok('approved but not picked up within 15 minutes: void', (await c.go('/api/dev/poll', {})).j.st === 'old' && !c.jar['__Host-fam']);
    run(env, 'DELETE FROM famask'); sent.push = [];
    const many = await Promise.all(Array.from({ length: 30 }, () => browser(env, { ip: '3.3.3.3' }).go('/api/dev/ask', {}))); ok('30 requests at once from one address: four wait', many.filter(x => x.s === 200).length === 4 && many.filter(x => x.s === 429).length === 26);
    const v6 = await Promise.all([1, 2, 3, 4, 5, 6].map(i => browser(env, { ip: '2001:db8:1:2::' + i }).go('/api/dev/ask', {}))); ok('IPv6: one home is one caller', v6.filter(x => x.s === 200).length === 4);
    back(env, 301e3); await Promise.all([1, 2].map(() => browser(env, { ip: '3.3.3.4' }).go('/api/dev/ask', {})));
    const far = await Promise.all(Array.from({ length: 30 }, (_, i) => browser(env, { ip: '4.4.4.' + i }).go('/api/dev/ask', {}))); ok('from many addresses: eight wait in all, each with its own number', far.filter(x => x.s === 200).length === 6 && new Set((await asks()).map(x => x.num)).size === 8);
    for (let r = 0; r < 8; r++) { back(env, 301e3); await Promise.all(Array.from({ length: 6 }, (_, i) => browser(env, { ip: '5.5.' + r + '.' + i }).go('/api/dev/ask', {}))); }
    ok('at most 20 requests and 5 pushes an hour', q(env, 'SELECT count(*) n FROM famask WHERE at>?', Date.now() - 36e5).n <= 20 && sent.push.length === 5, q(env, 'SELECT count(*) n FROM famask').n + ' ' + sent.push.length);
    ok('one mail about the many tries, not one each', sent.mail.filter(x => /ניסיונות/.test(x.subject)).length === 1);
    run(env, 'DELETE FROM famask'); pushSt = 410; await browser(env, { ip: '6.1.1.1' }).go('/api/dev/ask', {}); pushSt = 201; ok('a push address that is gone is dropped', (await phone.go('/api/dev')).j.push === false); }

  // ---------- mail: wrong codes, another country, no key, a failing service ----------
  { const env = fresh(), kid = browser(env, { ua: UA.tab }), of = s => sent.mail.filter(x => s.test(x.subject)).length; sent.mail = [];
    await join(env, kid); const seen = async cc => { kid.cc = cc; run(env, 'UPDATE famdev SET seen=1'); return (await kid.go('/api/save/' + FAM)).s; };
    await seen('IL'); ok('the usual country: no mail', of(/מדינה/) === 0); kid.cc = 'FR'; await kid.go('/api/save/' + FAM); await seen('FR'); ok('a country for the first time: one mail, also right after a request from home', of(/מדינה/) === 1 && /טאבלט/.test(sent.mail.at(-1).text));
    /* one address over its hourly limit */ const flood = async e => { for (let r = 0; r < 2; r++) { for (let i = 0; i < 4; i++) await browser(e, { ip: '5.5.5.5' }).go('/api/dev/ask', {}); back(e, 301e3); } }, more = (e, n) => Promise.all(Array.from({ length: n }, () => browser(e, { ip: '5.5.5.5' }).go('/api/dev/ask', {})));
    await flood(env); ok('a few requests: no mail', of(/ניסיונות/) === 0); await more(env, 9); ok('too many requests: one mail, also when the other alert went out today', of(/ניסיונות/) === 1);
    const e2 = fresh(); mailSt = 500; await flood(e2); for (let i = 0; i < 9; i++) await more(e2, 1); mailSt = 200; ok('the mail service refuses: two sends an hour at most, and it is noted for the parent page', of(/ניסיונות/) === 3 && +q(e2, "SELECT v FROM meta WHERE k='fam_mail_bad'").v > 1e12);
    const e3 = fresh({ RESEND_KEY: undefined }), n = sent.mail.length, p3 = browser(e3); ok('no mail key: connecting works, nothing is sent', (await join(e3, p3, true)).s === 200 && sent.mail.length === n && (await p3.go('/api/dev')).j.mail === 0);
    { const e4 = fresh(), p4 = browser(e4, { ua: UA.tel }); await join(e4, p4, true); const ex = e4.DB.prepare; e4.DB.prepare = s => { if (/famadm|famask|famgeo/.test(s)) throw new Error('down'); return ex(s); };
      ok('the new tables fail: the save and the lock request still answer', (await p4.go('/api/save/' + FAM)).s !== 503 && (await p4.go('/api/pp/pending?ep=x')).s === 200); };
    { const e5 = fresh({ FAMILY_CODE: '123456789012' }), at = sent.mail.length, k = browser(e5); await k.go('/api/pair', { code: '123456789012', label: 'sofa' }); ok('connected with the code: one mail too, no second one for the same country', /sofa/.test(sent.mail.at(-1).text) && (await k.go('/api/save/' + FAM)).s !== 401 && sent.mail.length === at + 1);
      await join(e5, browser(e5), true); ok('the mail says when it is a parent device', /מכשיר של הורה: הוא מאשר/.test(sent.mail.at(-1).text)); }
    ok('no signing secret: not available, no crash', (await browser(fresh({ FAMILY_SIGN: undefined })).go('/api/dev')).s === 503);
    ok('no secret of the mail in what is served', !/mail-key|parent@example/.test(await (await p3.go('/pair')).r.text())); }

  // ---------- the page on two browsers ----------
  { const env = fresh(), { chromium } = require('playwright');
    const srv = http.createServer(async (rq, rs) => { const P = []; for await (const c of rq) P.push(c); const host = 'http://' + rq.headers.host;
      if (rq.url === '/') { rs.writeHead(200, { 'content-type': 'text/html' }); return rs.end('<title>game</title>'); }
      if (rq.url === '/sw.js') { rs.writeHead(200, { 'content-type': 'text/javascript' }); return rs.end(fs.readFileSync(path.join(L.ROOT, 'cf', 'public', 'sw.js'), 'utf8').replace(/self\.addEventListener\('install'.*/, "self.addEventListener('install',()=>self.skipWaiting());")); }
      const r = await m.default.fetch(new Request(host + rq.url, { method: rq.method, headers: Object.assign({}, rq.headers, { 'cf-ipcountry': 'IL' }), body: rq.method === 'GET' ? undefined : Buffer.concat(P) }), env);
      const h = {}; r.headers.forEach((v, k) => { if (k !== 'set-cookie') h[k] = v; }); const c = r.headers.getSetCookie(); if (c.length) h['set-cookie'] = c; rs.writeHead(r.status, h); rs.end(Buffer.from(await r.arrayBuffer())); });
    await new Promise(r => srv.listen(0, 'localhost', r)); const U = 'http://localhost:' + srv.address().port;
    const br = await chromium.launch(), errs = [], open = async o => { const c = await br.newContext(o), p = await c.newPage(); p.on('pageerror', e => errs.push(e.message)); await p.goto(U + '/pair'); return p; };
    const see = (p, s) => p.locator(s).waitFor({ state: 'visible', timeout: 8000 }).then(() => true, () => false);
    const wide = p => p.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    const pic = async (p, n) => { if (process.env.SHOTS) { fs.mkdirSync(L.SHOTDIR, { recursive: true }); await p.screenshot({ path: path.join(L.SHOTDIR, 'pair-' + n + '.png'), fullPage: true }); } };
    const ph = await open({ viewport: { width: 390, height: 844 }, userAgent: UA.tel }), pc = await open({ viewport: { width: 1366, height: 768 }, userAgent: UA.win });
    ok('page: a new device has one button, no form', await see(pc, '#ask') && !(await pc.locator('input').count())); await pic(pc, 'first');
    await ph.click('#ask'); await see(ph, '#wait'); const pn = +(await ph.textContent('#num')); run(env, 'INSERT INTO famadm(dev,at) SELECT dev,1 FROM famask WHERE num=?', pn); run(env, "UPDATE famask SET st='ok' WHERE num=?", pn); ok('page: approved by the owner script, the parent phone shows its list', await see(ph, '#par') && (await ph.locator('#devs .box').count()) === 1);
    await pc.reload(); ok('page: a new device has one button', await see(pc, '#ask')); await pic(pc, 'new');
    await pc.click('#ask'); await see(pc, '#wait'); const num = await pc.textContent('#num'); await pic(pc, 'wait');
    await pc.reload(); ok('page: a reload keeps the same number', await see(pc, '#wait') && (await pc.textContent('#num')) === num && /^\d\d$/.test(num));
    await ph.reload(); await see(ph, '.ask'); ok('page: the phone shows the same number and the kind of device', (await ph.textContent('.ask .num')) === num && /מחשב Windows/.test(await ph.textContent('.ask')) && !(await wide(ph))); await pic(ph, 'parent');
    await ph.locator('.ask button', { hasText: /^אישור$/ }).dblclick(); ok('page: approving asks once more, with the number', (await ph.locator('.ask button').first().textContent()).endsWith(num) && q(env, "SELECT count(*) n FROM famask WHERE st='new'").n === 1); await pic(ph, 'sure'); await ph.locator('.ask button').first().click(); /* waits until the button is on again */ await pc.waitForURL(U + '/', { timeout: 12000 }).catch(() => {}); ok('page: approved, the new device opens the game', pc.url() === U + '/');
    await pc.goto(U + '/pair'); ok('page: a connected device sees only that it is connected', await see(pc, '#on') && !(await pc.locator('#par').isVisible()) && !(await pc.locator('#ask').isVisible())); await pic(pc, 'on');
    await ph.reload(); await see(ph, '#devs button'); await ph.dblclick('#devs button'); ok('page: disconnect asks once more', /לנתק/.test(await ph.textContent('#devs button')) && q(env, 'SELECT count(*) n FROM famdev').n === 2);
    await ph.click('#devs button'); await L.sleep(500); ok('page: disconnected', q(env, 'SELECT count(*) n FROM famdev').n === 1 && (await ph.locator('#devs .box').count()) === 1);
    // the service worker: its question carries the cookie of the parent device
    await pc.reload(); await pc.click('#ask'); await see(pc, '#wait');
    const dv = await ph.evaluate(async () => { await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready; return 1; }).then(async () => { const w = ph.context().serviceWorkers()[0] || await ph.context().waitForEvent('serviceworker'); return w.evaluate(() => fetch('/api/pp/pending?ep=x').then(r => r.json())); });
    ok('the service worker of the parent phone is told the number', dv.dv && dv.dv.x.endsWith(await pc.textContent('#num')), JSON.stringify(dv));
    ok('no page errors', !errs.length, errs.join(';')); await br.close(); srv.close(); }
  L.finish('devask', res);
})().catch(e => { console.log(res.join('\n')); console.log('FAIL crashed — ' + e.stack); console.log('RESULT devask 0 1'); process.exit(1); });
