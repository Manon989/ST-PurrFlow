/* PurrFlow v0.1.0 — no chat, request, timer or prototype monkey patches. */
(() => {
    'use strict';
    const KEY = 'purrflow.v1';
    const defaults = { enabled: true, resume: true, tune: false, mode: 'auto', scroll: false, motion: true, images: false };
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
    let active = false, hiddenAt = null, first = null, last = null, count = 0, maxGap = 0, tasks = 0, taskMs = 0, generationMs = 0, visibleStarted = null, resumeMs = null, awayMs = null, frames = null, recommended = 18;
    let note = '等待生成', caps = '未检测', nativeNote = '', chatNode = null;
    const images = new Map();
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
        else el.value = String(value);
        // SillyTavern uses jQuery input handlers; native dispatch works for both.
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return readNative(key) === value;
    }
    function applyNative(key, value) {
        const current = readNative(key);
        if (current === undefined) return false;
        const prev = owned[key];
        if (prev?.manual || (prev && current !== prev.applied)) {
            owned[key] = { manual: true }; save(); return false;
        }
        if (!prev) owned[key] = { original: current, applied: value };
        else prev.applied = value;
        if (!writeNative(key, value)) { delete owned[key]; save(); return false; }
        save(); return true;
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
        const fps = cfg.mode === 'fast' ? 12 : cfg.mode === 'light' ? 24 : recommended;
        const result = [applyNative('streaming_fps', fps), applyNative('smooth_streaming', false), applyNative('stream_fade_in', false)];
        nativeNote = result.every(Boolean) ? `原生刷新 ${fps} FPS · 逐字缓冲与淡入已关闭` : '部分原生设置不可用或已手动接管，未强制覆盖。';
    }
    function resetStats() {
        first = last = null; count = maxGap = tasks = taskMs = generationMs = 0; visibleStarted = null;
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
            tasks++; taskMs += e.duration;
        }
    }
    function startObserver() {
        stopObserver();
        if (!activeOn() || !active) return;
        visibleStarted = now();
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
        if (last !== null) maxGap = Math.max(maxGap, t - last);
        last = t; count++; note = '正在接收酒馆流式事件'; refreshSoon();
    }
    function end() {
        if (!active) return;
        closeVisiblePeriod(); active = false;
        if (count >= 8 && generationMs >= 1500 && ['长动画帧','长任务'].includes(caps)) {
            const ratio = taskMs / generationMs;
            // Hysteresis, and never tune based on a network gap alone.
            if (ratio > .18) recommended = Math.max(12, recommended - 6);
            else if (ratio < .05) recommended = Math.min(24, recommended + 6);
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
    function stopSample() { cancelAnimationFrame(sampleRAF); sampleRAF = 0; sampleRunning = false; }
    function updateClasses() {
        root.classList.toggle('pf-background', cfg.enabled && cfg.motion && document.hidden);
        if (!cfg.enabled || !cfg.scroll) clearScroll();
    }
    function visibility() {
        updateClasses();
        if (document.hidden) {
            hiddenAt = now(); closeVisiblePeriod(); last = null; clearScroll(); cancelResume(); stopSample();
            clearTimeout(uiTimer); uiTimer = 0; return;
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
    function sampleFrames() {
        if (sampleRunning || !activeOn()) return;
        sampleRunning = true; frames = null;
        const start = now(); let prev = null; const gaps = [];
        function tick(t) {
            if (!activeOn()) { stopSample(); return; }
            if (prev !== null) gaps.push(t - prev);
            prev = t;
            if (now() - start < 3000) { sampleRAF = requestAnimationFrame(tick); return; }
            sampleRunning = false; sampleRAF = 0;
            const sorted = gaps.slice().sort((a,b)=>a-b);
            if (gaps.length) frames = { fps: Math.round(1000 * gaps.length / gaps.reduce((a,b)=>a+b,0)), p95: Math.round(sorted[Math.floor((sorted.length-1)*.95)]), slow: gaps.filter(x=>x>50).length };
            refresh();
        }
        sampleRAF = requestAnimationFrame(tick); refresh();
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
        set('native', nativeNote || (cfg.tune ? '等待应用原生设置' : '未接管原生设置'));
        for (const el of panel.querySelectorAll('[data-option]')) {
            const key = el.dataset.option;
            if (el.type === 'checkbox') el.checked = Boolean(cfg[key]); else el.value = cfg[key];
            el.disabled = key !== 'enabled' && !cfg.enabled;
        }
        panel.querySelector('[data-action="sample"]').disabled = !cfg.enabled || sampleRunning;
    }
    function applyConfig() {
        updateClasses();
        if (!cfg.enabled) { closeVisiblePeriod(); active = false; cancelResume(); clearScroll(); stopSample(); restoreImages(); restoreNative(); }
        else {
            if (!cfg.resume) cancelResume();
            if (!cfg.images) restoreImages(); else if (!active) scanImages();
            if (!cfg.tune) restoreNative(); else tuneNative();
        }
        save(); refresh();
    }
    function mount() {
        const host = document.querySelector('#extensions_settings2, #extensions_settings');
        if (!host || document.getElementById('purrflow-panel')) return;
        panel = document.createElement('details'); panel.id = 'purrflow-panel'; panel.className = 'pf-panel';
        panel.innerHTML = `<summary><span><b>PurrFlow</b> · 猫猫流畅助手</span><small>v0.1.0</small></summary>
          <div class="pf-body"><div class="pf-head"><div><b>运行状态</b><small>轻量优化 · 不接管聊天</small></div><span data-out="status"></span></div>
          <label class="pf-option"><span>启用插件</span><input type="checkbox" data-option="enabled"></label>
          <label class="pf-option"><span>后台恢复减载<small>恢复时短暂抑制背景装饰动画</small></span><input type="checkbox" data-option="resume"></label>
          <label class="pf-option"><span>后台装饰动画暂停<small>仅限原生背景容器，不干预正文</small></span><input type="checkbox" data-option="motion"></label>
          <label class="pf-option"><span>接管原生流式设置<small>会保存 FPS、平滑流式、淡入设置；关闭可恢复</small></span><input type="checkbox" data-option="tune"></label>
          <label class="pf-option"><span>刷新策略</span><select data-option="mode"><option value="auto">智能 12–24 FPS</option><option value="light">画质 24 FPS</option><option value="fast">轻负载 12 FPS</option></select></label>
          <small class="pf-note" data-out="native"></small>
          <label class="pf-option"><span>滑动动态降载（实验）<small>滑动时临时关闭消息背景模糊</small></span><input type="checkbox" data-option="scroll"></label>
          <label class="pf-option"><span>正文图片提示优化（实验）<small>不保证已经发起的图片请求能延后</small></span><input type="checkbox" data-option="images"></label>
          <div class="pf-lab"><b>性能实验室</b><div class="pf-grid"><div><strong data-out="fps">—</strong><small>回调 FPS</small></div><div><strong data-out="frame">—</strong><small>P95 帧间隔</small></div><div><strong data-out="slow">—</strong><small>慢帧 &gt;50ms</small></div></div>
          <button type="button" class="menu_button" data-action="sample">采样 3 秒</button>
          <dl><dt>前台流式事件</dt><dd data-out="events"></dd><dt>最大事件间隔</dt><dd data-out="gap"></dd><dt>长任务 / 耗时</dt><dd data-out="tasks"></dd><dt>返回首帧回调</dt><dd data-out="resume"></dd><dt>后台停留</dt><dd data-out="away"></dd></dl><small data-out="cap"></small><small data-out="note"></small>
          <button type="button" class="menu_button" data-action="restore">关闭并恢复原生设置</button><small>诊断不读取请求正文，不区分上游网络与其他脚本的具体责任。</small></div></div>`;
        host.append(panel);
        panel.addEventListener('toggle', () => { if (panel.open) refresh(); else { clearTimeout(uiTimer); uiTimer = 0; stopSample(); } });
        panel.addEventListener('change', e => { const key = e.target.dataset.option; if (!Object.hasOwn(defaults, key)) return; cfg[key] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; applyConfig(); });
        panel.querySelector('[data-action="sample"]').addEventListener('click', sampleFrames);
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
