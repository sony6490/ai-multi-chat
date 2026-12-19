const { app, BrowserWindow, WebContentsView, ipcMain, Menu, clipboard, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { SUFFIX, computeTally } = require('./vote');
const { pageVote, pageCapture, pageSpeech } = require('./pagefns');
const D = require('./disc');

// 固定用户数据目录：开发运行与安装版共用同一份登录状态和设置
app.setPath('userData', path.join(app.getPath('appData'), 'ai-multi-chat'));
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
app.userAgentFallback = app.userAgentFallback.replace(new RegExp('\\s(Electron|' + reEsc(app.getName()) + ')\\/\\S+', 'g'), '');

const SB_OPEN = 200, SB_SHUT = 48, PAD = 8, HDR = 34, INPUT = 104;
const LAYOUTS = [[1, 1], [2, 1], [3, 1], [2, 2], [3, 2], [4, 2], [3, 3]]; // [列, 行]
// 平台配置：用户数据目录里有 platforms.json 就优先用它（自定义覆盖），否则用程序自带的
function loadPlatforms() {
  const bundled = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'platforms.json');
  const user = path.join(app.getPath('userData'), 'platforms.json');
  try { if (fs.existsSync(user)) return JSON.parse(fs.readFileSync(user, 'utf8')); } catch (e) {}
  return JSON.parse(fs.readFileSync(bundled, 'utf8'));
}
const platforms = loadPlatforms();
const dataFile = n => path.join(app.getPath('userData'), n);
const readJson = (n, d) => { try { return JSON.parse(fs.readFileSync(dataFile(n), 'utf8')); } catch (e) { return d; } };
const writeJson = (n, v) => { try { fs.writeFileSync(dataFile(n), JSON.stringify(v, null, 1)); } catch (e) {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));

let settings = {
  selected: platforms.slice(0, 4).map(p => p.id), layout: 3, zoom: 0.8, sidebar: true, models: {}, vote: false, judge: '', maxChars: 1500,
  mode: 'grid', members: ['deepseek', 'kimi', 'doubao', 'zhipu', 'yuanbao'], gRounds: 4, gChars: 200, gWait: 240, gRole: false, gConfirm: true, gAutoSum: true, gRecorder: '',
  ...readJson('settings.json', {})
};
if (!LAYOUTS[settings.layout]) settings.layout = 3;
const save = () => writeJson('settings.json', settings);
const cap = () => LAYOUTS[settings.layout][0] * LAYOUTS[settings.layout][1];
const byId = id => platforms.find(p => p.id === id);
const visible = () => platforms.filter(p => settings.selected.includes(p.id)).slice(0, cap());
const members = () => platforms.filter(p => settings.members.includes(p.id)).slice(0, 6);

let win, loaded = false;
let focusId = null, overlay = false;
let lastPrompt = '', lastSent = '', lastVote = false, lastTally = null;
let disc = null; // 讨论组状态
const views = {}, attached = new Set();

function ensureView(p) {
  if (views[p.id]) return views[p.id];
  const v = new WebContentsView({ webPreferences: { partition: 'persist:' + p.id, contextIsolation: true, sandbox: true } });
  const wc = v.webContents;
  wc.setWindowOpenHandler(({ url }) => { wc.loadURL(url); return { action: 'deny' }; });
  wc.on('dom-ready', () => wc.setZoomFactor(settings.zoom));
  wc.on('before-input-event', (e, i) => { if (i.type === 'keyDown' && i.control && i.shift && i.key.toLowerCase() === 'i') wc.toggleDevTools(); });
  wc.loadURL(p.url);
  return (views[p.id] = v);
}

const judgePlatform = vis => vis.find(p => p.id === settings.judge) || vis[0];

function layout() {
  if (!win) return;
  const [W, H] = win.getContentSize();
  const SB = settings.sidebar ? SB_OPEN : SB_SHUT;
  const group = settings.mode === 'group';
  const fp = focusId && byId(focusId);
  const x0 = SB + PAD, y0 = PAD, x1 = W - PAD, y1 = H - INPUT - 2 * PAD, aw = x1 - x0, ah = y1 - y0;
  let cells = [], vis = [], chat = null;
  if (fp) { cells = [{ x: x0, y: y0, w: aw, h: ah }]; vis = [fp]; }
  else if (group) {
    const mem = members(), chatW = Math.floor(aw * 0.54), gx = x0 + chatW + PAD, gw = x1 - gx;
    const gc = mem.length <= 1 ? 1 : 2, gr = Math.max(1, Math.ceil(mem.length / gc));
    const gcw = Math.floor((gw - (gc - 1) * PAD) / gc), gch = Math.floor((ah - (gr - 1) * PAD) / gr);
    chat = { x: x0, y: y0, w: chatW, h: ah };
    cells = mem.map((p, i) => ({ x: gx + (i % gc) * (gcw + PAD), y: y0 + Math.floor(i / gc) * (gch + PAD), w: gcw, h: gch }));
    vis = mem;
  } else {
    const [cols, rows] = LAYOUTS[settings.layout];
    const cw = Math.floor((aw - (cols - 1) * PAD) / cols), ch = Math.floor((ah - (rows - 1) * PAD) / rows);
    for (let i = 0; i < cols * rows; i++) cells.push({ x: x0 + (i % cols) * (cw + PAD), y: y0 + Math.floor(i / cols) * (ch + PAD), w: cw, h: ch });
    vis = visible();
  }
  if (overlay) vis = [];
  for (const p of platforms) {
    if (!vis.includes(p) && attached.has(p.id)) { win.contentView.removeChildView(views[p.id]); attached.delete(p.id); }
  }
  const zoom = (group && !fp) ? Math.min(settings.zoom, 0.6) : settings.zoom;
  vis.forEach((p, i) => {
    const v = ensureView(p);
    if (!attached.has(p.id)) { win.contentView.addChildView(v); attached.add(p.id); }
    const c = cells[i];
    v.setBounds({ x: c.x, y: c.y + HDR, width: c.w, height: c.h - HDR });
    v.webContents.setZoomFactor(zoom);
  });
  const jp = judgePlatform(visible());
  if (loaded) win.webContents.send('state', {
    platforms: platforms.map(({ id, name, color }) => ({ id, name, color })),
    selected: settings.selected, visible: vis.map(p => p.id), layout: settings.layout, layouts: LAYOUTS,
    zoom: settings.zoom, sidebar: settings.sidebar, models: settings.models, cells, HDR, SB,
    input: { x: x0, y: H - INPUT - PAD, w: x1 - x0, h: INPUT },
    area: { x: x0, y: y0, w: aw, h: ah },
    vote: settings.vote, judgeName: jp ? jp.name : '无', focus: focusId, hasTally: !!lastTally,
    mode: settings.mode, members: settings.members, chat, gopt: { rounds: settings.gRounds, chars: settings.gChars, wait: settings.gWait, role: settings.gRole, confirm: settings.gConfirm, autosum: settings.gAutoSum, recorder: settings.gRecorder },
    disc: disc && { state: disc.state, topic: disc.topic, round: disc.round, maxRounds: disc.maxRounds, status: disc.status, roles: disc.roles || {}, role: disc.role, summary: disc.summary || null,
      memIds: disc.mem.map(p => ({ id: p.id, name: p.name, color: p.color })), turns: disc.turns.map((t, i) => ({ ...t, i })).filter(t => !t.hidden) },
    overlay: overlay && lastTally ? {
      tier: lastTally.tier, total: lastTally.total, unknown: lastTally.unknown,
      opts: lastTally.opts.map(o => ({ label: o.label, count: o.count, names: o.names })),
      rows: lastTally.rows.map(r => ({ name: r.name, ok: r.ok, ans: r.ans || '', conf: r.conf || '', ctx: (r.ctx || '').slice(-120) }))
    } : null
  });
}
const toast = m => win && win.webContents.send('toast', m);

// ---------- 在网页内执行的函数（必须自包含） ----------
const runPage = (wc, fn, ...args) => wc.executeJavaScript(`(${fn.toString()})(${args.map(a => JSON.stringify(a)).join(',')})`, true);

function pageLocate(inputSels) {
  const vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 20 && r.height > 10 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const list = s => { try { return [...document.querySelectorAll(s)].filter(vis); } catch (e) { return []; } };
  let el = null;
  for (const s of inputSels) { const l = list(s); if (l.length) { el = l[l.length - 1]; break; } }
  if (!el) {
    const l = list('textarea,[contenteditable="true"],[contenteditable=""],[role="textbox"]');
    l.sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return rb.width * rb.height - ra.width * ra.height; });
    el = l[0] || null;
  }
  if (!el) return { ok: false, msg: '未找到输入框（可能未登录，或需更新 platforms.json）' };
  document.querySelectorAll('[data-ai-target]').forEach(n => n.removeAttribute('data-ai-target'));
  el.setAttribute('data-ai-target', '1');
  el.scrollIntoView({ block: 'center' });
  const r = el.getBoundingClientRect();
  const cn = typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] : '';
  return { ok: true, x: r.left + r.width / 2, y: r.top + r.height / 2, info: el.tagName.toLowerCase() + (cn ? '.' + cn : '') };
}
function pageRead() {
  const e = document.querySelector('[data-ai-target]');
  if (!e) return '';
  return (e.tagName === 'TEXTAREA' || e.tagName === 'INPUT') ? e.value : (e.innerText || e.textContent || '');
}
function pageFill(text) {
  const el = document.querySelector('[data-ai-target]');
  if (!el) return false;
  el.focus();
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  } else { document.execCommand('selectAll', false, null); document.execCommand('insertText', false, text); }
  return true;
}
function pageFindSend(sendSels) {
  const vis = e => { const r = e.getBoundingClientRect(); return r.width > 4 && r.height > 4 && getComputedStyle(e).visibility !== 'hidden'; };
  const ok = b => vis(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true';
  let found = null;
  for (const s of sendSels) { try { const l = [...document.querySelectorAll(s)].filter(ok); if (l.length) { found = l[l.length - 1]; break; } } catch (e) {} }
  if (!found) {
    let c = document.querySelector('[data-ai-target]');
    for (let i = 0; i < 6 && c && !found; i++) {
      c = c.parentElement; if (!c) break;
      found = [...c.querySelectorAll('button,[role="button"]')].filter(ok).find(b =>
        /send|发送|提交|submit/i.test((b.getAttribute('aria-label') || '') + (b.title || '') + (typeof b.className === 'string' ? b.className : '') + (b.getAttribute('data-testid') || '')));
    }
  }
  if (!found) return null;
  const r = found.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

async function pageModel(trigger, name) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const vis = e => { const r = e.getBoundingClientRect(); return r.width > 4 && r.height > 4 && getComputedStyle(e).visibility !== 'hidden'; };
  const press = e => ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(t => e.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })));
  let tr = null;
  if (trigger) { try { tr = [...document.querySelectorAll(trigger)].find(vis); } catch (e) {} }
  if (!tr) tr = [...document.querySelectorAll('[aria-haspopup="menu"],[aria-haspopup="listbox"]')].find(vis);
  if (!tr) return { ok: false, msg: '未找到模型菜单入口，请在页面里手动选择（可在 platforms.json 填 modelTrigger）' };
  press(tr);
  if (!name) return { ok: true };
  await sleep(600);
  const items = [...document.querySelectorAll('[role="menuitem"],[role="option"],[role="menuitemradio"],li,button,div')]
    .filter(e => vis(e) && e !== tr && (e.textContent || '').includes(name))
    .sort((a, b) => a.textContent.length - b.textContent.length);
  if (!items.length) return { ok: false, msg: '菜单里没找到「' + name + '」，请手动选择' };
  press(items[0]);
  return { ok: true };
}

function pageAnswer(sels) {
  for (const s of [...sels, '[class*="markdown"]']) {
    let l = []; try { l = [...document.querySelectorAll(s)].filter(e => e.innerText && e.innerText.trim()); } catch (e) {}
    if (l.length) return { ok: true, text: l[l.length - 1].innerText.trim() };
  }
  return { ok: false, msg: '未找到回答内容（可在 platforms.json 填 answer 选择器）' };
}

// ---------- 真实输入（模拟鼠标键盘）+ 校验 ----------
const nrm = s => (s || '').replace(/\s+/g, '');
async function realClick(wc, cx, cy) {
  const z = wc.getZoomFactor(), x = Math.round(cx * z), y = Math.round(cy * z);
  wc.sendInputEvent({ type: 'mouseMove', x, y });
  wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
}
function pressKey(wc, key, mods = []) {
  wc.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: mods });
  if (key === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: 'Enter', modifiers: mods });
  wc.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers: mods });
}

async function injectOne(p, text) {
  const wc = views[p.id].webContents, snip = nrm(text).slice(0, 20);
  const fail = msg => ({ name: p.name, ok: false, msg });
  try {
    const loc = await runPage(wc, pageLocate, p.input || []);
    if (!loc.ok) return fail(loc.msg);
    wc.focus(); await sleep(100);
    await realClick(wc, loc.x, loc.y); await sleep(150);
    pressKey(wc, 'A', ['control']); await sleep(80);
    await wc.insertText(text); await sleep(350);
    let cur = await runPage(wc, pageRead);
    if (!nrm(cur).includes(snip)) {
      await runPage(wc, pageFill, text); await sleep(400);
      cur = await runPage(wc, pageRead);
      if (!nrm(cur).includes(snip)) return fail('文字未能写入输入框（命中元素 ' + loc.info + '）');
    }
    const sr = await runPage(wc, pageFindSend, p.send || []);
    if (sr) await realClick(wc, sr.x, sr.y); else pressKey(wc, 'Enter');
    await sleep(900);
    cur = await runPage(wc, pageRead);
    if (nrm(cur).includes(snip)) {
      if (sr) pressKey(wc, 'Enter');
      else { const sr2 = await runPage(wc, pageFindSend, []); if (sr2) await realClick(wc, sr2.x, sr2.y); }
      await sleep(900);
      cur = await runPage(wc, pageRead);
      if (nrm(cur).includes(snip)) return fail('已填入但未发出，请手动点发送（元素 ' + loc.info + '）');
    }
    return { name: p.name, ok: true, msg: '' };
  } catch (e) { return fail(String(e.message || e)); }
}

// ---------- 汇总：投票 + 裁判综合 ----------
const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const TIER = { strong: '强共识', weak: '弱共识', split: '意见分裂', insufficient: '有效回答不足3家' };

async function resetView() { if (focusId || overlay) { focusId = null; overlay = false; layout(); await sleep(500); } }

async function doTally() {
  const vis = visible(), rows = [];
  for (const p of vis) {
    let r = { ok: false };
    try { r = await runPage(views[p.id].webContents, pageVote); } catch (e) {}
    rows.push({ id: p.id, name: p.name, ...r });
  }
  lastTally = computeTally(rows);
  const t = lastTally;
  win.webContents.send('tally', { tier: t.tier, total: t.total, unknown: t.unknown, opts: t.opts.map(o => ({ label: o.label, count: o.count })), unparsed: rows.filter(r => !r.ok).map(r => r.name) });
  layout();
  if (t.tier !== 'strong') await doSynth(true);
}

async function doSynth(withTally) {
  const vis = visible();
  if (!vis.length) return toast('没有已显示的平台');
  const snip = lastSent.trim().split(/\n/).pop().slice(-30);
  const got = [];
  for (const p of vis) {
    try { const t = await runPage(views[p.id].webContents, pageCapture, p.answer || [], snip); if (t && t.trim()) got.push(t.trim()); } catch (e) {}
  }
  if (got.length < 2) return toast('抓取到的回答不足 2 份（可在 platforms.json 补 answer 选择器）');
  const max = settings.maxChars || 1500;
  const cut = s => s.length > max ? s.slice(0, Math.floor(max * 0.7)) + '\n…（中间省略）…\n' + s.slice(-Math.floor(max * 0.3)) : s;
  const body = shuffle(got).map((t, i) => '回答' + 'ABCDEFGHI'[i] + '：\n' + cut(t)).join('\n\n');
  let tallyLine = '';
  if (withTally && lastTally && lastTally.total) {
    const parts = lastTally.opts.map(o => o.label + ' ' + o.count + '票');
    if (lastTally.unknown) parts.push('无法判断 ' + lastTally.unknown + '票');
    tallyLine = '【投票情况】' + parts.join('、') + '（' + TIER[lastTally.tier] + '）\n\n';
  }
  const prompt = '你是一名公正的评审。下面是同一个问题的 ' + got.length + ' 份独立回答（已匿名并随机排序）。请不要因为多数一致就采信，要评估各自的理由是否充分。\n\n【原始问题】\n' + lastPrompt +
    '\n\n' + tallyLine + '【各份回答】\n' + body +
    '\n\n请按以下结构输出：\n1. 共识点\n2. 分歧点（说明分歧原因，并判断哪一方理由更充分）\n3. 各回答中独有且有价值的观点\n4. 可能有误或需要核实的内容\n5. 最终结论（给出明确结论）\n6. 置信度（高/中/低）及理由';
  const jp = judgePlatform(vis);
  focusId = jp.id; overlay = false; layout(); await sleep(600);
  const r = await injectOne(jp, prompt);
  toast(r.ok ? '已发送给裁判「' + jp.name + '」，请在放大窗格查看，看完点“返回分屏”' : jp.name + '：' + r.msg);
}

// ---------- 讨论组 ----------
const waitLoad = (wc, ms = 20000) => new Promise(res => { let done = false; const f = () => { if (!done) { done = true; res(); } }; wc.once('did-finish-load', f); setTimeout(f, ms); });

// 向某位成员发一条提示词并等待其按标记回复。返回 {text,partial} / {fail,detail} / null（被手动停止）
async function askMember(p, prompt) {
  const d = disc, wc = views[p.id].webContents;
  const tag = (d.seq = (d.seq || 0) + 1), anchor = '（编号：' + tag + '）';
  prompt = prompt.replace('@@TAG@@', String(tag));
  let n0 = 0;
  try { n0 = (await runPage(wc, pageSpeech, '')).n; } catch (e) {}
  let inj = await injectOne(p, prompt);
  if (!inj.ok && !d.stop) { await sleep(1500); inj = await injectOne(p, prompt); }
  if (!inj.ok) return { fail: inj.msg };
  const t0 = Date.now(), waitMs = (settings.gWait || 240) * 1000;
  let text = '', partial = false, viaAlt = false, lastAlt = '', last = null;
  while (Date.now() - t0 < waitMs) {
    if (d.stop) return null;
    await sleep(1500);
    let s = null; try { s = await runPage(wc, pageSpeech, anchor); } catch (e) {}
    if (!s) continue;
    last = s;
    if (s.n > n0) { await sleep(800); try { s = await runPage(wc, pageSpeech, anchor); } catch (e) {} text = s.last; break; }
    if (s.alt && s.alt.text) {
      if (s.alt.kind === 'end') { text = s.alt.text; viaAlt = true; break; }
      if (s.alt.kind === 'stance') { if (s.alt.text === lastAlt) { text = s.alt.text; viaAlt = true; break; } lastAlt = s.alt.text; }
    }
  }
  if (!text) {
    try { last = await runPage(wc, pageSpeech, anchor); } catch (e) {}
    const cand = last && (last.partial || (last.rest && last.rest.length > 30 ? last.rest : ''));
    if (cand) { text = cand; partial = true; viaAlt = true; }
  }
  if (!text) return { fail: '超时仍未检测到有效发言（该模型可能没按格式回复，或页面还没生成完）', detail: last && last.tail };
  if (viaAlt) text = D.trimJunk(D.strip(text), p.junk);
  if (partial && D.looksThinking(text)) return { fail: '模型还在思考，超过等待上限（可调大“等待上限”，写完后点“重试”补抓）', detail: last && last.tail };
  return { text: D.cleanNoise(text), partial };
}

const roleList = d => d.mem.map(x => ({ name: x.name, role: (d.roles[x.id] || {}).role || '自由发言者', duty: (d.roles[x.id] || {}).duty || '' }));

async function speak(p, r) {
  const d = disc, since = d.seen[p.id];
  d.speaking = true;
  try {
    d.status[p.id] = '思考中'; d.nowId = p.id; layout();
    const lines = d.turns.slice(since || 0).filter(t => t.who !== p.name && !t.failed && !t.claim).map(t => '[' + t.who + ']：' + D.clip(D.strip(t.text), 600));
    d.seen[p.id] = d.turns.length;
    const myRole = d.role && d.roles[p.id] ? d.roles[p.id].role : '';
    const args = { name: p.name, names: d.mem.map(x => x.name), topic: d.topic, maxChars: d.maxChars, round: r, lines, tag: '@@TAG@@', myRole, roles: d.role ? roleList(d) : null };
    const prompt = since === undefined ? (d.role ? D.roleFirstPrompt(args) : D.firstPrompt(args)) : D.updatePrompt(args);
    const res = await askMember(p, prompt);
    if (!res) return null;
    if (res.fail) {
      d.seen[p.id] = since; d.status[p.id] = '失败';
      return { who: p.name, color: p.color, round: r, role: myRole, text: '（发言失败：' + res.fail + '）', failed: true, detail: String(res.detail || '').replace(/\s+/g, ' ').slice(-200) };
    }
    const st = D.parseStance(D.strip(res.text));
    d.status[p.id] = '已发言';
    return { who: p.name, color: p.color, round: r, role: myRole, text: st.text + (res.partial ? ' …（未写完）' : ''), stance: st.stance, partial: res.partial };
  } finally { d.speaking = false; }
}

async function claim(p, taken) {
  const d = disc;
  d.status[p.id] = '思考中'; d.nowId = p.id; layout();
  const ask = note => askMember(p, D.claimPrompt({ name: p.name, names: d.mem.map(x => x.name), scene: d.topic, taken, note, tag: '@@TAG@@' }));
  let res = await ask('');
  if (!res) return null;
  let c = res.fail ? null : D.parseClaim(res.text);
  if (c && taken.some(x => nrm(x.role) === nrm(c.role))) {
    res = await ask('「' + c.role + '」已被认领，请换一个不同的角色。');
    if (!res) return null;
    const c2 = res.fail ? null : D.parseClaim(res.text);
    if (c2) c = c2;
  }
  d.status[p.id] = c ? '已发言' : '失败';
  return c || { role: '自由发言者', duty: '按自己的专长发表意见', style: '本色', noClaim: true };
}

// 页面上已有（超时之后才写完的）发言 → 补到记录里，并让其他成员下次也能看到
async function tryRecover(p, idx) {
  const d = disc, t = d.turns[idx];
  try {
    const s = await runPage(views[p.id].webContents, pageSpeech, '');
    if (!s || !s.last) return false;
    const st = D.parseStance(D.strip(s.last));
    const mine = d.turns.filter(x => x.who === p.name && !x.failed && !x.partial && !x.claim).map(x => nrm(x.text));
    const text = D.cleanNoise(st.text);
    if (!text || mine.includes(nrm(text))) return false;
    const nt = { who: p.name, color: p.color, round: t.round, role: t.role, text, stance: st.stance, recovered: true };
    d.turns[idx] = nt;
    d.turns.push({ ...nt, hidden: true, late: true });
    d.status[p.id] = '已发言';
    return true;
  } catch (e) { return false; }
}

// 结论纪要：由记录员根据完整讨论记录整理，并放在聊天末尾
async function makeSummary(reason) {
  const d = disc;
  const ts = d.turns.filter(t => !t.hidden && !t.system && !t.failed && !t.claim);
  if (ts.length < 2) return toast('讨论内容太少，暂不生成总结');
  const rec = d.mem.find(p => p.id === settings.gRecorder) || d.mem[0];
  const prev = d.state === 'summing' ? 'done' : d.state;
  d.state = 'summing'; d.status[rec.id] = '总结中'; d.stop = false; d.speaking = true; layout();
  try {
    const prompt = D.summaryPrompt({ topic: d.topic, roles: d.role ? roleList(d) : null, transcript: D.buildTranscript(d.turns, 8000), reason, tag: '@@TAG@@' });
    const res = await askMember(rec, prompt);
    if (res && !res.fail && res.text) d.summary = { who: rec.name, color: rec.color, text: res.text };
    else if (res && res.fail) d.turns.push({ who: '系统', system: true, text: '结论纪要生成失败：' + res.fail + '（可点“生成总结”重试）' });
  } catch (e) {
    d.turns.push({ who: '系统', system: true, text: '结论纪要出错：' + (e.message || e) });
  } finally { d.speaking = false; d.status[rec.id] = '等待'; d.state = prev; layout(); }
}

async function runDisc() {
  const d = disc, mem = d.mem;
  let reason = '已达最大轮数';
  try {
    d.state = 'running'; layout();
    await Promise.all(mem.map(async p => { const wc = ensureView(p).webContents; const w = waitLoad(wc); wc.loadURL(p.url); await w; }));
    await sleep(2000);
    if (d.role) {  // 角色认领：依次进行，后面的成员能看到已认领的角色
      const taken = [];
      for (const p of mem) {
        while (d.pause && !d.stop) await sleep(400);
        if (d.stop) break;
        const c = await claim(p, taken);
        if (!c) break;
        d.roles[p.id] = c; taken.push({ name: p.name, role: c.role });
        d.turns.push({ who: p.name, color: p.color, claim: true, text: '角色：' + c.role + '\n职责：' + c.duty + '\n风格/立场：' + c.style + (c.noClaim ? '\n（未能识别认领内容，已按“自由发言者”处理）' : '') });
        layout();
      }
      if (!d.stop && settings.gConfirm) { d.state = 'confirm'; layout(); while (d.state === 'confirm' && !d.stop) await sleep(300); }
      mem.forEach(p => { d.status[p.id] = '等待'; });
      d.state = d.stop ? d.state : 'running'; layout();
    }
    let fails = 0;
    const stance = {};
    if (!d.stop) outer: for (let r = 1; r <= d.maxRounds; r++) {
      d.round = r; layout();
      for (const p of mem) {
        while (d.pause && !d.stop) await sleep(400);
        if (d.stop) break outer;
        const t = await speak(p, r);
        if (!t) break outer;
        d.turns.push(t);
        fails = t.failed ? fails + 1 : 0;
        if (!t.failed) stance[p.id] = t.stance;
        layout();
        if (fails >= 3) { reason = '连续多次发言失败，请检查各成员窗口（是否登录、是否有验证码或限流提示）'; break outer; }
      }
      // 轮末自动补抓：失败或没写完的发言，如果页面上现在已经有完整回复就补上
      for (let i = 0; i < d.turns.length && !d.stop; i++) {
        const t = d.turns[i];
        if (t.round === r && (t.failed || t.partial) && !t.hidden) {
          const p = mem.find(x => x.name === t.who);
          if (p && await tryRecover(p, i)) { stance[p.id] = d.turns[i].stance; layout(); }
        }
      }
      if (mem.every(p => stance[p.id] === '同意')) { reason = '全体表示同意'; break; }
    }
    if (d.stop) reason = '已手动结束';
    d.turns.push({ who: '系统', system: true, text: '讨论结束：' + reason });
  } catch (e) { d.turns.push({ who: '系统', system: true, text: '讨论出错：' + (e.message || e) }); }
  for (const p of mem) d.status[p.id] = '等待';
  d.endReason = reason; d.userStopped = d.stop;
  d.state = 'done'; layout();
  if (settings.gAutoSum && !d.userStopped) { try { await makeSummary(reason); } catch (e) {} }
}

// ---------- IPC ----------
const h = (n, fn) => ipcMain.handle(n, (_e, ...a) => fn(...a));
const discBusy = () => disc && (disc.state === 'running' || disc.state === 'paused' || disc.state === 'confirm' || disc.state === 'summing');
h('ready', () => { loaded = true; layout(); });
h('toggle', id => {
  const i = settings.selected.indexOf(id);
  if (i >= 0) settings.selected.splice(i, 1);
  else {
    settings.selected.push(id);
    const n = settings.selected.length;
    if (n > cap()) { const k = LAYOUTS.findIndex(l => l[0] * l[1] >= n); settings.layout = k < 0 ? LAYOUTS.length - 1 : k; }
  }
  save(); layout();
});
h('setLayout', i => { settings.layout = i; focusId = null; save(); layout(); });
h('setZoom', z => { settings.zoom = z; save(); layout(); });
h('toggleSidebar', () => { settings.sidebar = !settings.sidebar; save(); layout(); });
h('refresh', id => views[id] && views[id].webContents.reload());
h('newChat', id => views[id] && views[id].webContents.loadURL(byId(id).url));
h('newChatAll', () => { for (const id of attached) views[id].webContents.loadURL(byId(id).url); });
h('setVote', v => { settings.vote = !!v; save(); });
h('exitFocus', () => { focusId = null; layout(); });
h('showTally', () => { if (lastTally) { overlay = true; layout(); } });
h('closeOverlay', () => { overlay = false; layout(); });
h('synthNow', async () => { overlay = false; layout(); await sleep(500); await doSynth(true); });
h('summarize', async () => {
  await resetView();
  if (!visible().length) return toast('没有已显示的平台');
  if (!lastPrompt) return toast('请先发送一个问题，等回答完成后再汇总');
  if (lastVote) await doTally(); else await doSynth(false);
});
h('judgeMenu', () => {
  const vis = visible(), cur = judgePlatform(vis);
  const tpl = vis.map(p => ({ label: p.name, type: 'radio', checked: cur && cur.id === p.id, click: () => { settings.judge = p.id; save(); layout(); } }));
  if (!tpl.length) tpl.push({ label: '先勾选平台', enabled: false });
  Menu.buildFromTemplate(tpl).popup({ window: win });
});

// 讨论组
h('setMode', m => { if (discBusy()) return toast('讨论进行中，请先结束'); settings.mode = m; focusId = null; overlay = false; save(); layout(); });
h('toggleMember', id => {
  if (discBusy()) return toast('讨论进行中，不能改成员');
  const i = settings.members.indexOf(id);
  if (i >= 0) settings.members.splice(i, 1); else if (settings.members.length < 6) settings.members.push(id); else return toast('最多 6 位成员');
  save(); layout();
});
h('setGroupOpt', (k, v) => { if (k === 'rounds') settings.gRounds = +v; if (k === 'chars') settings.gChars = +v; if (k === 'wait') settings.gWait = +v; if (k === 'role') settings.gRole = !!v; if (k === 'confirm') settings.gConfirm = !!v; if (k === 'autosum') settings.gAutoSum = !!v; if (k === 'recorder') settings.gRecorder = String(v || ''); save(); layout(); });
h('focusMember', id => { if (discBusy()) return toast('讨论进行中，请先暂停并等当前发言结束，或先结束讨论'); focusId = id; layout(); });
h('groupInput', async text => {
  if (focusId) { focusId = null; layout(); await sleep(500); }
  if (discBusy()) { disc.turns.push({ who: '我', me: true, text, round: disc.round }); layout(); return; }
  const mem = members();
  if (mem.length < 2) return toast('请在左侧至少勾选 2 位成员');
  disc = { topic: text, mem, role: settings.gRole, roles: {}, state: 'running', round: 1, maxRounds: settings.gRounds, maxChars: settings.gChars, turns: [], seen: {}, status: {}, pause: false, stop: false };
  mem.forEach(p => { disc.status[p.id] = '等待'; });
  layout();
  runDisc();
});
h('groupPause', () => { if (disc && disc.state === 'running') { disc.pause = true; disc.state = 'paused'; layout(); } });
h('groupResume', () => { if (disc && disc.state === 'paused') { disc.pause = false; disc.state = 'running'; layout(); } });
h('groupStop', () => { if (discBusy()) { disc.stop = true; disc.pause = false; } });
h('groupRetry', async idx => {
  const d = disc;
  if (!d || d.speaking || d.state === 'running' || d.state === 'confirm') return toast('请先暂停并等当前发言结束，或等讨论结束后再重试');
  const t = d.turns[idx];
  if (!t || !t.failed) return;
  const p = d.mem.find(x => x.name === t.who);
  if (!p) return;
  if (await tryRecover(p, idx)) { layout(); return toast(p.name + '：已补抓到超时后写完的发言'); }
  const nt = await speak(p, t.round);
  if (nt) { d.turns[idx] = nt; if (!nt.failed) d.turns.push({ ...nt, hidden: true, late: true }); }
  layout();
});
h('groupConfirm', list => {
  const d = disc;
  if (!d || d.state !== 'confirm') return;
  (list || []).forEach(x => { const r = d.roles[x.id]; if (r) { r.role = String(x.role || r.role).slice(0, 30); r.duty = String(x.duty || '').slice(0, 80); } });
  d.state = 'running'; layout();
});
h('groupSummary', async () => {
  const d = disc;
  if (!d || d.speaking || !(d.state === 'done' || d.state === 'paused')) return toast('请在讨论结束后，或暂停并等当前发言结束后再生成总结');
  await makeSummary(d.endReason || '讨论暂停中，尚未结束');
});
h('groupCopySummary', () => { if (disc && disc.summary) { clipboard.writeText(disc.summary.text); toast('已复制结论纪要'); } });
h('groupExport', async () => {
  if (!disc || !disc.turns.length) return toast('还没有讨论记录');
  const r = await dialog.showSaveDialog(win, { defaultPath: '讨论记录.md', filters: [{ name: 'Markdown', extensions: ['md'] }] });
  if (r.canceled || !r.filePath) return;
  try { fs.writeFileSync(r.filePath, D.exportMd(disc, disc.mem.map(p => p.name)), 'utf8'); toast('已导出：' + r.filePath); } catch (e) { toast('导出失败：' + e.message); }
});

h('modelMenu', id => {
  const p = byId(id), wc = views[id].webContents;
  const run = async name => { const r = await runPage(wc, pageModel, p.modelTrigger || '', name).catch(e => ({ ok: false, msg: String(e) })); if (!r.ok) toast(p.name + '：' + r.msg); };
  const tpl = (p.models || []).map(name => ({ label: name, type: 'radio', checked: settings.models[id] === name,
    click: () => { settings.models[id] = name; save(); layout(); run(name); } }));
  if (tpl.length) tpl.push({ type: 'separator' });
  tpl.push({ label: '默认模型（不切换）', click: () => { delete settings.models[id]; save(); layout(); } });
  tpl.push({ label: '打开官网模型菜单（手动选）', click: () => run('') });
  Menu.buildFromTemplate(tpl).popup({ window: win });
});

h('copyAnswer', async id => {
  const p = byId(id);
  try {
    const r = await runPage(views[id].webContents, pageAnswer, p.answer || []);
    if (r.ok) { clipboard.writeText(r.text); toast(p.name + '：已复制回答（' + r.text.length + ' 字）'); }
    else toast(p.name + '：' + r.msg);
  } catch (e) { toast(p.name + '：' + e.message); }
});

h('send', async text => {
  await resetView();
  const sent = settings.vote ? text + SUFFIX : text;
  lastPrompt = text; lastSent = sent; lastVote = settings.vote; lastTally = null;
  win.webContents.send('tally', null); layout();
  const out = [];
  for (const p of platforms) if (attached.has(p.id)) out.push(await injectOne(p, sent));
  return out;
});

h('promptMenu', text => {
  const list = readJson('prompts.json', []);
  const tpl = list.map(it => ({ label: it.title, click: () => win.webContents.send('insert', it.text) }));
  if (tpl.length) tpl.push({ type: 'separator' });
  tpl.push({ label: '把当前输入存为提示词', enabled: !!(text && text.trim()), click: () => {
    list.push({ title: text.trim().replace(/\s+/g, ' ').slice(0, 20), text: text.trim() }); writeJson('prompts.json', list); toast('已保存到提示词库'); } });
  tpl.push({ label: '编辑提示词文件…', click: () => { if (!fs.existsSync(dataFile('prompts.json'))) writeJson('prompts.json', []); shell.openPath(dataFile('prompts.json')); } });
  Menu.buildFromTemplate(tpl).popup({ window: win });
});

app.whenReady().then(() => {
  win = new BrowserWindow({ width: 1700, height: 980, backgroundColor: '#86b9d6', title: 'AI 多窗口对话',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true } });
  win.setMenuBarVisibility(false);
  win.loadFile('ui.html');
  win.on('resize', layout);
});
app.on('window-all-closed', () => app.quit());
