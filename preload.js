const { contextBridge, ipcRenderer } = require('electron');
const call = (n) => (...a) => ipcRenderer.invoke(n, ...a);
contextBridge.exposeInMainWorld('api', {
  ready: call('ready'), toggle: call('toggle'), setLayout: call('setLayout'), setZoom: call('setZoom'),
  toggleSidebar: call('toggleSidebar'), refresh: call('refresh'), newChat: call('newChat'), newChatAll: call('newChatAll'),
  modelMenu: call('modelMenu'), copyAnswer: call('copyAnswer'), send: call('send'), promptMenu: call('promptMenu'),
  setVote: call('setVote'), summarize: call('summarize'), judgeMenu: call('judgeMenu'), showTally: call('showTally'),
  closeOverlay: call('closeOverlay'), synthNow: call('synthNow'), exitFocus: call('exitFocus'),
  setMode: call('setMode'), toggleMember: call('toggleMember'), setGroupOpt: call('setGroupOpt'), groupInput: call('groupInput'),
  groupPause: call('groupPause'), groupResume: call('groupResume'), groupStop: call('groupStop'), groupExport: call('groupExport'), groupRetry: call('groupRetry'), groupSummary: call('groupSummary'), groupCopySummary: call('groupCopySummary'), groupConfirm: call('groupConfirm'),
  focusMember: call('focusMember'),
  on: (ch, fn) => ipcRenderer.on(ch, (_e, d) => fn(d))
});
