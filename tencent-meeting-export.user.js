// ==UserScript==
// @name         腾讯会议录制文件链接 纪要/时间轴/逐字稿 一键下载
// @namespace    https://github.com/vaneswh/tencent-meeting-export
// @version      4.2.1
// @description  在腾讯会议云录制分享页一键导出纪要/时间轴/逐字稿为干净 txt;DOM+API双通道抓全文,自动去杂质,按时间排序
// @author       Huan Guo; modified by vaneswh
// @license      MIT
// @match        *://meeting.tencent.com/cw/*
// @run-at       document-idle
// @grant        none
// @homepageURL  https://github.com/vaneswh/tencent-meeting-export
// @supportURL   https://github.com/vaneswh/tencent-meeting-export/issues
// @updateURL    https://raw.githubusercontent.com/vaneswh/tencent-meeting-export/main/tencent-meeting-export.user.js
// @downloadURL  https://raw.githubusercontent.com/vaneswh/tencent-meeting-export/main/tencent-meeting-export.user.js
// ==/UserScript==
(function () {
  'use strict';
  const toolbarId = 'tencent-meeting-export-toolbar';
  if (document.getElementById(toolbarId)) return;
  console.info('[腾讯会议下载器 4.2.1] 开始初始化');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ============ API 网络捕获层(启动即 hook,按需开关) ============
  const apiSentences = new Map(); // 时间戳 -> {sp, body}
  let captureEnabled = false;
  const TEXT_KEYS = ['text','content','message','sentence','word','words','segment','remark','txt'];
  const TIME_KEYS = ['start','begin','starttime','begintime','start_time','time','timestamp','offset','stime','from'];
  const SPK_KEYS  = ['speaker','spk','speakername','startspeaker','username','name','role','who'];

  function extractSentences(data) {
    if (Array.isArray(data?.minutes?.paragraphs)) {
      return data.minutes.paragraphs.map(p => ({
        sp: p.speaker?.user_name || '', time: Number(p.start_time) / 1000,
        body: (p.sentences || []).map(s => (s.words || []).map(w => w.text || '').join('')).join(''),
      })).filter(p => p.body);
    }
    const out = [];
    const walk = (node) => {
      if (Array.isArray(node)) {
        const objs = node.filter((x) => x && typeof x === 'object' && !Array.isArray(x));
        if (objs.length >= 2) {
          const matched = objs.filter((o) =>
            TEXT_KEYS.some((k) => typeof o[k] === 'string' && o[k].trim()) &&
            TIME_KEYS.some((k) => o[k] != null && o[k] !== ''));
          if (matched.length >= 2 && matched.length >= objs.length * 0.5) {
            for (const o of objs) {
              const body = TEXT_KEYS.map((k) => o[k]).find((v) => typeof v === 'string' && v.trim()) || '';
              const time = TIME_KEYS.map((k) => o[k]).find((v) => v != null && v !== '');
              const sp = SPK_KEYS.map((k) => o[k]).find((v) => typeof v === 'string' && v.trim()) || '';
              if (body) out.push({ sp, time, body });
            }
            return;
          }
        }
        node.forEach(walk);
      } else if (node && typeof node === 'object') {
        Object.values(node).forEach(walk);
      }
    };
    walk(data);
    return out;
  }
  function tryCapture(url, text) {
    try {
      const u = new URL(url, location.href);
      if (u.origin === location.origin && u.pathname.endsWith('/minutes/detail')) latestMinutesUrl = u;
    } catch (_) {}
    if (!captureEnabled) return;
    let data; try { data = JSON.parse(text); } catch (e) { return; }
    const sents = extractSentences(data);
    if (!sents.length) return;
    for (const s of sents) {
      const ts = normalizeTs(s.time);
      if (ts && !apiSentences.has(ts)) apiSentences.set(ts, { sp: s.sp, body: s.body });
    }
    console.log(`[API捕获] ${url}  +${sents.length} 句  (累计 ${apiSentences.size})`);
  }
  let latestMinutesUrl = null;

  // Next.js Flight contains serverData even when the transcript tab has not loaded.
  function pageRecordingData() {
    const find = node => {
      if (!node || typeof node !== 'object') return null;
      if (node.serverData?.meeting_info && node.serverData?.recordings) return node.serverData;
      for (const value of Object.values(node)) { const hit = find(value); if (hit) return hit; }
      return null;
    };
    for (const script of document.querySelectorAll('script')) {
      const text = script.textContent || '';
      const marker = 'self.__next_f.push(';
      if (!text.startsWith(marker)) continue;
      try {
        const chunk = JSON.parse(text.slice(marker.length, text.lastIndexOf(')')))[1];
        if (typeof chunk !== 'string') continue;
        for (const line of chunk.split('\n')) {
          try { const hit = find(JSON.parse(line.slice(line.indexOf(':') + 1))); if (hit) return hit; } catch (_) {}
        }
      } catch (_) {}
    }
    return null;
  }

  async function fetchTranscript() {
    let url;
    if (latestMinutesUrl) url = new URL(latestMinutesUrl.href);
    else {
      const data = pageRecordingData();
      if (!data || data.recordings.length !== 1) throw new Error('请先打开所需录制的逐字稿标签，等待文字出现后重试。');
      url = new URL('/wemeet-cloudrecording-webapi/v1/minutes/detail', location.origin);
      const share = new URLSearchParams(data.short_url_info?.long_url || location.search);
      const values = {id: share.get('id') || '', meeting_id: data.meeting_info.meeting_id,
        recording_id: data.recordings[0].id, lang: 'zh', minutes_version: '2',
        support_ai_pro: '1', return_blank_paragraph: 'true'};
      for (const [k,v] of Object.entries(values)) url.searchParams.set(k,v);
    }
    url.searchParams.delete('pid');
    url.searchParams.set('start_pid','0');
    url.searchParams.set('limit','10000');
    const paragraphs = new Map();
    for (let page = 0; page < 1000; page++) {
      const response = await fetch(url.href, {credentials:'same-origin', signal:AbortSignal.timeout(30000)});
      if (!response.ok) throw new Error(`逐字稿请求失败：HTTP ${response.status}`);
      const data = await response.json();
      if (data.code !== 0 || !Array.isArray(data.minutes?.paragraphs)) throw new Error(`逐字稿读取失败：${data.message || data.code}，请确认页面已解锁并能浏览文字。`);
      const batch = data.minutes.paragraphs;
      const before = paragraphs.size;
      for (const p of batch) paragraphs.set(String(p.pid),p);
      btnApi.textContent = `⏳ 已读取 ${paragraphs.size} 段`;
      if (data.more === false || data.more === 0) {
        return extractSentences({minutes:{paragraphs:[...paragraphs.values()].sort((a,b)=>a.start_time-b.start_time)}})
          .map(p => `${p.sp} ${normalizeTs(p.time)}\n${p.body}`).join('\n\n');
      }
      if (data.more !== true && data.more !== 1) throw new Error('接口未返回完整性标记，停止导出以避免遗漏。');
      if (!batch.length || paragraphs.size === before) throw new Error('逐字稿分页没有进展，未导出不完整文件。');
      // The page itself uses pid=last paragraph for continuation, not an offset.
      url.searchParams.delete('start_pid');
      url.searchParams.set('pid',String(batch[batch.length-1].pid));
    }
    throw new Error('逐字稿分页超过上限。');
  }
  (function installHooks() {
    try {
    const of = window.fetch;
    window.fetch = function (...args) {
      const p = of.apply(this, args);
      p.then((res) => { try { res.clone().text().then((t) => tryCapture(typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url), t)).catch(() => {}); } catch (e) {} }).catch(() => {});
      return p;
    };
    const oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u) { this.__u = u; return oo.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () {
      this.addEventListener('load', () => { try { tryCapture(this.__u, this.responseText); } catch (e) {} });
      return os.apply(this, arguments);
    };
    } catch (error) {
      console.warn('[腾讯会议下载器] 网络监听不可用；仍可使用页面数据直接导出', error);
    }
  })();

  // ============ UI ============
  const wrap = document.createElement('div');
  wrap.id = toolbarId;
  Object.assign(wrap.style, {
    position: 'fixed', top: '16px', right: '16px', zIndex: '2147483647',
    display: 'flex', flexDirection: 'column', gap: '8px', fontFamily: 'system-ui, sans-serif',
  });
  (document.body || document.documentElement).appendChild(wrap);
  function mkBtn(text, bg) {
    const b = document.createElement('button');
    b.textContent = text;
    Object.assign(b.style, {
      padding: '10px 16px', fontSize: '14px', fontWeight: '600', background: bg, color: '#fff',
      border: 'none', borderRadius: '8px', cursor: 'pointer', boxShadow: '0 2px 8px rgba(0,0,0,.25)', whiteSpace: 'nowrap',
    });
    b.onmouseenter = () => (b.style.filter = 'brightness(.9)');
    b.onmouseleave = () => (b.style.filter = 'none');
    wrap.appendChild(b);
    return b;
  }
  const btnAll = mkBtn('⬇ 下载全部(纪要/时间轴/逐字稿)', '#0052d9');
  const btnCur = mkBtn('⬇ 仅当前面板', '#595959');
  const btnApi = mkBtn('⬇ 完整逐字稿（接口）', '#00875a');
  btnApi.onclick = async () => {
    btnAll.disabled = btnCur.disabled = btnApi.disabled = true;
    try {
      const text = await fetchTranscript();
      if (!text) throw new Error('当前录制没有逐字稿文字。');
      download(`${base()}-逐字稿.txt`, text);
    } catch (error) { alert(error.message); }
    finally { reset(); btnApi.disabled = false; btnApi.textContent = '⬇ 完整逐字稿（接口）'; }
  };
  const reset = () => {
    btnAll.textContent = '⬇ 下载全部(纪要/时间轴/逐字稿)';
    btnCur.textContent = '⬇ 仅当前面板';
    btnAll.disabled = btnCur.disabled = false;
  };

  // ============ 文本特征 ============
  // isTS 同时认两段(00:00)和三段(1:02:30),否则逐字稿1小时后全部漏抓
  const isTS2 = (s) => /^\d{1,2}:\d{2}$/.test((s || '').trim());        // mm:ss
  const isTS3 = (s) => /^\d{1,2}:\d{2}:\d{2}$/.test((s || '').trim());  // h:mm:ss
  const isTS  = (s) => isTS2(s) || isTS3(s);
  const isSpeaker = (s) => { const t = (s || '').trim(); return !!t && !isTS(t) && t.length <= 12; };
  const tsSec = (ts) => { const p = ts.split(':').map(Number); return p.length === 3 ? p[0]*3600+p[1]*60+p[2] : p[0]*60+p[1]; };
  function normalizeTs(t) {
    if (t == null) return '';
    if (typeof t === 'number' || /^\d+$/.test(t)) {
      let n = Number(t); if (n > 360000) n /= 1000; n = Math.floor(n); // 大值视为毫秒
      const h = Math.floor(n/3600), m = Math.floor(n%3600/60), s = n%60, p = (x) => String(x).padStart(2,'0');
      return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
    }
    const str = String(t).trim();
    return /^\d{1,2}:\d{2}(:\d{2})?$/.test(str) ? str : '';
  }

  // ============ UI 杂质清洗 ============
  const NOISE = new Set([
    '返回','分享','另存为','翻译','登录','纪要','时间轴','逐字稿',
    '模版：','模版:','智能总结',
    '播放视频','静音','倍速','当前时间','时长','正在讲话：','正在讲话:',
    '分发言人观点总结会议','提取会议待办','生成会议跟进邮件',
    '内容由 AI 生成，仅供参考','/',
  ]);
  const isNoise = (t) => !t || NOISE.has(t)
    || /^\d{3}\s*\d{4}\s*\d{3,4}$/.test(t)
    || /^\d{4}[/-]\d{1,2}[/-]\d{1,2}\s+\d{1,2}:\d{2}$/.test(t)
    || /^加载完成[:：]/.test(t) || /向元宝发送问题/.test(t);

  function docFromLines(lines) {
    let cut = lines.length;
    for (let i = 0; i < lines.length; i++) {
      if (isSpeaker(lines[i]) && i + 1 < lines.length && isTS(lines[i + 1])) { cut = i; break; }
    }
    return lines.slice(0, cut).map((l) => l.trim()).filter((t) => !isNoise(t))
      .join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  // ============ 定位内容面板(最内层 + 按类型) ============
  // 用"发言人+时间戳"三元组数(triplets)区分三类:
  //   逐字稿 = 三元组多(每条都"发言人 紧跟 时间戳"); 时间轴/纪要 = 无此配对
  // (不能再用时间戳段数区分——v4 让 isTS 认三段后,时间轴的 00:00:00 也会被算进 ts)
  function findPanel(type) {
    const cands = [];
    document.querySelectorAll('*').forEach((el) => {
      if (el === document.body || el === document.documentElement) return;
      const s = getComputedStyle(el);
      if (!/(auto|scroll)/.test(s.overflowY)) return;
      if (el.clientHeight < 100) return;
      const lines = (el.innerText || '').split('\n');
      const n = lines.filter((l) => l.trim()).length;
      if (n < 2) return;
      let ts = 0, triplets = 0;
      for (let i = 0; i < lines.length; i++) {
        if (isTS(lines[i])) ts++;
        if (isSpeaker(lines[i]) && i + 1 < lines.length && isTS(lines[i + 1])) triplets++;
      }
      cands.push({ el, n, ts, triplets });
    });
    if (!cands.length) return null;
    let pool = cands.filter(({ el }) => !cands.some(({ el: o }) => o !== el && el.contains(o)));
    if (!pool.length) pool = cands;
    let f;
    if (type === '逐字稿')   f = pool.filter((c) => c.triplets >= 2).sort((a, b) => b.triplets - a.triplets);
    else if (type === '时间轴') f = pool.filter((c) => c.ts >= 2 && c.triplets < 2).sort((a, b) => b.ts - a.ts);
    else                     f = pool.filter((c) => c.triplets < 2 && c.ts < 2).sort((a, b) => b.n - a.n);
    return (f[0] || pool.slice().sort((a, b) => b.n - a.n)[0]).el;
  }

  // ============ 抓取逐字稿: DOM逐步滚动 + API捕获 双通道 ============
  async function scrapeTranscript(el) {
    apiSentences.clear(); captureEnabled = true;
    el.scrollTop = 0; await sleep(500);
    const dom = new Map();
    const grab = () => {
      const lines = (el.innerText || '').split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (isSpeaker(lines[i]) && i + 1 < lines.length && isTS(lines[i + 1])) {
          const ts = lines[i + 1].trim(), sp = lines[i].trim(), body = (lines[i + 2] || '').trim();
          if (!dom.has(ts)) dom.set(ts, { sp, body });
        }
      }
      btnAll.textContent = `⏳ 逐字稿 DOM ${dom.size} / API ${apiSentences.size} 句`;
    };
    let guard = 0;
    while (guard++ < 20000) {
      grab();
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) {
        const before = el.scrollHeight;
        await sleep(900);              // 到底时等分页加载
        grab();
        if (el.scrollHeight <= before + 5) break; // 没增长=真到底
        continue;
      }
      el.scrollTop += Math.max(el.clientHeight * 0.7, 120);
      await sleep(300);
    }
    await sleep(1500);                 // 等最后一批 API 响应
    captureEnabled = false;
    // 合并:API 优先,DOM 补缺
    const merged = new Map(apiSentences);
    for (const [ts, v] of dom) if (!merged.has(ts)) merged.set(ts, v);
    console.log(`[逐字稿] DOM ${dom.size} 句, API ${apiSentences.size} 句, 合并 ${merged.size} 句`);
    return [...merged.entries()].sort((a, b) => tsSec(a[0]) - tsSec(b[0]))
      .map(([ts, { sp, body }]) => `${sp} ${ts}\n${body}`).join('\n\n');
  }

  // ============ 下载 ============
  function download(filename, text) {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  }
  const safe = (s) => (s || '腾讯会议').replace(/[\\/:*?"<>|]/g, '_').slice(0, 50);
  const base = () => safe(document.title);

  // ============ 标签查找 ============
  const TABS = [
    { name: '纪要',   kw: ['AI纪要','会议纪要','智能纪要','纪要','摘要','总结','概要','要点'] },
    { name: '时间轴', kw: ['时间轴','章节','大纲','目录','分段','时刻','重点'] },
    { name: '逐字稿', kw: ['逐字稿','转录','转写','字幕','全文','文字纪要','文字'] },
  ];
  function findTabs() {
    const res = [], used = new Set(), order = [];
    for (const sel of ['[role="tab"]','button','li','a','span','div','p']) document.querySelectorAll(sel).forEach((el) => order.push(el));
    const m = (def, ex) => {
      for (const el of order) {
        if (used.has(el) || !el.isConnected) continue;
        const t = (el.innerText || '').trim();
        if (!t || t.length > 10) continue;
        if (ex ? def.kw.includes(t) : def.kw.some((k) => t.includes(k))) { used.add(el); return el; }
      }
      return null;
    };
    for (const def of TABS) { const el = m(def, true) || m(def, false); if (el) res.push({ name: def.name, el }); }
    return res;
  }
  async function waitStable() {
    let last = -1, st = 0;
    for (let i = 0; i < 40; i++) {
      await sleep(200);
      const p = findPanel('纪要');
      const n = p ? (p.innerText || '').length : 0;
      if (n > 0 && n === last) { if (++st >= 3) return; } else st = 0;
      last = n;
    }
  }

  async function grab(type) {
    if (type === '逐字稿') return await fetchTranscript();
    const panel = findPanel(type);
    if (!panel) return '';
    if (type === '逐字稿') return await scrapeTranscript(panel);
    return docFromLines((panel.innerText || '').split('\n'));
  }

  // ============ 主流程 ============
  async function run(cur) {
    btnAll.disabled = btnCur.disabled = true;
    if (cur) {
      btnCur.textContent = '⏳ 抓取中…'; await sleep(100);
      const p = findPanel('逐字稿') || findPanel('纪要');
      let txt = '';
      if (p && (p.innerText || '').split('\n').filter(isTS).length >= 3) txt = await scrapeTranscript(p);
      else txt = docFromLines(((p && p.innerText) || '').split('\n'));
      if (txt) download(`${base()}-当前面板.txt`, txt);
      reset(); return;
    }
    btnAll.textContent = '⏳ 查找标签…'; await sleep(100);
    const tabs = findTabs();
    if (!tabs.length) { alert('没识别到标签,改用灰色"仅当前面板"手动切标签抓。'); reset(); return; }
    console.log('[全部] 标签:', tabs.map((t) => t.name).join('、'));
    let ok = 0;
    for (const tab of tabs) {
      btnAll.textContent = `⏳ 抓取 ${tab.name}…`;
      try {
        tab.el.click(); await waitStable();
        const txt = await grab(tab.name);
        console.log(`[${tab.name}] ${txt.length}字 预览:`, txt.slice(0, 80));
        if (txt) { download(`${base()}-${tab.name}.txt`, txt); ok++; }
      } catch (e) { console.error(`[${tab.name}]`, e); }
      await sleep(300);
    }
    alert(`完成 ${ok}/${tabs.length}。\n浏览器若问"允许多文件下载"请点允许。`);
    reset();
  }
  btnAll.onclick = () => run(false);
  btnCur.onclick = () => run(true);
  console.log('[腾讯会议下载器 v4] 已加载');
})();
