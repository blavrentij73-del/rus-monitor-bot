// ==UserScript==
// @name         Русь. Время Орды — мобильный монитор-бот
// @namespace    local.rus-monitor
// @version      1.0.1
// @description  Парсинг чужих походов из /api/state + опциональная автоторговля (PoC для телефона)
// @match        https://rus.peterson.website/web/*
// @include      https://rus.peterson.website:2087/web/*
// @downloadURL  https://raw.githubusercontent.com/blavrentij73-del/rus-monitor-bot/main/game-monitor-bot.user.js
// @updateURL    https://raw.githubusercontent.com/blavrentij73-del/rus-monitor-bot/main/game-monitor-bot.user.js
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  "use strict";
  if (window.__rusMonitorBot) return;

  const CFG = {
    pollMs: 15000,
    maxUnitPrice: 1.3,
    maxAmount: 1,
    autoBuyEnabled: false,
    execute: false
  };

  const st = {
    timer: null,
    staticData: null,
    prev: new Map(),
    logs: [],
    current: [],
    lastDay: null,
    lastTick: null,
    done: new Set(),
    ui: null
  };

  let tg = null;
  let headers = null;

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  async function waitTelegram(timeoutMs = 30000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const t = window.Telegram && window.Telegram.WebApp;
      if (t && t.initData) return t;
      await sleep(400);
    }
    return null;
  }

  function log(msg) {
    const line = `[${new Date().toLocaleTimeString("ru-RU")}] ${msg}`;
    st.logs.push(line);
    if (st.logs.length > 120) st.logs.shift();
    console.log(line);
    renderLogs();
  }

  async function loadStatic() {
    if (!st.staticData) {
      const r = await fetch("/api/static");
      st.staticData = await r.json();
    }
    return st.staticData;
  }

  async function getState() {
    const r = await fetch("/api/state", { headers, cache: "no-store" });
    if (!r.ok) throw new Error("state " + r.status);
    return r.json();
  }

  const unitName = (data, k) => data?.rules?.units?.[k]?.name || k;

  function provName(data, g, pid) {
    const renamed = g.world.prov[pid] && g.world.prov[pid].name;
    if (renamed) return renamed;
    const p = (data.map?.provinces || []).find(x => x.id === pid);
    return p ? p.name : pid;
  }

  function fmtUnits(data, units) {
    const parts = Object.entries(units || {}).filter(([, n]) => n > 0).map(([k, n]) => `${unitName(data, k)} ${n}`);
    return parts.length ? parts.join(", ") : "—";
  }

  function describe(data, g, c) {
    const realm = (g.world.realms || []).find(r => r.id === c.realm);
    const modes = { attack: "атака", raid: "набег", reinforce: "усиление", settle: "освоение" };
    const target = provName(data, g, c.target);
    const mine = g.world.prov[c.target] && g.world.prov[c.target].o === g.me?.realm?.id;
    return `#${c.id} ${realm ? realm.name : c.realm} → ${target} · ${modes[c.mode] || c.mode} · ~${c.eta ?? "?"} х. · ${fmtUnits(data, c.units)}${mine ? " · ⚠ ЦЕЛЬ — ВАША ОБЛАСТЬ" : ""}`;
  }

  const sig = c => JSON.stringify([c.units, c.eta, c.status, c.target, c.mode]);

  async function runAutoBuy(data, g) {
    if (!CFG.execute || !CFG.autoBuyEnabled) return;
    const key = `${g.day}:grain`;
    if (st.done.has(key)) return;
    const qr = await fetch("/api/commerce/quote", { method: "POST", headers, body: JSON.stringify({ res: "grain", side: "buy", amount: CFG.maxAmount }) });
    const qd = await qr.json();
    const q = qd.quote;
    if (!qd.ok || !q || !q.can_trade) return;
    const unit = Number(q.total) / Number(q.amount);
    if (!(unit <= CFG.maxUnitPrice)) return;
    log(`АВТО: покупка зерна ×${q.amount} по ${unit.toFixed(2)} сер.`);
    const ar = await fetch("/api/action", { method: "POST", headers, body: JSON.stringify({ action: "market", params: { res: "grain", side: "buy", amount: q.amount, quote_id: q.quote_id, confirm: true } }) });
    const ad = await ar.json();
    log(ad.ok ? "АВТО: " + ad.msg : "АВТО отказ: " + ad.msg);
    st.done.add(key);
  }

  async function tick() {
    try {
      const data = await loadStatic();
      const g = await getState();
      const me = g.me?.realm?.id;
      const foreign = (g.world.campaigns || []).filter(c => c.realm !== me);
      const next = new Map(foreign.map(c => [c.id, c]));
      const changed = [];
      for (const [id, c] of next) {
        const old = st.prev.get(id);
        if (!old || sig(old) !== sig(c)) changed.push(c);
      }
      if (changed.length) {
        log(`Походы (${changed.length}):`);
        for (const c of changed) log("  " + describe(data, g, c));
        try { tg.HapticFeedback?.notificationOccurred("warning"); } catch (e) {}
      }
      st.prev = next;
      st.current = foreign.map(c => describe(data, g, c));
      st.lastDay = g.day;
      st.lastTick = new Date().toLocaleTimeString("ru-RU");
      renderStatus();
      await runAutoBuy(data, g);
    } catch (e) {
      log("Ошибка: " + (e.message || e));
    }
  }

  function renderStatus() {
    if (!st.ui) return;
    st.ui.status.textContent = `Ход ${st.lastDay ?? "?"} · чужих походов: ${st.current.length} · обновлено ${st.lastTick ?? "—"}`;
    st.ui.list.textContent = st.current.length ? st.current.join("\n") : "Чужих походов нет";
    st.ui.toggle.textContent = st.timer ? "⏸ Стоп" : "▶ Старт";
  }

  function renderLogs() {
    if (!st.ui) return;
    st.ui.logs.textContent = st.logs.slice(-40).join("\n");
    st.ui.logs.scrollTop = st.ui.logs.scrollHeight;
  }

  function start() {
    if (!st.timer) {
      tick();
      st.timer = setInterval(tick, CFG.pollMs);
    }
    renderStatus();
  }

  function stop() {
    clearInterval(st.timer);
    st.timer = null;
    renderStatus();
  }

  function buildUi() {
    const root = document.createElement("div");
    root.id = "rus-monitor-bot-ui";
    root.style.cssText = "position:fixed;right:10px;bottom:70px;z-index:2147483647;font:13px/1.35 system-ui,Arial,sans-serif;max-width:min(92vw,360px);";

    const panel = document.createElement("div");
    panel.style.cssText = "display:none;margin-bottom:8px;background:#fffdf5;border:1px solid #c9b58a;border-radius:14px;box-shadow:0 8px 28px rgba(0,0,0,.35);padding:10px;color:#2b1d10;";

    const head = document.createElement("div");
    head.textContent = "🤖 Монитор чужих походов";
    head.style.cssText = "font-weight:700;font-size:14px;margin-bottom:2px;";

    const status = document.createElement("div");
    status.style.cssText = "font-size:12px;color:#6b5b45;margin-bottom:6px;";
    status.textContent = "Запуск…";

    const list = document.createElement("div");
    list.style.cssText = "white-space:pre-wrap;font-size:12px;border-top:1px solid #e2d5b8;border-bottom:1px solid #e2d5b8;padding:6px 0;max-height:150px;overflow:auto;";
    list.textContent = "Загрузка…";

    const controls = document.createElement("div");
    controls.style.cssText = "display:flex;gap:6px;margin:8px 0 6px;flex-wrap:wrap;align-items:center;";

    const mkBtn = (text) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      b.style.cssText = "border:1px solid #b89d6a;background:#f6ecd4;color:#2b1d10;border-radius:8px;padding:6px 10px;font-size:13px;";
      return b;
    };

    const refresh = mkBtn("↻ Обновить");
    refresh.onclick = () => tick();
    const toggle = mkBtn("⏸ Стоп");
    toggle.onclick = () => {
      if (st.timer) { stop(); log("Бот остановлен"); }
      else { start(); log("Бот запущен"); }
    };

    const autoLbl = document.createElement("label");
    autoLbl.style.cssText = "display:flex;align-items:center;gap:4px;font-size:12px;";
    const autoChk = document.createElement("input");
    autoChk.type = "checkbox";
    autoChk.checked = CFG.autoBuyEnabled;
    autoLbl.append(autoChk, document.createTextNode(`Авто: 1 зерно ≤ ${CFG.maxUnitPrice} сер.`));
    autoChk.onchange = async () => {
      if (!autoChk.checked) {
        CFG.autoBuyEnabled = false;
        CFG.execute = false;
        log("Авто-покупка выключена");
        return;
      }
      const question = `Включить авто-покупку 1 зерна по цене ≤ ${CFG.maxUnitPrice} сер.? Бот будет реально тратить серебро один раз за ход.`;
      let ok = false;
      try {
        ok = tg.showConfirm ? await new Promise(res => tg.showConfirm(question, r => res(r))) : window.confirm(question);
      } catch (e) {
        ok = window.confirm(question);
      }
      if (ok) {
        CFG.autoBuyEnabled = true;
        CFG.execute = true;
        log("Авто-покупка включена");
      } else {
        autoChk.checked = false;
      }
    };

    controls.append(refresh, toggle, autoLbl);

    const logs = document.createElement("div");
    logs.style.cssText = "white-space:pre-wrap;font-size:11px;line-height:1.3;color:#4a4032;max-height:120px;overflow:auto;background:#f8f2e2;border-radius:8px;padding:6px;";

    panel.append(head, status, list, controls, logs);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "🤖";
    btn.title = "Монитор походов";
    btn.style.cssText = "width:48px;height:48px;border-radius:50%;border:0;background:#3c2414;color:#fff;font-size:21px;box-shadow:0 4px 14px rgba(0,0,0,.35);margin-left:auto;display:block;";
    btn.onclick = () => {
      panel.style.display = panel.style.display === "none" ? "block" : "none";
      renderStatus();
      renderLogs();
    };

    root.append(panel, btn);
    document.body.appendChild(root);

    st.ui = { root, panel, status, list, logs, toggle, autoChk };
  }

  (async () => {
    tg = await waitTelegram();
    if (!tg) {
      console.warn("Монитор: нет Telegram.WebApp.initData — откройте игру через Telegram");
      return;
    }
    headers = { "X-Init-Data": tg.initData, "Content-Type": "application/json" };
    buildUi();
    window.__rusMonitorBot = {
      CFG,
      state: st,
      tick,
      start,
      stop,
      destroy: () => {
        stop();
        st.ui?.root?.remove();
        st.ui = null;
        delete window.__rusMonitorBot;
      }
    };
    log("Монитор запущен (наблюдение, авто-покупка выключена)");
    start();
  })();
})();
