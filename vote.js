// 纯函数：投票格式后缀、答案归一化、计票与一致度分档（可单独用 node 测试）
const SUFFIX = '\n\n请先简要说明理由，最后一行严格按此格式作答（不要在这一行加其他内容）：最终答案：【你的结论】；把握：高/中/低。若信息不足无法判断，结论写“无法判断”。';

function normAns(raw) {
  let s = String(raw || '').replace(/[*_`【】「」\[\]\s。.,，、]/g, '').replace(/^(最终)?(答案|结论)?[:：]?/, '');
  if (/^(无法判断|信息不足|无法确定|不确定)/.test(s)) return '无法判断';
  const m = s.match(/^(?:选项|选择|选)?([A-Fa-f])(?![A-Za-z])/);
  if (m) return m[1].toUpperCase();
  if (/^(不是|不对|错误|不可以|不能|否|不|no|false)/i.test(s)) return '否';
  if (/^(是|对|正确|可以|能|yes|true)/i.test(s)) return '是';
  return s.slice(0, 30);
}

// rows: [{id,name,ok,ans,conf,ctx}]
function computeTally(rows) {
  const valid = rows.filter(r => r.ok);
  const total = valid.length;
  const groups = {};
  let unknown = 0;
  valid.forEach(r => {
    r.key = normAns(r.ans);
    if (r.key === '无法判断') unknown++;
    else (groups[r.key] = groups[r.key] || []).push(r);
  });
  const opts = Object.entries(groups).map(([label, l]) => ({
    label, count: l.length, high: l.filter(x => x.conf === '高').length, names: l.map(x => x.name)
  })).sort((a, b) => b.count - a.count);
  const top = opts[0];
  let tier = 'split';
  if (total < 3) tier = 'insufficient';
  else if (unknown > total / 2) tier = 'split';
  else if (top && top.count >= Math.ceil(total * 2 / 3) && top.high >= top.count / 2) tier = 'strong';
  else if (top && top.count > total / 2) tier = 'weak';
  return { tier, total, unknown, opts, rows };
}
module.exports = { SUFFIX, normAns, computeTally };
