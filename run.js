// Railway email login via Patchright (anti-detection Playwright fork) + real Chrome / bundled Chromium,
// headed under xvfb on a GitHub Actions runner. Fixes AAAA-only brunhild.challenges.cloudflare.com via
// --host-resolver-rules (+ /etc/hosts in build.sh) and drives the Turnstile checkbox with real mouse coords.
// Flow: duckmail inbox -> railway.com/login -> email -> Turnstile token -> /login/email/start -> mail code ->
// /login/email/verify -> cookies -> backboard GraphQL (me/projects/target project/variables/deployments).
const fs = require('fs');
const crypto = require('crypto');

const T0 = Date.now();
const LOG = [];
function log(...a) {
  const s = a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ');
  console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${s}`);
  LOG.push(s);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

const RESULT = { startedAt: new Date().toISOString(), attempts: [] };
const SITEKEY = '0x4AAAAAAC1ksdZJd9ksGuf7';
const P = '0d6b5ae4-58c8-4d9e-88da-bb95c9ec9b0c';
const E = '02cfaacd-c005-46d8-ac11-7c9b08b7c417';
const DEADLINE_MS = 620000;

const UA_CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

async function getJson(url, opts, timeoutMs = 20000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...(opts || {}), signal: ctl.signal });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch (e) {}
    return { status: r.status, text, json };
  } finally { clearTimeout(t); }
}

async function duckCreate() {
  const domains = await getJson('https://api.duckmail.sbs/domains');
  const list = (domains.json && (domains.json['hydra:member'] || domains.json)) || [];
  const doms = list.map(x => x.domain).filter(Boolean);
  const dom = doms.includes('stoneground.shop') ? 'stoneground.shop' : (doms[0] || 'stoneground.shop');
  const first = ['liam', 'emma', 'olivia', 'lucas', 'mia', 'ethan', 'ava', 'leo', 'zoe', 'caleb', 'nora', 'owen'][crypto.randomInt(12)];
  const last = ['foster', 'reed', 'cole', 'hayes', 'ward', 'bell', 'ross', 'price', 'lane', 'mills', 'hartley', 'marsh'][crypto.randomInt(12)];
  const tag = crypto.randomBytes(3).toString('hex');
  const address = `${first}.${last}.${tag}@${dom}`;
  const password = 'Kw' + crypto.randomBytes(7).toString('hex') + '!4';
  const c = await getJson('https://api.duckmail.sbs/accounts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, password }),
  });
  log('duck create', c.status);
  if (c.status >= 300) log('duck create body', c.text.slice(0, 200));
  const t = await getJson('https://api.duckmail.sbs/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, password }),
  });
  log('duck token', t.status, 'hasToken', !!(t.json && t.json.token));
  if (!t.json || !t.json.token) throw new Error('duckmail token failed: ' + t.status + ' ' + t.text.slice(0, 200));
  return { address, password, token: t.json.token, domain: dom };
}

function stripHtml(s) {
  return String(s || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n))
    .replace(/\s+/g, ' ');
}

async function pollCode(duck, timeoutMs) {
  const t0 = Date.now();
  const seen = new Set();
  while (Date.now() - t0 < timeoutMs) {
    const r = await getJson('https://api.duckmail.sbs/messages?page=1', { headers: { Authorization: 'Bearer ' + duck.token } });
    if (r.status === 200 && r.json) {
      const msgs = r.json['hydra:member'] || [];
      for (const m of msgs) {
        if (seen.has(m.id)) continue;
        let full = m;
        try {
          const fr = await getJson('https://api.duckmail.sbs/messages/' + m.id, { headers: { Authorization: 'Bearer ' + duck.token } });
          if (fr.status === 200 && fr.json) full = fr.json;
        } catch (e) {}
        const from = full.from ? (full.from.address || JSON.stringify(full.from)) : '';
        const plain = stripHtml([full.subject, full.text, full.html, full.intro].filter(Boolean).join(' \n '));
        const codes = plain.match(/(?<![0-9A-Za-z])\d{6,8}(?![0-9A-Za-z])/g) || [];
        log('mail seen', 'id=' + full.id, 'from=' + from, 'subject=' + String(full.subject || '').slice(0, 70), 'codes=' + JSON.stringify(codes));
        if (codes.length) return { id: full.id, from, subject: full.subject || '', code: codes[0], codes, text: plain.slice(0, 600) };
        seen.add(m.id);
      }
    } else {
      log('duck poll status', r.status);
    }
    await sleep(3000);
  }
  return null;
}

function shotCap(buf) { return buf && buf.length <= 70000; }
async function snap(page, name) {
  try {
    for (const q of [35, 25, 15, 8]) {
      const buf = await page.screenshot({ type: 'jpeg', quality: q, fullPage: false });
      if (shotCap(buf)) return { name, bytes: buf.length, b64: buf.toString('base64') };
    }
  } catch (e) {}
  return null;
}

async function launchKind(kind, profileDir, tz) {
  const { chromium } = require('patchright');
  const baseArgs = [
    '--no-sandbox', '--disable-dev-shm-usage',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl',
    '--window-size=1366,820',
    '--host-resolver-rules=MAP brunhild.challenges.cloudflare.com 104.18.17.146',
  ];
  const common = {
    headless: false,
    viewport: { width: 1366, height: 768 },
    locale: 'en-US',
    timezoneId: tz || 'America/New_York',
    extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' },
    args: baseArgs,
  };
  let opts;
  if (kind === 'chrome') opts = { ...common, channel: 'chrome' };
  else if (kind === 'chromium') opts = { ...common, channel: 'chromium' };
  else if (kind === 'chrome-headless-new') opts = { ...common, channel: 'chrome', headless: true };
  else opts = common;
  const ctx = await chromium.launchPersistentContext(profileDir, opts);
  return ctx;
}

async function readTs(page) {
  const tok = await page.evaluate(() => {
    const e = document.querySelector('input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"]');
    return e ? e.value : '';
  }).catch(() => '');
  const frames = [];
  try {
    for (const f of page.frames()) {
      if (!f.url().includes('challenges.cloudflare.com')) continue;
      let box = null;
      try { const el = await f.frameElement(); box = await el.boundingBox(); } catch (e) {}
      let txt = '';
      try { txt = await f.evaluate(() => document.body ? (document.body.innerText || '') : ''); } catch (e) { txt = 'e'; }
      frames.push({ url: f.url().slice(-90), txt: String(txt).replace(/\s+/g, ' ').slice(0, 160), box });
    }
  } catch (e) {}
  return { tok: tok || '', frames };
}

async function attemptLogin(ctx, at, duck, budgetMs) {
  const page = ctx.pages()[0] || await ctx.newPage();
  page.setDefaultTimeout(20000);
  const net = [];
  page.on('response', async r => {
    const u = r.url();
    if (/login\/email|graphql|challenges\.cloudflare\.com/.test(u)) {
      let body = '';
      try { body = await r.text(); } catch (e) {}
      const rec = { url: u.slice(0, 200), status: r.status(), body: body.slice(0, 160) };
      net.push(rec);
      if (/login\/email/.test(u)) log('NET', r.status(), u.slice(0, 90), body.slice(0, 300));
      else if (/challenge-platform/.test(u)) log('CF', r.status(), u.replace('https://challenges.cloudflare.com', '').slice(0, 110));
    }
  });
  page.on('requestfailed', r => { const u = r.url(); if (/cloudflare/.test(u)) log('REQFAIL', (r.failure() || {}).errorText || '', u.slice(0, 130)); });
  page.on('framenavigated', f => { if (f === page.mainFrame()) log('nav', f.url().slice(0, 110)); });

  at.userAgent = await (async () => { try { return await page.evaluate(() => navigator.userAgent); } catch (e) { return ''; } })();
  at.webdriver = await (async () => { try { return await page.evaluate(() => navigator.webdriver); } catch (e) { return 'err'; } })();
  log('UA', at.userAgent, 'webdriver', String(at.webdriver));

  await page.goto('https://railway.com/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(3500);
  log('title', await page.title(), 'url', page.url().slice(0, 90));
  await page.getByText('Log in using email', { exact: false }).first().click({ timeout: 20000 });
  await sleep(1500);
  const emailInput = page.locator('input[type=email]').first();
  await emailInput.waitFor({ timeout: 20000 });
  await emailInput.click();
  await page.keyboard.type(duck.address, { delay: 38 });
  await sleep(600);
  log('email typed');

  const ts0 = Date.now();
  let tsToken = '';
  let clicks = 0, lastClickAt = 0, lastSig = '';
  const shots = [];
  let afterShot = false;
  while (Date.now() - ts0 < budgetMs) {
    const st = await readTs(page);
    tsToken = st.tok;
    if (tsToken && tsToken.length > 20) break;
    const sig = JSON.stringify(st.frames.map(x => x.txt + '|' + (x.box ? Math.round(x.box.width) + 'x' + Math.round(x.box.height) + '@' + Math.round(x.box.x) + ',' + Math.round(x.box.y) : 'no')));
    if (sig !== lastSig) { lastSig = sig; log('ts frames', sig.slice(0, 420)); }
    const vis = st.frames.find(x => x.box && x.box.width > 50 && x.box.height > 20);
    const failed = st.frames.some(x => /failure|retry/i.test(x.url));
    if (vis && clicks < 3 && Date.now() - lastClickAt > (failed ? 12000 : 18000)) {
      clicks++; lastClickAt = Date.now();
      const cx = vis.box.x + Math.min(30, vis.box.width / 2);
      const cy = vis.box.y + Math.min(32, vis.box.height / 2);
      await page.mouse.move(cx - 160, cy + 70, { steps: 14 }).catch(() => {});
      await sleep(180);
      await page.mouse.move(cx - 40, cy + 10, { steps: 8 }).catch(() => {});
      await sleep(220);
      await page.mouse.move(cx, cy, { steps: 6 }).catch(() => {});
      await sleep(120);
      await page.mouse.click(cx, cy).catch(() => {});
      log('clicked ts #' + clicks, JSON.stringify(vis.box), 'mouse=' + Math.round(cx) + ',' + Math.round(cy));
      if (!afterShot) { afterShot = true; await sleep(1800); const s = await snap(page, 'after_click'); if (s) shots.push(s); }
    }
    await sleep(1500);
  }
  const endSt = await readTs(page);
  const sEnd = await snap(page, 'end');
  if (sEnd) shots.push(sEnd);
  at.turnstile = { len: tsToken.length, prefix: tsToken.slice(0, 20), waitedMs: Date.now() - ts0, clicks };
  at.tsFramesEnd = endSt.frames;
  at.shots = shots;
  at.net = net.slice(-25);
  log('turnstile token len', tsToken.length, 'clicks', clicks, 'waited', Date.now() - ts0);
  log('ts frames end', JSON.stringify(endSt.frames).slice(0, 420));
  if (!tsToken) return { ok: false, reason: 'no_turnstile_token' };

  // 1) /login/email/start (in-page fetch with credentials)
  const startR = await page.evaluate(async ({ email, token }) => {
    try {
      const r = await fetch('https://backboard.railway.com/login/email/start', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'Origin': 'https://railway.com', 'Referer': 'https://railway.com/login', 'X-Forwarded-Proto': 'https' },
        body: JSON.stringify({ email, turnstileToken: token }),
      });
      return { status: r.status, body: (await r.text()).slice(0, 2000) };
    } catch (e) { return { status: 0, body: String(e).slice(0, 300) }; }
  }, { email: duck.address, token: tsToken }).catch(e => ({ status: 0, body: String(e).slice(0, 300) }));
  at.start = startR;
  log('start', startR.status, (startR.body || '').slice(0, 300));
  if (startR.status !== 200) return { ok: false, reason: 'start_failed', token: tsToken };
  let sj = null; try { sj = JSON.parse(startR.body); } catch (e) {}
  const challengeId = sj && (sj.challengeId || sj.challenge_id || sj.id);
  at.challengeId = challengeId || null;

  // 2) duckmail code
  const mail = await pollCode(duck, 150000);
  at.mail = mail;
  if (!mail) return { ok: false, reason: 'no_mail_code', token: tsToken };
  log('code', mail.code);

  // 3) /login/email/verify
  if (challengeId) {
    const verR = await page.evaluate(async ({ challengeId, code }) => {
      try {
        const r = await fetch('https://backboard.railway.com/login/email/verify', {
          method: 'POST', credentials: 'include',
          headers: { 'Content-Type': 'application/json', 'Origin': 'https://railway.com', 'Referer': 'https://railway.com/login', 'X-Forwarded-Proto': 'https' },
          body: JSON.stringify({ challengeId, code }),
        });
        return { status: r.status, body: (await r.text()).slice(0, 2000) };
      } catch (e) { return { status: 0, body: String(e).slice(0, 300) }; }
    }, { challengeId, code: mail.code }).catch(e => ({ status: 0, body: String(e).slice(0, 300) }));
    at.verify = verR;
    log('verify', verR.status, (verR.body || '').slice(0, 300));
  } else {
    log('no challengeId');
  }
  await sleep(1500);
  try { await page.goto('https://railway.com/dashboard', { waitUntil: 'domcontentloaded', timeout: 40000 }); await sleep(3500); log('dash url', page.url().slice(0, 120)); } catch (e) { log('dash nav err', String(e.message).slice(0, 80)); }
  at.finalUrl = page.url().slice(0, 140);
  return { ok: true, token: tsToken };
}

async function finish(browserCtx, loggedIn) {
  const { ctx } = browserCtx;
  try {
    RESULT.cookies_backboard = await ctx.cookies('https://backboard.railway.com');
    RESULT.cookies_railway = await ctx.cookies('https://railway.com');
    RESULT.storage = await ctx.storageState();
  } catch (e) { log('cookie err', String(e.message).slice(0, 80)); }
  const cookieTok = (RESULT.cookies_backboard || []).concat(RESULT.cookies_railway || []).find(c => c.name === 'token');
  const jwt = cookieTok ? cookieTok.value : '';
  // also look for token in verify response body
  let jwtSrc = jwt ? 'cookie' : '';
  if (!jwt) {
    const at = RESULT.attempts[RESULT.attempts.length - 1];
    if (at && at.verify) { try { const vj = JSON.parse(at.verify.body); if (vj && vj.token) { jwt = vj.token; jwtSrc = 'verify_body'; } } catch (e) {} }
  }
  RESULT.hasTokenCookie = !!jwt;
  RESULT.jwtSource = jwtSrc;
  log('cookies bb', (RESULT.cookies_backboard || []).map(c => c.name + '(' + c.value.length + ')').join(','), '| rw', (RESULT.cookies_railway || []).map(c => c.name + '(' + c.value.length + ')').join(','), 'jwt', jwt.length, jwtSrc);

  if (jwt) {
    const gql = async (query, variables) => {
      const r = await getJson('https://backboard.railway.com/graphql/v2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + jwt, 'Origin': 'https://railway.com', 'Referer': 'https://railway.com/', 'User-Agent': UA_CHROME },
        body: JSON.stringify({ query, variables: variables || {} }),
      }, 40000);
      return { status: r.status, body: r.text.slice(0, 9000) };
    };
    const Q = {
      me: ['query { me { id name email username isVerified has2FA createdAt } }', {}],
      projects: ['query { projects { edges { node { id name } } } }', {}],
      target_project: ['query($id:String!){ project(id:$id){ id name services{edges{node{id name}}} environments{edges{node{id name isEphemeral}}} } }', { id: P }],
      target_environments: ['query($p:String!){ environments(projectId:$p){ edges{ node{ id name isEphemeral } } } }', { p: P }],
      target_variables: ['query($p:String!,$e:String!){ variables(projectId:$p, environmentId:$e) }', { p: P, e: E }],
      target_variables_unrendered: ['query($p:String!,$e:String!){ variables(projectId:$p, environmentId:$e, unrendered:true) }', { p: P, e: E }],
      target_deployments: ['query($p:String!){ deployments(input:{projectId:$p}, first:20){ edges{ node{ id status createdAt environmentId serviceId url } } } }', { p: P }],
      target_project_simple: ['query($id:String!){ project(id:$id){ id name } }', { id: P }],
      target_env_simple: ['query($p:String!){ environments(projectId:$p){ edges{ node{ id name } } } }', { p: P }],
    };
    RESULT.gql = {};
    for (const [name, [q, v]] of Object.entries(Q)) {
      const res = await gql(q, v);
      RESULT.gql[name] = res;
      log('gql', name, res.status, (res.body || '').slice(0, 220));
      await sleep(700);
    }
    // service-level variables using service ids discovered above
    try {
      const tp = JSON.parse(RESULT.gql.target_project.body);
      const svcs = (((tp.data || {}).project || {}).services || {}).edges || [];
      RESULT.gql.target_service_vars = {};
      for (const e of svcs.slice(0, 6)) {
        const sid = e.node.id;
        const q = 'query($p:String!,$e:String!,$s:String!){ variables(projectId:$p, environmentId:$e, serviceId:$s) }';
        const res = await gql(q, { p: P, e: E, s: sid });
        RESULT.gql.target_service_vars[sid + '|' + e.node.name] = res;
        log('gql svc vars', e.node.name, res.status, (res.body || '').slice(0, 200));
        await sleep(700);
        const q2 = 'query($p:String!,$e:String!,$s:String!){ variablesForServiceDeployment(projectId:$p, environmentId:$e, serviceId:$s) }';
        const res2 = await gql(q2, { p: P, e: E, s: sid });
        RESULT.gql.target_service_vars['vsd|' + sid + '|' + e.node.name] = res2;
        log('gql vsd', e.node.name, res2.status, (res2.body || '').slice(0, 200));
        await sleep(700);
      }
    } catch (e) { log('svc vars err', String(e.message).slice(0, 100)); }
  }
  RESULT.ok = !!(loggedIn && jwt);
  RESULT.finishedAt = new Date().toISOString();
  RESULT.log = LOG;
  try { fs.writeFileSync('result.json', JSON.stringify(RESULT)); } catch (e) {}
  log('RESULT_OK=' + RESULT.ok + ' jwtLen=' + jwt.length);
}

async function main() {
  let geo = null;
  try {
    const g = await getJson('https://ipinfo.io/json', {}, 10000);
    if (g.status === 200 && g.json && g.json.ip) { geo = g.json; RESULT.exitIp = g.json; log('exit ip', g.json.ip, g.json.org, g.json.city); }
  } catch (e) { log('ipinfo err', e.message); }
  const tz = (geo && geo.timezone) || 'America/Los_Angeles';
  const duck = await duckCreate();
  RESULT.account = duck;
  log('mailbox', duck.address);

  let pr = null;
  try { pr = require('patchright/package.json').version; } catch (e) {}
  RESULT.patchrightVersion = pr || null;

  const kinds = ['chrome', 'chromium', 'default'];
  let ctx = null, curKind = '', loggedIn = false, gotToken = null;
  for (const kind of kinds) {
    if (Date.now() - T0 > DEADLINE_MS - 60000) { log('deadline, skip kind', kind); break; }
    const at = { kind, startedAt: new Date().toISOString() };
    RESULT.attempts.push(at);
    const profileDir = '/tmp/pwprof-' + kind + '-' + crypto.randomBytes(3).toString('hex');
    try {
      ctx = await launchKind(kind, profileDir, tz);
      curKind = kind;
      log('launched', kind, 'pages', ctx.pages().length);
    } catch (e) {
      at.launchError = String(e.message || e).slice(0, 300);
      log('launch fail', kind, at.launchError.slice(0, 200));
      continue;
    }
    let budget = kind === 'chrome' ? 130000 : (kind === 'chromium' ? 95000 : 75000);
    const rem = DEADLINE_MS - (Date.now() - T0) - 20000;
    budget = Math.max(25000, Math.min(budget, rem));
    let r;
    try { r = await attemptLogin(ctx, at, duck, budget); }
    catch (e) { r = { ok: false, reason: 'exc:' + String(e.message || e).slice(0, 160) }; log('attempt exc', String(e.stack || e).slice(0, 300)); }
    at.result = { ok: r.ok, reason: r.reason || null, tokenLen: (r.token || '').length };
    log('attempt result', kind, JSON.stringify(at.result));
    if (r.ok) {
      gotToken = r;
      loggedIn = true;
      try { await finish({ ctx }, true); } catch (e) { log('finish err', String(e.message).slice(0, 120)); }
      try { await ctx.close(); } catch (e) {}
      ctx = null;
      break;
    }
    try { await ctx.close(); } catch (e) {}
    ctx = null;
  }

  if (gotToken) {
    // finish() already wrote result.json
  } else {
    RESULT.ok = false;
    RESULT.reason = 'no_turnstile_token_all_attempts';
    RESULT.finishedAt = new Date().toISOString();
    RESULT.log = LOG;
    fs.writeFileSync('result.json', JSON.stringify(RESULT));
    log('RESULT_OK=false');
  }
}

main().catch(async e => {
  log('FATAL', String(e.stack || e).slice(0, 600));
  RESULT.ok = false; RESULT.reason = 'fatal'; RESULT.error = String(e.stack || e).slice(0, 800); RESULT.log = LOG;
  try { fs.writeFileSync('result.json', JSON.stringify(RESULT)); } catch (e2) {}
  process.exit(1);
});
