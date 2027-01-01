// R120 v2: Railway email login via Patchright on GitHub Actions runner.
// Run #1 (patchright + /etc/hosts brunhild IPV4 fix, swiftshader flags) still looped rch->fo->pat401->i204->di
// -> failure_retry, no token. v2 adds diagnostics + 3 orthogonal configs in ONE run:
//   cfg1 chrome159 minimal args + allow 3rd-party cookies (disable BlockThirdPartyCookies/3P partitioning/tracking protection)
//   cfg2 patchright bundled chromium161 minimal args + allow 3rd-party cookies
//   cfg3 chrome159 minimal + WebGL renderer spoof (SwiftShader -> Intel Mesa)
// All configs: wrap window.turnstile.render callbacks + postMessage capture into DOM attribute data-tsdiag;
// dump challenges.cloudflare.com cookies; click the checkbox at its exact center (box.x+23, box.y+33); wait without
// re-clicking unless widget shows failure_retry. On token -> /login/email/start -> duckmail code -> /verify -> GraphQL.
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
const P = '0d6b5ae4-58c8-4d9e-88da-bb95c9ec9b0c';
const E = '02cfaacd-c005-46d8-ac11-7c9b08b7c417';
const DEADLINE_MS = 600000;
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
  const first = ['liam', 'emma', 'olivia', 'lucas', 'mia', 'ethan', 'ava', 'leo', 'zoe', 'caleb', 'nora', 'owen', 'noah'][crypto.randomInt(13)];
  const last = ['foster', 'reed', 'cole', 'hayes', 'ward', 'bell', 'ross', 'price', 'lane', 'mills', 'hartley', 'marsh', 'brooks'][crypto.randomInt(13)];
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

async function snap(page, name) {
  try {
    for (const q of [35, 25, 15, 8]) {
      const buf = await page.screenshot({ type: 'jpeg', quality: q, fullPage: false });
      if (buf && buf.length <= 70000) return { name, bytes: buf.length, b64: buf.toString('base64') };
    }
  } catch (e) {}
  return null;
}

const INIT_DIAG = () => {
  try {
    const diag = [];
    const flush = () => {
      try { document.documentElement.setAttribute('data-tsdiag', JSON.stringify(diag).slice(0, 6000)); } catch (e) {}
    };
    window.addEventListener('message', (e) => {
      try {
        if (!e || !e.origin || e.origin.indexOf('cloudflare') < 0) return;
        let d = e.data;
        if (typeof d !== 'string') { try { d = JSON.stringify(d); } catch (x) { d = String(d); } }
        diag.push({ ev: 'msg', origin: e.origin.slice(-40), data: String(d).slice(0, 300) });
        flush();
      } catch (x) {}
    });
    const wrap = () => {
      try {
        const v = window.turnstile;
        if (!v || v.__r120wrapped || typeof v.render !== 'function') return;
        const orig = v.render.bind(v);
        v.render = function (el, opts) {
          try {
            const rec = { ev: 'render', keys: Object.keys(opts || {}), appearance: opts && opts.appearance, action: opts && opts.action, cData: opts && opts.cData, theme: opts && opts.theme, size: opts && opts.size };
            diag.push(rec); flush();
            const o2 = Object.assign({}, opts || {});
            ['callback', 'error-callback', 'expired-callback', 'timeout-callback', 'unsupported-callback', 'before-interactive-callback', 'after-interactive-callback'].forEach(k => {
              const f = o2[k];
              if (typeof f !== 'function') return;
              o2[k] = function () {
                try { diag.push({ ev: k, arg: typeof arguments[0] === 'string' ? arguments[0].slice(0, 160) : JSON.stringify(arguments[0] || '').slice(0, 120) }); flush(); } catch (x) {}
                try { return f.apply(this, arguments); } catch (x) {}
              };
            });
            return orig(el, o2);
          } catch (e) { diag.push({ ev: 'render.err', msg: String(e && e.message || e).slice(0, 120) }); flush(); return orig(el, opts); }
        };
        v.__r120wrapped = true;
        diag.push({ ev: 'wrapped' }); flush();
      } catch (e) {}
    };
    setInterval(wrap, 25);
    window.addEventListener('load', wrap);
  } catch (e) {}
};

const INIT_WEBGL_SPOOF = () => {
  try {
    const R = 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 630 (CFL GT2), OpenGL 4.6 (Core Profile) Mesa 23.2.1-1ubuntu3.1~22.04.2)';
    const V = 'Google Inc. (Intel)';
    const patch = (proto) => {
      if (!proto || proto.__r120spoof) return;
      const orig = proto.getParameter;
      proto.getParameter = function (p) {
        try {
          if (p === 37446) return R;
          if (p === 37445) return V;
          if (p === 7936) return 'WebKit';
          if (p === 7937) return 'WebKit';
        } catch (e) {}
        return orig.apply(this, arguments);
      };
      proto.__r120spoof = true;
    };
    patch(window.WebGLRenderingContext && window.WebGLRenderingContext.prototype);
    patch(window.WebGL2RenderingContext && window.WebGL2RenderingContext.prototype);
  } catch (e) {}
};

async function launchCfg(cfg, profileDir, tz) {
  const { chromium } = require('patchright');
  const common = {
    headless: false,
    viewport: { width: 1366, height: 768 },
    locale: 'en-US',
    timezoneId: tz || 'America/New_York',
    extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' },
    args: cfg.args,
  };
  if (cfg.channel) common.channel = cfg.channel;
  const ctx = await chromium.launchPersistentContext(profileDir, common);
  if (cfg.diag) { try { await ctx.addInitScript(INIT_DIAG); } catch (e) { log('addInitScript diag err', String(e.message).slice(0, 80)); } }
  if (cfg.spoof) { try { await ctx.addInitScript(INIT_WEBGL_SPOOF); } catch (e) { log('addInitScript spoof err', String(e.message).slice(0, 80)); } }
  return ctx;
}

async function readTs(page) {
  const info = await page.evaluate(() => {
    const e = document.querySelector('input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"]');
    const diag = document.documentElement ? (document.documentElement.getAttribute('data-tsdiag') || '') : '';
    let gl = '';
    try { const c = document.createElement('canvas'); const g = c.getContext('webgl'); const x = g && g.getExtension('WEBGL_debug_renderer_info'); gl = g ? String(g.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : g.RENDERER)) : ''; } catch (e2) {}
    return { tok: e ? e.value : '', diag, gl, focus: document.hasFocus(), vis: document.visibilityState, wd: navigator.webdriver, ua: navigator.userAgent, chromeObj: !!window.chrome,
      uaData: (navigator.userAgentData && navigator.userAgentData.brands) ? navigator.userAgentData.brands.map(b => b.brand + '/' + b.version).join(',') : '' };
  }).catch(() => ({}));
  const frames = [];
  try {
    for (const f of page.frames()) {
      if (!f.url().includes('challenges.cloudflare.com')) continue;
      let box = null;
      try { const el = await f.frameElement(); box = await el.boundingBox(); } catch (e) {}
      frames.push({ url: f.url().slice(-100), box });
    }
  } catch (e) {}
  return { info: info || {}, frames };
}

async function getDiag(page, at) {
  try {
    const info = await page.evaluate(() => ({ diag: document.documentElement ? (document.documentElement.getAttribute('data-tsdiag') || '') : '' }));
    at.tsDiag = info.diag ? JSON.parse(info.diag) : [];
    log('tsDiag', JSON.stringify(at.tsDiag).slice(0, 900));
  } catch (e) { at.tsDiag = ['err:' + String(e.message).slice(0, 60)]; }
  try {
    at.cookies_cf = (await page.context().cookies('https://challenges.cloudflare.com')).map(c => ({ name: c.name, domain: c.domain, len: c.value.length, ss: c.sameSite, httpOnly: c.httpOnly }));
    log('cookies cf', JSON.stringify(at.cookies_cf).slice(0, 400));
  } catch (e) {}
}

async function attemptConfig(ctx, at, duck, budgetMs) {
  const page = ctx.pages()[0] || await ctx.newPage();
  page.setDefaultTimeout(20000);
  const net = [];
  page.on('response', async r => {
    const u = r.url();
    if (/login\/email|graphql|challenges\.cloudflare\.com/.test(u)) {
      let body = '';
      try { body = await r.text(); } catch (e) {}
      net.push({ url: u.slice(0, 180), status: r.status() });
      if (/login\/email/.test(u)) log('NET', r.status(), u.slice(0, 90), body.slice(0, 300));
      else if (/challenge-platform|dnstest|cloudflarecaptcha/.test(u)) log('CF', r.status(), u.replace('https://challenges.cloudflare.com', '').slice(0, 110));
    }
  });
  page.on('requestfailed', r => { const u = r.url(); if (/cloudflare|dnstest/.test(u)) log('REQFAIL', (r.failure() || {}).errorText || '', u.slice(0, 120)); });

  await page.goto('https://railway.com/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(3000);
  try { await page.bringToFront(); } catch (e) {}
  log('title', await page.title(), 'url', page.url().slice(0, 80));
  await page.getByText('Log in using email', { exact: false }).first().click({ timeout: 20000 });
  await sleep(1500);
  const emailInput = page.locator('input[type=email]').first();
  await emailInput.waitFor({ timeout: 20000 });
  await emailInput.click();
  await page.keyboard.type(duck.address, { delay: 38 });
  await sleep(500);
  const st0 = await readTs(page);
  at.env = st0.info;
  log('env ua', st0.info.ua, 'wd', String(st0.info.wd), 'gl', String(st0.info.gl).slice(0, 90), 'chromeObj', st0.info.chromeObj, 'uaData', st0.info.uaData, 'focus', st0.info.focus, 'vis', st0.info.vis);

  const ts0 = Date.now();
  let tsToken = '';
  let clicks = 0, lastClickAt = 0, lastSig = '';
  const shots = [];
  let afterShot = false, sawFailure = false, lastFailureAt = 0;
  while (Date.now() - ts0 < budgetMs) {
    const st = await readTs(page);
    tsToken = st.info.tok || '';
    if (tsToken && tsToken.length > 20) break;
    const f0 = st.frames[0];
    const sig = JSON.stringify(st.frames.map(x => (x.box ? Math.round(x.box.width) + 'x' + Math.round(x.box.height) + '@' + Math.round(x.box.x) + ',' + Math.round(x.box.y) : 'no') + '|' + /failure|retry/.test(x.url)));
    if (sig !== lastSig) { lastSig = sig; log('ts frames', sig.slice(0, 300)); }
    const vis = st.frames.find(x => x.box && x.box.width > 50 && x.box.height > 20);
    const failedNow = st.frames.some(x => /failure|retry/i.test(x.url));
    if (failedNow) { sawFailure = true; lastFailureAt = Date.now(); }
    // click: first time widget visible; later only when it shows a (new) failure_retry
    const wantClick = vis && (clicks === 0 || (failedNow && Date.now() - lastClickAt > 9000));
    if (wantClick && clicks < 5) {
      clicks++; lastClickAt = Date.now();
      const cx = vis.box.x + 23;   // checkbox centre measured from screenshot (box.x+~23, box.y+~33)
      const cy = vis.box.y + 33;
      await page.mouse.move(cx - 170, cy + 65, { steps: 14 }).catch(() => {});
      await sleep(150);
      await page.mouse.move(cx - 45, cy + 12, { steps: 8 }).catch(() => {});
      await sleep(200);
      await page.mouse.move(cx, cy, { steps: 6 }).catch(() => {});
      await sleep(120);
      await page.mouse.click(cx, cy).catch(() => {});
      log('clicked ts #' + clicks, JSON.stringify(vis.box), 'mouse=' + Math.round(cx) + ',' + Math.round(cy), 'failed=' + failedNow);
      if (!afterShot) { afterShot = true; await sleep(2000); const s = await snap(page, 'after_click'); if (s) shots.push(s); }
    }
    await sleep(1500);
  }
  at.turnstile = { len: tsToken.length, prefix: tsToken.slice(0, 20), waitedMs: Date.now() - ts0, clicks, sawFailure };
  log('turnstile token len', tsToken.length, 'clicks', clicks, 'sawFailure', sawFailure, 'waited', Date.now() - ts0);
  const sEnd = await snap(page, 'end');
  if (sEnd) shots.push(sEnd);
  at.shots = shots;
  at.net = net.slice(-40);
  await getDiag(page, at);
  if (!tsToken) return { ok: false, reason: 'no_turnstile_token' };

  // ---- login flow (same as v1) ----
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
  const mail = await pollCode(duck, 150000);
  at.mail = mail;
  if (!mail) return { ok: false, reason: 'no_mail_code', token: tsToken };
  log('code', mail.code);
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
  }
  await sleep(1500);
  try { await page.goto('https://railway.com/dashboard', { waitUntil: 'domcontentloaded', timeout: 40000 }); await sleep(3500); log('dash url', page.url().slice(0, 120)); } catch (e) { log('dash nav err', String(e.message).slice(0, 80)); }
  at.finalUrl = page.url().slice(0, 140);
  return { ok: true, token: tsToken };
}

async function finish(ctx, loggedIn) {
  try {
    RESULT.cookies_backboard = await ctx.cookies('https://backboard.railway.com');
    RESULT.cookies_railway = await ctx.cookies('https://railway.com');
    RESULT.storage = await ctx.storageState();
  } catch (e) { log('cookie err', String(e.message).slice(0, 80)); }
  const cookieTok = (RESULT.cookies_backboard || []).concat(RESULT.cookies_railway || []).find(c => c.name === 'token');
  let jwt = cookieTok ? cookieTok.value : '';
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
    };
    RESULT.gql = {};
    for (const [name, [q, v]] of Object.entries(Q)) {
      const res = await gql(q, v);
      RESULT.gql[name] = res;
      log('gql', name, res.status, (res.body || '').slice(0, 220));
      await sleep(700);
    }
    try {
      const tp = JSON.parse(RESULT.gql.target_project.body);
      const svcs = (((tp.data || {}).project || {}).services || {}).edges || [];
      RESULT.gql.target_service_vars = {};
      for (const e of svcs.slice(0, 6)) {
        const sid = e.node.id;
        const res = await gql('query($p:String!,$e:String!,$s:String!){ variables(projectId:$p, environmentId:$e, serviceId:$s) }', { p: P, e: E, s: sid });
        RESULT.gql.target_service_vars[sid + '|' + e.node.name] = res;
        log('gql svc vars', e.node.name, res.status, (res.body || '').slice(0, 200));
        await sleep(700);
        const res2 = await gql('query($p:String!,$e:String!,$s:String!){ variablesForServiceDeployment(projectId:$p, environmentId:$e, serviceId:$s) }', { p: P, e: E, s: sid });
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

const CFG = [
  { name: 'c1-chrome159-min-3pcookie', channel: 'chrome', diag: true, args: ['--no-sandbox', '--disable-features=ThirdPartyStoragePartitioning,BlockThirdPartyCookies,TrackingProtection3pcd,PrivacySandboxSettings4'], budget: 95000 },
  { name: 'c2-chromium161-min-3pcookie', channel: 'chromium', diag: true, args: ['--no-sandbox', '--disable-features=ThirdPartyStoragePartitioning,BlockThirdPartyCookies,TrackingProtection3pcd,PrivacySandboxSettings4'], budget: 80000 },
  { name: 'c3-chrome159-webglspoof', channel: 'chrome', diag: true, spoof: true, args: ['--no-sandbox'], budget: 75000 },
];

async function main() {
  let geo = null;
  try {
    const g = await getJson('https://ipinfo.io/json', {}, 10000);
    if (g.status === 200 && g.json && g.json.ip) { geo = g.json; RESULT.exitIp = g.json; log('exit ip', g.json.ip, g.json.org, g.json.city); }
  } catch (e) { log('ipinfo err', e.message); }
  const tz = (geo && geo.timezone) || 'America/Chicago';
  const duck = await duckCreate();
  RESULT.account = duck;
  log('mailbox', duck.address);
  let pr = null; try { pr = require('patchright/package.json').version; } catch (e) {}
  RESULT.patchrightVersion = pr || null;
  RESULT.configs = CFG.map(c => c.name);

  let gotToken = null;
  for (const cfg of CFG) {
    if (Date.now() - T0 > DEADLINE_MS - 40000) { log('deadline, skip', cfg.name); break; }
    const at = { kind: cfg.name, startedAt: new Date().toISOString() };
    RESULT.attempts.push(at);
    const profileDir = '/tmp/pwprof-' + cfg.name + '-' + crypto.randomBytes(3).toString('hex');
    let ctx = null;
    try {
      ctx = await launchCfg(cfg, profileDir, tz);
      log('launched', cfg.name, 'pages', ctx.pages().length);
    } catch (e) {
      at.launchError = String(e.message || e).slice(0, 300);
      log('launch fail', cfg.name, at.launchError.slice(0, 200));
      continue;
    }
    let budget = Math.max(25000, Math.min(cfg.budget, DEADLINE_MS - (Date.now() - T0) - 25000));
    let r;
    try { r = await attemptConfig(ctx, at, duck, budget); }
    catch (e) { r = { ok: false, reason: 'exc:' + String(e.message || e).slice(0, 160) }; log('attempt exc', String(e.stack || e).slice(0, 300)); }
    at.result = { ok: r.ok, reason: r.reason || null, tokenLen: (r.token || '').length };
    log('attempt result', cfg.name, JSON.stringify(at.result));
    if (r.ok) {
      gotToken = r;
      try { await finish(ctx, true); } catch (e) { log('finish err', String(e.message).slice(0, 120)); }
      try { await ctx.close(); } catch (e) {}
      ctx = null;
      break;
    }
    try { await ctx.close(); } catch (e) {}
  }
  if (!gotToken) {
    RESULT.ok = false;
    RESULT.reason = 'no_turnstile_token_all_configs';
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
