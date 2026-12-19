// 在网页内执行的函数（必须自包含，通过 toString 注入）
function pageVote() {
  const t = document.body.innerText || '';
  const bad = s => /你的结论/.test(s);
  const full = /最终答案[\s*_】)]*[:：]\s*([^\n；;]{1,80}?)\s*[；;]\s*把握[\s*_】)]*[:：]\s*\**(高|中|低)/g;
  let m, last = null;
  while ((m = full.exec(t))) { if (!bad(m[1])) last = { ans: m[1], conf: m[2], idx: m.index }; }
  if (!last) {
    const loose = /最终答案[\s*_】)]*[:：]\s*([^\n]{1,80})/g;
    while ((m = loose.exec(t))) { if (!bad(m[1])) last = { ans: m[1], conf: '未标', idx: m.index }; }
  }
  if (!last) return { ok: false };
  const ctx = t.slice(Math.max(0, last.idx - 160), last.idx).replace(/\s+/g, ' ').trim();
  return { ok: true, ans: last.ans, conf: last.conf, ctx };
}

function pageCapture(sels, snip) {
  const pick = l => l.filter(e => e.innerText && e.innerText.trim());
  for (const s of sels) {
    let l = []; try { l = pick([...document.querySelectorAll(s)]); } catch (e) {}
    if (l.length) return l[l.length - 1].innerText.trim();
  }
  const t = document.body.innerText || '';
  if (snip) { const i = t.lastIndexOf(snip); if (i >= 0) { const r = t.slice(i + snip.length).trim(); if (r.length > 20) return r; } }
  const l = pick([...document.querySelectorAll('[class*="markdown"]')]);
  return l.length ? l[l.length - 1].innerText.trim() : '';
}

// 讨论组：统计页面里“有效发言标记对”的数量，并取最后一条；同时给出尚未写完的部分
function pageSpeech(anchor) {
  const t = document.body.innerText || '';
  const re = /【发言开始】([\s\S]*?)【发言结束】/g;
  let m, n = 0, last = null;
  while ((m = re.exec(t))) {
    const b = m[1].trim();
    if (!b || /^[（(]你的发言[）)]$/.test(b) || b.includes('（角色名称）')) continue;
    n++; last = b;
  }
  const o = t.lastIndexOf('【发言开始】');
  const partial = (o >= 0 && t.indexOf('【发言结束】', o) < 0) ? t.slice(o + 6).trim() : '';
  // 兜底：以本条提示词末尾的唯一编号为锚点，处理“缺开始标记”或“缺结束标记”的回复
  let alt = null, rest = '';
  const i = anchor ? t.lastIndexOf(anchor) : -1;
  if (i >= 0) {
    const r = t.slice(i + anchor.length);
    rest = r.trim().slice(0, 1500);
    const e = r.lastIndexOf('【发言结束】');
    if (e >= 0) alt = { kind: 'end', text: r.slice(0, e).replace(/^\s*【发言开始】/, '').trim() };
    else {
      const sm = /立场[:：]\s*(同意|有异议)/g; let x, end = -1;
      while ((x = sm.exec(r))) end = x.index + x[0].length;
      if (end >= 0) alt = { kind: 'stance', text: r.slice(0, end).replace(/^\s*【发言开始】/, '').trim() };
    }
  }
  return { n, last, partial, alt, rest, tail: t.slice(-300) };
}
module.exports = { pageVote, pageCapture, pageSpeech };
