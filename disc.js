// 讨论组：纯函数（提示词、立场解析、导出），可单独用 node 测试
const strip = s => String(s || '').replace(/【发言开始】|【发言结束】/g, '').trim();
const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);

function parseStance(text) {
  const re = /\n?[ \t]*立场[:：]\s*(同意|有异议)\s*$/;
  const m = String(text || '').match(re);
  if (!m) return { text: String(text || '').trim(), stance: '' };
  return { text: text.replace(re, '').trim(), stance: m[1] };
}

const FORMAT = '【发言开始】\n（你的发言）\n【发言结束】';

function firstPrompt({ name, names, topic, maxChars, round, lines, tag }) {
  return '你将参加一场多人讨论。参与者：' + names.join('、') + '（你是其中之一，名叫「' + name + '」）。\n话题：' + topic +
    '\n规则：\n1. 只代表你自己发言，不要替别人说话。\n2. 每次发言不超过 ' + maxChars + ' 字，可以回应前面的发言，不要重复别人已经说过的内容。\n3. 发言必须放在标记里：\n' + FORMAT +
    '\n4. 如果你认为讨论已经形成一致结论，在发言结尾另起一行写“立场：同意”，否则写“立场：有异议”。\n' +
    (lines.length ? '目前已有的发言：\n' + lines.join('\n') + '\n' : '') + '现在轮到你发言（第 ' + round + ' 轮）。' + (tag ? '\n（编号：' + tag + '）' : '');
}

function updatePrompt({ maxChars, round, lines, tag, myRole }) {
  return '【讨论更新】自你上次发言后：\n' + (lines.length ? lines.join('\n') : '（暂无新发言）') +
    '\n现在轮到你发言（第 ' + round + ' 轮），请' + (myRole ? '以「' + myRole + '」的身份' : '') + '继续按标记格式，不超过 ' + maxChars + ' 字。' + (tag ? '\n（编号：' + tag + '）' : '');
}

const JUNK = ['内容由AI生成', '内容由 AI 生成', '请仔细甄别', '仅供参考'];
// 兜底抓取时，去掉页面底部的固定杂字（只在识别点之后 20 字以上才截）
function trimJunk(text, extra) {
  let cut = text.length;
  for (const j of JUNK.concat(extra || [])) { const i = text.indexOf(j); if (i > 20 && i < cut) cut = i; }
  return text.slice(0, cut).trim();
}

function roleFirstPrompt({ name, topic, maxChars, round, lines, tag, roles, myRole }) {
  const table = roles.map(r => '- ' + r.name + '：' + r.role + (r.duty ? '（' + r.duty + '）' : '')).join('\n');
  return '【角色已确定】\n' + table + '\n你是「' + name + '」，你的角色是「' + myRole + '」。请始终以这个角色的立场和职责发言。\n任务场景：' + topic +
    '\n规则：\n1. 只代表你自己发言，不要替别人说话。\n2. 每次发言不超过 ' + maxChars + ' 字，可以回应前面的发言，不要重复别人说过的内容，要推动任务向前。\n3. 发言必须放在标记里：\n' + FORMAT +
    '\n4. 如果你认为已经形成可执行的一致结论，在发言结尾另起一行写“立场：同意”，否则写“立场：有异议”。\n' +
    (lines.length ? '目前已有的发言：\n' + lines.join('\n') + '\n' : '') + '现在轮到你发言（第 ' + round + ' 轮）。' + (tag ? '\n（编号：' + tag + '）' : '');
}

function claimPrompt({ name, names, scene, taken, note, tag }) {
  return '你将和其他 AI 一起完成一项任务。参与者：' + names.join('、') + '（你是「' + name + '」）。\n任务场景：' + scene +
    '\n请为这件事认领一个最合适的角色，不要与已认领的角色重复。已被认领：' + (taken.length ? taken.map(x => x.name + '→' + x.role).join('；') : '无') + '。' + (note ? '\n' + note : '') +
    '\n只按下面的格式回复，不要多说：\n【发言开始】\n角色：（角色名称）\n职责：（一句话）\n风格或立场：（一句话）\n【发言结束】\n（编号：' + tag + '）';
}

function parseClaim(text) {
  const g = re => { const m = String(text || '').match(re); return m ? m[1].trim() : ''; };
  const role = g(/角色[:：]\s*([^\n]+)/).replace(/[*「」]/g, '');
  if (!role || role === '（角色名称）') return null;
  return { role: role.slice(0, 30), duty: g(/职责[:：]\s*([^\n]+)/).replace(/\*/g, '').slice(0, 80), style: g(/风格(?:或立场)?[:：]\s*([^\n]+)/).replace(/\*/g, '').slice(0, 80) };
}

// 去掉 DeepSeek 联网搜索留下的引用编号（单独成行的数字、孤立的“-”）
function cleanNoise(text) {
  return String(text || '').split('\n')
    .filter(l => !/^\s*[-–—•]?\s*\d{1,3}\s*$/.test(l) && !/^\s*[-–—•]\s*$/.test(l)).join('\n')
    .replace(/([。！？.!?])\s*[-–—]\s*$/gm, '$1').replace(/\n{3,}/g, '\n\n').trim();
}
const looksThinking = text => /^\s*(展开|收起|正在思考|已思考|思考中|深度思考)/.test(String(text || ''));

// 完整讨论记录（给记录员用）：每条按总字数预算裁剪
function buildTranscript(turns, maxTotal) {
  const ts = turns.filter(t => !t.hidden && !t.system && !t.failed && !t.claim);
  const per = Math.max(150, Math.floor((maxTotal || 8000) / Math.max(1, ts.length)));
  return ts.map(t => '[' + (t.round ? '第' + t.round + '轮 ' : '') + t.who + (t.role ? '（' + t.role + '）' : '') + ']：' + clip(strip(t.text).replace(/\s+/g, ' '), per)).join('\n');
}

function summaryPrompt({ topic, roles, transcript, reason, tag }) {
  return '你是本次讨论的记录员，请根据下面的完整讨论记录写一份结论纪要。要求忠实于讨论内容，不要编造没人说过的观点；如果没有形成一致结论，要如实写出分歧和各方倾向。\n\n【话题或任务场景】\n' + topic +
    (roles ? '\n\n【成员与角色】\n' + roles.map(r => '- ' + r.name + '：' + r.role + (r.duty ? '（' + r.duty + '）' : '')).join('\n') : '') +
    '\n\n【讨论记录】\n' + transcript + '\n\n【讨论结束原因】' + reason +
    '\n\n请按以下结构撰写，不超过 800 字：\n一、最终结论（用一两句话回答话题；若没有一致结论，写“未形成一致结论”并说明主要倾向）\n二、主要共识\n三、主要分歧（写明谁持什么观点、理由是什么）\n四、行动建议或下一步（' + (roles ? '按角色列出' : '尽量具体') + '）\n五、尚待核实的问题\n六、可信度（高/中/低）及理由\n把全文放在标记里：\n' + FORMAT + (tag ? '\n（编号：' + tag + '）' : '');
}

function exportMd(d, names) {
  let s = '# 讨论记录\n\n话题：' + d.topic + '\n\n成员：' + names.join('、') + '\n\n导出时间：' + new Date().toLocaleString('zh-CN') + '\n';
  if (d.summary) s += '\n## 结论纪要（记录员：' + d.summary.who + '）\n\n' + d.summary.text + '\n';
  if (d.roles) s += '\n## 角色\n' + (d.mem || []).map(p => d.roles[p.id] ? '\n- **' + p.name + '**：' + d.roles[p.id].role + '（' + d.roles[p.id].duty + '）' : '').join('') + '\n';
  let r = 0;
  for (const t of d.turns) {
    if (t.hidden) continue;
    if (t.round && t.round !== r && !t.system) { r = t.round; s += '\n## 第 ' + r + ' 轮\n'; }
    s += '\n**' + t.who + '**' + (t.stance ? '（立场：' + t.stance + '）' : '') + '：' + t.text + '\n';
  }
  return s;
}
module.exports = { strip, clip, parseStance, firstPrompt, updatePrompt, exportMd, trimJunk, roleFirstPrompt, claimPrompt, parseClaim, cleanNoise, looksThinking, buildTranscript, summaryPrompt };
