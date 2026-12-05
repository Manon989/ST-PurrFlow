/* PurrFlow v0.2.0 — no chat, request, timer or prototype monkey patches. */
(() => {
    'use strict';
    const KEY = 'purrflow.v1';
    const defaults = { enabled: true, resume: true, tune: false, mode: 'auto', scroll: false, motion: true, images: false, trace: false };
    let stored = {};
    try { stored = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch {}
    const cfg = { ...defaults, ...(stored.cfg || {}) };
    if (!['auto', 'light', 'fast'].includes(cfg.mode)) cfg.mode = 'auto';
    let owned = stored.owned && typeof stored.owned === 'object' ? stored.owned : {};
    const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ cfg, owned })); } catch {} };
    const context = () => globalThis.SillyTavern?.getContext?.();
    const root = document.documentElement;
    const now = () => performance.now();
    const fields = { streaming_fps: ['#streaming_fps', 'number'], smooth_streaming: ['#smooth_streaming', 'boolean'], stream_fade_in: ['#stream_fade_in', 'boolean'] };
    let panel, summary, observer, resumeRAF = 0, resumeTimer = 0, scrollTimer = 0, uiTimer = 0, sampleRAF = 0, sampleRunning = false;
    let active = false, hiddenAt = null, first = null, last = null, count = 0, maxGap = 0, tasks = 0, taskMs = 0, generationMs = 0, visibleStarted = null, resumeMs = null, awayMs = null, frames = null, recommended = 20;
    let note = '等待生成', caps = '未检测', nativeNote = '', chatNode = null;
    const images = new Map();
    let nativeStates = {}, maxTask = 0, pauses = 0, blockingMs = 0;
    let hud, sampleTimer = 0, sampleCleanup = null, sampleObserver = null, sampleKind = '', sampleReport = '', samples = { a:null,b:null }, sampleEpoch = 0;
    const scriptTimes = new Map();
    function scriptName(source) {
        try {
            const u = new URL(source, location.href);
            const match = u.pathname.match(/\/extensions\/(?:third-party\/)?([^/]+)/);
            if (match) return '扩展：' + match[1].slice(0,80);
            if (u.origin !== location.origin) return '外部脚本：' + u.hostname;
            return u.pathname.split('/').filter(Boolean).slice(-2).join('/').slice(0,100) || '页面脚本';
        } catch { return '未知脚本'; }
    }
    function attribute(entries, map) {
        for (const e of entries) for (const sc of e.scripts || []) {
            const k = scriptName(sc.sourceURL || '');
            if (!map.has(k) && map.size >= 40) continue;
            map.set(k, (map.get(k) || 0) + Math.max(0, Number(sc.duration) || 0));
        }
    }
    function rank(map) {
        return [...map].sort((a,b)=>b[1]-a[1]).slice(0,5).map(([k,v])=>k+' '+Math.round(v)+' ms').join('；') || '无可归因脚本（不代表没有卡顿）';
    }
    const activeOn = () => cfg.enabled && !document.hidden;
    const native = () => context()?.powerUserSettings;
    function readNative(key) {
        const v = native()?.[key];
        return typeof v === fields[key][1] ? v : undefined;
    }
    // Explicit opt-in: use the original controls and their own persistence handler.
    function writeNative(key, value) {
        const el = document.querySelector(fields[key][0]);
        const before = readNative(key);
        if (!el || before === undefined) return false;
        if (before === value) return true;
        if (fields[key][1] === 'boolean') el.checked = value;
        else {
            el.value = String(value);
            if (Number(el.value) !== value) {
                // A historical setting may not lie on the slider's current step grid.
                // Restore exact stored value using ST's own settings object and saver.
                const ctx = context();
                if (typeof ctx?.saveSettingsDebounced !== 'function') { el.value = String(before); return false; }
                ctx.powerUserSettings[key] = value;
                const counter = document.getElementById('streaming_fps_counter');
                if (counter) counter.value = String(value);
                ctx.saveSettingsDebounced();
                return readNative(key) === value;
            }
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return readNative(key) === value;
    }
    function applyNative(key, value) {
        const current = readNative(key);
        if (current === undefined) { nativeStates[key] = '接口不可用'; return false; }
        const prev = owned[key];
        if (prev?.manual || (prev && current !== prev.applied)) {
            owned[key] = { manual: true }; nativeStates[key] = '保留手动设置'; save(); return false;
        }
        if (!prev) owned[key] = { original: current, applied: value };
        else prev.applied = value;
        // Persist the backup before dispatch; retain it if the native control normalizes the value.
        save();
        const ok = writeNative(key, value);
        const actual = readNative(key);
        if (actual !== undefined) owned[key].applied = actual;
        nativeStates[key] = ok ? '已生效' : '写入未确认';
        save(); return ok;
    }
    function restoreNative() {
        let remaining = 0;
        for (const key of Object.keys(owned)) {
            if (!Object.hasOwn(fields, key)) { delete owned[key]; continue; }
            const p = owned[key];
            if (!p || p.manual) { delete owned[key]; continue; }
            const current = readNative(key);
            if (current === undefined || (current === p.applied && !writeNative(key, p.original))) { remaining++; continue; }
            delete owned[key];
        }
        save();
        nativeNote = remaining ? '部分原生设置尚未恢复，请在原生设置中检查。' : '已恢复插件接管的设置；保留手动修改。';
    }
    function tuneNative() {
        if (!cfg.enabled || !cfg.tune || active || document.hidden) return;
        const fps = cfg.mode === 'fast' ? 10 : cfg.mode === 'light' ? 25 : recommended;
        const slider = document.querySelector(fields.streaming_fps[0]);
        const min = Number(slider?.min || 5), max = Number(slider?.max || 100), step = Number(slider?.step || 5);
        const target = Math.max(min, Math.min(max, min + Math.round((fps-min)/(step>0?step:5))*(step>0?step:5)));
        const result = [applyNative('streaming_fps', target), applyNative('smooth_streaming', false), applyNative('stream_fade_in', false)];
        nativeNote = result.every(Boolean) ? `原生刷新 ${target} FPS · 逐字缓冲与淡入已关闭` : '部分原生设置不可用或已手动接管，未强制覆盖。';
    }
    function resetStats() {
        first = last = null; count = maxGap = tasks = taskMs = generationMs = maxTask = pauses = blockingMs = 0; visibleStarted = null; scriptTimes.clear();
    }
    function stopObserver() {
        if (observer) {
            try { collect(observer.takeRecords()); observer.disconnect(); } catch {}
            observer = undefined;
        }
    }
    function collect(entries) {
        if (!cfg.enabled || !active || visibleStarted === null) return;
        for (const e of entries) {
            if (e.startTime < visibleStarted) continue;
            tasks++; taskMs += e.duration; maxTask = Math.max(maxTask, e.duration); blockingMs += Number(e.blockingDuration ?? Math.max(0, e.duration-50)) || 0;
            if (cfg.trace) attribute([e], scriptTimes);
        }
    }
    function startObserver() {
        stopObserver();
        if (!activeOn() || !active) return;
        visibleStarted = now();
        if (!cfg.trace && !(cfg.tune && cfg.mode === 'auto')) { caps = '深度诊断关闭'; return; }
        try {
            const types = globalThis.PerformanceObserver?.supportedEntryTypes || [];
            const type = types.includes('long-animation-frame') ? 'long-animation-frame' : types.includes('longtask') ? 'longtask' : null;
            if (!type) { caps = '内核不支持长任务接口'; return; }
            observer = new PerformanceObserver(list => collect(list.getEntries()));
            observer.observe({ type }); caps = type === 'long-animation-frame' ? '长动画帧' : '长任务';
        } catch { caps = '长任务接口不可用'; }
    }
    function closeVisiblePeriod() {
        stopObserver();
        if (visibleStarted !== null) generationMs += Math.max(0, now() - visibleStarted);
        visibleStarted = null;
    }
    function begin(type, opts, dryRun) {
        if (!cfg.enabled || dryRun || type === 'quiet') return;
        // If the native start event fires for an aborted attempt, the next start resets the diagnostic session.
        closeVisiblePeriod(); active = false; tuneNative(); resetStats(); active = true;
        note = '等待首个酒馆流式事件'; startObserver(); refreshSoon();
    }
    function token() {
        if (!cfg.enabled) return;
        if (!active) { resetStats(); active = true; startObserver(); }
        if (document.hidden) { last = null; return; }
        const t = now();
        if (first === null) first = t;
        if (last !== null) { const gap = t-last; maxGap = Math.max(maxGap, gap); if (gap >= 1000) pauses++; }
        last = t; count++; note = '正在接收酒馆流式事件'; refreshSoon();
    }
    function end() {
        if (!active) return;
        closeVisiblePeriod(); active = false;
        if (count >= 8 && generationMs >= 1500 && ['长动画帧','长任务'].includes(caps)) {
            const ratio = taskMs / generationMs;
            // Hysteresis, and never tune based on a network gap alone.
            if (ratio > .18) recommended = Math.max(10, recommended - 5);
            else if (ratio < .05) recommended = Math.min(25, recommended + 5);
        }
        note = count ? '本轮结束；间隔仅代表酒馆事件，不等于网络延迟' : '生成结束或停止，未观察到前台流式事件';
        tuneNative(); refreshSoon();
        if (cfg.enabled && cfg.images && !document.hidden) scanImages();
    }
    function clearScroll() {
        clearTimeout(scrollTimer); scrollTimer = 0; root.classList.remove('pf-scrolling');
    }
    function onScroll() {
        if (!activeOn() || !cfg.scroll) return;
        root.classList.add('pf-scrolling'); clearTimeout(scrollTimer);
        scrollTimer = setTimeout(clearScroll, 160);
    }
    function bindChat() {
        const next = document.getElementById('chat');
        if (next === chatNode) return;
        chatNode?.removeEventListener('scroll', onScroll);
        chatNode = next; chatNode?.addEventListener('scroll', onScroll, { passive: true });
    }
    function restoreImages() {
        for (const [el, prev] of images) {
            for (const [key, val] of Object.entries(prev)) {
                const expected = key === 'loading' ? 'lazy' : 'async';
                if (el.getAttribute(key) === expected) val === null ? el.removeAttribute(key) : el.setAttribute(key, val);
            }
        }
        images.clear();
    }
    function scanImages() {
        if (!activeOn() || !cfg.images || !chatNode) return;
        for (const el of images.keys()) if (!el.isConnected) images.delete(el);
        // Only explicit ordinary message images, never avatar or iframe content.
        for (const el of chatNode.querySelectorAll('.mes_text img')) {
            if (images.has(el) || el.complete || el.closest('.last_mes')) continue;
            const prev = {};
            if (!el.hasAttribute('loading')) { prev.loading = null; el.setAttribute('loading', 'lazy'); }
            if (!el.hasAttribute('decoding')) { prev.decoding = null; el.setAttribute('decoding', 'async'); }
            if (Object.keys(prev).length) images.set(el, prev);
        }
    }
    function cancelResume() {
        cancelAnimationFrame(resumeRAF); clearTimeout(resumeTimer); resumeRAF = resumeTimer = 0;
        root.classList.remove('pf-resuming');
    }
    function stopSample() {
        sampleEpoch++; cancelAnimationFrame(sampleRAF); clearTimeout(sampleTimer); sampleRAF = sampleTimer = 0; sampleRunning = false;
        sampleObserver?.disconnect(); sampleObserver = null;
        sampleCleanup?.(); sampleCleanup = null; hud?.remove(); hud = null;
    }
    function updateClasses() {
        root.classList.toggle('pf-background', cfg.enabled && cfg.motion && document.hidden);
        if (!cfg.enabled || !cfg.scroll) clearScroll();
    }
    function visibility() {
        updateClasses();
        if (document.hidden) {
            hiddenAt = now(); closeVisiblePeriod(); last = null; clearScroll(); cancelResume(); stopSample();
            clearTimeout(uiTimer); uiTimer = 0; sampleReport = '切后台已取消采样，请重新开始'; return;
        }
        if (!cfg.enabled) { hiddenAt = null; refreshSoon(); return; }
        if (hiddenAt !== null) {
            awayMs = now() - hiddenAt; hiddenAt = null; last = null;
            if (cfg.resume) {
                cancelResume(); const t = now(); root.classList.add('pf-resuming');
                // One frame, not a permanent animation loop. Only measure callback delay.
                resumeRAF = requestAnimationFrame(() => { resumeRAF = 0; resumeMs = now() - t; refreshSoon(); });
                // Do not reload chat, force scroll, restart stream, or replay tokens.
                resumeTimer = setTimeout(() => { root.classList.remove('pf-resuming'); resumeTimer = 0; bindChat(); if (!active) scanImages(); refreshSoon(); }, 250);
            }
        }
        if (active) startObserver(); else tuneNative();
        refreshSoon();
    }
    function sampleFrames(kind = 'idle') {
        if (sampleRunning || document.hidden || (!cfg.enabled && kind !== 'idle' && kind !== 'scroll' && kind !== 'input')) return;
        sampleRunning = true; sampleKind = kind; sampleReport = ''; frames = null;
        const epoch = ++sampleEpoch;
        const gaps = [], delays = [], map = new Map(); let scrolls = 0, inputEvents = 0, sampledTasks = 0, sampledTaskMs = 0, prev = null, start = 0;
        const cleanup = [];
        const listen = (el, type, cb) => { if (!el) return; el.addEventListener(type, cb, { passive:true }); cleanup.push(()=>el.removeEventListener(type, cb)); };
        sampleCleanup = () => cleanup.forEach(f=>f());
        hud = document.createElement('div'); hud.className = 'pf-hud'; hud.setAttribute('role','status');
        hud.textContent = '3 秒后开始采样，请关闭扩展面板';
        const cancel = document.createElement('button'); cancel.type='button'; cancel.textContent='取消';
        cancel.addEventListener('click',()=>{stopSample();sampleReport='已取消采样';refresh();}); hud.append(cancel); document.body.append(hud);
        function label(t) { if (hud?.firstChild) hud.firstChild.textContent=t; }
        function consume(entries) {
            for (const e of entries) {
                if (e.startTime < start) continue;
                if (e.entryType === 'event') {
                    if (delays.length < 500) delays.push(Math.max(0,e.processingStart-e.startTime));
                } else {
                    sampledTasks++; sampledTaskMs+=e.duration; attribute([e],map);
                }
            }
        }
        function finish() {
            if (epoch!==sampleEpoch || !sampleRunning) return;
            if (sampleObserver) consume(sampleObserver.takeRecords());
            const elapsed=now()-start;
            const sorted=gaps.slice().sort((a,b)=>a-b);
            const p95=a=>a.length?Math.round(a.slice().sort((x,y)=>x-y)[Math.floor((a.length-1)*.95)]):null;
            const avg=gaps.length?gaps.reduce((a,b)=>a+b,0)/gaps.length:null;
            frames={fps:avg?Math.round(1000/avg):null,p95:p95(sorted),slow:gaps.filter(x=>x>50).length,n:gaps.length,kind,scrolls,inputEvents,inputP95:p95(delays),sampledTasks,sampledTaskMs:Math.round(sampledTaskMs),scripts:rank(map),elapsed:Math.round(elapsed),enabled:cfg.enabled,tune:cfg.tune,active};
            sampleReport=(kind==='idle'?'静止':kind==='scroll'?'滑动':'点击/输入')+' · '+Math.round(elapsed/1000)+' 秒 · '+gaps.length+' 个回调间隔'+(kind==='scroll'&&!scrolls?'；未检测到聊天滚动，请重测':'')+(kind==='input'&&!inputEvents?'；未检测到点击或输入，请重测':'')+(gaps.length<20?'；样本较少，不代表屏幕实际 FPS':'');
            stopSample(); refresh();
        }
        function tick(t) {
            if (epoch!==sampleEpoch || document.hidden || !sampleRunning) return;
            if (prev!==null && gaps.length<2000) gaps.push(t-prev);
            prev=t; sampleRAF=requestAnimationFrame(tick);
        }
        sampleTimer=setTimeout(()=>{
            if (epoch!==sampleEpoch || document.hidden) { stopSample(); return; }
            start=now();
            label(kind==='scroll'?'采样中：滑动聊天 5 秒':kind==='input'?'采样中：点击或打字 5 秒':'采样中：保持静止 5 秒');
            listen(document.getElementById('chat'),'scroll',()=>scrolls++);
            listen(document,'pointerdown',()=>inputEvents++);
            listen(document,'input',()=>inputEvents++);
            try {
                const types=globalThis.PerformanceObserver?.supportedEntryTypes||[];
                sampleObserver=new PerformanceObserver(list=>consume(list.getEntries()));
                if(types.includes('long-animation-frame')) sampleObserver.observe({type:'long-animation-frame'});
                else if(types.includes('longtask')) sampleObserver.observe({type:'longtask'});
                if(types.includes('event')) sampleObserver.observe({type:'event',durationThreshold:16});
            } catch {}
            sampleRAF=requestAnimationFrame(tick);
            sampleTimer=setTimeout(finish,5000);
        },3000);
        refresh();
    }
    function compareSamples() {
        const a=samples.a,b=samples.b;
        if(!a||!b)return '分别保存两次相同场景的采样结果。';
        if(a.kind!==b.kind||a.active!==b.active)return '两次场景或生成状态不同，不宜比较。';
        if(a.kind==='scroll'&&(!a.scrolls||!b.scrolls)||a.kind==='input'&&(!a.inputEvents||!b.inputEvents))return '缺少实际交互，请重测。';
        return 'A '+(a.enabled?'开':'关')+' / B '+(b.enabled?'开':'关')+' · P95 '+(a.p95??'—')+' → '+(b.p95??'—')+' ms；慢帧 '+a.slow+' → '+b.slow+'。非严格基准，需重复测量。';
    }
    function refreshSoon() {
        if (!panel?.open || document.hidden || uiTimer) return;
        uiTimer = setTimeout(() => { uiTimer = 0; refresh(); }, 700);
    }
    const ms = n => n === null ? '—' : `${Math.round(n)} ms`;
    function refresh() {
        if (!panel) return;
        const set = (id, val) => { const el = panel.querySelector(`[data-out="${id}"]`); if (el && el.textContent !== String(val)) el.textContent = val; };
        set('status', cfg.enabled ? (active ? '生成中' : '就绪') : '已关闭');
        set('fps', sampleRunning ? '采样中' : frames?.fps ?? '—'); set('frame', frames ? ms(frames.p95) : '—'); set('slow', frames?.slow ?? '—');
        set('events', count); set('gap', count > 1 ? ms(maxGap) : '—'); set('tasks', `${tasks} / ${Math.round(taskMs)} ms`);
        set('resume', ms(resumeMs)); set('away', ms(awayMs)); set('note', note); set('cap', caps);
        set('native', cfg.tune && active ? '本轮生成中，设置将在空闲时应用' : nativeNote || (cfg.tune ? '等待应用原生设置' : '未接管原生设置'));
        set('actual', Object.keys(fields).map(k=>({streaming_fps:'刷新 FPS',smooth_streaming:'平滑流式',stream_fade_in:'淡入'}[k])+': '+(readNative(k)===undefined?'不可用':String(readNative(k)))+(cfg.tune&&nativeStates[k]?'（'+nativeStates[k]+'）':'')).join(' · '));
        set('duration', Math.round((generationMs+(visibleStarted===null?0:now()-visibleStarted))/1000)+' s');
        const duration=generationMs+(visibleStarted===null?0:now()-visibleStarted);
        set('ratio', duration>0&&['长动画帧','长任务'].includes(caps)?(100*taskMs/duration).toFixed(1)+'%（长帧累计时长 / 前台时长，非阻塞率）':'—');
        set('worst', tasks?ms(maxTask):'—'); set('pauses', pauses);
        set('rank', cfg.trace?rank(scriptTimes):'深度归因关闭');
        set('sample-report',sampleReport||'选择场景后有 3 秒返回聊天界面；采样 5 秒。');
        set('sample-input',frames?.inputP95==null?'无符合 Event Timing 阈值的事件':ms(frames.inputP95));
        set('sample-tasks',frames?frames.sampledTasks+' / '+frames.sampledTaskMs+' ms':'—');
        set('sample-rank',frames?.scripts||'—'); set('comparison',compareSamples());
        set('a',samples.a?'已保存 A':'保存 A');set('b',samples.b?'已保存 B':'保存 B');
        for (const el of panel.querySelectorAll('[data-option]')) {
            const key = el.dataset.option;
            if (el.type === 'checkbox') el.checked = Boolean(cfg[key]); else el.value = cfg[key];
            el.disabled = key !== 'enabled' && !cfg.enabled;
        }
        for (const b of panel.querySelectorAll('[data-sample]')) b.disabled=sampleRunning;
        panel.querySelector('[data-action="saveA"]').disabled=!frames||sampleRunning;
        panel.querySelector('[data-action="saveB"]').disabled=!frames||sampleRunning;
        panel.querySelector('[data-action="retune"]').disabled=!cfg.enabled||!cfg.tune||active;
    }
    function applyConfig() {
        updateClasses();
        if (!cfg.enabled) { closeVisiblePeriod(); active = false; cancelResume(); clearScroll(); stopSample(); restoreImages(); restoreNative(); }
        else {
            if (!cfg.resume) cancelResume();
            if (!cfg.images) restoreImages(); else if (!active) scanImages();
            if (!cfg.tune) restoreNative(); else tuneNative();
            if (active && !cfg.trace && !(cfg.tune && cfg.mode==='auto')) stopObserver();
        }
        save(); refresh();
    }
    function mount() {
        const host = document.querySelector('#extensions_settings2, #extensions_settings');
        if (!host || document.getElementById('purrflow-panel')) return;
        panel = document.createElement('details'); panel.id = 'purrflow-panel'; panel.className = 'pf-panel';
        panel.innerHTML = `<summary><span><b>PurrFlow</b> · 猫猫流畅助手</span><small>v0.2.0</small></summary>
          <div class="pf-body"><div class="pf-head"><div><b>运行状态</b><small>轻量优化 · 不接管聊天</small></div><span data-out="status"></span></div>
          <label class="pf-option"><span>启用插件</span><input type="checkbox" data-option="enabled"></label>
          <label class="pf-option"><span>后台恢复减载<small>恢复时短暂抑制背景装饰动画</small></span><input type="checkbox" data-option="resume"></label>
          <label class="pf-option"><span>后台装饰动画暂停<small>仅限原生背景容器，不干预正文</small></span><input type="checkbox" data-option="motion"></label>
          <label class="pf-option"><span>接管原生流式设置<small>会保存 FPS、平滑流式、淡入设置；关闭可恢复</small></span><input type="checkbox" data-option="tune"></label>
          <label class="pf-option"><span>刷新策略</span><select data-option="mode"><option value="auto">智能 10–25 FPS</option><option value="light">画质 25 FPS</option><option value="fast">轻负载 10 FPS</option></select></label>
          <small class="pf-note" data-out="native"></small><small data-out="actual"></small><button type="button" class="menu_button" data-action="retune">重新接管当前原生设置</button>
          <label class="pf-option"><span>滑动动态降载（实验）<small>滑动时临时关闭消息背景模糊</small></span><input type="checkbox" data-option="scroll"></label>
          <label class="pf-option"><span>正文图片提示优化（实验）<small>不保证已经发起的图片请求能延后</small></span><input type="checkbox" data-option="images"></label>
          <div class="pf-lab"><b>性能实验室</b><div class="pf-grid"><div><strong data-out="fps">—</strong><small>回调 FPS</small></div><div><strong data-out="frame">—</strong><small>P95 帧间隔</small></div><div><strong data-out="slow">—</strong><small>慢帧 &gt;50ms</small></div></div>
          <div class="pf-sample-buttons"><button type="button" class="menu_button" data-sample="idle">静止测试</button><button type="button" class="menu_button" data-sample="scroll">滑动测试</button><button type="button" class="menu_button" data-sample="input">输入测试</button></div><small data-out="sample-report"></small><dl><dt>输入排队 P95</dt><dd data-out="sample-input"></dd><dt>采样长帧 / 耗时</dt><dd data-out="sample-tasks"></dd></dl><small>采样脚本归因（仅可见来源）</small><small data-out="sample-rank"></small><div class="pf-sample-buttons"><button type="button" class="menu_button" data-action="saveA" data-out="a">保存 A</button><button type="button" class="menu_button" data-action="saveB" data-out="b">保存 B</button></div><small data-out="comparison"></small><label class="pf-option"><span>生成期间深度诊断<small>仅在生成时收集长帧脚本归因，默认关闭</small></span><input type="checkbox" data-option="trace"></label>
          <dl><dt>前台生成时长</dt><dd data-out="duration"></dd><dt>长帧时长占比</dt><dd data-out="ratio"></dd><dt>最长单帧</dt><dd data-out="worst"></dd><dt>事件停顿 ≥1秒</dt><dd data-out="pauses"></dd><dt>前台流式事件</dt><dd data-out="events"></dd><dt>最大事件间隔</dt><dd data-out="gap"></dd><dt>长任务 / 耗时</dt><dd data-out="tasks"></dd><dt>返回首帧回调</dt><dd data-out="resume"></dd><dt>后台停留</dt><dd data-out="away"></dd></dl><small data-out="cap"></small><small data-out="rank"></small><button type="button" class="menu_button" data-action="clear">清空本轮诊断（空闲时）</button><small data-out="note"></small>
          <button type="button" class="menu_button" data-action="restore">关闭并恢复原生设置</button><small>诊断不读取请求正文，不区分上游网络与其他脚本的具体责任。</small></div></div>`;
        host.append(panel);
        panel.addEventListener('toggle', () => { if (panel.open) refresh(); else { clearTimeout(uiTimer); uiTimer = 0; } });
        panel.addEventListener('change', e => { const key = e.target.dataset.option; if (!Object.hasOwn(defaults, key)) return; cfg[key] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; applyConfig(); });
        for(const b of panel.querySelectorAll('[data-sample]')) b.addEventListener('click',()=>sampleFrames(b.dataset.sample));
        panel.querySelector('[data-action="saveA"]').addEventListener('click',()=>{if(frames)samples.a={...frames};refresh();});
        panel.querySelector('[data-action="saveB"]').addEventListener('click',()=>{if(frames)samples.b={...frames};refresh();});
        panel.querySelector('[data-action="retune"]').addEventListener('click',()=>{if(active||!cfg.tune||!cfg.enabled)return;for(const k of Object.keys(owned))if(owned[k]?.manual)delete owned[k];save();tuneNative();refresh();});
        panel.querySelector('[data-action="clear"]').addEventListener('click',()=>{if(active)return;resetStats();frames=null;sampleReport='';samples={a:null,b:null};refresh();});
        panel.querySelector('[data-action="restore"]').addEventListener('click', () => { cfg.enabled = false; cfg.tune = false; applyConfig(); });
        refresh();
    }
    function init() {
        if (document.getElementById('purrflow-panel')) return;
        const ctx = context(); if (!ctx?.eventSource) { console.warn('[PurrFlow] SillyTavern context unavailable'); return; }
        const events = ctx.eventTypes || ctx.event_types || {};
        const on = (key, fn) => { if (events[key]) ctx.eventSource.on(events[key], fn); };
        on('GENERATION_STARTED', begin); on('STREAM_TOKEN_RECEIVED', token); on('GENERATION_ENDED', end); on('GENERATION_STOPPED', end);
        const chatChanged = () => { end(); bindChat(); scanImages(); refreshSoon(); };
        on('CHAT_CHANGED', chatChanged); on('CHARACTER_MESSAGE_RENDERED', () => { if (!active) scanImages(); });
        document.addEventListener('visibilitychange', visibility);
        window.addEventListener('pageshow', () => { if (!document.hidden && hiddenAt !== null) visibility(); });
        mount(); bindChat(); applyConfig();
        on('APP_READY', () => { mount(); bindChat(); applyConfig(); });
    }
    // Use the same DOM-ready convention as standard ST extensions.
    if (globalThis.jQuery) globalThis.jQuery(init);
    else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
    else init();
})();
