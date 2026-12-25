// ==UserScript==
// @name         Русь. Время Орды — мобильный монитор-бот
// @namespace    local.rus-monitor
// @version      1.8.1
// @description  Монитор и советник стратега: маршруты и перехваты, осады, план на 3 хода, угрозы с оценкой экономики и мобилизации врагов, калибровка прогноза, экономический прогноз, кнопочная докупка дефицита, планировщик целей, выполнение плана, уведомления, риск-детектор, графики, настройки и PWA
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
    fortRate: null,
    prev: new Map(),
    logs: [],
    currentCount: 0,
    tab: "adv",
    style: "balanced",
    chronicle: null,
    chronoAt: 0,
    insights: null,
    history: [],
    mktHistory: { days: {} },
    econHistory: { days: {} },
    realmHistory: { days: {} },
    routesHtml: "",
    siegesHtml: "",
    plan5Html: "",
    threatsHtml: "",
    strategy: null,
    routeCache: null,
    settings: null,
    lastG: null,
    lastSm: null,
    advModel: null,
    planner: null,
    recon: null,
    busy: false,
    advisorHtml: "",
    economyHtml: "",
    buildingsHtml: "",
    techsHtml: "",
    equipmentHtml: "",
    plannerHtml: "",
    reconHtml: "",
    futureHtml: "",
    threatsHtml: "",
    siegesHtml: "",
    futureModel: null,
    threatModel: null,
    siegeModel: null,
    realmHistory: { days: {} },
    unitsHtml: "",
    summaryHtml: "",
    cardsHtml: "",
    historyDays: {},
    predictions: [],
    accuracy: { total: 0, correct: 0, checks: [] },
    alerts: {},
    lastDay: null,
    lastTick: null,
    done: new Set(),
    ui: null
  };

  const DEFAULT_SETTINGS = { autoBuy: false, autoBuyPrice: 2, grainTarget: 200, maxSilverPerPlan: 0, notify: true, sound: true, dark: false, big: false, compact: false };

  let tg = null;
  let headers = null;

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function loadLS(key, def) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : def;
    } catch (e) { return def; }
  }

  function saveLS(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
  }

  function loadLSStr(key, def) {
    try { const v = localStorage.getItem(key); return v == null ? def : v; } catch (e) { return def; }
  }

  function saveLSStr(key, val) {
    try { localStorage.setItem(key, String(val)); } catch (e) {}
  }

  function getSettings() {
    if (!st.settings) st.settings = Object.assign({}, DEFAULT_SETTINGS, loadLS("rmb-settings-v1", {}) || {});
    return st.settings;
  }

  function saveSettings() { saveLS("rmb-settings-v1", getSettings()); }

  function applyTheme() {
    const s = getSettings();
    if (!st.ui || !st.ui.root) return;
    st.ui.root.classList.toggle("rmb-dark", !!s.dark);
    st.ui.root.classList.toggle("rmb-big", !!s.big);
    st.ui.root.classList.toggle("rmb-compact", !!s.compact);
  }

  function playAlarm() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = 660;
      g.gain.setValueAtTime(0.0001, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.55);
      o.connect(g);
      g.connect(ctx.destination);
      o.start();
      o.stop(ctx.currentTime + 0.6);
      setTimeout(() => { try { ctx.close(); } catch (e) {} }, 1000);
    } catch (e) {}
  }

  function notifyUser(title, body, urgent) {
    const s = getSettings();
    if (urgent && s.sound) playAlarm();
    if (!s.notify) return;
    try {
      if (typeof Notification !== "undefined" && Notification.permission === "granted") new Notification(title, { body });
    } catch (e) {}
  }

  function updateDayHistory(g) {
    try {
      const me = g.me;
      if (!me || !me.realm) return;
      const res = me.realm.res || {};
      const eco = me.eco || {};
      const days = st.historyDays || (st.historyDays = {});
      days[String(g.day)] = {
        silver: Math.round((Number(res.silver) || 0) * 10) / 10,
        grain: Math.round((Number(res.grain) || 0) * 10) / 10,
        army: Number(eco.army) || 0,
        wood: Math.round((Number(res.wood) || 0) * 10) / 10,
        iron: Math.round((Number(res.iron) || 0) * 10) / 10,
        grainNet: Math.round((Number(eco.net && eco.net.grain) || 0) * 10) / 10
      };
      const ks = Object.keys(days).map(Number).sort((a, b) => a - b);
      while (ks.length > 20) delete days[ks.shift()];
      saveLS("rmb-state-history-v1", days);
    } catch (e) {}
  }

  function sparkline(values, color) {
    const nums = (values || []).map(Number);
    if (!nums.length) return "";
    const w = 220, h = 42, pad = 4;
    const min = Math.min(...nums), max = Math.max(...nums);
    const span = max - min || 1;
    const pts = nums.map((v, i) => {
      const x = nums.length === 1 ? w / 2 : pad + (i * (w - pad * 2)) / (nums.length - 1);
      const y = h - pad - ((v - min) / span) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(" ");
    return `<svg class="rmb-spark" viewBox="0 0 ${w} ${h}" width="100%" height="42" preserveAspectRatio="none"><polyline fill="none" stroke="${color || "#3c2414"}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${pts}"/></svg>`;
  }

  function recordForecast(g, c, t, forecast) {
    try {
      if (!forecast) return;
      if (!Array.isArray(st.predictions)) st.predictions = [];
      if (st.predictions.some(x => x && x.id === c.id)) return;
      const realm = (g.world.realms || []).find(r => r.id === c.realm);
      st.predictions.push({ id: c.id, day: g.day, realmId: c.realm, realmName: realm ? realm.name : c.realm, targetId: c.target, targetName: t.name, predWinAtt: !!forecast.win, pAtt: forecast.pAtt, ratio: forecast.ratio });
      if (st.predictions.length > 80) st.predictions = st.predictions.slice(-80);
      saveLS("rmb-predictions-v1", st.predictions);
    } catch (e) {}
  }

  function checkForecastAccuracy() {
    try {
      const battles = st.chronicle && st.chronicle.battles || [];
      if (!Array.isArray(st.predictions) || !st.predictions.length || !battles.length) return;
      const acc = st.accuracy || (st.accuracy = { total: 0, correct: 0, checks: [] });
      if (!Array.isArray(acc.checks)) acc.checks = [];
      let changed = false;
      for (const pred of st.predictions) {
        if (!pred || pred.done) continue;
        const hit = battles.find(b => {
          if (!b || b.attacker !== pred.realmId || b.win == null) return false;
          const bDay = Number(b.day != null ? b.day : (b.turn != null ? b.turn : (b.turn_no != null ? b.turn_no : 0)));
          if (bDay && pred.day && bDay < pred.day) return false;
          const tgt = b.province != null ? b.province : (b.prov != null ? b.prov : (b.province_id != null ? b.province_id : b.target));
          if (tgt != null && tgt !== pred.targetId) return false;
          return true;
        });
        if (!hit) continue;
        pred.done = true;
        pred.actualWin = !!hit.win;
        pred.ok = !!hit.win === !!pred.predWinAtt;
        acc.total += 1;
        if (pred.ok) acc.correct += 1;
        acc.checks.push({ day: pred.day, realm: pred.realmName, target: pred.targetName, pred: !!pred.predWinAtt, pAtt: pred.pAtt != null ? Number(pred.pAtt) : null, actual: !!hit.win, ok: pred.ok });
        if (acc.checks.length > 20) acc.checks = acc.checks.slice(-20);
        changed = true;
      }
      if (changed) {
        const done = st.predictions.filter(p => p && p.done && Number.isFinite(Number(p.pAtt)));
        if (done.length) {
          let sb = 0, sc = 0;
          for (const p of done) {
            const pr = Math.max(0, Math.min(1, Number(p.pAtt) || 0));
            const ac = p.actualWin ? 1 : 0;
            sb += Math.pow(pr - ac, 2);
            sc += pr;
          }
          acc.brier = Math.round((sb / done.length) * 1000) / 1000;
          acc.avgConfidence = Math.round((sc / done.length) * 100) / 100;
          acc.doneCount = done.length;
        }
        saveLS("rmb-predictions-v1", st.predictions);
        saveLS("rmb-accuracy-v1", acc);
      }
    } catch (e) {}
  }

  function runAlerts(data, g, foreign) {
    try {
      const me = g.me;
      if (!me || !me.realm) return;
      const res = me.realm.res || {};
      const eco = me.eco || {};
      const net = eco.net || {};
      const A = st.alerts || (st.alerts = {});
      const grainNet = Number(net.grain) || 0;
      const grain = Number(res.grain) || 0;
      const myId = me.realm.id;
      const atkIds = [];
      for (const c of foreign) {
        if (c.mode !== "attack" && c.mode !== "raid") continue;
        const t = targetInfo(data, g, c);
        if (!t.self) continue;
        atkIds.push(String(c.id));
        if (!(A.seenAttackIds || []).includes(String(c.id))) {
          const realm = (g.world.realms || []).find(r => r.id === c.realm) || {};
          const p = powerOf(data, g, c.units);
          const body = `${realm.name || c.realm} → ${t.name} · натиск ${fmt1(p.atk)} (база) · ~${c.eta ?? "?"} х.`;
          log("СРОЧНО: " + body);
          notifyUser("Русь: идёт атака на вашу область!", body, true);
          try { tg.HapticFeedback?.notificationOccurred("warning"); } catch (e) {}
        }
      }
      A.seenAttackIds = atkIds;
      const remBuy = me.commerce && me.commerce.market_remaining && me.commerce.market_remaining.grain ? Number(me.commerce.market_remaining.grain.buy) : null;
      const grainPrice = Number(me.market && me.market.grain && me.market.grain.buy) || 0;
      if (remBuy != null && remBuy > 0 && A.prevGrainRem === 0 && grainNet < 0) {
        const need = Math.max(1, Math.ceil(Math.abs(grainNet) - grain + 20));
        const qty = Math.min(need, remBuy);
        const body = `Лимит закупки зерна обновился: можно купить ${fmt1(qty)} зер. ≈ ${fmt1(qty * grainPrice)} сер.`;
        log(body);
        notifyUser("Русь: лимит закупки зерна обновился", body, false);
      }
      A.prevGrainRem = remBuy;
      if (grainNet < 0 && grain < Math.abs(grainNet)) {
        if (A.grainEmptyDay !== g.day) {
          A.grainEmptyDay = g.day;
          const body = `Запаса зерна (${fmt1(grain)}) не хватит до конца хода: расход ${fmt1(grainNet)}. Срочно купите зерно или сократите расход.`;
          log(body);
          notifyUser("Русь: зерно заканчивается", body, true);
        }
      }
      const cal = g.calendar || {};
      const fcDay = Number(cal.forecast_day);
      if (Number.isFinite(fcDay) && fcDay - Number(g.day) <= 3 && fcDay - Number(g.day) >= 0) {
        if (A.winterSoonDay !== g.day) {
          A.winterSoonDay = g.day;
          const wp = me.winter_provisions;
          const body = `Скоро зима (${cal.forecast || "зима"} через ${Math.max(0, fcDay - Number(g.day))} х.). ${wp && !wp.prepared ? "Зимние припасы не заготовлены — проверьте припасы и зерно." : "Проверьте запасы зерна и припасов."}`;
          notifyUser("Русь: скоро зима", body, false);
        }
      }
    } catch (e) {}
  }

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

  async function getChronicle() {
    try {
      const r = await fetch("/api/chronicle", { headers, cache: "no-store" });
      if (!r.ok) return null;
      return await r.json();
    } catch (e) { return null; }
  }

  function updateMktHistory(g) {
    try {
      const mkt = g.me && g.me.market;
      if (!mkt) return;
      const days = st.mktHistory.days || (st.mktHistory.days = {});
      const key = String(g.day);
      if (!days[key]) {
        const snap = {};
        for (const [r, p] of Object.entries(mkt)) snap[r] = { buy: Number(p.buy) || 0, sell: Number(p.sell) || 0 };
        days[key] = snap;
        const ks = Object.keys(days).map(Number).sort((a, b) => a - b);
        while (ks.length > 25) delete days[ks.shift()];
        saveLS("rmb-mkt-history-v1", st.mktHistory);
      }
    } catch (e) {}
  }

  function updateEconHistory(g) {
    try {
      const me = g.me;
      if (!me || !me.realm) return;
      if (!st.econHistory || typeof st.econHistory !== "object") st.econHistory = { days: {} };
      const days = st.econHistory.days || (st.econHistory.days = {});
      const key = String(g.day);
      const eco = me.eco || {};
      const res = me.realm.res || {};
      const r = me.army_rating || {};
      days[key] = {
        army: Number(eco.army) || 0,
        silver: Number(res.silver) || 0,
        grain: Number(res.grain) || 0,
        netGrain: Number(eco.net && eco.net.grain) || 0,
        power: Number(r.power) || 0,
        attack: Number(r.attack) || 0,
        defense: Number(r.defense) || 0,
        grainPrice: Number(me.market && me.market.grain && me.market.grain.buy) || 0
      };
      const ks = Object.keys(days).map(Number).sort((a, b) => a - b);
      while (ks.length > 30) delete days[ks.shift()];
      saveLS("rmb-econ-history-v1", st.econHistory);
    } catch (e) {}
  }

  function updateRealmHistory(g) {
    try {
      const realms = g.world && g.world.realms || [];
      if (!realms.length) return;
      if (!st.realmHistory || typeof st.realmHistory !== "object") st.realmHistory = { days: {} };
      const days = st.realmHistory.days || (st.realmHistory.days = {});
      const snap = {};
      for (const r of realms) {
        if (!r || !r.id) continue;
        snap[r.id] = { army: Number(r.army) || 0, fleet: Number(r.fleet) || 0, provs: Number(r.provs) || 0, rel: r.rel || "" };
      }
      days[String(g.day)] = snap;
      const ks = Object.keys(days).map(Number).sort((a, b) => a - b);
      while (ks.length > 15) delete days[ks.shift()];
      saveLS("rmb-realm-history-v1", st.realmHistory);
    } catch (e) {}
  }

  function updateRealmHistory(g) {
    try {
      const realms = (g.world && g.world.realms) || [];
      if (!st.realmHistory || typeof st.realmHistory !== "object") st.realmHistory = { days: {} };
      const days = st.realmHistory.days || (st.realmHistory.days = {});
      const snap = {};
      for (const r of realms) {
        if (!r || !r.id) continue;
        snap[r.id] = { army: Number(r.army) || 0, fleet: Number(r.fleet) || 0, provs: Number(r.provs) || 0, rel: r.rel || "", name: r.name || r.id };
      }
      days[String(g.day)] = snap;
      const ks = Object.keys(days).map(Number).sort((a, b) => a - b);
      while (ks.length > 20) delete days[ks.shift()];
      saveLS("rmb-realm-history-v1", st.realmHistory);
    } catch (e) {}
  }

  function updateCampaignHistory(data, g, foreign) {
    try {
      if (!Array.isArray(st.history)) st.history = [];
      const known = new Set(st.history.map(h => h && h.id));
      let added = false;
      for (const c of foreign) {
        if (known.has(c.id)) continue;
        const realm = (g.world.realms || []).find(r => r.id === c.realm) || null;
        const t = targetInfo(data, g, c);
        const p = powerOf(data, g, c.units);
        st.history.push({ id: c.id, day: g.day, realm: realm ? realm.name : c.realm, target: t.name, mode: c.mode, modeLabel: MODE_LABEL[c.mode] || c.mode, atk: Math.round(p.atk * 10) / 10, def: Math.round(p.def * 10) / 10, landCount: p.landCount, mine: t.self && (c.mode === "attack" || c.mode === "raid") });
        added = true;
      }
      if (added) {
        st.history.sort((a, b) => (b.day || 0) - (a.day || 0));
        if (st.history.length > 50) st.history = st.history.slice(0, 50);
        saveLS("rmb-campaign-history-v1", st.history);
      }
    } catch (e) {}
  }

  const KIND_LABEL = { inf: "пехота", rng: "стрелки", cav: "конница", siege: "осадные", fleet: "флот", transport: "обоз" };
  const MODE_LABEL = { attack: "атака", raid: "набег", reinforce: "усиление", settle: "освоение", intercept: "перехват", horde_action: "Орда" };
  const REL_LABEL = { war: "война", alliance: "союз", nap: "пакт", peace: "мир" };
  const fmt1 = n => (Math.round(Number(n || 0) * 10) / 10).toLocaleString("ru-RU");
  const fmt2 = n => (Math.round(Number(n || 0) * 100) / 100).toLocaleString("ru-RU");
  const pct = n => (Number(n) > 0 ? "+" : "") + fmt1(n) + "%";
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

  function unitInfo(data, g, k) {
    const u = data && data.rules && data.rules.units ? data.rules.units[k] : null;
    if (u) return { name: u.name || k, atk: Number(u.atk) || 0, def: Number(u.def) || 0, kind: u.kind || "other", domain: u.domain || "land", known: true };
    const lab = g && g.me && g.me.custom_unit_labels ? g.me.custom_unit_labels[k] : null;
    return { name: lab && lab.name || k, atk: 0, def: 0, kind: "other", domain: lab && lab.domain || "unknown", known: false };
  }

  function powerOf(data, g, units) {
    const p = { atk: 0, def: 0, landCount: 0, kinds: {}, navalCount: 0, navalAtk: 0, navalDef: 0, transportCount: 0, transportDef: 0, unknownCount: 0, unknownNames: [], totalCount: 0 };
    for (const [k, n] of Object.entries(units || {})) {
      if (!(n > 0)) continue;
      const u = unitInfo(data, g, k);
      p.totalCount += n;
      if (!u.known) {
        p.unknownCount += n;
        p.unknownNames.push(`${u.name} ${fmt1(n)}`);
        continue;
      }
      if (u.domain === "naval" || u.kind === "fleet") {
        p.navalCount += n;
        p.navalAtk += u.atk * n;
        p.navalDef += u.def * n;
      } else if (u.kind === "transport" || u.domain === "transport") {
        p.transportCount += n;
        p.transportDef += u.def * n;
      } else {
        p.landCount += n;
        p.atk += u.atk * n;
        p.def += u.def * n;
        const kind = u.kind || "other";
        p.kinds[kind] = (p.kinds[kind] || 0) + n;
      }
    }
    return p;
  }

  function emptyPower() {
    return powerOf(null, null, {});
  }

  function addPower(a, b) {
    a.atk += b.atk;
    a.def += b.def;
    a.landCount += b.landCount;
    a.navalCount += b.navalCount;
    a.navalAtk += b.navalAtk;
    a.navalDef += b.navalDef;
    a.transportCount += b.transportCount;
    a.transportDef += b.transportDef;
    a.unknownCount += b.unknownCount;
    a.totalCount += b.totalCount;
    for (const [k, n] of Object.entries(b.kinds || {})) a.kinds[k] = (a.kinds[k] || 0) + n;
    for (const n of b.unknownNames || []) a.unknownNames.push(n);
    return a;
  }

  function fmtKinds(kinds) {
    return Object.entries(kinds || {}).filter(([, n]) => n > 0).map(([k, n]) => `${KIND_LABEL[k] || k} ${fmt1(n)}`).join(", ");
  }

  function fmtUnits(data, g, units) {
    const parts = Object.entries(units || {}).filter(([, n]) => n > 0).map(([k, n]) => `${unitInfo(data, g, k).name} ${fmt1(n)}`);
    return parts.length ? parts.join(", ") : "—";
  }

  function fortPerLevel(data) {
    if (st.fortRate != null) return st.fortRate;
    const desc = data && data.rules && data.rules.buildings && data.rules.buildings.fort ? data.rules.buildings.fort.desc : "";
    const m = String(desc || "").match(/(\d+)\s*%\s*к\s*обороне/);
    st.fortRate = m ? Math.min(1, Number(m[1]) / 100) : 0.3;
    return st.fortRate;
  }

  function relLabel(rel) {
    if (rel === "self") return "своя";
    if (!rel) return "";
    return REL_LABEL[rel] || rel;
  }

  function targetInfo(data, g, c) {
    const prov = (g.world.prov || {})[c.target] || {};
    const stp = (data.map && data.map.provinces || []).find(x => x.id === c.target) || {};
    const myId = g.me && g.me.realm ? g.me.realm.id : null;
    const ownerId = prov.o || null;
    const self = ownerId === myId;
    const reb = !!prov.reb || !ownerId;
    const realm = ownerId && !self ? (g.world.realms || []).find(r => r.id === ownerId) || null : null;
    const terrainKey = stp.terrain || "";
    const terrain = data && data.rules && data.rules.terrain && data.rules.terrain[terrainKey] || terrainKey || "—";
    const specialName = (data && data.rules && data.rules.special && data.rules.special[stp.res]) || "";
    return {
      id: c.target,
      name: prov.name || stp.name || c.target,
      terrain,
      fort: Number(prov.fort || 0),
      gar: Number(prov.gar || 0),
      pop: Number(prov.pop || 0),
      dev: Number(prov.dev || 0),
      bridge: Number(prov.bridge || 0),
      shipyard: Number(prov.shipyard || 0),
      trakt: Number(prov.trakt || 0),
      port: Number(prov.port || 0),
      special: specialName,
      resKey: stp.res || "",
      land: stp.land || "",
      coastal: !!stp.coastal,
      rivers: stp.rivers || [],
      riverCrossings: stp.river_crossings || [],
      areaFactor: Number(stp.area_factor) || 1,
      capital: !!(realm && realm.capital === c.target),
      reb,
      self,
      ownerId,
      ownerName: self ? (g.me && g.me.realm && g.me.realm.name || "ваша держава") : (realm ? realm.name : (ownerId ? ownerId : "мятежники")),
      rel: self ? "self" : (realm && realm.rel || ""),
      realm: realm || null
    };
  }

  function provName(data, id) {
    if (!st.provNameMap) {
      const m = {};
      for (const p of (data && data.map && data.map.provinces) || []) if (p && p.id) m[p.id] = p.name || p.id;
      st.provNameMap = m;
    }
    return st.provNameMap[id] || id;
  }

  function provinceFeatures(t) {
    const parts = [];
    if (t.pop) parts.push(`население ${fmt1(t.pop)} тыс.`);
    if (t.dev) parts.push(`разорение ${fmt1(t.dev)}%`);
    if (t.bridge) parts.push(`мост ${t.bridge}`);
    if (t.shipyard) parts.push(`верфь ${t.shipyard}`);
    if (t.trakt) parts.push(`тракт ${t.trakt}`);
    if (t.special) parts.push(`ресурс: ${t.special}`);
    if (t.capital) parts.push("столица");
    return parts;
  }

  function defenderEstimate(data, g, t) {
    const rate = fortPerLevel(data);
    const fm = 1 + t.fort * rate;
    const fortNote = t.fort ? `острог ${t.fort}: оборона ×${fmt2(fm)} (+${Math.round(t.fort * rate * 100)}%)` : "острога нет";
    if (t.reb) {
      const op = data.rules && data.rules.units && data.rules.units.opolchenie || { atk: 1, def: 2 };
      const atk = t.gar * (Number(op.atk) || 0);
      const def = t.gar * (Number(op.def) || 0) * fm;
      return {
        kind: "reb",
        atk,
        def,
        line: `Защитники: гарнизон мятежников ${fmt1(t.gar)} сотен ополчения · ⚔ ≈${fmt1(atk)} / 🛡 ≈${fmt1(def)} (${fortNote}) · плюс местное ополчение (до боя неизвестно)`
      };
    }
    if (t.self) {
      const r = g.me && g.me.army_rating;
      if (!r) return { kind: "self", line: "Защитники: ваша рать (нет данных army_rating)" };
      const approx = Number(r.defense) * fm;
      const dep = Number(r.deployed);
      return {
        kind: "self",
        atk: Number(r.attack),
        def: approx,
        line: `Защитники — ваша рать: ⚔ ${fmt1(r.attack)} / 🛡 ${fmt1(r.defense)}${t.fort ? ` · ${fortNote} → оборона области ≈ ${fmt1(approx)}` : ""}${dep > 0 ? ` · в походах ${fmt1(dep)}` : " · вся в строю"}`
      };
    }
    const army = t.realm ? t.realm.army : null;
    return {
      kind: "realm",
      line: `Защитники — держава ${t.ownerName}: рать ${army != null ? fmt1(army) + " сотен" : "?"}, состав и бонусы неизвестны · ${fortNote}`
    };
  }

  function describe(data, g, c) {
    const realm = (g.world.realms || []).find(r => r.id === c.realm) || null;
    const p = powerOf(data, g, c.units);
    const t = targetInfo(data, g, c);
    const isAttack = c.mode === "attack" || c.mode === "raid";
    const mark = t.self && isAttack ? "⚠ " : (t.self && c.mode === "reinforce" ? "＋ " : "");
    const lines = [];
    lines.push(`${mark}#${c.id} ${realm ? realm.name : c.realm} → ${t.name} · ${MODE_LABEL[c.mode] || c.mode} · ~${c.eta ?? "?"} х.`);
    const att = [];
    const kl = fmtKinds(p.kinds);
    if (p.landCount > 0) att.push(`⚔ натиск ${fmt1(p.atk)} / 🛡 оборона ${fmt1(p.def)} (база) · ${fmt1(p.landCount)} сотен${kl ? ` (${kl})` : ""}`);
    if (p.navalCount > 0) att.push(`⛵ флот ${fmt1(p.navalCount)}: ⚔ ${fmt1(p.navalAtk)} / 🛡 ${fmt1(p.navalDef)}`);
    if (p.transportCount > 0) att.push(`🛒 обоз ${fmt1(p.transportCount)}: 🛡 ${fmt1(p.transportDef)}`);
    if (p.unknownCount > 0) att.push(`❓ особые отряды: ${p.unknownNames.join(", ")} (сила неизвестна)`);
    if (!att.length) att.push("отрядов нет");
    lines.push("  " + att.join(" · "));
    lines.push(`  Состав: ${fmtUnits(data, g, c.units)}`);
    const rel = relLabel(realm && realm.rel);
    const rline = [`  Держава: ${realm ? realm.name : c.realm}${rel ? ` [${rel}]` : ""}`];
    if (realm && realm.army != null) rline.push(`рать ≈${fmt1(realm.army)} сотен (оценка)`);
    if (realm && realm.fleet != null) rline.push(`флот ${fmt1(realm.fleet)}`);
    if (realm && realm.transport != null) rline.push(`обоз ${fmt1(realm.transport)}`);
    lines.push(rline.join(" · "));
    const rate = fortPerLevel(data);
    const fortTxt = t.fort ? `острог ${t.fort} (+${Math.round(t.fort * rate * 100)}% к обороне)` : "острог 0";
    const ownerTxt = t.reb ? "мятежники" : (t.self ? "НАША ОБЛАСТЬ" : `держава ${t.ownerName}${relLabel(t.rel) ? ` [${relLabel(t.rel)}]` : ""}`);
    const featTxt = provinceFeatures(t).join(" · ");
    lines.push(`  Цель: ${t.name} · ${ownerTxt} · ${t.terrain} · ${fortTxt}${featTxt ? ` · ${featTxt}` : ""}`);
    const d = defenderEstimate(data, g, t);
    if (isAttack) {
      lines.push("  " + d.line);
      if (d.def != null && d.def > 0 && p.landCount > 0) {
        const ratio = p.atk / d.def;
        const verdict = ratio >= 1 ? `перевес атакующего ×${fmt2(ratio)}` : `перевес защитника ×${fmt2(1 / ratio)}`;
        lines.push(`  Оценка боя (база, без бонусов и местного ополчения): натиск ${fmt1(p.atk)} против обороны ${fmt1(d.def)} → ${verdict}`);
      }
    } else if (c.mode === "reinforce") {
      const where = t.self ? "в вашу область" : (t.reb ? "мятежникам" : `в область державы ${t.ownerName}`);
      lines.push(`  ＋ Идёт подкрепление ${where}`);
      if (t.self) {
        const r = g.me && g.me.army_rating;
        if (r) lines.push(`  Ваша рать: ⚔ ${fmt1(r.attack)} / 🛡 ${fmt1(r.defense)}`);
      } else lines.push("  " + d.line);
    } else lines.push("  " + d.line);
    return lines.join("\n");
  }

  function summaryModel(data, g) {
    const myId = g.me && g.me.realm ? g.me.realm.id : null;
    const r = g.me && g.me.army_rating ? g.me.army_rating : null;
    let army = null;
    if (r) {
      const tags = [];
      if (Number.isFinite(r.base)) tags.push({ text: `Отряды ${fmt1(r.base)}` });
      if (Number.isFinite(r.gear)) tags.push({ text: `Снаряжение +${fmt1(r.gear)}` });
      if (Number.isFinite(r.morale)) tags.push({ text: `Дух ${fmt1(r.morale)}${Number.isFinite(r.morale_pct) ? ` (${pct(r.morale_pct)})` : ""}` });
      if (Number.isFinite(r.piety)) tags.push({ text: `Благочестие ${fmt1(r.piety)}${Number.isFinite(r.piety_pct) ? ` (${pct(r.piety_pct)})` : ""}` });
      if (Number.isFinite(r.happiness)) tags.push({ text: `Настроение ${fmt1(r.happiness)}${Number.isFinite(r.happiness_pct) ? ` (${pct(r.happiness_pct)})` : ""}` });
      if (Number.isFinite(r.smith_pct)) tags.push({ text: `Кузни ${pct(r.smith_pct)}` });
      if (Number.isFinite(r.atk_reform_pct) || Number.isFinite(r.def_reform_pct)) tags.push({ text: `Реформы +${fmt1(r.atk_reform_pct || 0)}% / +${fmt1(r.def_reform_pct || 0)}%` });
      if (r.famine) tags.push({ text: "Голод", warn: true });
      if (Number.isFinite(r.deployed) && r.deployed > 0) tags.push({ text: `В походах ${fmt1(r.deployed)}`, warn: true });
      army = { attack: Number(r.attack), defense: Number(r.defense), power: Number(r.power), tags };
    }
    const camps = g.world.campaigns || [];
    const foreign = camps.filter(c => c.realm !== myId);
    const own = camps.filter(c => c.realm === myId);
    const fPow = emptyPower();
    const onUsAtk = emptyPower();
    let attacksOnUs = 0, reinforceUs = 0, onAllies = 0, onRebs = 0, onOthers = 0;
    for (const c of foreign) {
      const p = powerOf(data, g, c.units);
      addPower(fPow, p);
      const t = targetInfo(data, g, c);
      const isAttack = c.mode === "attack" || c.mode === "raid";
      if (t.self && isAttack) { attacksOnUs++; addPower(onUsAtk, p); }
      else if (t.self && c.mode === "reinforce") reinforceUs++;
      else if (t.reb) onRebs++;
      else if (t.rel === "alliance") onAllies++;
      else onOthers++;
    }
    let ratio = null;
    if (attacksOnUs && r && onUsAtk.atk > 0) {
      const def = Number(r.defense), atk = onUsAtk.atk, k = def / atk;
      ratio = { def, atk, ours: k >= 1, k: k >= 1 ? k : 1 / k };
    }
    let ownInfo = null;
    if (own.length) {
      const oPow = emptyPower();
      for (const c of own) addPower(oPow, powerOf(data, g, c.units));
      ownInfo = { count: own.length, landCount: oPow.landCount, atk: oPow.atk, def: oPow.def };
    }
    let rebCount = 0, rebGar = 0;
    for (const p of Object.values(g.world.prov || {})) {
      if (p.reb && p.gar > 0) { rebCount++; rebGar += Number(p.gar) || 0; }
    }
    let rebels = null;
    if (rebCount) {
      const u = data && data.rules && data.rules.units && data.rules.units.opolchenie || { atk: 1, def: 2 };
      rebels = { count: rebCount, gar: rebGar, atk: rebGar * (Number(u.atk) || 0), def: rebGar * (Number(u.def) || 0) };
    }
    return {
      army,
      foreign: { count: foreign.length, landCount: fPow.landCount, atk: fPow.atk, def: fPow.def, navalCount: fPow.navalCount, transportCount: fPow.transportCount, unknownCount: fPow.unknownCount, attacksOnUs, onUsAtk: onUsAtk.atk, reinforceUs, onRebs, onAllies, onOthers },
      own: ownInfo,
      rebels,
      ratio
    };
  }

  function renderSummaryHtml(m) {
    const parts = [];
    if (m.army) {
      parts.push('<div class="rmb-section-title">⚔ Ваша рать <span class="rmb-tiny">точно, по данным сервера</span></div>');
      parts.push(`<div class="rmb-army">
        <div class="rmb-stat"><b>${esc(fmt1(m.army.attack))}</b><span>⚔ Натиск</span></div>
        <div class="rmb-stat"><b>${esc(fmt1(m.army.defense))}</b><span>🛡 Оборона</span></div>
        <div class="rmb-stat"><b>${esc(fmt1(m.army.power))}</b><span>Мощь</span></div>
      </div>`);
      if (m.army.tags.length) parts.push(`<div class="rmb-tags">${m.army.tags.map(t => `<span class="rmb-tag${t.warn ? " warn" : ""}">${esc(t.text)}</span>`).join("")}</div>`);
    }
    const f = m.foreign;
    if (f.count) {
      if (f.attacksOnUs > 0) {
        const head = `⚠ На нашу область ${f.attacksOnUs > 1 ? `идут атаки: ${f.attacksOnUs}` : "идёт атака"} · натиск ${fmt1(f.onUsAtk)} (база)`;
        const sub = m.ratio ? `Наша оборона ${fmt1(m.ratio.def)} → ${m.ratio.ours ? "перевес наш" : "перевес врага"} ×${fmt2(m.ratio.k)}` : "";
        parts.push(`<div class="rmb-alert red">${esc(head)}${sub ? `<div class="rmb-alert-sub">${esc(sub)}</div>` : ""}</div>`);
      } else if (f.reinforceUs > 0) {
        parts.push(`<div class="rmb-alert green">＋ К нам идёт подкрепление: ${f.reinforceUs}</div>`);
      } else {
        parts.push('<div class="rmb-alert neutral">✅ Атак на нашу область нет</div>');
      }
      const ov = [`Походов: ${f.count}`, `Сотен: ${fmt1(f.landCount)}`, `⚔ ${fmt1(f.atk)}`, `🛡 ${fmt1(f.def)}`];
      if (f.navalCount) ov.push(`⛵ ${fmt1(f.navalCount)}`);
      if (f.transportCount) ov.push(`🛒 ${fmt1(f.transportCount)}`);
      if (f.unknownCount) ov.push(`❓ ${fmt1(f.unknownCount)}`);
      parts.push(`<div class="rmb-tags rmb-overview">${ov.map(x => `<span class="rmb-tag">${esc(x)}</span>`).join("")}</div>`);
      const goals = [];
      if (f.onRebs) goals.push(`мятежники: ${f.onRebs}`);
      if (f.onAllies) goals.push(`союзники: ${f.onAllies}`);
      if (f.onOthers) goals.push(`прочие: ${f.onOthers}`);
      if (goals.length) parts.push(`<div class="rmb-legend">Цели: ${esc(goals.join(" · "))}</div>`);
    }
    if (m.own) parts.push(`<div class="rmb-legend">Наши походы: ${m.own.count} · ${esc(fmt1(m.own.landCount))} сотен · ⚔ ${esc(fmt1(m.own.atk))} / 🛡 ${esc(fmt1(m.own.def))}</div>`);
    if (m.rebels) parts.push(`<div class="rmb-legend">Мятежники: ${m.rebels.count} обл. · ${esc(fmt1(m.rebels.gar))} сотен · 🛡 ≈${esc(fmt1(m.rebels.def))}</div>`);
    return parts.join("");
  }

  const RES_LABEL = { silver: "сер.", grain: "зер.", wood: "дер.", iron: "жел.", stone: "кам.", furs: "мех.", horses: "кон.", knowledge: "знан.", herbs: "травы", spices: "пряности", rare_ore: "редк. руда", rare_wood: "редк. дер.", cotton: "хлопок", resin: "смола", crystal: "хрусталь", corundum: "корунд" };
  const RES_ORDER = ["silver", "grain", "wood", "iron", "stone", "furs", "horses", "knowledge", "herbs", "spices", "rare_ore", "rare_wood", "cotton", "resin", "crystal", "corundum"];

  function fmtCost(cost) {
    if (!cost) return "—";
    const parts = [];
    for (const r of RES_ORDER) {
      const v = Number(cost[r] || 0);
      if (v > 0) parts.push(`${fmt1(v)} ${RES_LABEL[r] || r}`);
    }
    for (const r of Object.keys(cost)) {
      if (!RES_ORDER.includes(r) && Number(cost[r] || 0) > 0) parts.push(`${fmt1(cost[r])} ${r}`);
    }
    return parts.length ? parts.join(" · ") : "бесплатно";
  }

  function costWeight(cost) {
    if (!cost) return 1;
    return Math.max(1,
      (Number(cost.silver) || 0) +
      (Number(cost.iron) || 0) * 2 +
      (Number(cost.wood) || 0) * 0.5 +
      (Number(cost.horses) || 0) * 2 +
      (Number(cost.grain) || 0) * 2 +
      (Number(cost.furs) || 0) +
      (Number(cost.herbs) || 0) +
      (Number(cost.cotton) || 0) * 3 +
      (Number(cost.spices) || 0) +
      (Number(cost.rare_ore) || 0) * 3 +
      (Number(cost.rare_wood) || 0) * 2 +
      (Number(cost.crystal) || 0) * 5 +
      (Number(cost.resin) || 0) +
      (Number(cost.stone) || 0) * 0.2 +
      (Number(cost.knowledge) || 0) * 0.05
    );
  }

  function canAffordCost(cost, res, mult = 1) {
    for (const r of Object.keys(cost || {})) {
      const need = Number(cost[r] || 0) * mult;
      if (need > 0 && (Number(res[r]) || 0) + 1e-9 < need) return false;
    }
    return true;
  }

  function maxAffordableCost(cost, res) {
    let m = Infinity;
    let any = false;
    for (const r of Object.keys(cost || {})) {
      const c = Number(cost[r] || 0);
      if (!(c > 0)) continue;
      any = true;
      m = Math.min(m, Math.floor(((Number(res[r]) || 0) + 1e-9) / c));
    }
    return any ? Math.max(0, m) : 0;
  }

  function scaledCost(cost, mult) {
    const out = {};
    for (const r of Object.keys(cost || {})) out[r] = (Number(cost[r]) || 0) * mult;
    return out;
  }

  function landComposition(me, data) {
    const rules = data.rules && data.rules.units || {};
    const army = me.realm && me.realm.army || {};
    const c = { total: 0, atk: 0, def: 0, inf: 0, rng: 0, cav: 0, siege: 0, counts: {} };
    for (const [k, n] of Object.entries(army)) {
      const num = Number(n) || 0;
      if (!(num > 0)) continue;
      const u = rules[k];
      if (!u || u.domain !== "land" || u.kind === "transport") continue;
      c.total += num;
      c.atk += (Number(u.atk) || 0) * num;
      c.def += (Number(u.def) || 0) * num;
      c.counts[k] = num;
      if (c[u.kind] != null) c[u.kind] += num;
    }
    const share = kind => c.total ? (c[kind] || 0) / c.total : 0;
    c.shares = { inf: share("inf"), rng: share("rng"), cav: share("cav"), siege: share("siege") };
    return c;
  }

  function siteProblem(p, b, bd, w, rules) {
    if (!p || !w) return true;
    if (bd.req_province && (Array.isArray(bd.req_province) ? !bd.req_province.includes(p.id) : p.id !== bd.req_province)) return true;
    if (bd.req_terrain && bd.req_terrain !== p.terrain) return true;
    if (bd.req_res && bd.req_res !== p.res) return true;
    if (bd.req_river && !(p.rivers && p.rivers.length)) return true;
    if (b === "deep_fishery" && p.fishing_water !== "sea") return true;
    if (bd.req_sea && !((rules.coastal_ports || []).includes(p.id))) return true;
    if (bd.req_water && !((rules.water_ports || []).includes(p.id)) && !((w.b || {})[b])) return true;
    if (bd.req_fishing && !p.fishing_water && !((w.b || {})[b])) return true;
    if (p.terrain === "hard_mountains" && (b === "mine" || b === "quarry") && !((w.b || {})[b])) return true;
    return false;
  }

  function equipmentAdvice(data, g, needDefense) {
    const me = g.me;
    const res = me.realm && me.realm.res || {};
    const eq = me.equipment || {};
    const rules = data.rules && data.rules.equipment || {};
    const units = data.rules && data.rules.units || {};
    const army = me.realm && me.realm.army || {};
    const list = [];
    for (const [k, b] of Object.entries(rules)) {
      const entry = eq[k];
      if (!entry || entry.unlocked === false) continue;
      const cost = entry.cost;
      if (!cost || !Object.keys(cost).length) continue;
      const lvl = Number(entry.level) || 0;
      const nextLvl = lvl + 1;
      const minShop = Math.max(nextLvl, Number(b.min_workshop) || 1);
      if ((Number(entry.workshop) || 0) < minShop) continue;
      let sumAtk = 0, sumDef = 0, cnt = 0;
      for (const [uk, n] of Object.entries(army)) {
        const num = Number(n) || 0;
        if (!(num > 0)) continue;
        const u = units[uk];
        if (!u) continue;
        if (!(b.units || []).includes(uk)) continue;
        if (u.domain !== "land" || u.kind === "transport") continue;
        sumAtk += (Number(u.atk) || 0) * num;
        sumDef += (Number(u.def) || 0) * num;
        cnt += num;
      }
      if (cnt <= 0) continue;
      const bAtk = Number(b.attack) || 0;
      const bDef = Number(b.defense) || 0;
      const gainAtk = bAtk * sumAtk / 100;
      const gainDef = bDef * sumDef / 100;
      const raw = needDefense ? (bAtk * sumAtk * 0.6 + bDef * sumDef * 1.6) : (bAtk * sumAtk + bDef * sumDef);
      const w = costWeight(cost);
      list.push({ key: k, name: b.name || k, level: Number(entry.level) || 0, nextLevel: (Number(entry.level) || 0) + 1, cost, cnt, bAtk, bDef, gainAtk, gainDef, affordable: canAffordCost(cost, res, 1), eff: raw / w });
    }
    list.sort((a, b) => b.eff - a.eff);
    return list;
  }

  function buildingAdvice(data, g, needDefense) {
    const me = g.me;
    const res = me.realm.res || {};
    const rules = data.rules.buildings || {};
    const eqRules = data.rules.equipment || {};
    const costs = me.costs && me.costs.build || {};
    const bt = me.btotals || {};
    const techs = me.realm.techs || [];
    const eq = me.equipment || {};
    const myId = me.realm.id;
    const provinces = g.world.prov || {};
    const perProv = me.per_prov || {};
    const staticMap = {};
    for (const sp of (data.map && data.map.provinces) || []) staticMap[sp.id] = sp;
    const owned = Object.keys(costs).filter(id => provinces[id] && provinces[id].o === myId && !provinces[id].reb);
    const grainNet = Number(me.eco && me.eco.net && me.eco.net.grain) || 0;
    const winter = Number(g.calendar && g.calendar.grain_crop_pct) === 0;
    const resMap = { fishery: "grain", fields: "grain", mill: "grain", market: "silver", posad: "silver" };
    const keys = ["fishery", "fields", "mill", "granary", "granary_vault", "smithy", "trakt", "market", "posad", "church", "school", "armory", "bowyer", "saddler", "winter_barn", "stable_district", "military_hall", "command_center", "fort"];
    const out = [];
    for (const b of keys) {
      const bd = rules[b];
      if (!bd) continue;
      const tot = Number(bt[b]) || 0;
      if (bd.realm_max && tot >= bd.realm_max) continue;
      if (bd.realm_unique && tot > 0) continue;
      if (bd.req_tech && !techs.includes(bd.req_tech)) continue;
      const prod = bd.prod || {};
      const grainProd = Number(prod.grain) || 0;
      let value = 0, note = "";
      if (grainNet < 0) {
        if (grainProd > 0) {
          if (b === "fishery") { value = grainProd * (winter ? 1.6 : 1) * 8; note = winter ? "ловит рыбу и зимой — закрывает нехватку зерна" : "даёт зерно"; }
          else if (b === "fields") { value = grainProd * (winter ? 0.12 : 1) * 8; note = winter ? "даёт зерно, но зимой урожая нет — пригодится к сезону" : "даёт зерно"; }
          else { value = grainProd * 8; note = "даёт зерно"; }
        } else if (b === "mill") { value = 25; note = "+12% к зерну области"; }
        else if (b === "granary" || b === "granary_vault") { value = 7; note = "больше запаса зерна"; }
      } else {
        if (grainProd > 0) { value = grainProd * 4; note = "даёт зерно"; }
        else if (b === "mill") { value = 10; note = "+12% к зерну области"; }
        else if (b === "granary" || b === "granary_vault") { value = 3; note = "запас зерна"; }
      }
      if (b === "smithy") { value += 34; note = "+2% к силе войска за уровень, дёшево"; }
      if (b === "trakt") { value += 22; note = "+1 к лимиту и +0,5 к приросту ОД"; }
      if (b === "market" || b === "posad") { value += (Number(prod.silver) || 0) * 3 + 4; note = "приносит серебро"; }
      if (b === "church") { value += 8; note = "благочестие и настроение"; }
      if (b === "school") { value += 7; note = "знания и реформы"; }
      if (b === "armory") { value += 10; note = "открывает ветку брони и клинков"; }
      if (b === "bowyer") {
        const needBow = Object.entries(eq).some(([ek, ev]) => {
          const er = eqRules[ek];
          if (!er || !ev || ev.unlocked === false || er.building !== "bowyer") return false;
          const lv = Number(ev.level) || 0;
          if (lv >= (Number(er.max) || 99)) return false;
          return (Number(ev.workshop) || 0) < Math.max(lv + 1, Number(er.min_workshop) || 1);
        });
        value += needBow ? 16 : 3;
        note = needBow ? "нужна для улучшения луков и самострелов" : "мастерская для снаряжения стрелков";
      }
      if (b === "saddler") { value += 5; note = "мастерская для конского снаряжения"; }
      if (b === "winter_barn") { const wp = me.winter_provisions; if (!wp || !wp.prepared) { value += 26; note = wp && wp.ready ? "позволит заготовить зимние припасы (−20% расхода зерна зимой)" : "уменьшит расход зерна зимой на 20%"; } }
      if (b === "granary_vault") { value += 4; }
      if (b === "fort") { value += needDefense ? 16 : 4; note = "+30% к обороне области за уровень"; }
      if (b === "military_hall") { value += 9; note = "+4 знания/ход и школа командиров"; }
      if (b === "stable_district") { value += 8; note = "кони и рост войск"; }
      if (b === "command_center") { value += 12; note = "+1 военный поход за ход"; }
      if (!(value > 0)) continue;
      const primary = resMap[b];
      let best = null;
      for (const pid of owned) {
        const w = provinces[pid];
        const sp = staticMap[pid] || { id: pid };
        const p = { id: pid, terrain: sp.terrain, res: sp.res, rivers: sp.rivers, fishing_water: sp.fishing_water, neighbors: sp.neighbors || [] };
        if (siteProblem(p, b, bd, w, data.rules)) continue;
        const lvl = Number((w.b || {})[b]) || 0;
        if (lvl >= (Number(bd.max) || 0)) continue;
        if (bd.req_local_building && ((w.b || {})[bd.req_local_building] || 0) < (bd.req_local_level || 1)) continue;
        if (b === "stable_district" || bd.req_neighbors) {
          const req = bd.req_neighbors || { building: "stud", level: 3, count: 2 };
          const nb = p.neighbors.filter(nid => provinces[nid] && provinces[nid].o === myId && !provinces[nid].reb && (((provinces[nid].b || {})[req.building]) || 0) >= req.level);
          if (nb.length < req.count) continue;
        }
        const cost = costs[pid] && costs[pid][b];
        if (!cost) continue;
        const metric = primary ? (Number((perProv[pid] || {})[primary]) || 0) : (Number(w.pop) || 0);
        const cw = costWeight(cost);
        if (!best || metric > best.metric + 1e-6 || (Math.abs(metric - best.metric) < 1e-6 && cw < best.cw)) {
          best = { pid, pname: w.name || sp.name || pid, lvl, cost, metric, cw };
        }
      }
      if (!best) continue;
      let val = value;
      if (b === "fields" && (Number(best.cost.grain) || 0) > 0 && (Number(res.grain) || 0) < 100) { val *= 0.05; note = "нужно зерно на посев — сейчас его мало"; }
      out.push({ key: b, name: bd.name || b, pid: best.pid, pname: best.pname, lvl: best.lvl, nextLvl: best.lvl + 1, cost: best.cost, affordable: canAffordCost(best.cost, res, 1), score: val / best.cw, value: val, note });
    }
    out.sort((a, b) => b.score - a.score);
    return out;
  }

  function techAdvice(data, g) {
    const me = g.me;
    const res = me.realm.res || {};
    const rules = data.rules && data.rules.techs || {};
    const units = data.rules && data.rules.units || {};
    const buildings = data.rules && data.rules.buildings || {};
    const have = new Set(me.realm.techs || []);
    const provinces = g.world.prov || {};
    const myId = me.realm.id;
    const owned = Object.keys(provinces).filter(id => provinces[id] && provinces[id].o === myId && !provinces[id].reb);
    const lands = owned.length;
    const maxLvl = b => Math.max(0, ...owned.map(id => ((provinces[id].b && provinces[id].b[b]) || 0)));
    const list = [];
    for (const [k, t] of Object.entries(rules)) {
      if (have.has(k)) continue;
      if ((t.req || []).some(x => !have.has(x))) continue;
      if (t.min_lands && lands < t.min_lands) continue;
      let gated = false;
      for (const [b, lvl] of Object.entries(t.requires_buildings || {})) { if (maxLvl(b) < lvl) { gated = true; break; } }
      if (gated) continue;
      const cost = me.costs && me.costs.techs && me.costs.techs[k];
      if (!cost) continue;
      const fx = t.fx || {};
      const short = s => { s = String(s || "").trim(); return s.length > 88 ? s.slice(0, 88).replace(/\s+\S*$/, "") + "…" : s; };
      let value = 4;
      let note = short(t.desc);
      if (fx.unlock) {
        const u = units[fx.unlock];
        if (u) {
          value = u.kind === "siege" ? 26 : 22;
          note = u.kind === "siege" ? `открывает осадные отряды «${u.name}» — для осады укреплений` : `открывает отряд «${u.name}» (${fmt1(u.atk)}/${fmt1(u.def)})`;
        }
      }
      if (fx.unlock_b) {
        const b = buildings[fx.unlock_b];
        value += 10;
        note = short(`открывает постройку «${b ? b.name : fx.unlock_b}»${b && b.desc ? " — " + b.desc : ""}`);
      }
      if (t.desc) {
        if (/[+%]/.test(t.desc)) value += 7;
        if (/порядок/i.test(t.desc)) value += 6;
        if (/потер/i.test(t.desc)) value += 4;
      }
      if (k === "poroki") { value = 28; note = "открывает осадные отряды «Пороки (осадные)» — для осады укреплений"; }
      list.push({ k, name: t.name || k, branch: t.branch || "", cost, affordable: canAffordCost(cost, res, 1), score: value / costWeight(cost), value, note: note || "полезное улучшение" });
    }
    list.sort((a, b) => b.score - a.score);
    return list;
  }

  function marketAdvice(data, g) {
    const me = g.me;
    const res = me.realm.res || {};
    const mkt = me.market || {};
    const rem = me.commerce && me.commerce.market_remaining || {};
    const net = me.eco && me.eco.net || {};
    const fullName = { grain: "Зерно", wood: "Дерево", iron: "Железо", stone: "Камень", furs: "Меха", horses: "Кони" };
    const tips = [];
    const prices = [];
    const days = st.mktHistory && st.mktHistory.days || {};
    const prevKey = Object.keys(days).map(Number).filter(d => d < g.day).sort((a, b) => b - a)[0];
    const prevSnap = prevKey != null ? days[prevKey] : null;
    for (const [r, p] of Object.entries(mkt)) {
      const buy = Number(p.buy) || 0;
      const prevBuy = prevSnap && prevSnap[r] ? Number(prevSnap[r].buy) : null;
      const changePct = prevBuy ? ((buy - prevBuy) / prevBuy) * 100 : null;
      prices.push({ r, name: fullName[r] || r, buy, sell: Number(p.sell) || 0, changePct, prevBuy, leftBuy: rem[r] ? Number(rem[r].buy) : null, leftSell: rem[r] ? Number(rem[r].sell) : null });
      const n = Number(net[r]) || 0;
      const stock = Number(res[r]) || 0;
      if (n < 0 && stock < Math.abs(n) * 2 + 20) {
        const need = Math.max(1, Math.ceil(Math.abs(n) - stock + 20));
        const price = buy;
        const left = rem[r] ? Number(rem[r].buy) : null;
        const nm = (fullName[r] || r).toLowerCase();
        const lab = RES_LABEL[r] || r;
        if (left != null && left <= 0) {
          tips.push({ tone: r === "grain" ? "red" : "amber", title: `${r === "grain" ? "🌾" : "📦"} ${fullName[r] || r}: закупка на этот ход уже недоступна`, text: `Баланс: ${fmt1(n)} ${lab}/ход при запасе ${fmt1(stock)}. Лимит закупки на этот ход исчерпан (осталось 0) — в начале следующего хода купите ${fmt1(need)} ${lab} (≈ ${fmt1(need * price)} сер. по ${fmt2(price)} сер./шт.).` });
        } else if (left != null) {
          const qty = Math.min(need, left);
          tips.push({ tone: "amber", res: r, qty, price, title: `${r === "grain" ? "🌾" : "📦"} Купить ${nm}: ${fmt1(qty)} шт.`, text: `Баланс: ${fmt1(n)} ${lab}/ход при запасе ${fmt1(stock)}. Закупка ${fmt1(qty)} шт. по ${fmt2(price)} сер. ≈ ${fmt1(qty * price)} сер. (лимит на ход: ${fmt1(left)}).` });
        } else {
          tips.push({ tone: "amber", res: r, qty: need, price, title: `${r === "grain" ? "🌾" : "📦"} Купить ${nm}: ${fmt1(need)} шт.`, text: `Баланс: ${fmt1(n)} ${lab}/ход при запасе ${fmt1(stock)}. Нужно ≈ ${fmt1(need)} шт. по ${fmt2(price)} сер. ≈ ${fmt1(need * price)} сер.` });
        }
      }
      if (changePct != null && Math.abs(changePct) >= 5) {
        const dir = changePct > 0 ? "подорожало" : "подешевело";
        tips.push({ tone: "amber", title: `${r === "grain" ? "🌾" : "📦"} ${fullName[r] || r} ${dir} на ${Math.abs(changePct).toFixed(0)}%`, text: `Цена покупки: ${fmt2(buy)} сер./шт. (было ${fmt2(prevBuy)}). ${changePct < 0 ? "Хороший момент для закупки." : "Можно подождать с покупкой."}` });
      }
    }
    return { tips, prices };
  }

  function deficitTips(data, g, avail) {
    const me = g.me;
    const res = me.realm.res || {};
    const mkt = me.market || {};
    const rem = me.commerce && me.commerce.market_remaining || {};
    const fullName = { grain: "Зерно", wood: "Дерево", iron: "Железо", stone: "Камень", furs: "Меха", horses: "Кони" };
    const tips = [];
    const cands = (avail || []).filter(x => !x.isSupport).slice(0, 2);
    for (const u of cands) {
      const wantQty = u.kind === "cav" ? 5 : 8;
      const cost = scaledCost(u.cost, wantQty);
      for (const r of Object.keys(cost)) {
        if (!(r in mkt) || !(Number(cost[r]) > 0)) continue;
        const have = Number(res[r]) || 0;
        const miss = cost[r] - have;
        if (!(miss > 0)) continue;
        const needBuy = Math.ceil(miss);
        const left = rem[r] ? Number(rem[r].buy) : 0;
        if (!(left > 0)) continue;
        const price = Number(mkt[r] && mkt[r].buy) || 0;
        if (!(price > 0)) continue;
        const qty = Math.min(needBuy, left);
        const costSilver = qty * price;
        if (costSilver > (Number(res.silver) || 0) * 0.9) continue;
        tips.push({ tone: "amber", res: r, qty, price, title: `Купить ${(fullName[r] || r).toLowerCase()}: ${fmt1(qty)} шт.`, text: `Не хватает ${fmt1(miss)} ${RES_LABEL[r] || r} на ${u.name} ×${wantQty}. Покупка ${fmt1(qty)} шт. по ${fmt2(price)} сер. ≈ ${fmt1(costSilver)} сер.` });
      }
    }
    return tips.slice(0, 2);
  }

  function avgNum(arr) {
    return arr && arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  }

  function battleInsights(battles) {
    const num = x => { if (typeof x === "number") return x; const m = String(x == null ? "" : x).replace(",", ".").match(/-?\d+(?:\.\d+)?/); return m ? parseFloat(m[0]) : 0; };
    const partVal = (parts, name) => { const e = (parts || []).find(p => p && p[0] === name); return e ? e[1] : null; };
    const sumUnits = o => Object.values(o || {}).reduce((a, v) => a + (Number(v) || 0), 0);
    const attSamples = [], defSamples = [], rebelDefSamples = [], byAtt = {}, byDef = {}, defPowByRealm = {}, attPowByRealm = {}, rebelMilitia = [], winLoss = [], loseLoss = [], recentAtt = [], recentDef = [];
    const push = (map, id, val) => { if (!id || !(val > 0)) return; (map[id] = map[id] || []).push(val); };
    for (const b of battles || []) {
      if (!b) continue;
      const ap = b.att_parts || [], dp = b.def_parts || [];
      const pw = Array.isArray(b.power) ? b.power : [0, 0];
      if (b.attacker && num(pw[0]) > 0) push(attPowByRealm, b.attacker, num(pw[0]));
      if (b.defender && num(pw[1]) > 0) push(defPowByRealm, b.defender, num(pw[1]));
      const attBase = num(partVal(ap, "Войско"));
      if (attBase > 0 && num(pw[0]) > 0) { const r = num(pw[0]) / attBase; if (r > 0.3 && r < 6) { attSamples.push(r); recentAtt.push(r); push(byAtt, b.attacker, r); } }
      let defBase = 0, has = false;
      const dv = partVal(dp, "Войско"); if (dv != null && num(dv) > 0) { defBase += num(dv); has = true; }
      const mv = partVal(dp, "Местное ополчение"); if (mv != null && num(mv) > 0) { defBase += num(mv); has = true; }
      if (has && num(pw[1]) > 0) {
        const r = num(pw[1]) / defBase;
        if (r > 0.3 && r < 6) { defSamples.push(r); recentDef.push(r); if (!b.defender) rebelDefSamples.push(r); else push(byDef, b.defender, r); }
      }
      if (!b.defender && b.militia > 0) { const pre = sumUnits(b.def_units) + sumUnits(b.def_lost); if (pre > 0) rebelMilitia.push(Number(b.militia) / pre); }
      const attPre = sumUnits(b.att_units), attL = sumUnits(b.att_lost);
      const defPre = sumUnits(b.def_units) + sumUnits(b.def_lost) + (Number(b.militia) || 0), defL = sumUnits(b.def_lost);
      if (attPre > 0 && attL >= 0) { const fr = attL / attPre; if (fr >= 0 && fr <= 1.3) (b.win ? winLoss : loseLoss).push(fr); }
      if (defPre > 0 && defL >= 0) { const fr = defL / defPre; if (fr >= 0 && fr <= 1.3) (b.win ? loseLoss : winLoss).push(fr); }
    }
    const norm = v => v == null ? null : Math.max(0, Math.min(1, v));
    const wl = norm(avgNum(winLoss)), ll = norm(avgNum(loseLoss));
    return {
      attSamples, defSamples, byAtt, byDef, defPowByRealm, attPowByRealm,
      avgAtt: avgNum(attSamples) || 1.8,
      avgDef: avgNum(defSamples) || 1.3,
      avgRebelDef: avgNum(rebelDefSamples) || 1.05,
      avgDefPow: avgNum(defSamples.map(r => r)) || 0,
      militiaRatio: Math.max(0.25, Math.min(0.5, avgNum(rebelMilitia) || 0.37)),
      winnerLoss: wl != null ? wl : 0.15,
      loserLoss: ll != null ? ll : 0.4,
      recentAtt: avgNum(recentAtt.slice(-12)) || avgNum(attSamples) || 1.8,
      recentDef: avgNum(recentDef.slice(-12)) || avgNum(defSamples) || 1.3,
      recentN: Math.min(12, Math.max(attSamples.length, defSamples.length))
    };
  }

  function forecastForAttack(data, g, c, p, t, insights) {
    if (!insights || !(p.landCount > 0)) return null;
    const realmHist = insights.byAtt[c.realm] || [];
    const recentHist = realmHist.slice(-5);
    const attMult = recentHist.length ? avgNum(recentHist) : (insights.recentAtt || insights.avgAtt);
    let attPower = p.atk * attMult;
    let penaltyNote = "";
    if (c.use_water && (c.mode === "attack" || c.mode === "amphibious")) {
      attPower *= 0.90;
      penaltyNote = " · высадка десанта ×0.90";
    }
    if (!c.use_water && Array.isArray(t.rivers) && t.rivers.length && !t.bridge) {
      attPower *= 0.82;
      penaltyNote += " · переправа через реку без моста ×0.82";
    }
    const rate = fortPerLevel(data);
    const fm = 1 + t.fort * rate;
    let defPower = null, defNote = "", defSample = 0;
    if (t.reb) {
      const mil = Math.round(t.gar * insights.militiaRatio);
      const defBase = (t.gar + mil) * 2 * fm;
      defPower = defBase * insights.avgRebelDef;
      defNote = `гарнизон ${fmt1(t.gar)} + местное ополчение ≈${fmt1(mil)}${t.fort ? ` · острог ×${fmt2(fm)}` : ""}`;
    } else if (t.self) {
      const r = g.me && g.me.army_rating;
      if (r) { defPower = Number(r.defense) * fm; defNote = `ваша рать (точно)${t.fort ? ` · острог ×${fmt2(fm)}` : ""}`; }
    } else if (t.ownerId) {
      const arr = insights.defPowByRealm && insights.defPowByRealm[t.ownerId];
      if (arr && arr.length) {
        const rec = arr.slice(-5);
        defPower = avgNum(rec) * (t.fort ? fm : 1);
        defSample = arr.length;
        defNote = `средняя защита державы ${t.ownerName} по летописи (боёв: ${arr.length}, учтены последние ${rec.length})${t.fort ? ` · острог ×${fmt2(fm)}` : ""}`;
      } else return null;
    }
    if (!(defPower > 0)) return null;
    const ratio = attPower / defPower;
    const win = ratio >= 1;
    const pAtt = (ratio * ratio) / (ratio * ratio + 1);
    return { attPower, defPower, ratio, win, pAtt, attMult, sample: realmHist.length, defSample, penaltyNote, defNote, winnerLoss: insights.winnerLoss, loserLoss: insights.loserLoss };
  }

  function plannerModel(data, g, insights) {
    const me = g.me;
    if (!me || !me.realm || !insights) return { targets: [], warAdvice: [], accuracy: st.accuracy || null };
    const rules = data.rules && data.rules.units || {};
    const comp = landComposition(me, data);
    const r = me.army_rating || {};
    const ourAtkMult = comp.atk > 0 && Number(r.attack) > 0 ? Number(r.attack) / comp.atk : insights.avgAtt;
    const ourDefMult = comp.def > 0 && Number(r.defense) > 0 ? Number(r.defense) / comp.def : insights.avgDef;
    const currentDef = Number(r.defense) > 0 ? Number(r.defense) : comp.def * ourDefMult;
    const provinces = g.world.prov || {};
    const myId = me.realm.id;
    const realms = g.world.realms || [];
    const realmMap = {};
    for (const x of realms) if (x) realmMap[x.id] = x;
    const staticMap = {};
    for (const sp of (data.map && data.map.provinces) || []) staticMap[sp.id] = sp;
    const owned = Object.keys(provinces).filter(id => provinces[id] && provinces[id].o === myId && !provinces[id].reb);
    const dist = {};
    const prev = {};
    const queue = [];
    for (const id of owned) { dist[id] = 0; queue.push(id); }
    while (queue.length) {
      const cur = queue.shift();
      const sp = staticMap[cur];
      if (!sp) continue;
      const nb = [].concat(sp.neighbors || [], sp.water_neighbors || []);
      for (const n of nb) { if (dist[n] == null) { dist[n] = dist[cur] + 1; prev[n] = cur; queue.push(n); } }
    }
    const landDist = {};
    const landQueue = [];
    for (const id of owned) { landDist[id] = 0; landQueue.push(id); }
    while (landQueue.length) {
      const cur = landQueue.shift();
      const sp = staticMap[cur];
      if (!sp) continue;
      for (const n of (sp.neighbors || [])) { if (landDist[n] == null) { landDist[n] = landDist[cur] + 1; landQueue.push(n); } }
    }
    const rate = fortPerLevel(data);
    const basePool = Object.entries(me.realm.army || {}).filter(([k, n]) => Number(n) > 0 && rules[k] && rules[k].domain === "land" && rules[k].kind !== "transport" && k !== "field_medic" && k !== "field_scout")
      .map(([k, n]) => ({ k, n: Number(n), u: rules[k], eff: (Number(rules[k].atk) || 0) / Math.max(0.1, Number(rules[k].def) || 1) }))
      .sort((a, b) => b.eff - a.eff || (Number(b.u.atk) || 0) - (Number(a.u.atk) || 0));
    const targets = [];
    for (const [id, pv] of Object.entries(provinces)) {
      if (!pv) continue;
      const sp = staticMap[id];
      if (!sp) continue;
      const ownerRealm = pv.o ? realmMap[pv.o] : null;
      const isReb = !!pv.reb && Number(pv.gar) > 0;
      const isEnemy = !isReb && !!pv.o && pv.o !== myId && !!ownerRealm && ownerRealm.rel === "war";
      if (!isReb && !isEnemy) continue;
      const fort = Number(pv.fort || 0);
      const fm = 1 + fort * rate;
      const gar = Number(pv.gar) || 0;
      let mil = 0, defEst = 0, defSource = "";
      if (isReb) {
        mil = Math.round(gar * insights.militiaRatio);
        defEst = (gar + mil) * 2 * fm * insights.avgRebelDef;
        defSource = `гарнизон ${fmt1(gar)} + местное ополчение ≈${fmt1(mil)}${fort ? ` · острог ×${fmt2(fm)}` : ""}`;
      } else {
        const arr = insights.defPowByRealm && insights.defPowByRealm[pv.o] || [];
        const avgDef = arr.length ? avgNum(arr) : null;
        if (!(avgDef > 0)) continue;
        defEst = avgDef * fm;
        defSource = `средняя защита державы ${ownerRealm.name} по летописи (боёв: ${arr.length})${fort ? ` · острог ×${fmt2(fm)}` : ""}; гарнизон провинции неизвестен`;
      }
      if (!(defEst > 0)) continue;
      const riverRisk = !!(Array.isArray(sp.rivers) && sp.rivers.length && !Number(pv.bridge || 0));
      const waterOnly = dist[id] != null && landDist[id] == null;
      const penalty = (riverRisk ? 0.82 : 1) * (waterOnly ? 0.90 : 1);
      const penaltyNotes = [];
      if (riverRisk) penaltyNotes.push("переправа через реку без моста ×0.82");
      if (waterOnly) penaltyNotes.push("высадка десанта ×0.90");
      const need = (defEst * 1.25) / penalty;
      const minHomeFrac = isReb ? 0.5 : 0.25;
      const pool = basePool.map(x => ({ k: x.k, n: x.n, u: x.u, eff: x.eff }));
      let atkBase = 0, remainDefBase = comp.def;
      const chosen = {};
      for (const c of pool) {
        while (c.n > 0 && atkBase * ourAtkMult < need) {
          const nextRem = remainDefBase - (Number(c.u.def) || 0);
          if (nextRem * ourDefMult < currentDef * minHomeFrac) break;
          c.n -= 1;
          atkBase += Number(c.u.atk) || 0;
          remainDefBase = nextRem;
          chosen[c.k] = (chosen[c.k] || 0) + 1;
        }
      }
      const estAtk = atkBase * ourAtkMult * penalty;
      if (!(estAtk >= defEst * 0.9)) continue;
      const chosenList = Object.entries(chosen).map(([k, n]) => ({ k, n, name: rules[k] && rules[k].name || k }));
      const ratio = estAtk / defEst;
      const pop = Number(pv.pop) || 0;
      const dev = Number(pv.dev) || 0;
      const trakt = Number(pv.trakt) || 0;
      const shipyard = Number(pv.shipyard) || 0;
      const bridge = Number(pv.bridge) || 0;
      const port = Number(pv.port) || 0;
      const special = (data.rules.special && data.rules.special[sp.res]) || "";
      const valueParts = [];
      let value = pop;
      if (pop > 0) valueParts.push(`население ${fmt1(pop)} тыс.`);
      if (trakt > 0) { value += trakt * 4; valueParts.push(`тракт ${trakt}`); }
      if (shipyard > 0) { value += shipyard * 3; valueParts.push(`верфь ${shipyard}`); }
      if (bridge > 0) { value += bridge * 2; valueParts.push(`мост ${bridge}`); }
      if (port > 0) { value += port * 2; valueParts.push(`порт ${port}`); }
      if (special) { value += 4; valueParts.push(`ресурс: ${special}`); }
      if (fort > 0) { value += fort * 2; valueParts.push(`острог ${fort}`); }
      if (ownerRealm && ownerRealm.capital === id) { value += 10; valueParts.push("столица"); }
      if (dev > 0) { value *= Math.max(0.2, 1 - dev / 100); valueParts.push(`разорение ${fmt1(dev)}%`); }
      value = Math.round(value * 10) / 10;
      const hops = dist[id] != null ? dist[id] : null;
      const routeIds = [];
      let rcur = id, rguard = 0;
      while (rcur != null && dist[rcur] != null && rguard++ < 40) {
        routeIds.unshift(rcur);
        if (dist[rcur] === 0) break;
        rcur = prev[rcur];
      }
      const routeNames = routeIds.map(x => provName(data, x));
      const ease = Math.max(0.3, Math.min(2, ratio));
      const near = 1 / (1 + (hops == null ? 6 : hops) * 0.2);
      const score = value * (0.5 + ease) * near;
      const valueLabel = value >= 20 ? "очень выгодно" : value >= 12 ? "выгодно" : value >= 6 ? "средне" : "мало ценности";
      const difficulty = ratio >= 1.5 ? "легко" : ratio >= 1 ? "по силам" : "рискованно";
      targets.push({
        kind: isReb ? "reb" : "war", ownerId: pv.o || null, ownerName: isReb ? "мятежники" : (ownerRealm ? ownerRealm.name : pv.o),
        id, name: pv.name || sp.name || id,
        terrain: data.rules.terrain && data.rules.terrain[sp.terrain] || sp.terrain || "—",
        gar, mil, fort, pop, dev, bridge, shipyard, trakt, port, special, capital: !!(ownerRealm && ownerRealm.capital === id),
        defEst, defSource, chosen, chosenList, atkBase, estAtk, ratio, penalty, penaltyNotes,
        homeDefPct: currentDef > 0 ? (remainDefBase * ourDefMult / currentDef) : 0,
        hops, routeNames, riverRisk, waterOnly, value, valueLabel, valueParts, score, difficulty,
        land: sp.land || "", resKey: sp.res || "", areaFactor: Number(sp.area_factor) || 1
      });
    }
    targets.sort((a, b) => b.score - a.score);
    const byRatioAll = targets.slice().sort((a, b) => b.ratio - a.ratio);
    const byValueAll = targets.slice().sort((a, b) => b.value - a.value);
    const top = [];
    const addTop = t => { if (t && !top.some(x => x.id === t.id)) top.push(t); };
    targets.slice(0, 5).forEach(addTop);
    byRatioAll.filter(t => t.ratio >= 1).slice(0, 2).forEach(addTop);
    byValueAll.slice(0, 2).forEach(addTop);
    const brief = t => ({ id: t.id, name: t.name, kind: t.kind, ownerName: t.ownerName, ratio: t.ratio, value: t.value, valueLabel: t.valueLabel, difficulty: t.difficulty, hops: t.hops });
    const easyTop = byRatioAll.filter(t => t.ratio >= 1).slice(0, 3).map(brief);
    const valueTop = byValueAll.slice(0, 3).map(brief);
    const ourAttack = Number(r.attack) || comp.atk * ourAtkMult;
    const warAdvice = [];
    for (const realm of realms) {
      if (!realm || realm.rel !== "war") continue;
      const arr = insights.defPowByRealm && insights.defPowByRealm[realm.id] || [];
      const avgDef = arr.length ? avgNum(arr) : null;
      if (avgDef && avgDef > 0) {
        const ratio = ourAttack / avgDef;
        const best = byValueAll.find(t => t.ownerId === realm.id) || null;
        const bestInfo = best ? { name: best.name, ratio: best.ratio, value: best.value, valueLabel: best.valueLabel, difficulty: best.difficulty } : null;
        warAdvice.push({ name: realm.name, army: Number(realm.army) || 0, avgDef, battles: arr.length, ratio, pAtt: (ratio * ratio) / (ratio * ratio + 1), best: bestInfo });
      } else warAdvice.push({ name: realm.name, army: Number(realm.army) || 0, avgDef: null, battles: 0, ratio: null, pAtt: null, best: null });
    }
    return { targets: top, easyTop, valueTop, totalCandidates: targets.length, ourAtkMult, ourDefMult, warAdvice, ourAttack, accuracy: st.accuracy || null };
  }

  function siegeModel(data, g, insights) {
    const myId = g.me && g.me.realm ? g.me.realm.id : null;
    const out = { list: [], own: [], defending: [], other: [] };
    if (!myId) return out;
    const rate = fortPerLevel(data);
    for (const c of (g.world.campaigns || [])) {
      if (!c) continue;
      const st = c.siege || null;
      if (c.status !== "sieging" && !st) continue;
      const t = targetInfo(data, g, c);
      const prov = (g.world.prov || {})[c.target] || {};
      const mine = c.realm === myId;
      const defending = !mine && (c.siege_owner === myId || prov.o === myId);
      const sg = st || {};
      const rounds = Number(sg.rounds) || 0;
      const pressure = Number(sg.pressure) || 0;
      const order = sg.order || c.approach || "assault";
      const realm = (g.world.realms || []).find(r => r.id === c.realm) || null;
      const p = powerOf(data, g, c.units);
      let ratio = null, tone = "neutral", advice = "";
      if (mine) {
        const fc = forecastForAttack(data, g, c, p, t, insights);
        ratio = fc ? fc.ratio : null;
        if (rounds >= 2) { tone = "amber"; advice = `Раунд ${rounds}/3 — штурм автоматически не позднее 3-го раунда. `; }
        if (ratio != null) {
          if (ratio >= 1.4) advice += `Перевес ×${fmt2(ratio)} — штурм выгоден.`;
          else if (ratio >= 1) advice += `Перевес ×${fmt2(ratio)} — штурм возможен, но потери будут заметными; можно продолжить осаду или дать отдых.`;
          else advice += `Сил для штурма мало (×${fmt2(ratio)}) — лучше продолжать осаду/отдых или отступить.`;
        } else advice += "Прогноз по летописи недоступен — оцените штурм по силам.";
      } else if (defending) {
        const r = g.me && g.me.army_rating;
        const hist = insights && insights.byDef && insights.byDef[c.realm];
        const mult = hist && hist.length ? avgNum(hist) : (insights && insights.avgDef || 1.3);
        const fm = 1 + t.fort * rate;
        const edef = p.def * mult * fm;
        if (r && edef > 0) ratio = Number(r.attack) / edef;
        if (rounds >= 2) { tone = "red"; advice = `Осада идёт к финалу (раунд ${rounds}/3) — если не принять меры, область падёт. `; }
        else { tone = "amber"; advice = "Враг осаждает вашу область. "; }
        if (ratio != null) advice += ratio >= 1 ? `Наша рать сильнее похода ×${fmt2(ratio)} — можно попытаться снять осаду (⚡1 ОД).` : `Поход сильнее нашей рати ×${fmt2(1 / ratio)} — снятие осады рискованно.`;
      } else {
        advice = "Чужая осада — наблюдаем.";
      }
      const item = {
        id: c.id, mine, defending, targetId: c.target, targetName: t.name, ownerName: t.ownerName, rel: t.rel,
        realmName: realm ? realm.name : c.realm, mode: c.mode, rounds, pressure, order, fort: t.fort, gar: t.gar,
        ratio, tone, advice, breakout_pending: !!sg.breakout_pending, retreating: !!c.retreating, units: c.units || {}
      };
      out.list.push(item);
      if (mine) out.own.push(item); else if (defending) out.defending.push(item); else out.other.push(item);
    }
    return out;
  }

  function threatModel(data, g, foreign, insights) {
    const me = g.me;
    if (!me || !me.realm) return null;
    const myId = me.realm.id;
    const realms = g.world.realms || [];
    const prov = g.world.prov || {};
    const staticMap = {};
    for (const sp of (data.map && data.map.provinces) || []) staticMap[sp.id] = sp;
    const owned = new Set(Object.keys(prov).filter(id => prov[id] && prov[id].o === myId && !prov[id].reb));
    const borderByRealm = {};
    for (const [id, pv] of Object.entries(prov)) {
      if (!pv || !pv.o || pv.o === myId || pv.reb) continue;
      const sp = staticMap[id];
      if (!sp) continue;
      let touches = 0;
      for (const n of [].concat(sp.neighbors || [], sp.water_neighbors || [])) if (owned.has(n)) touches++;
      if (!touches) continue;
      const b = borderByRealm[pv.o] || (borderByRealm[pv.o] = { count: 0, names: [] });
      b.count++;
      if (b.names.length < 5) b.names.push(pv.name || sp.name || id);
    }
    const days = st.realmHistory && st.realmHistory.days || {};
    const prevKeys = Object.keys(days).map(Number).filter(d => d < Number(g.day)).sort((a, b) => b - a);
    const prevSnap = prevKeys.length ? days[String(prevKeys[0])] : null;
    const myArmy = Number(me.eco && me.eco.army) || 0;
    const myFleet = Number(me.eco && me.eco.fleet) || 0;
    const myAttack = Number(me.army_rating && me.army_rating.attack) || 0;
    const popBy = {}, countBy = {}, devBy = {}, traktBy = {}, shipBy = {};
    for (const pv of Object.values(prov)) {
      if (!pv || !pv.o) continue;
      const idr = pv.o;
      popBy[idr] = (popBy[idr] || 0) + (Number(pv.pop) || 0);
      countBy[idr] = (countBy[idr] || 0) + 1;
      devBy[idr] = (devBy[idr] || 0) + (Number(pv.dev) || 0);
      traktBy[idr] = (traktBy[idr] || 0) + (Number(pv.trakt) || 0);
      shipBy[idr] = (shipBy[idr] || 0) + (Number(pv.shipyard) || 0);
    }
    const ourPop = popBy[myId] || 0;
    const mkt = me.market || {};
    const silverCost = cost => {
      let total = 0;
      for (const [k, v] of Object.entries(cost || {})) {
        const n = Number(v) || 0;
        if (!(n > 0)) continue;
        if (k === "silver") { total += n; continue; }
        const p = Number(mkt[k] && mkt[k].buy) || 0;
        if (!(p > 0)) return null;
        total += n * p;
      }
      return total;
    };
    const unitCosts = [];
    for (const [k, u] of Object.entries(data.rules && data.rules.units || {})) {
      if (!u || u.npc || u.domain !== "land" || u.kind === "transport" || k === "field_medic" || k === "field_scout") continue;
      const sc = silverCost(u.cost);
      if (sc > 0 && Number.isFinite(sc)) unitCosts.push({ k, name: u.name || k, cost: sc });
    }
    unitCosts.sort((a, b) => a.cost - b.cost);
    const minUnit = unitCosts[0] || null;
    const typicalUnit = unitCosts.length ? unitCosts[Math.floor(unitCosts.length / 2)] : minUnit;
    const eco = me.eco || {};
    const ourGrossSilver = (Number(eco.gross_tax) || 0) + (Number(eco.prod && eco.prod.silver) || 0);
    const ourNet = Number(eco.net && eco.net.silver) || 0;
    const ourBudget = Math.max(0, ourNet > 0 ? ourNet : ourGrossSilver * 0.25);
    const ourRecruitHi = minUnit ? Math.floor(ourBudget / minUnit.cost) : 0;
    const ourRecruitLo = typicalUnit ? Math.floor(ourBudget / typicalUnit.cost) : ourRecruitHi;
    const wars = realms.filter(r => r && r.id !== myId && r.rel === "war").map(r => {
      const arr = insights && insights.defPowByRealm && insights.defPowByRealm[r.id] || [];
      const avgDef = arr.length ? avgNum(arr) : null;
      const army = Number(r.army) || 0;
      const prevArmy = prevSnap && prevSnap[r.id] ? Number(prevSnap[r.id].army) : null;
      const growth = prevArmy != null && prevArmy > 0 ? (army - prevArmy) / prevArmy : null;
      const br = borderByRealm[r.id] || { count: 0, names: [] };
      const camps = foreign.filter(c => c.realm === r.id);
      const attacks = camps.filter(c => c.mode === "attack" || c.mode === "raid");
      let onUs = 0;
      for (const c of attacks) { if (targetInfo(data, g, c).self) onUs++; }
      const pop = popBy[r.id] || 0;
      const cnt = countBy[r.id] || 0;
      const avgDev = cnt ? devBy[r.id] / cnt : 0;
      const trakt = traktBy[r.id] || 0, shipyard = shipBy[r.id] || 0;
      const popRatio = ourPop > 0 ? pop / ourPop : (myArmy > 0 ? army / myArmy : 1);
      const devFactor = Math.max(0.3, 1 - avgDev / 100);
      const infra = 1 + Math.min(0.25, ((trakt + shipyard) / Math.max(1, cnt)) * 0.08);
      const econScale = popRatio * devFactor * infra;
      const budgetEst = ourBudget * econScale;
      const recruitHi = minUnit && budgetEst > 0 ? Math.floor(budgetEst / minUnit.cost) : 0;
      const recruitLo = typicalUnit && budgetEst > 0 ? Math.floor(budgetEst / typicalUnit.cost) : recruitHi;
      const recruitAvg = Math.round((recruitLo + recruitHi) / 2);
      const potential1 = Math.round(army + recruitAvg);
      const potential3 = Math.round(army + recruitAvg * 3);
      const potential3Ratio = potential3 / Math.max(1, myArmy);
      const currentRatio = army / Math.max(1, myArmy);
      const threatScore = Math.max(currentRatio * 0.7 + potential3Ratio * 0.3, currentRatio) + (br.count ? 0.5 : 0) + onUs * 1.5 + (growth && growth > 0 ? Math.min(0.5, growth) : 0);
      return {
        id: r.id, name: r.name, army, fleet: Number(r.fleet) || 0, provs: Number(r.provs) || 0, growth,
        pop, provCount: cnt, avgDev: Math.round(avgDev * 10) / 10, trakt, shipyard, econScale, budgetEst: Math.round(budgetEst),
        recruitLo, recruitHi, recruitAvg, potential1, potential3, potential3Ratio,
        borderCount: br.count, borderNames: br.names, onUs, offensives: attacks.length,
        avgDef, ratio: avgDef && myAttack ? myAttack / avgDef : null, threatScore
      };
    }).sort((a, b) => b.threatScore - a.threatScore);
    const allies = realms.filter(r => r && r.id !== myId && r.rel === "alliance").map(r => {
      let underAttack = 0;
      for (const c of foreign) {
        if (c.realm === myId) continue;
        if (c.mode !== "attack" && c.mode !== "raid") continue;
        const t = targetInfo(data, g, c);
        if (!t.self && t.ownerId === r.id) underAttack++;
      }
      return { id: r.id, name: r.name, army: Number(r.army) || 0, fleet: Number(r.fleet) || 0, underAttack };
    }).sort((a, b) => b.army - a.army);
    const attacksOnOthers = foreign.filter(c => (c.mode === "attack" || c.mode === "raid") && !targetInfo(data, g, c).self).length;
    const attacksOnUs = foreign.filter(c => (c.mode === "attack" || c.mode === "raid") && targetInfo(data, g, c).self).length;
    return { wars, allies, myArmy, myFleet, myAttack, attacksOnUs, attacksOnOthers, borderWarRealms: wars.filter(w => w.borderCount > 0).length, allyUnderAttack: allies.reduce((a, x) => a + x.underAttack, 0), ourPop, ourBudget: Math.round(ourBudget), ourRecruitHi, ourRecruitLo, minUnitName: minUnit ? minUnit.name : "", typicalUnitName: typicalUnit ? typicalUnit.name : "" };
  }

  function futurePlanModel(data, g, adv, pl) {
    const me = g.me;
    if (!me || !me.realm) return null;
    const rawRes = me.realm.res || {};
    const net = me.eco && me.eco.net || {};
    const apObj = me.eco && me.eco.ap || {};
    const regen = Number(apObj.regen) || 0;
    const apMax = Number(apObj.max) || Number(me.realm.ap) || 30;
    let ap = Number(me.realm.ap) || 0;
    const res = {};
    for (const [k, v] of Object.entries(rawRes)) res[k] = Number(v) || 0;
    const queue = [];
    const seen = new Set();
    const add = item => {
      if (!item) return;
      if (item.key) { if (seen.has(item.key)) return; seen.add(item.key); }
      queue.push(item);
    };
    if (adv && adv.plan) for (const stp of adv.plan) {
      let key = "";
      if (stp.type === "equip") key = "equip:" + stp.e.key;
      else if (stp.type === "unit") key = "unit:" + stp.u.k + ":" + stp.qty;
      else if (stp.type === "build") key = "build:" + stp.b.pid + ":" + stp.b.key;
      else if (stp.type === "tech") key = "tech:" + stp.t.k;
      else if (stp.type === "buy") key = "buy:" + stp.res + ":" + stp.qty;
      add({ key, desc: stepDescribe(stp), cost: stepCostObj(stp), ap: 1, note: "из плана «Совет»" });
    }
    const apAttack = Number(data.rules && data.rules.ap_cost && data.rules.ap_cost.attack) || 2;
    if (pl && pl.targets) {
      const atkTargets = pl.targets.slice().sort((a, b) => ((b.ratio >= 1 ? 1 : 0) - (a.ratio >= 1 ? 1 : 0)) || (b.ratio - a.ratio) || (b.value - a.value)).slice(0, 2);
      for (const t of atkTargets) add({ key: "attack:" + t.id, desc: `Поход: ${t.name} (${t.kind === "war" ? "война · " + t.ownerName : "мятежники"}) — перевес ×${fmt2(t.ratio)}, ${t.difficulty}`, cost: {}, ap: apAttack, note: `отряд: ${(t.chosenList || []).map(x => x.name + " ×" + x.n).join(", ") || "—"} · ~${t.hops != null ? t.hops + " перех." : "далеко"}` });
    }
    if (adv && adv.equipment && adv.equipment.list) for (const e of adv.equipment.list) add({ key: "equip:" + e.key, desc: `Улучшить снаряжение «${e.name}» до ур. ${e.nextLevel}`, cost: e.cost || {}, ap: 1, note: "снаряжение" });
    if (adv && adv.buildings && adv.buildings.list) for (const b of adv.buildings.list) add({ key: "build:" + b.pid + ":" + b.key, desc: `Построить «${b.name}» до ур. ${b.nextLvl} в ${b.pname}`, cost: b.cost || {}, ap: 1, note: "стройка" });
    if (adv && adv.techs && adv.techs.list) for (const t of adv.techs.list) add({ key: "tech:" + t.k, desc: `Исследовать «${t.name}»`, cost: t.cost || {}, ap: 1, note: "технология" });
    const days = [];
    for (let i = 0; i < 3; i++) {
      if (i > 0) {
        for (const k of Object.keys(res)) res[k] = Math.max(0, (Number(res[k]) || 0) + (Number(net[k]) || 0));
        ap = Math.min(apMax, ap + regen);
      }
      const apStart = ap;
      const steps = [];
      for (const item of queue) {
        if (item.done) continue;
        if (ap + 1e-9 < item.ap) continue;
        if (!canAffordCost(item.cost, res, 1)) continue;
        for (const [r, v] of Object.entries(item.cost || {})) res[r] = (Number(res[r]) || 0) - (Number(v) || 0);
        ap -= item.ap;
        item.done = true;
        const ct = item.cost && Object.keys(item.cost).length ? fmtCost(item.cost) : "";
        steps.push({ desc: item.desc, costText: `${ct ? ct + " · " : ""}${item.ap} ОД`, note: item.note || "" });
        if (steps.length >= 6) break;
      }
      days.push({ n: i + 1, day: (Number(g.day) || 0) + i, apStart: Math.round(apStart * 10) / 10, apEnd: Math.round(ap * 10) / 10, steps });
    }
    const pending = queue.filter(x => !x.done).length;
    return { days, pending, regen, apMax, apNow: Number(me.realm.ap) || 0 };
  }

  function reconModel(data, g) {
    const myId = g.me && g.me.realm ? g.me.realm.id : null;
    if (!myId) return null;
    const realms = (g.world.realms || []).filter(r => r && r.id !== myId);
    const pack = r => ({ id: r.id, name: r.name, rel: r.rel || "", army: Number(r.army) || 0, fleet: Number(r.fleet) || 0, transport: Number(r.transport) || 0, provs: Number(r.provs) || 0 });
    const wars = realms.filter(r => r.rel === "war").map(pack).sort((a, b) => b.army - a.army);
    const allies = realms.filter(r => r.rel === "alliance").map(pack).sort((a, b) => b.army - a.army);
    const neutral = realms.filter(r => r.rel !== "war" && r.rel !== "alliance").map(pack).sort((a, b) => b.army - a.army);
    const myArmy = Number(g.me.eco && g.me.eco.army) || 0;
    return { wars, allies, neutral, myArmy, history: (st.history || []).slice(0, 12) };
  }

  function economyModel(data, g) {
    const me = g.me;
    const eco = me.eco || {};
    const res = me.realm.res || {};
    const net = eco.net || {};
    const cal = g.calendar || {};
    const nets = RES_ORDER.filter(r => Math.abs(Number(net[r]) || 0) >= 0.05).map(r => ({ r, v: Number(net[r]) }));
    nets.sort((a, b) => RES_ORDER.indexOf(a.r) - RES_ORDER.indexOf(b.r));
    let winterTip = "";
    const wp = me.winter_provisions;
    const wb = data.rules.buildings && data.rules.buildings.winter_barn;
    const wt = wb && wb.req_tech ? (data.rules.techs && data.rules.techs[wb.req_tech]) : null;
    if (wt && !(me.realm.techs || []).includes(wb.req_tech)) {
      const cost = me.costs && me.costs.techs && me.costs.techs[wb.req_tech] || wt.cost || {};
      const miss = [];
      for (const [r, v] of Object.entries(cost)) { const have = Number(res[r]) || 0; if (have + 1e-9 < Number(v)) miss.push(`${fmt1(Number(v) - have)} ${RES_LABEL[r] || r}`); }
      const techNote = `Для «${wb.name}» нужна технология «${wt.name}»${miss.length ? " — не хватает: " + miss.join(", ") : " (можно исследовать)"}.`;
      const reason = String(wp && wp.reason || "не готовы").replace(/\.+$/, "");
      winterTip = wp && !wp.ready ? `Зимние припасы: ${reason}. ${techNote}` : `Зимние припасы: ${techNote}`;
    } else if (wb && (me.realm.techs || []).includes(wb.req_tech)) {
      if (wp && !wp.ready) winterTip = `Зимние припасы: ${String(wp.reason || "не готовы").replace(/\.+$/, "")}.`;
      else if (wp && !wp.prepared) winterTip = "Зимние припасы не заготовлены — их заготавливают осенью, и они снижают расход зерна зимой на 20%.";
      else if (wp && wp.prepared) winterTip = "Зимние припасы заготовлены — зимой расход зерна снижен.";
    }
    const fcDay = Number(cal.forecast_day);
    const daysToForecast = Number.isFinite(fcDay) ? Math.max(0, fcDay - Number(g.day || 0)) : null;
    const monthIndex = Number.isFinite(Number(cal.month_index)) ? Number(cal.month_index) : null;
    const winterSoon = (daysToForecast != null && daysToForecast <= 7) || (monthIndex != null && monthIndex >= 6 && monthIndex <= 8);
    const stockGrain = Number(res.grain) || 0;
    const netGrain = Number(net.grain) || 0;
    const grainDays = netGrain < 0 ? stockGrain / -netGrain : null;
    const hist = st.econHistory && st.econHistory.days || {};
    const keys = Object.keys(hist).map(Number).sort((a, b) => a - b);
    const ser = f => keys.map(d => Number(hist[d][f]) || 0);
    const series = { days: keys, silver: ser("silver"), grain: ser("grain"), army: ser("army"), power: ser("power"), grainPrice: ser("grainPrice") };
    const storage = Number(eco.storage) || 0;
    const netS = Number(net.silver) || 0;
    const netG = Number(net.grain) || 0;
    const apCur = Number(eco.ap && eco.ap.cur) || 0;
    const apRegen = Number(eco.ap && eco.ap.regen) || 10;
    const apMax = Number(eco.ap && eco.ap.max) || 100;
    const projection = [1, 2, 3, 4].map(t => ({
      turn: t,
      silver: Math.round(((Number(res.silver) || 0) + netS * t) * 10) / 10,
      grain: Math.round((stockGrain + netG * t) * 10) / 10,
      ap: Math.min(apMax, Math.round((apCur + apRegen * t) * 10) / 10)
    }));
    const forecastDays = [];
    let storageOverflowDay = null, silverZeroDay = null;
    for (let t = 1; t <= 5; t++) {
      const sil = (Number(res.silver) || 0) + netS * t;
      const rawG = stockGrain + netG * t;
      if (silverZeroDay == null && sil < 0) silverZeroDay = t;
      if (storageOverflowDay == null && storage > 0 && rawG > storage) storageOverflowDay = t;
      forecastDays.push({
        turn: t, day: (Number(g.day) || 0) + t,
        silver: Math.round(sil * 10) / 10,
        grain: Math.round(Math.max(0, storage > 0 ? Math.min(rawG, storage) : rawG) * 10) / 10,
        grainRaw: Math.round(rawG * 10) / 10
      });
    }
    const advice = [];
    if (grainDays != null && grainDays < 7) advice.push(`🌾 Зерна хватит примерно на ${fmt1(grainDays)} х. — купите зерно или сократите расход (например, ополчение).`);
    if (winterSoon && winterTip) advice.push(winterTip);
    const stats = me.realm.stats || {}, targets = me.targets || {};
    const happy = Number(stats.happiness), hTarget = Number(targets.happiness && targets.happiness.target);
    if (Number.isFinite(happy) && Number.isFinite(hTarget)) {
      if (happy < hTarget * 0.8) advice.push(`🏛 Настроение народа ${fmt1(happy)} ниже цели ${fmt1(hTarget)} — не повышайте подати, лучше снизить или подождать.`);
      else if (happy > hTarget * 1.15 && netS < 0) advice.push("💰 Настроение выше цели — можно осторожно повысить подати для дохода.");
    }
    if (netS < 0 && silverZeroDay != null) advice.push(`💰 При текущем расходе серебро закончится через ${silverZeroDay} х. — урежьте траты или повысьте доход.`);
    return {
      nets, netSilver: netS, tax: Number(eco.tax) || 0, food: Number(eco.food) || 0, pop: Number(eco.pop) || 0, manpower: Number(eco.manpower) || 0,
      season: g.season || "", month: cal.month || "", year: cal.year || "", winter: cal.winter || "", forecast: cal.forecast || "", daysToForecast, monthIndex, winterSoon,
      stockGrain, stockSilver: Number(res.silver) || 0, netGrain: netG, grainDays, series, storage, winterTip, projection, apCur, apRegen, apMax,
      forecastDays, storageOverflowDay, silverZeroDay, advice
    };
  }

  function unitRole(u) {
    if (u.kind === "cav") return { text: u.atk >= 6 ? "Ударная конница" : "Конница", cls: "atk" };
    if (u.kind === "siege") return { text: "Осадные", cls: "uni" };
    if (u.isSupport) return { text: "Поддержка", cls: "uni" };
    if (u.def >= u.atk + 1) return { text: "Для обороны", cls: "def" };
    if (u.atk >= u.def + 2) return { text: "Для натиска", cls: "atk" };
    return { text: "Универсал", cls: "uni" };
  }

  function unitWhy(u, comp) {
    if (u.k === "kopeyshiki") return "Лучший выбор для обороны: 4 обороны всего за 20 серебра, 5 железа и 5 дерева.";
    if (u.k === "druzhina") return "Самая мощная ударная конница: 6 натиска и 5 обороны — закрывает нехватку конницы.";
    if (u.k === "konnye") return "Быстрая конница для натиска (5), но в обороне слабая (2).";
    if (u.k === "luchniki") return `Дешёвый универсал (3/3), но стрелков у вас уже ${Math.round((comp.shares.rng || 0) * 100)}% рати — берите, если нужна быстрая прибавка.`;
    if (u.k === "samostrely") return "Сильный натиск (5) и хорошая оборона (4).";
    if (u.k === "opolchenie") return "Дёшево, но ест 10 зерна за отряд — при вашем запасе зерна лучше не сейчас.";
    if (u.isSupport) return "Поддержка: лекарский отряд снижает потери в бою, но требует хлопка (его мало).";
    if (u.kind === "cav") return comp.shares.cav < 0.12 ? `Конницы у вас всего ${fmt1(comp.cav)} из ${fmt1(comp.total)} сотен — самое слабое место рати.` : "Конница для натиска.";
    if (u.kind === "rng") return "Стрелки для натиска.";
    if (u.kind === "siege") return "Осадные отряды для взятия укреплений.";
    return "Надёжный отряд для рати.";
  }

  function advisorModel(data, g, summary, style) {
    const me = g.me;
    if (!me || !me.realm) return null;
    const res = me.realm.res || {};
    const ap = Number(me.realm.ap) || 0;
    const rules = data.rules && data.rules.units || {};
    const techs = me.realm.techs || [];
    const bt = me.btotals || {};
    const comp = landComposition(me, data);
    const attacksOnUs = summary.foreign.attacksOnUs;
    const pref = ["balanced", "defense", "attack", "economy"].includes(style) ? style : "balanced";
    const defenseMode = attacksOnUs > 0 || pref === "defense";
    const needDefense = attacksOnUs > 0;

    const avail = [];
    for (const [k, u] of Object.entries(rules)) {
      if (!u || u.npc || u.domain !== "land" || !["inf", "rng", "cav", "siege"].includes(u.kind)) continue;
      if (u.req_tech && !techs.includes(u.req_tech)) continue;
      if (u.req_building && !((bt[u.req_building] || 0) > 0)) continue;
      const cost = me.costs && me.costs.units && me.costs.units[k] || u.cost || {};
      const maxAff = maxAffordableCost(cost, res);
      const aw = Number(u.atk) || 0;
      const dw = Number(u.def) || 0;
      const isSupport = k === "field_medic" || k === "field_scout";
      const w = costWeight(cost);
      const share = comp.shares[u.kind] || 0;
      let gapFactor = 1;
      if (u.kind === "cav") gapFactor = share < 0.12 ? 1.6 : 1;
      else if (u.kind === "rng") gapFactor = share > 0.40 ? 0.7 : 1;
      else if (u.kind === "inf") gapFactor = share > 0.50 ? 0.85 : 1;
      else if (u.kind === "siege") gapFactor = 0.6;
      if (isSupport) gapFactor *= 0.35;
      if ((Number(cost.grain) || 0) > 0 && (Number(res.grain) || 0) < 100) gapFactor *= 0.35;
      const statScore = defenseMode ? (dw * 2 + aw) : (aw * 2 + dw);
      let score = (statScore / w) * gapFactor;
      if (pref === "economy") score = (statScore / Math.sqrt(w)) * gapFactor;
      avail.push({ k, name: u.name || k, atk: aw, def: dw, kind: u.kind, cost, maxAff, score, gapFactor, isSupport, w });
    }
    avail.sort((a, b) => b.score - a.score);
    const picks = avail.filter(x => !x.isSupport && x.maxAff > 0).slice(0, 4);

    const budget = { ...res };
    let apLeft = ap;
    const spend = (cost, mult) => {
      for (const r of Object.keys(cost || {})) budget[r] = (Number(budget[r]) || 0) - (Number(cost[r]) || 0) * mult;
    };
    const silverLimit = Number(st.settings && st.settings.maxSilverPerPlan) || 0;
    let silverSpent = 0;
    const canSpendSilver = cost => {
      const s = Number(cost && cost.silver) || 0;
      return !silverLimit || silverSpent + s <= silverLimit + 1e-9;
    };
    const plan = [];
    let totalAtkGain = 0, totalDefGain = 0;

    const eqs = equipmentAdvice(data, g, defenseMode);
    let eqPick = null;
    if (apLeft >= 1) {
      eqPick = eqs.find(e => canAffordCost(e.cost, budget, 1) && canSpendSilver(e.cost)) || null;
      if (eqPick) {
        spend(eqPick.cost, 1);
        silverSpent += Number(eqPick.cost.silver) || 0;
        apLeft -= 1;
        totalAtkGain += eqPick.gainAtk;
        totalDefGain += eqPick.gainDef;
        plan.push({ type: "equip", e: eqPick });
      }
    }

    const defCand = avail.filter(x => !x.isSupport && x.maxAff > 0).sort((a, b) => (b.def / b.w) - (a.def / a.w))[0] || null;
    const atkCand = avail.find(x => !x.isSupport && x.maxAff > 0 && (!defCand || x.k !== defCand.k)) || null;
    const order = [];
    const capMain = pref === "economy" ? 5 : 8;
    if (needDefense || pref === "defense") {
      if (defCand) order.push({ u: defCand, cap: pref === "economy" ? 6 : 10 });
      if (atkCand) order.push({ u: atkCand, cap: pref === "economy" ? 4 : 6 });
    } else if (pref === "attack") {
      if (atkCand) order.push({ u: atkCand, cap: 10 });
      if (defCand) order.push({ u: defCand, cap: 5 });
    } else {
      if (atkCand) order.push({ u: atkCand, cap: capMain });
      if (defCand) order.push({ u: defCand, cap: pref === "economy" ? 4 : 8 });
    }
    for (const step of order) {
      if (apLeft < 1) break;
      let qty = Math.min(maxAffordableCost(step.u.cost, budget), step.cap);
      if (silverLimit > 0) {
        const per = Number(step.u.cost.silver) || 0;
        if (per > 0) qty = Math.min(qty, Math.max(0, Math.floor((silverLimit - silverSpent + 1e-9) / per)));
      }
      if (qty < 1) continue;
      spend(step.u.cost, qty);
      silverSpent += (Number(step.u.cost.silver) || 0) * qty;
      apLeft -= 1;
      const ga = step.u.atk * qty;
      const gd = step.u.def * qty;
      totalAtkGain += ga;
      totalDefGain += gd;
      plan.push({ type: "unit", u: step.u, qty, gainAtk: ga, gainDef: gd });
    }
    const blds = buildingAdvice(data, g, defenseMode);
    let bldPick = null;
    if (apLeft >= 1) {
      bldPick = blds.find(b => b.affordable && canAffordCost(b.cost, budget, 1) && canSpendSilver(b.cost)) || null;
      if (bldPick) { spend(bldPick.cost, 1); silverSpent += Number(bldPick.cost.silver) || 0; apLeft -= 1; plan.push({ type: "build", b: bldPick }); }
    }
    const techsAdv = techAdvice(data, g);
    let techPick = null;
    if (apLeft >= 1) {
      techPick = techsAdv.find(t => t.affordable && canAffordCost(t.cost, budget, 1) && canSpendSilver(t.cost)) || null;
      if (techPick) { spend(techPick.cost, 1); silverSpent += Number(techPick.cost.silver) || 0; apLeft -= 1; plan.push({ type: "tech", t: techPick }); }
    }
    const mkt = marketAdvice(data, g);
    for (const tip of deficitTips(data, g, avail)) mkt.tips.push(tip);
    for (const tip of mkt.tips) {
      if (!tip.res || !(tip.qty > 0) || !(tip.price > 0)) continue;
      if (apLeft < 1) break;
      const cost = { silver: tip.qty * tip.price };
      if (!canAffordCost(cost, budget, 1) || !canSpendSilver(cost)) continue;
      spend(cost, 1);
      silverSpent += Number(cost.silver) || 0;
      apLeft -= 1;
      tip.inPlan = true;
      plan.push({ type: "buy", res: tip.res, qty: tip.qty, price: tip.price, cost });
    }
    let altEquip = null;
    if (apLeft >= 1) altEquip = eqs.find(e => (!eqPick || e.key !== eqPick.key) && canAffordCost(e.cost, budget, 1) && canSpendSilver(e.cost)) || null;
    let equipmentNote = "";
    if (!eqs.length) equipmentNote = "Улучшения снаряжения пока недоступны: сначала постройте нужную мастерскую — Лучную, Доспешную или Шорную.";
    else if (!eqPick && !altEquip) equipmentNote = "На улучшение снаряжения сейчас не хватает ресурсов — копите или покупайте нужное.";
    const economy = economyModel(data, g);
    const planCosts = {};
    for (const stp of plan) {
      const c = stepCostObj(stp);
      for (const [r, v] of Object.entries(c || {})) planCosts[r] = (Number(planCosts[r]) || 0) + (Number(v) || 0);
    }
    economy.planCosts = planCosts;
    economy.planSilver = Number(planCosts.silver) || 0;
    economy.silverAfterPlan = (Number(res.silver) || 0) - economy.planSilver;
    const risks = [];
    const stats = me.realm.stats || {};
    const statTarget = k => { const v = Number(me.targets && me.targets[k] && me.targets[k].target); return Number.isFinite(v) ? v : null; };
    const happiness = Number(stats.happiness);
    const happyTarget = statTarget("happiness");
    if (Number.isFinite(happiness) && ((happyTarget != null && happiness < happyTarget * 0.75) || (happyTarget == null && happiness < 40))) {
      risks.push({ tone: "amber", text: `Настроение народа низкое: ${fmt1(happiness)}${happyTarget != null ? ` при цели ${fmt1(happyTarget)}` : ""} — боевой дух и сборы могут просесть.` });
    }
    const morale = Number(stats.morale);
    const moraleTarget = statTarget("morale");
    if (Number.isFinite(morale) && ((moraleTarget != null && morale < moraleTarget * 0.75) || (moraleTarget == null && morale < 40))) {
      risks.push({ tone: "amber", text: `Дух войска низкий: ${fmt1(morale)}${moraleTarget != null ? ` при цели ${fmt1(moraleTarget)}` : ""} — рать слабее обычного.` });
    }
    const loyalty = Number(stats.loyalty);
    const loyaltyTarget = statTarget("loyalty");
    if (Number.isFinite(loyalty) && ((loyaltyTarget != null && loyalty < loyaltyTarget * 0.75) || (loyaltyTarget == null && loyalty < 30))) {
      risks.push({ tone: "amber", text: `Верность бояр низкая: ${fmt1(loyalty)}${loyaltyTarget != null ? ` при цели ${fmt1(loyaltyTarget)}` : ""} — законы и сборы могут не сработать.` });
    }
    const favor = Number(stats.horde_favor);
    if (Number.isFinite(favor) && favor < 30) risks.push({ tone: "amber", text: `Милость Орды низкая: ${fmt1(favor)} — возможны требования и набеги.` });
    const anger = Number(me.anger);
    if (Number.isFinite(anger) && anger >= 60) risks.push({ tone: "red", text: `Гнев Орды ${fmt1(anger)}/100 — возможен карательный набег.` });
    else if (Number.isFinite(anger) && anger >= 50) risks.push({ tone: "amber", text: `Гнев Орды ${fmt1(anger)}/100 — при 60+ возможен карательный набег.` });
    if (me.famine) risks.push({ tone: "red", text: `В державе голод${Number(me.famine) > 0 ? ` уже ${me.famine} ход(а)` : ""} — срочно закупите зерно или снизьте расход.` });
    if (economy.grainDays != null && economy.grainDays < 3) risks.push({ tone: "red", text: `Зерна хватит примерно на ${fmt1(economy.grainDays)} х. (баланс ${fmt1(economy.netGrain)}/ход) — нужна закупка или экономия.` });
    else if (economy.grainDays != null && economy.grainDays < 6) risks.push({ tone: "amber", text: `Зерна осталось примерно на ${fmt1(economy.grainDays)} х. (баланс ${fmt1(economy.netGrain)}/ход) — держите запас под контролем.` });
    if (economy.winterSoon && economy.winterTip) risks.push({ tone: "amber", text: economy.winterTip });
    if (economy.storage > 0 && Number(res.grain) > economy.storage * 0.95) risks.push({ tone: "amber", text: `Зернохранилище почти заполнено (${fmt1(res.grain)} из ${fmt1(economy.storage)}) — зерно может начать пропадать.` });

    const warnings = [];
    if ((Number(res.grain) || 0) < 100 && !mkt.tips.some(t => /Зерно/i.test(t.title))) {
      const foodPct = Number(g.calendar && g.calendar.people_food_pct);
      const season = g.season ? String(g.season).replace(/^[^\p{L}]+/u, "").trim().toLowerCase() : "";
      const eat = foodPct > 100 ? `люди едят на ${Math.round(foodPct - 100)}% больше` : "расход еды повышен";
      warnings.push(`Зерна мало (${fmt1(res.grain)}): ${season ? season + ", " : ""}${eat}. Не тратьте зерно на ополчение (10 зерна за отряд).`);
    }
    if (!plan.length) warnings.push("Ресурсов пока мало для плана — копите серебро, железо и дерево или подождите доход.");

    let headline, tone;
    if (attacksOnUs > 0) {
      tone = "red";
      const r = summary.ratio;
      headline = `На вашу область ${attacksOnUs > 1 ? `идут атаки: ${attacksOnUs}` : "идёт атака"} — натиск ${fmt1(summary.foreign.onUsAtk)} (база).${r ? (r.ours ? " Ваша оборона выше — держите строй." : " Оборона слабее — срочно укрепляйте рать!") : ""}`;
    } else {
      tone = "green";
      headline = summary.foreign.reinforceUs > 0 ? "Прямых атак на ваши области нет. К вам идёт подкрепление — союзники рядом." : "Прямых атак на ваши области нет — спокойное время, чтобы усилить рать.";
    }
    const wars = (g.world.realms || []).filter(r => r.rel === "war").map(r => `${r.name} (рать ≈${fmt1(r.army)}${r.fleet != null ? `, флот ${fmt1(r.fleet)}` : ""})`);
    const resChips = [
      { icon: "💰", text: `${fmt1(res.silver)} сер.` },
      { icon: "🌾", text: `${fmt1(res.grain)} зерна`, warn: (Number(res.grain) || 0) < 100 },
      { icon: "🧍", text: `${fmt1(me.manpower)} людей` },
      { icon: "⚡", text: `${fmt1(ap)} ОД` }
    ];

    const deficitBuys = [];
    const plannedBuyRes = new Set(plan.filter(x => x.type === "buy").map(x => x.res));
    const buyCands = [];
    for (const tip of deficitTips(data, g, avail)) {
      if (tip.res && tip.qty > 0 && tip.price > 0 && !plannedBuyRes.has(tip.res) && !buyCands.some(x => x.res === tip.res)) buyCands.push({ res: tip.res, qty: tip.qty, price: tip.price });
    }
    const gs = getSettings();
    const grainTarget = Number(gs.grainTarget) || 200;
    const grainStock = Number(res.grain) || 0;
    const grainLeft = me.commerce && me.commerce.market_remaining && me.commerce.market_remaining.grain ? Number(me.commerce.market_remaining.grain.buy) : 0;
    const grainPrice = Number(me.market && me.market.grain && me.market.grain.buy) || 0;
    if (!plannedBuyRes.has("grain") && grainStock < grainTarget && grainLeft > 0 && grainPrice > 0) {
      buyCands.push({ res: "grain", qty: Math.min(Math.ceil(grainTarget - grainStock), grainLeft), price: grainPrice });
    }
    let silverBudget = Number(res.silver) || 0;
    for (const c of buyCands) {
      if (deficitBuys.length >= 3) break;
      const price = Number(c.price) || 0;
      if (!(price > 0)) continue;
      const rem = me.commerce && me.commerce.market_remaining && me.commerce.market_remaining[c.res];
      const left = rem ? Number(rem.buy) || 0 : Number(c.qty) || 0;
      const qty = Math.min(Math.round(Number(c.qty) || 0), Math.max(0, Math.floor(left)), Math.max(0, Math.floor(silverBudget / price)));
      if (!(qty > 0)) continue;
      const cost = qty * price;
      deficitBuys.push({ res: c.res, name: RES_LABEL[c.res] || c.res, qty, price, cost });
      silverBudget -= cost;
    }
    const deficitTotal = deficitBuys.reduce((a, x) => a + x.cost, 0);

    return {
      headline, tone, date: g.date || "", season: g.season || "", wars, resChips, plan, totalAtkGain, totalDefGain, altEquip, equipmentNote, warnings, risks, picks, avail, comp, needDefense, style: pref,
      deficitBuys, deficitTotal,
      equipment: { pick: eqPick, alt: altEquip, list: eqs.slice(0, 5), note: equipmentNote },
      buildings: { pick: bldPick, list: blds.filter(x => x.affordable).slice(0, 4) },
      techs: { pick: techPick, list: techsAdv.filter(x => x.affordable).slice(0, 3) },
      market: mkt, economy
    };
  }

  function renderAdvisorHtml(m) {
    if (!m) return "";
    const parts = [];
    const styles = [["balanced", "⚖ Баланс"], ["defense", "🛡 Оборона"], ["attack", "⚔ Натиск"], ["economy", "💰 Экономия"]];
    parts.push(`<div class="rmb-adv-head"><span class="rmb-adv-icon">🧭</span><div><div class="rmb-adv-title">Советник</div><div class="rmb-adv-date">${esc([m.season, m.date].filter(Boolean).join(" · "))}</div></div></div>`);
    parts.push(`<div class="rmb-styles">${styles.map(([k, t]) => `<button type="button" class="rmb-style${m.style === k ? " on" : ""}" data-rmb-style="${k}">${t}</button>`).join("")}</div>`);
    parts.push(`<div class="rmb-alert ${m.tone === "red" ? "red" : "green"}">${esc(m.headline)}</div>`);
    if (m.wars.length) parts.push(`<div class="rmb-adv-wars">⚔ Война: ${esc(m.wars.join(", "))}</div>`);
    parts.push(`<div class="rmb-tags rmb-res">${m.resChips.map(ch => `<span class="rmb-tag${ch.warn ? " warn" : ""}">${ch.icon} ${esc(ch.text)}</span>`).join("")}</div>`);
    if (m.plan.length) {
      parts.push('<div class="rmb-section-title" style="margin-top:8px">Что сделать сейчас</div>');
      const actBtn = i => `<button type="button" class="rmb-act-btn" data-rmb-act="plan" data-step="${i}">Выполнить</button>`;
      const items = m.plan.map((st, i) => {
        if (st.type === "equip") {
          const e = st.e;
          const eff = [];
          if (e.bAtk) eff.push(`+${fmt1(e.bAtk)}% к натиску ${fmt1(e.cnt)} отр. (≈ +${fmt1(e.gainAtk)} к базе)`);
          if (e.bDef) eff.push(`+${fmt1(e.bDef)}% к обороне ${fmt1(e.cnt)} отр. (≈ +${fmt1(e.gainDef)} к базе)`);
          return `<li class="rmb-plan-item"><span class="rmb-plan-num">${i + 1}</span><div class="rmb-plan-body"><b>🛠 Улучшить снаряжение: ${esc(e.name)} → ур. ${e.nextLevel}</b><div class="rmb-plan-detail">${esc(eff.join(" · "))}.<br>Цена: ${esc(fmtCost(e.cost))} · 1 ОД</div>${actBtn(i)}</div></li>`;
        }
        if (st.type === "build") {
          const b = st.b;
          return `<li class="rmb-plan-item"><span class="rmb-plan-num">${i + 1}</span><div class="rmb-plan-body"><b>🏗 Построить: ${esc(b.name)} → ур. ${b.nextLvl}</b><div class="rmb-plan-detail">${esc(b.pname)} · ${esc(b.note)}.<br>Цена: ${esc(fmtCost(b.cost))} · 1 ОД</div>${actBtn(i)}</div></li>`;
        }
        if (st.type === "tech") {
          const t = st.t;
          return `<li class="rmb-plan-item"><span class="rmb-plan-num">${i + 1}</span><div class="rmb-plan-body"><b>📚 Исследовать: ${esc(t.name)}</b><div class="rmb-plan-detail">${esc(t.note)}.<br>Цена: ${esc(fmtCost(t.cost))} · 1 ОД</div>${actBtn(i)}</div></li>`;
        }
        if (st.type === "buy") {
          return `<li class="rmb-plan-item"><span class="rmb-plan-num">${i + 1}</span><div class="rmb-plan-body"><b>🛒 Купить: ${esc(RES_LABEL[st.res] || st.res)} ×${esc(fmt1(st.qty))}</b><div class="rmb-plan-detail">Ориентировочно по ${esc(fmt2(st.price))} сер. за шт. · всего ≈ ${esc(fmtCost(st.cost))} · 1 ОД</div>${actBtn(i)}</div></li>`;
        }
        const u = st.u;
        return `<li class="rmb-plan-item"><span class="rmb-plan-num">${i + 1}</span><div class="rmb-plan-body"><b>👥 Нанять: ${esc(u.name)} ×${st.qty}</b><div class="rmb-plan-detail">+${esc(fmt1(st.gainAtk))} к натиску и +${esc(fmt1(st.gainDef))} к обороне (база).<br>Всего: ${esc(fmtCost(scaledCost(u.cost, st.qty)))} · 1 ОД</div>${actBtn(i)}</div></li>`;
      });
      parts.push(`<ol class="rmb-plan">${items.join("")}</ol>`);
      const pEco = m.economy || {};
      const planMoney = pEco.planSilver > 0 ? ` · 💰 план тратит ≈${esc(fmt1(pEco.planSilver))} сер., после плана останется ≈${esc(fmt1(pEco.silverAfterPlan))} сер.` : "";
      parts.push(`<div class="rmb-plan-total">Боевая прибавка плана: <b>+${esc(fmt1(m.totalAtkGain))}</b> к натиску и <b>+${esc(fmt1(m.totalDefGain))}</b> к обороне (база) · шагов: ${m.plan.length} · ОД: ${m.plan.length}${planMoney}. Кнопка «Выполнить» спросит подтверждение и сделает один шаг.</div>`);
      if (m.plan.length > 1) parts.push('<button type="button" class="rmb-act-btn rmb-act-all" data-rmb-act="all">▶ Выполнить весь план (по очереди, с одним подтверждением)</button>');
    }
    if (m.risks && m.risks.length) {
      parts.push('<div class="rmb-section-title" style="margin-top:8px">⚠ Риски и что требует внимания</div>');
      for (const r of m.risks) parts.push(`<div class="rmb-adv-warn ${r.tone === "red" ? "red" : ""}">${esc(r.text)}</div>`);
    }
    if (m.altEquip) {
      const e = m.altEquip;
      const eff = [];
      if (e.bAtk) eff.push(`+${fmt1(e.bAtk)}% к натиску ${fmt1(e.cnt)} отр. (≈ +${fmt1(e.gainAtk)})`);
      if (e.bDef) eff.push(`+${fmt1(e.bDef)}% к обороне ${fmt1(e.cnt)} отр. (≈ +${fmt1(e.gainDef)})`);
      parts.push(`<div class="rmb-adv-note">💡 Ещё выгодно: <b>${esc(e.name)} → ур. ${e.nextLevel}</b> — ${esc(eff.join(", "))}. Цена: ${esc(fmtCost(e.cost))} · 1 ОД.</div>`);
    }
    if (m.equipmentNote) parts.push(`<div class="rmb-adv-note">🛠 ${esc(m.equipmentNote)}</div>`);
    for (const w of m.warnings) parts.push(`<div class="rmb-adv-warn">⚠ ${esc(w)}</div>`);
    if ((m.market && m.market.tips.length) || (m.deficitBuys && m.deficitBuys.length)) {
      parts.push('<div class="rmb-section-title" style="margin-top:8px">🛒 Торговля и закупки</div>');
      if (m.deficitBuys && m.deficitBuys.length) {
        const dbTxt = m.deficitBuys.map(b => `${b.name} ×${fmt1(b.qty)} (≈${fmt1(b.cost)} сер.)`).join(" · ");
        const apNeed = m.deficitBuys.length;
        const apHave = Math.floor(Number(st.lastG && st.lastG.me && st.lastG.me.realm && st.lastG.me.realm.ap) || 0);
        parts.push(`<div class="rmb-adv-note">🛒 <b>Докупить дефицит:</b> ${esc(dbTxt)} · всего ≈${esc(fmt1(m.deficitTotal))} сер. · ${apNeed} ОД${apHave < apNeed ? " (сейчас ОД не хватает — можно нажать после восстановления)" : ""}. <button type="button" class="rmb-act-btn" data-rmb-act="deficits">Купить дефицит</button></div>`);
      }
      for (const tip of (m.market && m.market.tips || [])) {
        let extra = "";
        if (tip.inPlan) extra = ' <span class="rmb-tag ok">в плане выше</span>';
        else if (tip.res && tip.qty > 0 && tip.price > 0) extra = ` <button type="button" class="rmb-act-btn" data-rmb-act="buy" data-res="${esc(tip.res)}" data-qty="${tip.qty}">Купить</button>`;
        parts.push(`<div class="rmb-adv-warn ${tip.tone === "red" ? "red" : ""}"><b>${esc(tip.title)}</b>${extra}<div style="margin-top:2px;font-weight:400">${esc(tip.text)}</div></div>`);
      }
    }
    return parts.join("");
  }

  function renderEquipmentHtml(m) {
    if (!m) return "";
    const eq = m.equipment || {};
    const parts = ['<div class="rmb-section-title">🛠 Снаряжение <span class="rmb-tiny">что можно улучшить</span></div>'];
    if (!eq.list || !eq.list.length) {
      parts.push(`<div class="rmb-empty">${esc(eq.note || "Улучшений снаряжения сейчас нет.")}</div>`);
    } else {
      for (const e of eq.list) {
        const eff = [];
        if (e.bAtk) eff.push(`+${fmt1(e.bAtk)}% к натиску ${fmt1(e.cnt)} отр.`);
        if (e.bDef) eff.push(`+${fmt1(e.bDef)}% к обороне ${fmt1(e.cnt)} отр.`);
        parts.push(`<div class="rmb-unit-card">
          <div class="rmb-unit-head"><span class="rmb-unit-name">${esc(e.name)} → ур. ${e.nextLevel}</span><span class="rmb-badge ${e.affordable ? "def" : "uni"}">${e.affordable ? "✓ хватает ресурсов" : "не хватает ресурсов"}</span></div>
          <div class="rmb-unit-stats">${esc(eff.join(" · "))}</div>
          <div class="rmb-unit-why">${esc(fmtCost(e.cost))} · 1 ОД${eq.pick && eq.pick.key === e.key ? " · в плане «Совет»" : ""}</div>
        </div>`);
      }
      if (eq.note) parts.push(`<div class="rmb-adv-note">${esc(eq.note)}</div>`);
    }
    return parts.join("");
  }

  function renderBuildingsHtml(m) {
    if (!m) return "";
    const parts = ['<div class="rmb-section-title">🏗 Что построить <span class="rmb-tiny">по доступной цене</span></div>'];
    if (!m.buildings || !m.buildings.list.length) parts.push('<div class="rmb-empty">Подходящих построек по средствам сейчас нет — копите ресурсы.</div>');
    else for (const b of m.buildings.list) {
      const inPlan = m.buildings.pick && m.buildings.pick.key === b.key && m.buildings.pick.pid === b.pid;
      parts.push(`<div class="rmb-unit-card">
        <div class="rmb-unit-head"><span class="rmb-unit-name">${esc(b.name)} → ур. ${b.nextLvl}</span><span class="rmb-badge uni">${esc(b.pname)}</span><span class="rmb-unit-avail ok">✓ по карману</span></div>
        <div class="rmb-unit-stats">${esc(b.note)}</div>
        <div class="rmb-unit-why">${esc(fmtCost(b.cost))} · 1 ОД${inPlan ? " · в плане «Совет»" : ""}</div>
      </div>`);
    }
    return parts.join("");
  }

  function renderTechsHtml(m) {
    if (!m) return "";
    const parts = ['<div class="rmb-section-title">📚 Что исследовать</div>'];
    if (!m.techs || !m.techs.list.length) parts.push('<div class="rmb-empty">Доступных по средствам технологий сейчас нет.</div>');
    else for (const t of m.techs.list) {
      const inPlan = m.techs.pick && m.techs.pick.k === t.k;
      parts.push(`<div class="rmb-unit-card">
        <div class="rmb-unit-head"><span class="rmb-unit-name">${esc(t.name)}</span><span class="rmb-badge uni">${esc(t.branch)}</span><span class="rmb-unit-avail ok">✓ по карману</span></div>
        <div class="rmb-unit-stats">${esc(t.note)}</div>
        <div class="rmb-unit-why">${esc(fmtCost(t.cost))} · 1 ОД${inPlan ? " · в плане «Совет»" : ""}</div>
      </div>`);
    }
    return parts.join("");
  }

  function renderEconomyHtml(m) {
    if (!m || !m.economy) return "";
    const e = m.economy;
    const parts = [];
    parts.push('<div class="rmb-section-title">📊 Экономика и сезоны</div>');
    const season = [e.season, e.month ? `${e.month} ${e.year || ""}`.trim() : ""].filter(Boolean).join(" · ");
    const fc = e.forecast ? ` · прогноз следующей зимы: ${e.forecast}${e.daysToForecast != null ? ` (через ${e.daysToForecast} х.)` : ""}` : "";
    parts.push(`<div class="rmb-adv-wars">🗓 ${esc(season + fc)}</div>`);
    const chips = e.nets.map(n => `<span class="rmb-tag${n.v < 0 ? " warn" : ""}">${esc(RES_LABEL[n.r] || n.r)} ${n.v > 0 ? "+" : ""}${esc(fmt1(n.v))}</span>`).join("");
    parts.push(`<div class="rmb-tags">${chips}</div>`);
    parts.push(`<div class="rmb-legend">Казна: налоги ${esc(fmt1(e.tax))} сер. · еда ${esc(fmt1(e.food))} · население ${esc(fmt1(e.pop))} · люди ${esc(fmt1(e.manpower))}</div>`);
    if (e.winterTip) parts.push(`<div class="rmb-adv-warn ${/не готов|нужн|не хватает|недоступ/i.test(e.winterTip) ? "red" : ""}">❄ ${esc(e.winterTip)}</div>`);
    const outlook = [];
    if (e.grainDays != null) outlook.push(`🌾 Зерна (${fmt1(e.stockGrain)}) хватит примерно на ${fmt1(e.grainDays)} х. при балансе ${fmt1(e.netGrain)}/ход.`);
    else if (e.netGrain >= 0) outlook.push(`🌾 Зерна хватает: запас ${fmt1(e.stockGrain)}, баланс +${fmt1(e.netGrain)}/ход.`);
    if (e.planSilver > 0) outlook.push(`💰 План «Совета» тратит ≈${fmt1(e.planSilver)} сер. — ${e.silverAfterPlan >= 0 ? `после плана останется ≈${fmt1(e.silverAfterPlan)} сер.` : `не хватает ≈${fmt1(-e.silverAfterPlan)} сер.`}`);
    else outlook.push(`💰 Серебро: ${fmt1(e.stockSilver)} (баланс ${e.netSilver >= 0 ? "+" : ""}${fmt1(e.netSilver)}/ход).`);
    if (outlook.length) parts.push(`<div class="rmb-outlook">${outlook.map(esc).join("<br>")}</div>`);
    if (e.advice && e.advice.length) parts.push(`<div class="rmb-adv-note">💡 ${e.advice.map(esc).join("<br>💡 ")}</div>`);
    const ser = e.series || {};
    const days = ser.days || [];
    if (days.length >= 2) {
      const blocks = [
        { cls: "silver", title: "💰 Серебро", vals: ser.silver || [], fmt: fmt1 },
        { cls: "grain", title: "🌾 Зерно", vals: ser.grain || [], fmt: fmt1 },
        { cls: "army", title: "👥 Рать, сотен", vals: ser.army || [], fmt: fmt1 },
        { cls: "price", title: "🛒 Цена зерна, сер.", vals: ser.grainPrice || [], fmt: fmt2 }
      ];
      const charts = blocks.map(b => {
        const vals = b.vals.map(Number);
        if (vals.length < 2) return "";
        const first = vals[0], last = vals[vals.length - 1];
        const delta = last - first;
        const tr = Math.abs(delta) < 1e-9 ? "без изменений" : `${delta > 0 ? "▲ +" : "▼ −"}${b.fmt(Math.abs(delta))} (${b.fmt(first)} → ${b.fmt(last)})`;
        return `<div class="rmb-chart ${b.cls}"><div class="rmb-chart-head"><span>${esc(b.title)}</span><span class="rmb-chart-delta">${esc(tr)}</span></div>${sparkline(vals, "currentColor")}<div class="rmb-chart-days">ходы ${esc(days[0])}–${esc(days[days.length - 1])} · точек: ${vals.length}</div></div>`;
      }).join("");
      parts.push(`<details class="rmb-charts" open><summary>📈 Динамика по дням</summary>${charts}</details>`);
    } else {
      parts.push(`<div class="rmb-legend">📈 Графики появятся после 2+ дней наблюдения (накоплено дней: ${days.length}).</div>`);
    }
    if (e.forecastDays && e.forecastDays.length) {
      const rows = e.forecastDays.map(d => `через ${d.turn} х. (ход ${d.day}): серебро ${fmt1(d.silver)} · зерно ${fmt1(d.grain)}${d.grainRaw > (e.storage || Infinity) ? " (в житницах " + fmt1(e.storage) + ", излишек пропадёт)" : ""} · дерево ${fmt1(d.wood)} · железо ${fmt1(d.iron)} · знания ${fmt1(d.knowledge)}`);
      const notes = [];
      if (e.storageOverflowDay) notes.push(`⚠ Житницы переполнятся примерно через ${e.storageOverflowDay} х. (вместимость ${fmt1(e.storage)} зер.)`);
      if (e.silverZeroDay) notes.push(`⚠ Серебро закончится примерно через ${e.silverZeroDay} х.`);
      parts.push(`<details class="rmb-units-all"><summary>📅 Прогноз экономики на 5 ходов (по текущему балансу)</summary><div class="rmb-details">${[rows.join("\n"), notes.join("\n")].filter(Boolean).join("\n")}</div></details>`);
    }
    if (m.market && m.market.prices.length) {
      const lines = m.market.prices.map(p => {
        const tr = p.changePct != null ? ` (${p.changePct > 0 ? "▲ +" : "▼ "}${p.changePct.toFixed(1)}%)` : "";
        return `${p.name}: купить ${fmt2(p.buy)} сер./шт.${tr} · продать ${fmt2(p.sell)}${p.leftBuy != null ? ` · лимит закупки на ход: ${fmt1(p.leftBuy)}` : ""}`;
      });
      parts.push(`<details class="rmb-units-all" open><summary>💰 Цены рынка и лимиты</summary><div class="rmb-details">${lines.map(esc).join("\n")}</div></details>`);
    }
    return parts.join("");
  }

  function renderPlannerHtml(planner) {
    if (!planner) return "";
    const parts = [];
    parts.push('<div class="rmb-section-title">🎯 Планировщик походов <span class="rmb-tiny">выгодные и лёгкие цели: мятежники и враги · по видимым данным провинций</span></div>');
    const list = planner.targets || [];
    if (!list.length) {
      parts.push('<div class="rmb-empty">Подходящих целей сейчас нет: не хватает рати, цель слишком укреплена или по врагу нет данных летописи.</div>');
    } else {
      const byRatio = list.slice().sort((a, b) => b.ratio - a.ratio);
      const easy = planner.easyTop || byRatio.filter(x => x.ratio >= 1).slice(0, 3);
      const rich = planner.valueTop || list.slice().sort((a, b) => b.value - a.value).slice(0, 3);
      const brief = x => `<b>${esc(x.name)}</b>${x.kind === "war" ? ` (${esc(x.ownerName)})` : ""} — перевес ×${esc(fmt2(x.ratio))}, ${esc(x.valueLabel)}`;
      const easyTxt = easy.length
        ? `Легче всего захватить: ${easy.map(brief).join(" · ")}.`
        : `Целей с перевесом ≥1 сейчас нет; ближайшая — <b>${esc(byRatio[0].name)}</b> (перевес ×${esc(fmt2(byRatio[0].ratio))}).`;
      const richTxt = rich.map(x => `<b>${esc(x.name)}</b>${x.kind === "war" ? ` (${esc(x.ownerName)})` : ""} — ${esc(x.valueLabel)} (${esc(fmt1(x.value))})`).join(" · ");
      parts.push(`<div class="rmb-adv-note">${easyTxt}<br>Выгоднее всего: ${richTxt}.</div>`);
      for (const t of list) {
        const force = (t.chosenList || []).map(x => `${esc(x.name)} ×${x.n}`).join(" · ");
        const isWar = t.kind === "war";
        const kindBadge = isWar ? `<span class="rmb-badge war">война · ${esc(t.ownerName)}</span>` : '<span class="rmb-badge reb">мятежники</span>';
        const diffCls = t.difficulty === "легко" ? "def" : (t.difficulty === "рискованно" ? "warn" : "uni");
        const diffBadge = `<span class="rmb-badge ${diffCls}">${esc(t.difficulty)} ×${esc(fmt2(t.ratio))}</span>`;
        const feats = [];
        if (t.pop) feats.push(`население ${fmt1(t.pop)} тыс.`);
        if (t.dev) feats.push(`разорение ${fmt1(t.dev)}%`);
        if (t.fort) feats.push(`острог ${t.fort}`);
        if (t.bridge) feats.push(`мост ${t.bridge}`);
        if (t.shipyard) feats.push(`верфь ${t.shipyard}`);
        if (t.trakt) feats.push(`тракт ${t.trakt}`);
        if (t.special) feats.push(`ресурс: ${t.special}`);
        if (t.capital) feats.push("столица");
        if (t.riverRisk) feats.push("река без моста ×0.82");
        if (t.waterOnly) feats.push("только по воде ×0.90");
        const penTxt = t.penaltyNotes && t.penaltyNotes.length ? ` · <span class="rmb-muted">⚠ ${esc(t.penaltyNotes.join("; "))}</span>` : "";
        const rn = t.routeNames || [];
        const routeTxt = rn.length > 1 ? (rn.length > 6 ? [...rn.slice(0, 2), "…", ...rn.slice(-3)].join(" → ") : rn.join(" → ")) : "";
        parts.push(`<div class="rmb-unit-card">
          <div class="rmb-unit-head"><span class="rmb-unit-name">${esc(t.name)}</span>${kindBadge}${diffBadge}<span class="rmb-unit-avail ok">${t.hops != null ? (t.hops === 0 ? "своя земля" : `~${t.hops} перех.`) : "далеко"}</span></div>
          <div class="rmb-unit-stats">${esc(t.terrain)}${feats.length ? " · " + esc(feats.join(" · ")) : ""}</div>
          ${routeTxt ? `<div class="rmb-unit-why">Маршрут: ${esc(routeTxt)}${t.waterOnly ? " · только по воде" : ""}</div>` : ""}
          <div class="rmb-unit-stats">Защита ≈ <b>${esc(fmt1(t.defEst))}</b>: ${esc(t.defSource)}</div>
          <div class="rmb-unit-stats">Ценность: <b>${esc(t.valueLabel)}</b> (${esc(fmt1(t.value))}) · ${esc((t.valueParts || []).join(", ") || "—")}</div>
          <div class="rmb-unit-stats">Отряд: <b>${force || "—"}</b></div>
          <div class="rmb-unit-stats">Натиск ≈ <b>${esc(fmt1(t.estAtk))}</b> против защиты ≈ ${esc(fmt1(t.defEst))} → перевес ×${esc(fmt2(t.ratio))}${penTxt}</div>
          <div class="rmb-unit-why">Дома останется обороны ≈${Math.round(t.homeDefPct * 100)}%.${isWar ? " Оценка по средней защите врага в летописи — в самой провинции гарнизон может отличаться." : ""} Бот походы не отправляет — выберите эти отряды в игре.</div>
        </div>`);
      }
    }
    if (planner.warAdvice && planner.warAdvice.length) {
      parts.push('<div class="rmb-section-title" style="margin-top:6px">⚔ Войны: оценка по летописи</div>');
      for (const w of planner.warAdvice) {
        const bestTxt = w.best ? ` Лучшая из видимых целей: ${w.best.name} (${w.best.valueLabel}, перевес ×${fmt2(w.best.ratio)}, ${w.best.difficulty}).` : "";
        const line = w.avgDef != null
          ? `${w.name}: наша рать ≈${fmt1(planner.ourAttack)} против средней защиты ≈${fmt1(w.avgDef)} (боёв: ${w.battles}) → ${w.ratio >= 1 ? "перевес наш ×" + fmt2(w.ratio) + ", победа атаки ~" + Math.round(w.pAtt * 100) + "%" : "перевес врага ×" + fmt2(1 / w.ratio)}.${bestTxt} Оценка по прошлым боям, конкретная область может отличаться; для перехвата их похода ориентир — их средняя защита в атаке (см. карточку похода).`
          : `${w.name}: рать ≈${fmt1(w.army)} сотен, боёв в летописи пока нет — прогноз по этой державе недоступен.`;
        parts.push(`<div class="rmb-unit-why">${esc(line)}</div>`);
      }
    }
    if (planner.accuracy && planner.accuracy.total > 0) {
      const a = planner.accuracy;
      const pct = Math.round((a.correct / Math.max(1, a.total)) * 100);
      const brier = Number(a.brier);
      const calTxt = Number.isFinite(brier) ? ` · калибровка (Brier): <b>${esc(fmt2(brier))}</b> — ${brier < 0.15 ? "высокая" : brier < 0.25 ? "средняя" : "низкая"} точность вероятностей, средняя уверенность ${Math.round((Number(a.avgConfidence) || 0) * 100)}%` : "";
      parts.push(`<div class="rmb-adv-note">📐 Точность прогноза боёв: сбылось <b>${a.correct} из ${a.total}</b> (${pct}%)${calTxt}. Прогнозы записываются по замеченным атакам и сверяются с летописью.</div>`);
      if (a.checks && a.checks.length) {
        const lines = a.checks.slice(-5).reverse().map(c => `${c.ok ? "✅" : "❌"} ход ${c.day}: ${c.realm} → ${c.target} · прогноз «${c.pred ? "победа" : "поражение"}», факт «${c.actual ? "победа" : "поражение"}»`);
        parts.push(`<details class="rmb-units-all"><summary>Последние проверки прогнозов (${a.checks.length})</summary><div class="rmb-details">${lines.map(esc).join("\n")}</div></details>`);
      }
    } else {
      parts.push('<div class="rmb-legend">📐 Точность прогноза появится, когда замеченные атаки сверятся с исходами боёв в летописи.</div>');
    }
    return parts.join("");
  }

  function renderSiegesHtml(s) {
    if (!s) return "";
    const parts = ['<div class="rmb-section-title">🏰 Осады и приказы войску <span class="rmb-tiny">раунды · давление на укрепления · советы</span></div>'];
    if (!s.list.length) {
      parts.push('<div class="rmb-empty">Активных осад сейчас нет.</div>');
      return parts.join("");
    }
    const labels = { assault: "⚔ Штурм", hold: "🏰 Продолжать осаду", rest: "⛺ Отдых", retreat: "↩ Отступить" };
    for (const it of s.own) {
      const cur = labels[it.order] || it.order;
      const btns = ["assault", "hold", "rest", "retreat"].map(ch => `<button type="button" class="rmb-btn" data-rmb-act="siege" data-id="${esc(it.id)}" data-choice="${ch}">${labels[ch]}</button>`).join(" ");
      parts.push(`<div class="rmb-unit-card">
        <div class="rmb-unit-head"><span class="rmb-unit-name">Осада #${esc(it.id)} · ${esc(it.targetName)}</span><span class="rmb-badge war">наша осада</span><span class="rmb-unit-avail ok">раунд ${it.rounds}/3</span></div>
        <div class="rmb-unit-stats">Давление на укрепления: ${it.pressure}/2 · приказ: ${esc(cur)}${it.fort ? ` · острог ${it.fort}` : ""}${it.ratio != null ? ` · перевес ×${esc(fmt2(it.ratio))}` : ""}${it.retreating ? " · отступает" : ""}</div>
        <div class="rmb-unit-stats">${esc(it.advice)}</div>
        <div class="rmb-set-actions" style="margin-top:6px">${it.retreating ? "" : btns}</div>
      </div>`);
    }
    for (const it of s.defending) {
      const btn = it.breakout_pending ? '<span class="rmb-tag">Снятие осады уже назначено</span>' : `<button type="button" class="rmb-btn" data-rmb-act="siegebreak" data-id="${esc(it.id)}">Попытаться снять осаду · ⚡1 ОД</button>`;
      parts.push(`<div class="rmb-unit-card">
        <div class="rmb-unit-head"><span class="rmb-unit-name">Осада #${esc(it.id)} · ${esc(it.targetName)}</span><span class="rmb-badge warn">наша область под осадой</span><span class="rmb-unit-avail ok">раунд ${it.rounds}/3</span></div>
        <div class="rmb-unit-stats">Враг: ${esc(it.realmName)} · давление ${it.pressure}/2${it.ratio != null ? ` · наша рать к походу ×${esc(fmt2(it.ratio))}` : ""}</div>
        <div class="rmb-unit-stats">${esc(it.advice)}</div>
        <div class="rmb-set-actions" style="margin-top:6px">${btn}</div>
      </div>`);
    }
    if (s.other.length) {
      const lines = s.other.map(it => `${it.realmName} осаждает ${it.targetName} · раунд ${it.rounds}/3 · давление ${it.pressure}/2`);
      parts.push(`<details class="rmb-units-all"><summary>Чужие осады (${s.other.length})</summary><div class="rmb-details">${lines.map(esc).join("\n")}</div></details>`);
    }
    return parts.join("");
  }

  function renderThreatsHtml(th) {
    if (!th) return "";
    const parts = ['<div class="rmb-section-title">⚔ Угрозы и дипломатия <span class="rmb-tiny">кто сильнее, где граница, кто под ударом · с оценкой мобилизации</span></div>'];
    parts.push(`<div class="rmb-adv-note">Наша рать ≈${esc(fmt1(th.myArmy))} сотен · флот ${esc(fmt1(th.myFleet))} · атак на нас: ${th.attacksOnUs} · на союзников: ${th.allyUnderAttack} · чужих атак всего: ${th.attacksOnOthers}.<br>Наш ориентир мобилизации: до ~${esc(fmt1(th.ourRecruitHi))} сотен/ход (осторожно ~${esc(fmt1(th.ourRecruitLo))}) при чистом доходе ≈${esc(fmt1(th.ourBudget))} сер./ход и средней цене отряда; у врагов экономика оценена по видимым населению, разорению и инфраструктуре.</div>`);
    if (th.wars.length) {
      for (const w of th.wars) {
        const lvl = w.threatScore >= 2.5 ? "высокая" : w.threatScore >= 1.4 ? "средняя" : "низкая";
        const cls = w.threatScore >= 2.5 ? "war" : w.threatScore >= 1.4 ? "warn" : "uni";
        const facts = [];
        facts.push(`армия ≈${fmt1(w.army)} сотен${th.myArmy ? ` (${w.army > th.myArmy ? "больше" : "меньше"} нашей ≈${fmt1(th.myArmy)})` : ""}`);
        facts.push(`флот ${fmt1(w.fleet)} · областей ${fmt1(w.provs)}`);
        if (w.growth != null) facts.push(`рост армии за сутки: ${w.growth > 0 ? "+" : ""}${Math.round(w.growth * 100)}%`);
        if (w.borderCount) facts.push(`граничит с нами: ${w.borderCount} обл. (${w.borderNames.join(", ")})`);
        if (w.offensives) facts.push(`походов: ${w.offensives}${w.onUs ? `, на нас: ${w.onUs}` : ""}`);
        if (w.avgDef != null) facts.push(`средняя защита по летописи ≈${fmt1(w.avgDef)}${w.ratio != null ? ` → наша атака ×${fmt2(w.ratio)}` : ""}`);
        const canCatch = w.potential3Ratio > 1.1;
        facts.push(`население ≈${fmt1(w.pop)} тыс. · областей ${fmt1(w.provCount)} · разорение ≈${fmt1(w.avgDev)}% · тракты ${fmt1(w.trakt)} · верфи ${fmt1(w.shipyard)}`);
        facts.push(`оценка экономики: ≈${fmt1(w.budgetEst)} сер./ход (от нашего дохода ×${fmt2(w.econScale)})`);
        facts.push(`мобилизация: до ~${fmt1(w.recruitHi)} сотен/ход (осторожно ~${fmt1(w.recruitLo)}); через 3 хода потенциал ≈${fmt1(w.potential3)} сотен (×${fmt2(w.potential3Ratio)} к нашей рати)`);
        parts.push(`<div class="rmb-unit-card">
          <div class="rmb-unit-head"><span class="rmb-unit-name">${esc(w.name)}</span><span class="rmb-badge ${cls}">угроза: ${lvl}</span>${w.onUs ? '<span class="rmb-badge war">атакует нас</span>' : ""}${canCatch ? '<span class="rmb-badge warn">может догнать</span>' : ""}</div>
          <div class="rmb-unit-stats">${esc(facts.join(" · "))}</div>
          <div class="rmb-unit-why">Мобилизация — оценка по видимым данным (население, разорение, тракты/верфи) и нашему доходу как эталону; скрытые казна и постройки врага могут изменить цифру, а людской резерв и содержание армии не учтены.</div>
        </div>`);
      }
    } else parts.push('<div class="rmb-legend">Войн сейчас нет — внешних военных угроз не видно.</div>');
    if (th.allies.length) {
      parts.push(`<div class="rmb-legend">🤝 Союзники: ${th.allies.map(a => `${esc(a.name)} ≈${esc(fmt1(a.army))}${a.underAttack ? ` ⚠ под атакой (${a.underAttack})` : ""}`).join(" · ")}</div>`);
    }
    return parts.join("");
  }

  function renderFuturePlanHtml(fp) {
    if (!fp) return "";
    const parts = ['<div class="rmb-section-title">🗓 План на 3 хода <span class="rmb-tiny">прогноз по доходу и ОД; без событий, рынка и походов</span></div>'];
    parts.push(`<div class="rmb-adv-note">Сейчас ОД ${esc(fmt1(fp.apNow))}/${esc(fmt1(fp.apMax))} · восстановление +${esc(fmt1(fp.regen))} ОД/ход · ресурсы считаются по текущему балансу.</div>`);
    for (const d of fp.days) {
      const head = `<div class="rmb-unit-head"><span class="rmb-unit-name">Ход ${esc(d.day)}${d.n === 1 ? " · сейчас" : ` · через ${d.n - 1} х.`}</span><span class="rmb-badge uni">ОД ${esc(fmt1(d.apStart))} → ${esc(fmt1(d.apEnd))}</span></div>`;
      let body;
      if (!d.steps.length) body = '<div class="rmb-unit-why">Свободных действий по плану нет — копим ресурсы/ОД.</div>';
      else body = `<ol class="rmb-plan">${d.steps.map(s => `<li class="rmb-plan-item"><div class="rmb-plan-body"><b>${esc(s.desc)}</b><div class="rmb-plan-detail">${esc(s.costText)}${s.note ? " · " + esc(s.note) : ""}</div></div></li>`).join("")}</ol>`;
      parts.push(`<div class="rmb-unit-card">${head}${body}</div>`);
    }
    if (fp.pending) parts.push(`<div class="rmb-legend">Ещё целей в очереди: ${fp.pending} — перенесены за пределы трёх ходов.</div>`);
    return parts.join("");
  }

  function renderReconHtml(r) {
    if (!r) return "";
    const parts = [];
    parts.push('<div class="rmb-section-title">🕵 Разведка и дипломатия</div>');
    parts.push(`<div class="rmb-adv-wars">🏰 Наша рать: ≈${esc(fmt1(r.myArmy))} сотен</div>`);
    if (r.wars.length) {
      parts.push('<div class="rmb-section-title" style="margin-top:6px">⚔ Войны</div>');
      for (const x of r.wars) parts.push(`<div class="rmb-def-line">⚔ <b>${esc(x.name)}</b> · рать ≈${esc(fmt1(x.army))}${x.fleet ? ` · флот ${esc(fmt1(x.fleet))}` : ""}${r.myArmy ? ` · ${x.army > r.myArmy ? "сильнее нас по числу" : "слабее нас по числу"}` : ""}</div>`);
    } else parts.push('<div class="rmb-legend">Войн сейчас нет.</div>');
    if (r.allies.length) {
      parts.push('<div class="rmb-section-title" style="margin-top:6px">🤝 Союзники</div>');
      parts.push(`<div class="rmb-tags">${r.allies.map(x => `<span class="rmb-tag">${esc(x.name)} ≈${esc(fmt1(x.army))}</span>`).join("")}</div>`);
    }
    if (r.history && r.history.length) {
      parts.push('<div class="rmb-section-title" style="margin-top:6px">🗂 Замеченные чужие походы</div>');
      for (const h of r.history) {
        parts.push(`<div class="rmb-unit-why">Ход ${h.day}: <b>${esc(h.realm)}</b> → ${esc(h.target)} · ${esc(h.modeLabel || h.mode)} · ⚔${esc(fmt1(h.atk))}/🛡${esc(fmt1(h.def))}${h.mine ? " · ⚠ на нас" : ""}</div>`);
      }
    } else parts.push('<div class="rmb-legend">История чужих походов начнёт копиться по мере наблюдения.</div>');
    return parts.join("");
  }

  function renderUnitsHtml(m) {
    if (!m) return "";
    const parts = [];
    parts.push('<div class="rmb-section-title">👥 Кого нанять <span class="rmb-tiny">цена за 1 отряд · «до N» — по вашим запасам</span></div>');
    if (!m.picks.length) parts.push('<div class="rmb-empty">Сейчас не хватает ресурсов на наём — копите серебро, железо и дерево.</div>');
    for (const u of m.picks) {
      const role = unitRole(u);
      parts.push(`<div class="rmb-unit-card">
        <div class="rmb-unit-head"><span class="rmb-unit-name">${esc(u.name)}</span><span class="rmb-badge ${role.cls}">${esc(role.text)}</span><span class="rmb-unit-avail">до ${esc(fmt1(u.maxAff))} шт.</span></div>
        <div class="rmb-unit-stats">⚔ Натиск <b>${esc(fmt1(u.atk))}</b> · 🛡 Оборона <b>${esc(fmt1(u.def))}</b> · <span class="rmb-muted">${esc(fmtCost(u.cost))}</span></div>
        <div class="rmb-unit-why">${esc(unitWhy(u, m.comp))}</div>
      </div>`);
    }
    const all = m.avail.filter(u => u.maxAff > 0);
    if (all.length) {
      const lines = all.map(u => `${u.name} · ⚔${fmt1(u.atk)} / 🛡${fmt1(u.def)} · ${fmtCost(u.cost)} · до ${fmt1(u.maxAff)} шт.${u.isSupport ? " · поддержка" : ""}`);
      parts.push(`<details class="rmb-units-all"><summary>Все доступные отряды (${all.length})</summary><div class="rmb-details">${lines.map(esc).join("\n")}</div></details>`);
    }
    return parts.join("");
  }

  function verdictHtml(p, d, forecast) {
    if (forecast && forecast.ratio > 0) {
      const attacker = forecast.ratio >= 1;
      const txt = `Прогноз: перевес ${attacker ? "атакующего" : "защитника"} ×${fmt2(attacker ? forecast.ratio : 1 / forecast.ratio)} · победа атаки ~${Math.round(forecast.pAtt * 100)}%`;
      return `<div class="rmb-verdict ${attacker ? "atk" : "def"}">${esc(txt)}</div>`;
    }
    if (!(d && d.def != null && d.def > 0 && p.landCount > 0)) return "";
    const ratio = p.atk / d.def;
    const attacker = ratio >= 1;
    const txt = attacker ? `Перевес атакующего ×${fmt2(ratio)}` : `Перевес защитника ×${fmt2(1 / ratio)}`;
    return `<div class="rmb-verdict ${attacker ? "atk" : "def"}">${esc(txt)}</div>`;
  }

  function campaignHtml(data, g, c, insights) {
    const realm = (g.world.realms || []).find(r => r.id === c.realm) || null;
    const p = powerOf(data, g, c.units);
    const t = targetInfo(data, g, c);
    const isAttack = c.mode === "attack" || c.mode === "raid";
    const isReinf = c.mode === "reinforce";
    const mark = t.self && isAttack ? "⚠" : (t.self && isReinf ? "＋" : "");
    const rel = realm && realm.rel || "";
    const relTxt = relLabel(rel);
    const relCls = rel === "war" ? " war" : (rel === "alliance" ? " ally" : "");
    const modeTxt = `${MODE_LABEL[c.mode] || c.mode}${c.eta != null ? ` · ~${c.eta} х.` : ""}`;
    const cardCls = t.self && isAttack ? " ours" : (t.self && isReinf ? " ally" : "");
    const hasLand = p.landCount > 0;
    const rate = fortPerLevel(data);
    const sub = [];
    if (hasLand) { const kl = fmtKinds(p.kinds); if (kl) sub.push(kl); }
    if (p.navalCount) sub.push(`⛵ флот ${fmt1(p.navalCount)}: ⚔ ${fmt1(p.navalAtk)} / 🛡 ${fmt1(p.navalDef)}`);
    if (p.transportCount) sub.push(`🛒 обоз ${fmt1(p.transportCount)}: 🛡 ${fmt1(p.transportDef)}`);
    if (p.unknownCount) sub.push(`❓ особые: ${p.unknownNames.join(", ")}`);

    const ownerBadge = t.reb ? '<span class="rmb-badge reb">мятежники</span>' : (t.self ? '<span class="rmb-badge ours">наша область</span>' : `<span class="rmb-badge${t.rel === "alliance" ? " ally" : t.rel === "war" ? " war" : ""}">${esc(t.ownerName)}${relLabel(t.rel) ? ` · ${esc(relLabel(t.rel))}` : ""}</span>`);
    const fortBadge = t.fort ? `<span class="rmb-badge warn">🏯 острог ${t.fort} · +${Math.round(t.fort * rate * 100)}% к обороне</span>` : "";
    const featBadges = [];
    if (t.pop) featBadges.push(`<span class="rmb-badge">👥 ${esc(fmt1(t.pop))} тыс.</span>`);
    if (t.dev) featBadges.push(`<span class="rmb-badge warn">🔥 разорение ${esc(fmt1(t.dev))}%</span>`);
    if (t.bridge) featBadges.push(`<span class="rmb-badge">🌉 мост ${t.bridge}</span>`);
    if (t.shipyard) featBadges.push(`<span class="rmb-badge">⚓ верфь ${t.shipyard}</span>`);
    if (t.trakt) featBadges.push(`<span class="rmb-badge">🛣 тракт ${t.trakt}</span>`);
    if (t.special) featBadges.push(`<span class="rmb-badge">${esc(t.special)}</span>`);
    if (t.capital) featBadges.push('<span class="rmb-badge warn">столица</span>');

    const d = defenderEstimate(data, g, t);
    const forecast = isAttack ? forecastForAttack(data, g, c, p, t, insights) : null;
    if (forecast) recordForecast(g, c, t, forecast);
    let action = "";
    if (isAttack) {
      let defLine = "";
      if (d.kind === "reb") defLine = `🛡 Гарнизон: <b>${esc(fmt1(t.gar))} сотен</b> ополчения → оборона <b>≈${esc(fmt1(d.def))}</b>`;
      else if (d.kind === "self") defLine = `🛡 Ваша рать: <b>⚔ ${esc(fmt1(d.atk))} / 🛡 ${esc(fmt1(d.def))}</b>${t.fort ? ` <span class="rmb-muted">(с острогом)</span>` : ""}`;
      else defLine = `🛡 ${esc(d.line.replace(/^Защитники — /, ""))}`;
      const fcLine = forecast ? `<div class="rmb-def-line rmb-muted" style="margin-top:4px">🔮 Силы ≈ ${esc(fmt1(forecast.attPower))} против ${esc(fmt1(forecast.defPower))}${forecast.penaltyNote ? ` (${esc(forecast.penaltyNote.replace(/^ · /, ""))})` : ""} · потери: победитель ≈${Math.round(forecast.winnerLoss * 100)}%, проигравший ≈${Math.round(forecast.loserLoss * 100)}%</div>` : "";
      action = `<div class="rmb-defblock"><div class="rmb-def-line">${defLine}</div>${verdictHtml(p, d, forecast)}</div>${fcLine}`;
    } else if (isReinf) {
      const where = t.self ? "＋ Подкрепление в вашу область" : (t.reb ? "＋ Усиление мятежников" : `＋ Подкрепление державе ${esc(t.ownerName)}`);
      action = `<div class="rmb-inline-alert${t.self ? " green" : ""}">${where}</div>`;
    } else {
      action = `<div class="rmb-def-line rmb-muted">🛡 ${esc(d.line)}</div>`;
    }

    const mineRealm = g.me && g.me.realm ? g.me.realm.id : null;
    const enemyMarching = c.realm !== mineRealm && realm && realm.rel === "war" && c.status === "marching" && !c.retreating;
    const apNow = Number(g.me && g.me.realm && g.me.realm.ap) || 0;
    const interceptBtn = enemyMarching ? `<div class="rmb-adv-note">🛡 <b>Перехват:</b> враг идёт ${c.use_water ? "морем" : "по суше"}${c.eta != null ? `, ~${c.eta} х. до цели` : ""}. Перехват стоит ⚡1 ОД${apNow < 1 ? " (сейчас ОД не хватает)" : ""}. <button type="button" class="rmb-act-btn" data-rmb-act="intercept" data-id="${esc(c.id)}">Перехватить в пути</button></div>` : "";
    const det = [];
    det.push(`Состав: ${fmtUnits(data, g, c.units)}`);
    if (sub.length) det.push(`Отряды: ${sub.join(" · ")}`);
    const rNames = (c.path || []).map(id => provName(data, id));
    if (rNames.length) det.push(`Маршрут: ${rNames.join(" → ")}${c.eta != null ? ` · осталось ~${c.eta} х.` : ""}${c.use_water ? " · по воде" : " · по суше"}`);
    const rline = [`Держава: ${realm ? realm.name : c.realm}${relTxt ? ` [${relTxt}]` : ""}`];
    if (realm && realm.army != null) rline.push(`рать ≈${fmt1(realm.army)} сотен (оценка)`);
    if (realm && realm.fleet != null) rline.push(`флот ${fmt1(realm.fleet)}`);
    if (realm && realm.transport != null) rline.push(`обоз ${fmt1(realm.transport)}`);
    det.push(rline.join(" · "));
    const featDet = provinceFeatures(t).join(" · ");
    det.push(`Цель: ${t.name} · ${t.reb ? "мятежники" : (t.self ? "наша область" : `держава ${t.ownerName}${relLabel(t.rel) ? ` [${relLabel(t.rel)}]` : ""}`)} · ${t.terrain} · ${t.fort ? `острог ${t.fort} (+${Math.round(t.fort * rate * 100)}% к обороне)` : "острог 0"}${featDet ? ` · ${featDet}` : ""}`);
    det.push(d.line);
    if (isAttack && d.def != null && d.def > 0 && p.landCount > 0) det.push(`Оценка боя (база, без бонусов и местного ополчения): натиск ${fmt1(p.atk)} против обороны ${fmt1(d.def)}`);
    if (forecast) {
      det.push(`Прогноз боя (по летописи, боёв для оценки атаки: ${forecast.sample}${forecast.defSample ? `, защиты: ${forecast.defSample}` : ""}; множитель атаки ×${fmt2(forecast.attMult)}${forecast.penaltyNote}): сила атаки ≈ ${fmt1(forecast.attPower)} против защиты ≈ ${fmt1(forecast.defPower)} (${forecast.defNote})`);
      det.push(`Ожидаемые потери (по истории боёв): победитель ≈ ${Math.round(forecast.winnerLoss * 100)}%, проигравший ≈ ${Math.round(forecast.loserLoss * 100)}% рати`);
    }
    if (isAttack && insights && p.landCount > 0) {
      const r = g.me && g.me.army_rating;
      const edefHist = insights.byDef && insights.byDef[c.realm];
      const edefMult = edefHist && edefHist.length ? avgNum(edefHist) : insights.avgDef;
      const eDef = p.def * edefMult;
      if (r && eDef > 0) {
        const ir = Number(r.attack) / eDef;
        det.push(`Оценка перехвата (если он доступен): наш натиск ≈ ${fmt1(r.attack)} против обороны похода ≈ ${fmt1(eDef)} → ${ir >= 1 ? "перевес наш ×" + fmt2(ir) : "перевес похода ×" + fmt2(1 / ir)}`);
      }
    }
    if (isReinf && t.self) {
      const r = g.me && g.me.army_rating;
      if (r) det.push(`Ваша рать: ⚔ ${fmt1(r.attack)} / 🛡 ${fmt1(r.defense)}`);
    }

    return `<div class="rmb-card${cardCls}">
  <div class="rmb-row">
    ${mark ? `<span class="rmb-mark">${mark}</span>` : ""}
    <span class="rmb-name">${esc(realm ? realm.name : c.realm)}</span>
    ${relTxt ? `<span class="rmb-badge${relCls}">${esc(relTxt)}</span>` : ""}
    <span class="rmb-arrow">→</span>
    <span class="rmb-name">${esc(t.name)}</span>
    <span class="rmb-badge mode">${esc(modeTxt)}</span>
  </div>
  <div class="rmb-stats">
    <div class="rmb-kv"><b>${hasLand ? esc(fmt1(p.atk)) : "—"}</b><span>⚔ Натиск</span></div>
    <div class="rmb-kv"><b>${hasLand ? esc(fmt1(p.def)) : "—"}</b><span>🛡 Оборона</span></div>
    <div class="rmb-kv"><b>${esc(fmt1(p.totalCount))}</b><span>Отрядов</span></div>
  </div>
  <div class="rmb-target">${ownerBadge} <span class="rmb-badge">${esc(t.terrain)}</span>${fortBadge ? ` ${fortBadge}` : ""}${featBadges.length ? " " + featBadges.join(" ") : ""}</div>
  ${action}
  ${interceptBtn}
  <details>
    <summary>Подробнее</summary>
    <div class="rmb-details">${det.map(esc).join("\n")}</div>
  </details>
</div>`;
  }

  const sig = c => JSON.stringify([c.units, c.eta, c.status, c.target, c.mode]);

  async function runAutoBuy(data, g) {
    try {
      if (!CFG.execute || !CFG.autoBuyEnabled) return;
      const s = getSettings();
      const me = g.me;
      if (!me || !me.realm) return;
      const res = me.realm.res || {};
      const mkt = me.market || {};
      const rem = me.commerce && me.commerce.market_remaining || {};
      const target = Number(s.grainTarget) || 200;
      const maxPrice = Number(s.autoBuyPrice) || 2;
      const stock = Number(res.grain) || 0;
      if (stock >= target) return;
      const left = rem.grain ? Number(rem.grain.buy) : 0;
      if (!(left > 0)) return;
      const price = Number(mkt.grain && mkt.grain.buy) || 0;
      if (!(price > 0) || price > maxPrice) return;
      const want = Math.ceil(target - stock);
      const qty = Math.min(want, left, Math.floor((Number(res.silver) || 0) / price));
      if (!(qty > 0)) return;
      const key = `${g.day}:grain:${qty}`;
      if (st.done.has(key)) return;
      const qr = await fetch("/api/commerce/quote", { method: "POST", headers, body: JSON.stringify({ res: "grain", side: "buy", amount: qty }) });
      const qd = await qr.json();
      if (!qd.ok || !qd.quote) { log("АВТО: не удалось получить цену зерна: " + (qd.msg || "ошибка")); return; }
      const q = qd.quote;
      const unit = Number(q.total) / Math.max(1, Number(q.amount));
      if (!(unit <= maxPrice)) { log(`АВТО: цена зерна ${unit.toFixed(2)} выше лимита ${maxPrice} — пропускаю`); st.done.add(key); return; }
      log(`АВТО: покупка зерна ×${q.amount} по ${unit.toFixed(2)} сер. (запас ${fmt1(stock)} → цель ${target})`);
      const ad = await doGameAction("market", { res: "grain", side: "buy", amount: q.amount, quote_id: q.quote_id, confirm: true });
      log(ad.ok ? "АВТО: " + (ad.msg || "зерно куплено") : "АВТО отказ: " + (ad.msg || "ошибка"));
      st.done.add(key);
      if (ad.ok) setTimeout(() => tick(), 1200);
    } catch (e) {
      log("АВТО: ошибка " + (e.message || e));
    }
  }

  async function tick() {
    try {
      const data = await loadStatic();
      const g = await getState();
      st.lastG = g;
      updateMktHistory(g);
      updateDayHistory(g);
      updateEconHistory(g);
      updateRealmHistory(g);
      if (!st.chronicle || Date.now() - (st.chronoAt || 0) > 60000) {
        const ch = await getChronicle();
        if (ch) { st.chronicle = ch; st.chronoAt = Date.now(); }
      }
      st.insights = battleInsights(st.chronicle && st.chronicle.battles || []);
      checkForecastAccuracy();
      const me = g.me && g.me.realm ? g.me.realm.id : null;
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
      st.currentCount = foreign.length;
      updateCampaignHistory(data, g, foreign);
      runAlerts(data, g, foreign);
      const sm = summaryModel(data, g);
      st.summaryHtml = renderSummaryHtml(sm);
      let adv = null;
      try { adv = advisorModel(data, g, sm, st.style); } catch (e) { adv = null; log("Советник: " + (e.message || e)); }
      st.advModel = adv;
      st.advisorHtml = adv ? renderAdvisorHtml(adv) : "";
      st.economyHtml = adv ? renderEconomyHtml(adv) : "";
      st.equipmentHtml = adv ? renderEquipmentHtml(adv) : "";
      st.unitsHtml = adv ? renderUnitsHtml(adv) : "";
      st.buildingsHtml = adv ? renderBuildingsHtml(adv) : "";
      st.techsHtml = adv ? renderTechsHtml(adv) : "";
      let pl = null, rc = null;
      try { pl = plannerModel(data, g, st.insights); } catch (e) { pl = null; log("Планировщик: " + (e.message || e)); }
      try { rc = reconModel(data, g); } catch (e) { rc = null; }
      st.planner = pl; st.recon = rc;
      st.plannerHtml = pl ? renderPlannerHtml(pl) : "";
      st.reconHtml = rc ? renderReconHtml(rc) : "";
      let sg = null, th = null, fp = null;
      try { sg = siegeModel(data, g, st.insights); } catch (e) { sg = null; log("Осады: " + (e.message || e)); }
      try { th = threatModel(data, g, foreign, st.insights); } catch (e) { th = null; log("Угрозы: " + (e.message || e)); }
      try { fp = futurePlanModel(data, g, adv, pl); } catch (e) { fp = null; log("План на ходы: " + (e.message || e)); }
      st.siegeModel = sg; st.threatModel = th; st.futureModel = fp;
      st.siegesHtml = sg ? renderSiegesHtml(sg) : "";
      st.threatsHtml = th ? renderThreatsHtml(th) : "";
      st.futureHtml = fp ? renderFuturePlanHtml(fp) : "";
      st.cardsHtml = foreign.map(c => campaignHtml(data, g, c, st.insights)).join("");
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
    st.ui.status.textContent = `Ход ${st.lastDay ?? "?"} · походов: ${st.currentCount} · ${st.lastTick ?? "—"}`;
    if (st.ui.advisor) st.ui.advisor.innerHTML = st.advisorHtml || "";
    if (st.ui.economy) st.ui.economy.innerHTML = st.economyHtml || "";
    if (st.ui.units) st.ui.units.innerHTML = st.unitsHtml || "";
    if (st.ui.equipment) st.ui.equipment.innerHTML = st.equipmentHtml || "";
    if (st.ui.summary) st.ui.summary.innerHTML = st.summaryHtml || '<div class="rmb-empty">Расчёт…</div>';
    if (st.ui.buildings) st.ui.buildings.innerHTML = st.buildingsHtml || "";
    if (st.ui.techs) st.ui.techs.innerHTML = st.techsHtml || "";
    if (st.ui.planner) st.ui.planner.innerHTML = st.plannerHtml || "";
    if (st.ui.recon) st.ui.recon.innerHTML = st.reconHtml || "";
    if (st.ui.threats) st.ui.threats.innerHTML = st.threatsHtml || "";
    if (st.ui.sieges) st.ui.sieges.innerHTML = st.siegesHtml || "";
    if (st.ui.future) st.ui.future.innerHTML = st.futureHtml || "";
    if (st.ui.list) {
      const head = `<div class="rmb-section-title">🚩 Чужие походы <span class="rmb-tiny">${st.currentCount ? `${st.currentCount} на радаре` : ""}</span></div>`;
      const body = st.cardsHtml || '<div class="rmb-empty">Чужих походов сейчас нет — можно спокойно заниматься хозяйством 🌿</div>';
      st.ui.list.innerHTML = head + body + '<div class="rmb-foot">Цифры «база» — по уставным натиску и обороне отрядов. Прогноз — по истории боёв из летописи. Полная раскладка — в «Подробнее».</div>';
    }
    st.ui.toggle.textContent = st.timer ? "⏸ Пауза" : "▶ Запустить";
  }

  function renderLogs() {
    if (!st.ui) return;
    st.ui.logs.textContent = st.logs.slice(-40).join("\n");
    st.ui.logs.scrollTop = st.ui.logs.scrollHeight;
  }

  function downloadFile(name, text, mime) {
    try {
      const blob = new Blob([text], { type: mime || "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { try { a.remove(); URL.revokeObjectURL(url); } catch (e) {} }, 1500);
      log("Экспорт: " + name);
      return true;
    } catch (e) {
      log("Экспорт не удался: " + (e.message || e));
      return false;
    }
  }

  function buildSummaryText() {
    const g = st.lastG;
    const adv = st.advModel;
    const lines = ["Русь. Время Орды — сводка монитора"];
    if (!g || !g.me || !g.me.realm) return lines.concat(["Данных состояния пока нет."]).join("\n");
    const res = g.me.realm.res || {};
    const cal = g.calendar || {};
    lines.push(`Ход ${g.day}${g.date ? " · " + g.date : ""}${g.season ? " · " + g.season : ""}${cal.forecast ? ` · прогноз следующей зимы: ${cal.forecast}` : ""}`);
    lines.push(`Ресурсы: серебро ${fmt1(res.silver)}, зерно ${fmt1(res.grain)}, дерево ${fmt1(res.wood)}, железо ${fmt1(res.iron)}, камень ${fmt1(res.stone)}, люди ${fmt1(g.me.manpower)}, ОД ${fmt1(g.me.realm.ap)}`);
    if (adv) {
      if (adv.economy && adv.economy.nets) lines.push("Балансы: " + adv.economy.nets.map(n => `${RES_LABEL[n.r] || n.r} ${n.v > 0 ? "+" : ""}${fmt1(n.v)}`).join(", "));
      if (adv.economy && adv.economy.grainDays != null) lines.push(`Запаса зерна хватит примерно на ${fmt1(adv.economy.grainDays)} х. (баланс ${fmt1(adv.economy.netGrain)}/ход)`);
      lines.push("", "План «Совета»:");
      if (adv.plan && adv.plan.length) adv.plan.forEach((s, i) => lines.push(`  ${i + 1}. ${stepDescribe(s)} (${stepCostText(s)})`));
      else lines.push("  (план пуст)");
      if (adv.economy && adv.economy.planSilver > 0) lines.push(`  Серебро: план тратит ≈${fmt1(adv.economy.planSilver)}, останется ≈${fmt1(adv.economy.silverAfterPlan)}`);
      if (adv.warnings && adv.warnings.length) { lines.push("", "Предупреждения:"); adv.warnings.forEach(w => lines.push("  - " + w)); }
      if (adv.risks && adv.risks.length) { lines.push("", "Риски:"); adv.risks.forEach(r => lines.push(`  - ${r.tone === "red" ? "[!] " : ""}${r.text}`)); }
      if (adv.market && adv.market.prices) {
        lines.push("", "Рынок:");
        adv.market.prices.forEach(p => lines.push(`  ${p.name}: купить ${fmt2(p.buy)}, продать ${fmt2(p.sell)}${p.leftBuy != null ? `, лимит закупки ${fmt1(p.leftBuy)}` : ""}`));
      }
    }
    const acc = st.accuracy;
    if (acc && acc.total > 0) lines.push("", `Точность прогноза боёв: ${acc.correct} из ${acc.total} (${Math.round((acc.correct / acc.total) * 100)}%)`);
    lines.push("", `Сформировано: ${new Date().toLocaleString("ru-RU")}`);
    return lines.join("\n");
  }

  function buildHistoryCsv() {
    const days = st.econHistory && st.econHistory.days || {};
    const keys = Object.keys(days).map(Number).sort((a, b) => a - b);
    const rows = [["day", "army", "silver", "grain", "netGrain", "power", "attack", "defense", "grainPrice"].join(";")];
    for (const d of keys) {
      const h = days[d] || {};
      rows.push([d, h.army || 0, h.silver || 0, h.grain || 0, h.netGrain || 0, h.power || 0, h.attack || 0, h.defense || 0, h.grainPrice || 0].join(";"));
    }
    return "\uFEFF" + rows.join("\r\n");
  }

  function askConfirm(text) {
    return new Promise(resolve => {
      try {
        if (tg && tg.showConfirm) { tg.showConfirm(text, ok => resolve(!!ok)); return; }
      } catch (e) {}
      try { resolve(window.confirm(text)); } catch (e) { resolve(false); }
    });
  }

  async function doGameAction(action, params) {
    const r = await fetch("/api/action", { method: "POST", headers, body: JSON.stringify({ action, params }) });
    let j = null;
    try { j = await r.json(); } catch (e) {}
    if (!j) return { ok: false, msg: "HTTP " + r.status };
    return j;
  }

  function stepDescribe(stp) {
    if (!stp) return "";
    if (stp.type === "equip") return `Улучшить снаряжение «${stp.e.name}» до ур. ${stp.e.nextLevel}`;
    if (stp.type === "unit") return `Нанять ${stp.u.name} ×${stp.qty}`;
    if (stp.type === "build") return `Построить «${stp.b.name}» до ур. ${stp.b.nextLvl} в области ${stp.b.pname}`;
    if (stp.type === "tech") return `Исследовать «${stp.t.name}»`;
    if (stp.type === "buy") return `Купить ${RES_LABEL[stp.res] || stp.res} ×${stp.qty}`;
    return "";
  }

  function stepCostObj(stp) {
    if (!stp) return {};
    if (stp.type === "equip") return stp.e.cost || {};
    if (stp.type === "unit") return scaledCost(stp.u.cost, stp.qty);
    if (stp.type === "build") return stp.b.cost || {};
    if (stp.type === "tech") return stp.t.cost || {};
    if (stp.type === "buy") return stp.cost || {};
    return {};
  }

  function stepCostText(stp) {
    if (!stp) return "";
    if (stp.type === "buy") return "≈ " + fmtCost(stp.cost);
    return fmtCost(stepCostObj(stp));
  }

  async function executeBuy(res, qty) {
    if (st.busy) return;
    try {
      const qr = await fetch("/api/commerce/quote", { method: "POST", headers, body: JSON.stringify({ res, side: "buy", amount: qty }) });
      const qd = await qr.json();
      if (!qd.ok || !qd.quote) { log("Покупка: " + (qd.msg || "не удалось получить цену")); return; }
      const q = qd.quote;
      const ok = await askConfirm(`Купить ${q.amount} ${RES_LABEL[res] || res} за ${fmt1(q.total)} сер.?`);
      if (!ok) return;
      st.busy = true;
      const ad = await doGameAction("market", { res, side: "buy", amount: q.amount, quote_id: q.quote_id, confirm: true });
      log(ad.ok ? "Куплено: " + (ad.msg || `${q.amount} ${RES_LABEL[res] || res}`) : "Покупка не вышла: " + (ad.msg || "ошибка"));
    } catch (e) {
      log("Ошибка покупки: " + (e.message || e));
    } finally {
      st.busy = false;
      await tick();
    }
  }

  async function executePlanStep(idx) {
    if (st.busy) return;
    const adv = st.advModel;
    const stp = adv && adv.plan ? adv.plan[idx] : null;
    if (!stp) return;
    if (stp.type === "buy") return executeBuy(stp.res, stp.qty);
    const msg = `Выполнить шаг: ${stepDescribe(stp)}?\nСтоимость: ${stepCostText(stp)} · 1 ОД.\nБудут списаны ресурсы и очки действия.`;
    const ok = await askConfirm(msg);
    if (!ok) return;
    st.busy = true;
    let res = null;
    try {
      if (stp.type === "equip") res = await doGameAction("equipment", { branch: stp.e.key, expected_level: stp.e.level });
      else if (stp.type === "unit") res = await doGameAction("recruit", { unit: stp.u.k, count: stp.qty });
      else if (stp.type === "build") res = await doGameAction("build", { province: stp.b.pid, building: stp.b.key });
      else if (stp.type === "tech") res = await doGameAction("research", { tech: stp.t.k });
      if (res && res.ok) log("ВЫПОЛНЕНО: " + (res.msg || stepDescribe(stp)));
      else log("Не вышло: " + ((res && res.msg) || "ошибка"));
    } catch (e) {
      log("Ошибка действия: " + (e.message || e));
    } finally {
      st.busy = false;
      await tick();
    }
  }

  async function executeWholePlan() {
    if (st.busy) return;
    const adv = st.advModel;
    const plan = adv && adv.plan || [];
    if (!plan.length) { log("План пуст — выполнять нечего"); return; }
    const costs = {};
    for (const stp of plan) {
      let c = {};
      if (stp.type === "equip") c = stp.e.cost;
      else if (stp.type === "unit") c = scaledCost(stp.u.cost, stp.qty);
      else if (stp.type === "build") c = stp.b.cost;
      else if (stp.type === "tech") c = stp.t.cost;
      else if (stp.type === "buy") c = stp.cost;
      for (const [r, v] of Object.entries(c || {})) costs[r] = (costs[r] || 0) + (Number(v) || 0);
    }
    const lines = plan.map((stp, i) => `${i + 1}) ${stepDescribe(stp)}`).join("\n");
    const stepWord = plan.length === 1 ? "шаг" : (plan.length < 5 ? "шага" : "шагов");
    const ok = await askConfirm(`Выполнить весь план (${plan.length} ${stepWord}, ${plan.length} ОД)?\n${lines}\n\nИтого спишется: ${fmtCost(costs)}\nШаги будут выполнены по очереди; при первой ошибке выполнение остановится. Продолжить?`);
    if (!ok) return;
    st.busy = true;
    const report = [];
    try {
      for (let i = 0; i < plan.length; i++) {
        const stp = plan[i];
        let res = null;
        try {
          if (stp.type === "buy") {
            const qr = await fetch("/api/commerce/quote", { method: "POST", headers, body: JSON.stringify({ res: stp.res, side: "buy", amount: stp.qty }) });
            const qd = await qr.json();
            if (qd.ok && qd.quote) res = await doGameAction("market", { res: stp.res, side: "buy", amount: qd.quote.amount, quote_id: qd.quote.quote_id, confirm: true });
            else res = { ok: false, msg: qd.msg || "нет цены" };
          } else if (stp.type === "equip") res = await doGameAction("equipment", { branch: stp.e.key, expected_level: stp.e.level });
          else if (stp.type === "unit") res = await doGameAction("recruit", { unit: stp.u.k, count: stp.qty });
          else if (stp.type === "build") res = await doGameAction("build", { province: stp.b.pid, building: stp.b.key });
          else if (stp.type === "tech") res = await doGameAction("research", { tech: stp.t.k });
        } catch (e) { res = { ok: false, msg: e.message || String(e) }; }
        const okStep = !!(res && res.ok);
        report.push(`${okStep ? "✅" : "❌"} ${stepDescribe(stp)}${okStep ? "" : ": " + ((res && res.msg) || "ошибка")}`);
        if (!okStep) break;
      }
    } finally {
      st.busy = false;
    }
    for (const line of report) log("ПЛАН: " + line);
    await tick();
  }

  async function executeIntercept(id) {
    if (st.busy) return;
    const g = st.lastG;
    const c = g && g.world && g.world.campaigns ? g.world.campaigns.find(x => String(x.id) === String(id)) : null;
    if (!c) { log("Поход уже завершён"); return; }
    const realm = (g.world.realms || []).find(r => r.id === c.realm);
    const ok = await askConfirm(`Перехватить поход #${c.id} (${realm ? realm.name : c.realm} → ${provName(st.staticData || {}, c.target)})? В бой пойдёт вся доступная рать. Стоимость: 1 ОД.`);
    if (!ok) return;
    st.busy = true;
    try {
      const res = await doGameAction("intercept", { campaign_id: Number(c.id), units: g.me.realm.army || {} });
      log(res && res.ok ? "Перехват: " + (res.msg || "отправлен") : "Перехват не вышел: " + ((res && res.msg) || "ошибка"));
    } catch (e) {
      log("Ошибка перехвата: " + (e.message || e));
    } finally {
      st.busy = false;
      await tick();
    }
  }

  async function executeSiegeOrder(id, choice) {
    if (st.busy) return;
    const g = st.lastG;
    const c = g && g.world && g.world.campaigns ? g.world.campaigns.find(x => String(x.id) === String(id)) : null;
    if (!c) { log("Осада уже завершена"); return; }
    const labels = { assault: "⚔ Штурм", hold: "🏰 Продолжать осаду", rest: "⛺ Отдых", retreat: "↩ Отступить" };
    if (!labels[choice]) return;
    const ok = await askConfirm(`Отдать приказ войску #${c.id} (${provName(st.staticData || {}, c.target)}): «${labels[choice]}»?`);
    if (!ok) return;
    st.busy = true;
    try {
      const res = await doGameAction("siege_order", { campaign_id: Number(c.id), expected_day: Number(g.day), confirm: true, choice });
      log(res && res.ok ? `Приказ отдан: ${labels[choice]}${res.msg ? " — " + res.msg : ""}` : "Приказ не прошёл: " + ((res && res.msg) || "ошибка"));
    } catch (e) {
      log("Ошибка приказа: " + (e.message || e));
    } finally {
      st.busy = false;
      await tick();
    }
  }

  async function executeSiegeBreak(id) {
    if (st.busy) return;
    const g = st.lastG;
    const c = g && g.world && g.world.campaigns ? g.world.campaigns.find(x => String(x.id) === String(id)) : null;
    if (!c) { log("Осада уже завершена"); return; }
    const ok = await askConfirm("Попытаться снять осаду? Свободные сухопутные отряды попробуют отбить врага на следующем ходу. Цена 1 ОД.");
    if (!ok) return;
    st.busy = true;
    try {
      const res = await doGameAction("siege_breakout", { campaign_id: Number(c.id), expected_day: Number(g.day), confirm: true });
      log(res && res.ok ? "Снятие осады: " + (res.msg || "назначено") : "Снять осаду не вышло: " + ((res && res.msg) || "ошибка"));
    } catch (e) {
      log("Ошибка снятия осады: " + (e.message || e));
    } finally {
      st.busy = false;
      await tick();
    }
  }

  async function executeDeficitBuys() {
    if (st.busy) return;
    const m = st.advModel;
    const buys = m && m.deficitBuys || [];
    if (!buys.length) { log("Докупать дефицит сейчас нечего"); return; }
    const g = st.lastG;
    const apNow = Number(g && g.me && g.me.realm && g.me.realm.ap) || 0;
    if (apNow + 1e-9 < buys.length) {
      log(`Не хватает ОД для докупки: нужно ${buys.length}, сейчас ${fmt1(apNow)} — попробуйте после восстановления ОД`);
      return;
    }
    const lines = buys.map(b => `• ${b.name} ×${fmt1(b.qty)} по ${fmt2(b.price)} сер. = ${fmt1(b.cost)} сер.`).join("\n");
    const ok = await askConfirm(`Докупить дефицит по рынку?\n${lines}\n\nИтого ≈ ${fmt1(m.deficitTotal)} сер. · ${buys.length} ОД. Покупки идут по очереди; при ошибке — остановка.`);
    if (!ok) return;
    st.busy = true;
    let done = 0;
    try {
      for (const b of buys) {
        const qr = await fetch("/api/commerce/quote", { method: "POST", headers, body: JSON.stringify({ res: b.res, side: "buy", amount: b.qty }) });
        const qd = await qr.json();
        if (!qd.ok || !qd.quote) { log("Докупить: не удалось получить цену — " + (qd.msg || "ошибка")); break; }
        const q = qd.quote;
        const ad = await doGameAction("market", { res: b.res, side: "buy", amount: q.amount, quote_id: q.quote_id, confirm: true });
        if (ad && ad.ok) { done++; log(`ДОКУПЛЕНО: ${ad.msg || (b.name + " ×" + fmt1(q.amount))}`); }
        else { log("Докупить не вышло: " + ((ad && ad.msg) || "ошибка")); break; }
        await sleep(250);
      }
      if (done === buys.length) log(`Докупка дефицита выполнена: ${done}/${buys.length}`);
    } catch (e) {
      log("Ошибка докупки: " + (e.message || e));
    } finally {
      st.busy = false;
      await tick();
    }
  }

  function setTab(tab) {
    st.tab = tab;
    saveLSStr("rmb-tab", tab);
    if (st.ui && st.ui.panels) {
      for (const [k, el] of Object.entries(st.ui.panels)) el.classList.toggle("on", k === tab);
      if (st.ui.tabBtns) for (const b of st.ui.tabBtns) b.classList.toggle("on", b.getAttribute("data-rmb-tab") === tab);
      if (st.ui.body) st.ui.body.scrollTop = 0;
    }
  }

  function setStyle(style) {
    st.style = ["balanced", "defense", "attack", "economy"].includes(style) ? style : "balanced";
    saveLSStr("rmb-style", st.style);
    tick();
  }

  function onUiClick(ev) {
    const target = ev.target;
    if (!target || !target.closest) return;
    const tabBtn = target.closest("[data-rmb-tab]");
    if (tabBtn) { setTab(tabBtn.getAttribute("data-rmb-tab")); return; }
    const styleBtn = target.closest("[data-rmb-style]");
    if (styleBtn) { setStyle(styleBtn.getAttribute("data-rmb-style")); return; }
    const actBtn = target.closest("[data-rmb-act]");
    if (actBtn) {
      if (actBtn.disabled || st.busy) return;
      const act = actBtn.getAttribute("data-rmb-act");
      if (act === "plan") executePlanStep(Number(actBtn.getAttribute("data-step")));
      else if (act === "all") executeWholePlan();
      else if (act === "buy") executeBuy(actBtn.getAttribute("data-res"), Number(actBtn.getAttribute("data-qty")));
      else if (act === "intercept") executeIntercept(actBtn.getAttribute("data-id"));
      else if (act === "siege") executeSiegeOrder(actBtn.getAttribute("data-id"), actBtn.getAttribute("data-choice"));
      else if (act === "siegebreak") executeSiegeBreak(actBtn.getAttribute("data-id"));
      else if (act === "deficits") executeDeficitBuys();
    }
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

  const CSS = `
#rmb-root{position:fixed;inset:0;z-index:2147483647;font:13px/1.4 system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#2b1d10;background:#fffdf5}
#rmb-panel{display:flex;flex-direction:column;width:100%;height:100%;background:#fffdf5;overflow:hidden}
.rmb-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 14px;background:#3c2414;color:#fdf6e3;flex:0 0 auto}
.rmb-title{font-weight:700;font-size:14px;white-space:nowrap}
.rmb-chip{font-size:11px;background:rgba(255,255,255,.16);border-radius:999px;padding:2px 8px;white-space:nowrap}
.rmb-body{flex:1 1 auto;padding:12px 14px 14px;display:flex;flex-direction:column;gap:12px;overflow-y:auto;-webkit-overflow-scrolling:touch;max-height:none}
.rmb-section-title{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:#8a7350;margin-bottom:4px}
.rmb-tiny{font-weight:400;text-transform:none;letter-spacing:0;color:#a08a66;font-size:10.5px}
.rmb-army{display:flex;gap:6px}
.rmb-stat{flex:1;background:#f6ecd4;border:1px solid #e2d3b0;border-radius:10px;padding:6px 4px 5px;text-align:center}
.rmb-stat b{display:block;font-size:17px;line-height:1.15}
.rmb-stat span{font-size:10px;color:#6b5b45;text-transform:uppercase;letter-spacing:.02em}
.rmb-tags{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
.rmb-overview{margin-top:0}
.rmb-tag{font-size:11px;background:#f1e7d2;border-radius:6px;padding:2px 6px;color:#5a4a36;white-space:nowrap}
.rmb-tag.warn{background:#f6dcd6;color:#8a2f1f}
.rmb-legend{font-size:11.5px;color:#7a684d;margin-top:4px}
.rmb-alert{border-radius:10px;padding:7px 9px;font-size:12.5px;font-weight:600}
.rmb-alert.red{background:#fbe1db;border:1px solid #e0a394;color:#8a2f1f}
.rmb-alert.green{background:#e3efd9;border:1px solid #b5cfa2;color:#2f5a1f}
.rmb-alert.neutral{background:#f1e9d8;border:1px solid #e0d2b4;color:#5a4a36;font-weight:500}
.rmb-alert-sub{font-weight:400;font-size:11.5px;margin-top:2px;opacity:.9}
.rmb-card{background:#fff;border:1px solid #e3d6bb;border-radius:12px;padding:8px 10px 7px;margin-bottom:8px}
.rmb-card:last-of-type{margin-bottom:0}
.rmb-card.ours{border-color:#d9a08f;background:#fff8f5}
.rmb-card.ally{border-color:#b7cfa4;background:#f9fdf5}
.rmb-row{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.rmb-mark{font-size:14px;line-height:1}
.rmb-name{font-weight:700;font-size:13px}
.rmb-arrow{color:#8a7350}
.rmb-badge{font-size:10.5px;padding:1px 6px;border-radius:999px;background:#efe5cf;color:#5a4a36;white-space:nowrap}
.rmb-badge.war{background:#f6d7cf;color:#8a2f1f;font-weight:600}
.rmb-badge.ally{background:#dcecd0;color:#2f5a1f;font-weight:600}
.rmb-badge.reb{background:#f0e6d2;color:#6b5b45}
.rmb-badge.ours{background:#8a2f1f;color:#fff;font-weight:700}
.rmb-badge.warn{background:#f6e4c2;color:#7a5210}
.rmb-badge.mode{background:#3c2414;color:#fdf6e3}
.rmb-stats{display:flex;gap:6px;margin-top:6px}
.rmb-kv{flex:1;background:#faf5e8;border-radius:8px;padding:5px 4px 4px;text-align:center}
.rmb-kv span{display:block;font-size:10px;color:#6b5b45;text-transform:uppercase;letter-spacing:.02em}
.rmb-kv b{display:block;font-size:16px;line-height:1.15;color:#2b1d10}
.rmb-target{font-size:11.5px;color:#6b5b45;margin-top:6px;display:flex;flex-wrap:wrap;gap:4px;align-items:center}
.rmb-defblock{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:6px}
.rmb-def-line{font-size:11.5px;color:#4a4032;flex:1 1 180px}
.rmb-def-line b{color:#2b1d10}
.rmb-muted{color:#8a7350}
.rmb-verdict{font-size:11.5px;font-weight:700;border-radius:8px;padding:3px 8px;white-space:nowrap}
.rmb-verdict.atk{background:#fbe9df;color:#8a3b1f}
.rmb-verdict.def{background:#e3efd9;color:#2f5a1f}
.rmb-inline-alert{font-size:12px;font-weight:600;border-radius:8px;padding:5px 8px;margin-top:6px;background:#f1e9d8;color:#5a4a36}
.rmb-inline-alert.green{background:#e3efd9;color:#2f5a1f}
.rmb-card details{margin-top:5px}
.rmb-card summary{font-size:11px;color:#8a7350;cursor:pointer;user-select:none;outline:none}
.rmb-details{font-size:11.5px;color:#4a4032;margin-top:4px;white-space:pre-wrap;line-height:1.45;word-break:break-word}
.rmb-foot{font-size:10.5px;color:#998a70;line-height:1.35;margin-top:2px}
.rmb-empty{color:#8a7350;font-size:12.5px;text-align:center;padding:8px 0}
.rmb-logs-wrap{margin-top:2px}
.rmb-logs-wrap summary{font-size:11.5px;color:#8a7350;cursor:pointer;user-select:none;outline:none}
.rmb-logs-body{max-height:130px;overflow:auto;background:#f8f2e2;border-radius:8px;padding:6px;margin-top:4px;font-size:11px;line-height:1.35;color:#4a4032}
.rmb-controls{flex:0 0 auto;display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:8px 14px calc(8px + env(safe-area-inset-bottom));border-top:1px solid #e3d6bb;background:#faf3e3}
.rmb-btn{border:1px solid #c9b58a;background:#fffdf5;color:#2b1d10;border-radius:10px;padding:7px 12px;font-size:12.5px;font-weight:600;line-height:1.3}
.rmb-btn:active{background:#efe2c6}
.rmb-auto{display:flex;align-items:center;gap:4px;font-size:11px;color:#6b5b45;flex:1 1 130px}
.rmb-advisor{background:linear-gradient(180deg,#fff8e6,#fffdf5);border:1px solid #d9c08a;border-radius:14px;padding:9px 10px 8px}
.rmb-adv-head{display:flex;align-items:center;gap:7px;margin-bottom:6px}
.rmb-adv-icon{font-size:20px;line-height:1}
.rmb-adv-title{font-weight:800;font-size:15px}
.rmb-adv-date{font-size:11px;color:#8a7350}
.rmb-adv-wars{font-size:11.5px;color:#6b5b45;margin-top:5px;line-height:1.4}
.rmb-tag.ok{background:#e3efd9;color:#2f5a1f;font-weight:700}
.rmb-plan{list-style:none;margin:6px 0 0;padding:0;display:flex;flex-direction:column;gap:6px}
.rmb-plan-item{display:flex;gap:7px;align-items:flex-start;background:#fff;border:1px solid #eadfc6;border-radius:10px;padding:6px 8px}
.rmb-plan-num{flex:0 0 20px;width:20px;height:20px;border-radius:50%;background:#3c2414;color:#fdf6e3;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;margin-top:1px}
.rmb-plan-body{flex:1;min-width:0;font-size:12px;line-height:1.4}
.rmb-plan-body b{font-size:12.5px}
.rmb-plan-detail{font-size:11.5px;color:#6b5b45;margin-top:1px}
.rmb-plan-total{font-size:11.5px;color:#5a4a36;margin-top:6px;background:#f3ead7;border-radius:8px;padding:4px 8px;line-height:1.4}
.rmb-adv-note{font-size:11.5px;color:#6b5b45;margin-top:6px;line-height:1.4}
.rmb-adv-warn{font-size:11.5px;border-radius:8px;padding:6px 9px;margin-top:6px;background:#f6e4c2;color:#7a5210;line-height:1.4}
.rmb-adv-warn.red{background:#fbe1db;border:1px solid #e0a394;color:#8a2f1f}
.rmb-unit-card{background:#fff;border:1px solid #e3d6bb;border-radius:11px;padding:7px 9px;margin-bottom:6px}
.rmb-unit-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.rmb-unit-name{font-weight:700;font-size:12.5px}
.rmb-badge.def{background:#dcecd0;color:#2f5a1f}
.rmb-badge.atk{background:#fbe1d2;color:#8a3b1f}
.rmb-badge.uni{background:#e7e0f2;color:#4a3b6b}
.rmb-unit-avail{margin-left:auto;font-size:11px;font-weight:700;color:#2f5a1f;white-space:nowrap}
.rmb-unit-stats{font-size:11.5px;color:#4a4032;margin-top:4px}
.rmb-unit-stats b{color:#2b1d10}
.rmb-unit-why{font-size:11px;color:#7a684d;margin-top:3px;line-height:1.35}
.rmb-units-all summary{font-size:11.5px;color:#8a7350;cursor:pointer;user-select:none;outline:none;margin-top:2px}
.rmb-tabs{flex:0 0 auto;display:flex;gap:5px;padding:6px 10px;background:#f3e6cc;border-bottom:1px solid #d9c08a;overflow-x:auto;-webkit-overflow-scrolling:touch}
.rmb-tab{flex:0 0 auto;border:1px solid #d2bb8e;background:#fffdf5;color:#5a4a36;border-radius:999px;padding:6px 10px;font-size:12px;font-weight:600;white-space:nowrap}
.rmb-tab.on{background:#3c2414;color:#fdf6e3;border-color:#3c2414}
.rmb-tab-panel{display:none;flex-direction:column;gap:12px}
.rmb-tab-panel.on{display:flex}
.rmb-summary,.rmb-units,.rmb-equipment,.rmb-buildings,.rmb-techs,.rmb-planner,.rmb-list,.rmb-recon,.rmb-economy,.rmb-future,.rmb-threats,.rmb-sieges{display:flex;flex-direction:column;gap:8px}
.rmb-styles{display:flex;gap:4px;flex-wrap:wrap;margin-bottom:6px}
.rmb-style{border:1px solid #d9c08a;background:#fffdf5;border-radius:999px;padding:3px 8px;font-size:11px;font-weight:600;color:#5a4a36}
.rmb-style.on{background:#3c2414;color:#fdf6e3;border-color:#3c2414}
.rmb-act-btn{margin-top:6px;border:0;background:#2f6f3e;color:#fff;border-radius:9px;padding:6px 12px;font-size:12px;font-weight:700;line-height:1.2;vertical-align:middle}
.rmb-act-btn:active{opacity:.85}
.rmb-act-btn:disabled{opacity:.5}
.rmb-outlook{font-size:12px;line-height:1.45;color:#33501f;background:#eef5e5;border:1px solid #c6dab4;border-radius:8px;padding:6px 9px;margin-top:6px}
.rmb-charts summary{font-size:11.5px;color:#8a7350;cursor:pointer;margin-top:6px;outline:none}
.rmb-chart{background:#faf5e8;border:1px solid #e3d6bb;border-radius:9px;padding:6px 8px;margin-top:6px;color:#3c2414}
.rmb-chart.silver{color:#a0690a}
.rmb-chart.grain{color:#2f6f3e}
.rmb-chart.army{color:#8a2f1f}
.rmb-chart.price{color:#4a3b6b}
.rmb-chart-head{display:flex;justify-content:space-between;gap:6px;font-size:11.5px;font-weight:700;flex-wrap:wrap}
.rmb-chart-delta{font-weight:600;opacity:.9}
.rmb-chart-days{font-size:10.5px;color:#8a7350}
.rmb-spark{display:block;margin-top:2px}
.rmb-set-card{background:#fff;border:1px solid #e3d6bb;border-radius:11px;padding:8px 10px;display:flex;flex-direction:column;gap:7px}
.rmb-set-row{display:flex;flex-direction:column;gap:3px;font-size:12px;color:#4a4032}
.rmb-set-row input[type=number]{border:1px solid #c9b58a;background:#fffdf5;color:#2b1d10;border-radius:8px;padding:6px 8px;font-size:13px;width:100%;box-sizing:border-box}
.rmb-set-check{display:flex;align-items:center;gap:7px;font-size:12.5px;color:#4a4032}
.rmb-set-check label{cursor:pointer;flex:1}
.rmb-set-check input{width:18px;height:18px;accent-color:#3c2414;flex:0 0 auto}
.rmb-set-actions{display:flex;gap:6px;flex-wrap:wrap}
#rmb-root.rmb-big .rmb-body{font-size:15px}
#rmb-root.rmb-big .rmb-adv-title{font-size:18px}
#rmb-root.rmb-big .rmb-plan-body{font-size:14px}
#rmb-root.rmb-big .rmb-plan-body b{font-size:14.5px}
#rmb-root.rmb-big .rmb-plan-detail,#rmb-root.rmb-big .rmb-adv-warn,#rmb-root.rmb-big .rmb-adv-note,#rmb-root.rmb-big .rmb-unit-stats,#rmb-root.rmb-big .rmb-unit-why,#rmb-root.rmb-big .rmb-legend,#rmb-root.rmb-big .rmb-outlook,#rmb-root.rmb-big .rmb-adv-wars,#rmb-root.rmb-big .rmb-def-line,#rmb-root.rmb-big .rmb-plan-total,#rmb-root.rmb-big .rmb-details{font-size:13.5px}
#rmb-root.rmb-big .rmb-alert{font-size:14px}
#rmb-root.rmb-big .rmb-kv b{font-size:18px}
#rmb-root.rmb-big .rmb-kv span,#rmb-root.rmb-big .rmb-tag,#rmb-root.rmb-big .rmb-badge{font-size:11.5px}
#rmb-root.rmb-big .rmb-tab{font-size:13.5px;padding:8px 12px}
#rmb-root.rmb-big .rmb-btn,#rmb-root.rmb-big .rmb-style,#rmb-root.rmb-big .rmb-set-row,#rmb-root.rmb-big .rmb-set-check{font-size:14px}
#rmb-root.rmb-big .rmb-unit-name,#rmb-root.rmb-big .rmb-name{font-size:14px}
#rmb-root.rmb-compact .rmb-body{gap:7px;padding:8px 10px 10px}
#rmb-root.rmb-compact .rmb-card{padding:6px 8px 5px;margin-bottom:5px}
#rmb-root.rmb-compact .rmb-unit-card{padding:5px 7px;margin-bottom:4px}
#rmb-root.rmb-compact .rmb-plan-item{padding:4px 6px;gap:5px}
#rmb-root.rmb-compact .rmb-adv-warn,#rmb-root.rmb-compact .rmb-adv-note{margin-top:4px;padding:4px 7px}
#rmb-root.rmb-compact .rmb-tabs{padding:4px 8px;gap:4px}
#rmb-root.rmb-compact .rmb-tab{padding:4px 8px;font-size:11.5px}
#rmb-root.rmb-compact .rmb-section-title{margin-bottom:2px}
#rmb-root.rmb-compact .rmb-advisor{padding:7px 8px 6px}
#rmb-root.rmb-compact .rmb-tab-panel{gap:7px}
#rmb-root.rmb-dark{color:#e8dcc2;background:#15120e}
#rmb-root.rmb-dark #rmb-panel{background:#15120e}
#rmb-root.rmb-dark .rmb-head{background:#0f0d0a;color:#f3e6c8}
#rmb-root.rmb-dark .rmb-chip{background:rgba(255,255,255,.12)}
#rmb-root.rmb-dark .rmb-tabs{background:#221c14;border-bottom-color:#3a3024}
#rmb-root.rmb-dark .rmb-tab{background:#2a2218;color:#d9c8a6;border-color:#4a3c2a}
#rmb-root.rmb-dark .rmb-tab.on{background:#e8d5a8;color:#1c150e;border-color:#e8d5a8}
#rmb-root.rmb-dark .rmb-controls{background:#1d1812;border-top-color:#3a3024}
#rmb-root.rmb-dark .rmb-btn{background:#2a2218;color:#f0e2c4;border-color:#54432f}
#rmb-root.rmb-dark .rmb-btn:active{background:#3a2f22}
#rmb-root.rmb-dark .rmb-auto{color:#bca986}
#rmb-root.rmb-dark .rmb-advisor{background:#221b13;border-color:#54432f}
#rmb-root.rmb-dark .rmb-card,#rmb-root.rmb-dark .rmb-unit-card,#rmb-root.rmb-dark .rmb-plan-item,#rmb-root.rmb-dark .rmb-set-card{background:#211b14;border-color:#3d3224}
#rmb-root.rmb-dark .rmb-card.ours{background:#2b1d17;border-color:#7c4636}
#rmb-root.rmb-dark .rmb-card.ally{background:#1b2617;border-color:#3f5a33}
#rmb-root.rmb-dark .rmb-name,#rmb-root.rmb-dark .rmb-unit-name,#rmb-root.rmb-dark .rmb-plan-body b,#rmb-root.rmb-dark .rmb-kv b,#rmb-root.rmb-dark .rmb-unit-stats b,#rmb-root.rmb-dark .rmb-adv-title{color:#f5e9cf}
#rmb-root.rmb-dark .rmb-stat,#rmb-root.rmb-dark .rmb-kv{background:#2a2117;border-color:#3d3224}
#rmb-root.rmb-dark .rmb-stat span,#rmb-root.rmb-dark .rmb-kv span,#rmb-root.rmb-dark .rmb-legend,#rmb-root.rmb-dark .rmb-muted,#rmb-root.rmb-dark .rmb-tiny,#rmb-root.rmb-dark .rmb-adv-wars,#rmb-root.rmb-dark .rmb-adv-date,#rmb-root.rmb-dark .rmb-arrow,#rmb-root.rmb-dark .rmb-chart-days{color:#a4937a}
#rmb-root.rmb-dark .rmb-section-title{color:#c9b48a}
#rmb-root.rmb-dark .rmb-empty{color:#a4937a}
#rmb-root.rmb-dark .rmb-tag{background:#2e251a;color:#d8c6a6}
#rmb-root.rmb-dark .rmb-tag.warn{background:#4a231d;color:#f2b3a4}
#rmb-root.rmb-dark .rmb-tag.ok{background:#243a20;color:#a8d69a}
#rmb-root.rmb-dark .rmb-badge{background:#33291d;color:#d8c6a6}
#rmb-root.rmb-dark .rmb-badge.war{background:#4a231d;color:#f2b3a4}
#rmb-root.rmb-dark .rmb-badge.ally{background:#243a20;color:#a8d69a}
#rmb-root.rmb-dark .rmb-badge.def{background:#243a20;color:#a8d69a}
#rmb-root.rmb-dark .rmb-badge.atk{background:#4a2a1c;color:#f2b99f}
#rmb-root.rmb-dark .rmb-badge.uni{background:#2f2845;color:#c9bdf0}
#rmb-root.rmb-dark .rmb-badge.mode{background:#e8d5a8;color:#1c150e}
#rmb-root.rmb-dark .rmb-badge.warn{background:#443415;color:#f0d49a}
#rmb-root.rmb-dark .rmb-alert.green{background:#1f2f19;border-color:#3c5231;color:#bfe0ad}
#rmb-root.rmb-dark .rmb-alert.red{background:#3b1d18;border-color:#7a3a2e;color:#f2b3a4}
#rmb-root.rmb-dark .rmb-alert.neutral,#rmb-root.rmb-dark .rmb-inline-alert{background:#2c2419;border-color:#4a3c2a;color:#d8c6a6}
#rmb-root.rmb-dark .rmb-inline-alert.green{background:#1f2f19;color:#bfe0ad}
#rmb-root.rmb-dark .rmb-adv-warn{background:#3a2c16;color:#f0d49a}
#rmb-root.rmb-dark .rmb-adv-warn.red{background:#3b1d18;border-color:#7a3a2e;color:#f2b3a4}
#rmb-root.rmb-dark .rmb-plan-total{background:#2a2117;color:#d8c6a6}
#rmb-root.rmb-dark .rmb-plan-num{background:#e8d5a8;color:#1c150e}
#rmb-root.rmb-dark .rmb-plan-detail,#rmb-root.rmb-dark .rmb-unit-stats,#rmb-root.rmb-dark .rmb-target,#rmb-root.rmb-dark .rmb-def-line,#rmb-root.rmb-dark .rmb-adv-note,#rmb-root.rmb-dark .rmb-unit-why{color:#c9b99e}
#rmb-root.rmb-dark .rmb-verdict.atk{background:#4a2a1c;color:#f2b99f}
#rmb-root.rmb-dark .rmb-verdict.def{background:#243a20;color:#a8d69a}
#rmb-root.rmb-dark .rmb-style{background:#2a2218;color:#d9c8a6;border-color:#4a3c2a}
#rmb-root.rmb-dark .rmb-style.on{background:#e8d5a8;color:#1c150e;border-color:#e8d5a8}
#rmb-root.rmb-dark .rmb-details,#rmb-root.rmb-dark .rmb-logs-body{color:#cbbd9f}
#rmb-root.rmb-dark .rmb-logs-body{background:#17130e}
#rmb-root.rmb-dark .rmb-outlook{background:#1e2a18;border-color:#3c5231;color:#cfe2bd}
#rmb-root.rmb-dark .rmb-chart{background:#1a1510;border-color:#3d3224}
#rmb-root.rmb-dark .rmb-chart.silver{color:#e0b450}
#rmb-root.rmb-dark .rmb-chart.grain{color:#87c28a}
#rmb-root.rmb-dark .rmb-chart.army{color:#e59a86}
#rmb-root.rmb-dark .rmb-chart.price{color:#b7a6e0}
#rmb-root.rmb-dark .rmb-set-row,#rmb-root.rmb-dark .rmb-set-check{color:#d8c6a6}
#rmb-root.rmb-dark .rmb-set-row input[type=number]{background:#15110d;border-color:#54432f;color:#f5e9cf}
#rmb-root.rmb-dark .rmb-set-check input{accent-color:#e8d5a8}
#rmb-root.rmb-dark .rmb-foot{color:#8f8068}
`;

  function injectCss() {
    if (document.getElementById("rmb-style")) return;
    const s = document.createElement("style");
    s.id = "rmb-style";
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function buildUi() {
    injectCss();
    st.tab = loadLSStr("rmb-tab", st.tab || "adv");
    if (!["adv", "army", "build", "camp", "recon", "settings"].includes(st.tab)) st.tab = "adv";
    st.style = loadLSStr("rmb-style", st.style || "balanced");
    st.history = loadLS("rmb-campaign-history-v1", []);
    if (!Array.isArray(st.history)) st.history = [];
    st.mktHistory = loadLS("rmb-mkt-history-v1", { days: {} });
    if (!st.mktHistory || typeof st.mktHistory !== "object" || !st.mktHistory.days) st.mktHistory = { days: {} };
    getSettings();
    CFG.autoBuyEnabled = !!st.settings.autoBuy;
    CFG.execute = !!st.settings.autoBuy;
    st.historyDays = loadLS("rmb-state-history-v1", {});
    if (!st.historyDays || typeof st.historyDays !== "object") st.historyDays = {};
    st.econHistory = loadLS("rmb-econ-history-v1", { days: {} });
    if (!st.econHistory || typeof st.econHistory !== "object" || !st.econHistory.days) st.econHistory = { days: {} };
    for (const [d, h] of Object.entries(st.historyDays)) {
      if (!st.econHistory.days[d] && h && typeof h === "object") {
        st.econHistory.days[d] = {
          army: Number(h.army) || 0, silver: Number(h.silver) || 0, grain: Number(h.grain) || 0,
          netGrain: Number(h.grainNet) || 0, power: 0, attack: 0, defense: 0, grainPrice: 0
        };
      }
    }
    st.predictions = loadLS("rmb-predictions-v1", []);
    if (!Array.isArray(st.predictions)) st.predictions = [];
    st.accuracy = loadLS("rmb-accuracy-v1", { total: 0, correct: 0, checks: [] });
    if (!st.accuracy || typeof st.accuracy !== "object") st.accuracy = { total: 0, correct: 0, checks: [] };
    st.realmHistory = loadLS("rmb-realm-history-v1", { days: {} });
    if (!st.realmHistory || typeof st.realmHistory !== "object" || !st.realmHistory.days) st.realmHistory = { days: {} };

    const root = document.createElement("div");
    root.id = "rmb-root";

    const panel = document.createElement("div");
    panel.id = "rmb-panel";

    const head = document.createElement("div");
    head.className = "rmb-head";
    const title = document.createElement("span");
    title.className = "rmb-title";
    title.textContent = "🤖 Монитор и советник";
    const status = document.createElement("span");
    status.className = "rmb-chip";
    status.textContent = "Запуск…";
    head.append(title, status);

    const tabs = document.createElement("div");
    tabs.className = "rmb-tabs";
    const tabDefs = [["adv", "🧭 Совет"], ["army", "⚔ Войска"], ["build", "🏗 Стройка"], ["camp", "🚩 Походы"], ["recon", "🕵 Разведка"], ["settings", "⚙ Настройки"]];
    const tabBtns = [];
    for (const [key, label] of tabDefs) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "rmb-tab" + (st.tab === key ? " on" : "");
      b.setAttribute("data-rmb-tab", key);
      b.textContent = label;
      tabs.appendChild(b);
      tabBtns.push(b);
    }

    const body = document.createElement("div");
    body.className = "rmb-body";
    const mkPanel = key => {
      const d = document.createElement("div");
      d.className = "rmb-tab-panel" + (st.tab === key ? " on" : "");
      d.setAttribute("data-panel", key);
      return d;
    };
    const panelAdv = mkPanel("adv");
    const panelArmy = mkPanel("army");
    const panelBuild = mkPanel("build");
    const panelCamp = mkPanel("camp");
    const panelRecon = mkPanel("recon");
    const panelSettings = mkPanel("settings");

    const advisor = document.createElement("div");
    advisor.id = "rmb-advisor";
    advisor.className = "rmb-advisor";
    const economy = document.createElement("div");
    economy.id = "rmb-economy";
    economy.className = "rmb-economy";
    const future = document.createElement("div");
    future.id = "rmb-future";
    future.className = "rmb-future";
    panelAdv.append(advisor, economy, future);

    const summary = document.createElement("div");
    summary.id = "rmb-summary";
    summary.className = "rmb-summary";
    summary.innerHTML = '<div class="rmb-empty">Расчёт…</div>';
    const units = document.createElement("div");
    units.id = "rmb-units";
    units.className = "rmb-units";
    const equipment = document.createElement("div");
    equipment.id = "rmb-equipment";
    equipment.className = "rmb-equipment";
    panelArmy.append(summary, units, equipment);

    const buildings = document.createElement("div");
    buildings.id = "rmb-buildings";
    buildings.className = "rmb-buildings";
    const techs = document.createElement("div");
    techs.id = "rmb-techs";
    techs.className = "rmb-techs";
    panelBuild.append(buildings, techs);

    const planner = document.createElement("div");
    planner.id = "rmb-planner";
    planner.className = "rmb-planner";
    const list = document.createElement("div");
    list.id = "rmb-list";
    list.className = "rmb-list";
    const sieges = document.createElement("div");
    sieges.id = "rmb-sieges";
    sieges.className = "rmb-sieges";
    panelCamp.append(sieges, planner, list);

    const recon = document.createElement("div");
    recon.id = "rmb-recon";
    recon.className = "rmb-recon";
    const threats = document.createElement("div");
    threats.id = "rmb-threats";
    threats.className = "rmb-threats";
    const logsWrap = document.createElement("details");
    logsWrap.className = "rmb-logs-wrap";
    const logsSum = document.createElement("summary");
    logsSum.textContent = "📜 Журнал событий";
    const logs = document.createElement("div");
    logs.id = "rmb-logs";
    logs.className = "rmb-details rmb-logs-body";
    logsWrap.append(logsSum, logs);
    panelRecon.append(threats, recon, logsWrap);

    const curS = getSettings();
    panelSettings.innerHTML = `
      <div class="rmb-section-title">⚙ Настройки советника и бота</div>
      <div class="rmb-set-card">
        <label class="rmb-set-row"><span>Цель запаса зерна (шт.)</span><input type="number" id="rmb-set-grain" min="0" step="10" value="${esc(String(curS.grainTarget))}"></label>
        <label class="rmb-set-row"><span>Макс. цена покупки зерна (сер./шт.)</span><input type="number" id="rmb-set-price" min="0.1" step="0.05" value="${esc(String(curS.autoBuyPrice))}"></label>
        <label class="rmb-set-row"><span>Лимит серебра на план «Совета» (0 — без лимита)</span><input type="number" id="rmb-set-silver" min="0" step="50" value="${esc(String(curS.maxSilverPerPlan))}"></label>
      </div>
      <div class="rmb-set-card">
        <div class="rmb-set-check"><input type="checkbox" id="rmb-set-notify" ${curS.notify ? "checked" : ""}><label for="rmb-set-notify">Уведомления браузера (атаки, зерно, зима)</label></div>
        <div class="rmb-set-check"><input type="checkbox" id="rmb-set-sound" ${curS.sound ? "checked" : ""}><label for="rmb-set-sound">Звук тревоги</label></div>
        <div class="rmb-set-check"><input type="checkbox" id="rmb-set-dark" ${curS.dark ? "checked" : ""}><label for="rmb-set-dark">🌙 Тёмная тема</label></div>
        <div class="rmb-set-check"><input type="checkbox" id="rmb-set-big" ${curS.big ? "checked" : ""}><label for="rmb-set-big">🔎 Крупный шрифт</label></div>
        <div class="rmb-set-check"><input type="checkbox" id="rmb-set-compact" ${curS.compact ? "checked" : ""}><label for="rmb-set-compact">📦 Компактный режим</label></div>
      </div>
      <div class="rmb-set-actions">
        <button type="button" class="rmb-btn" id="rmb-set-save">💾 Сохранить настройки</button>
        <button type="button" class="rmb-btn" id="rmb-set-notify-perm">🔔 Разрешить уведомления</button>
      </div>
      <div class="rmb-set-card">
        <div class="rmb-section-title">Экспорт</div>
        <div class="rmb-set-actions">
          <button type="button" class="rmb-btn" id="rmb-export-txt">📄 Сводка TXT</button>
          <button type="button" class="rmb-btn" id="rmb-export-csv">📊 История CSV</button>
        </div>
        <div class="rmb-legend" style="margin-top:6px">Изменения темы и шрифта применяются сразу; пороги и уведомления — после сохранения.</div>
      </div>`;

    body.append(panelAdv, panelArmy, panelBuild, panelCamp, panelRecon, panelSettings);

    const controls = document.createElement("div");
    controls.className = "rmb-controls";
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.className = "rmb-btn";
    refresh.textContent = "🔄 Обновить";
    refresh.onclick = () => tick();
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "rmb-btn";
    toggle.textContent = "⏸ Пауза";
    toggle.onclick = () => {
      if (st.timer) { stop(); log("Бот остановлен"); }
      else { start(); log("Бот запущен"); }
    };
    const autoLbl = document.createElement("label");
    autoLbl.className = "rmb-auto";
    const autoChk = document.createElement("input");
    autoChk.type = "checkbox";
    autoChk.checked = CFG.autoBuyEnabled;
    const autoTxt = document.createTextNode("Авто-закупка зерна");
    autoLbl.append(autoChk, autoTxt);
    autoChk.onchange = async () => {
      const s = getSettings();
      if (!autoChk.checked) {
        CFG.autoBuyEnabled = false;
        CFG.execute = false;
        s.autoBuy = false;
        saveSettings();
        log("Авто-закупка выключена");
        return;
      }
      const question = `Включить умную авто-закупку зерна до ${s.grainTarget} шт. при цене ≤ ${s.autoBuyPrice} сер./шт.? Бот будет сам покупать зерно, когда есть лимит закупки на ход.`;
      let ok = false;
      try {
        ok = tg.showConfirm ? await new Promise(res => tg.showConfirm(question, r => res(r))) : window.confirm(question);
      } catch (e) {
        ok = window.confirm(question);
      }
      if (ok) {
        CFG.autoBuyEnabled = true;
        CFG.execute = true;
        s.autoBuy = true;
        saveSettings();
        log("Авто-закупка включена");
      } else {
        autoChk.checked = false;
      }
    };
    controls.append(refresh, toggle, autoLbl);

    panel.append(head, tabs, body, controls);

    root.append(panel);
    root.addEventListener("click", onUiClick);
    document.body.appendChild(root);

    st.ui = {
      root, panel, status, body, tabBtns,
      panels: { adv: panelAdv, army: panelArmy, build: panelBuild, camp: panelCamp, recon: panelRecon, settings: panelSettings },
      advisor, economy, future, summary, units, equipment, buildings, techs, sieges, planner, list, threats, recon, logs, toggle, autoChk, autoTxt
    };
    const setEl = id => root.querySelector("#" + id);
    const elGrain = setEl("rmb-set-grain"), elPrice = setEl("rmb-set-price"), elSilver = setEl("rmb-set-silver");
    const elNotify = setEl("rmb-set-notify"), elSound = setEl("rmb-set-sound"), elDark = setEl("rmb-set-dark"), elBig = setEl("rmb-set-big"), elCompact = setEl("rmb-set-compact");
    const applySettingsFromUi = (silent, rerender) => {
      const s = getSettings();
      const newGrain = Math.max(0, Math.round(Number(elGrain.value) || 0));
      const newPrice = Math.max(0.01, Number(elPrice.value) || 2);
      const newSilver = Math.max(0, Math.round(Number(elSilver.value) || 0));
      const changedThresholds = s.grainTarget !== newGrain || s.autoBuyPrice !== newPrice || s.maxSilverPerPlan !== newSilver;
      s.grainTarget = newGrain;
      s.autoBuyPrice = newPrice;
      s.maxSilverPerPlan = newSilver;
      s.notify = !!elNotify.checked;
      s.sound = !!elSound.checked;
      s.dark = !!elDark.checked;
      s.big = !!elBig.checked;
      s.compact = !!elCompact.checked;
      saveSettings();
      applyTheme();
      elGrain.value = String(s.grainTarget);
      elPrice.value = String(s.autoBuyPrice);
      elSilver.value = String(s.maxSilverPerPlan);
      if (!silent) log("Настройки сохранены");
      if (rerender || changedThresholds) tick();
    };
    for (const el of [elGrain, elPrice, elSilver, elNotify, elSound, elDark, elBig, elCompact]) {
      el.addEventListener("change", () => applySettingsFromUi(false, false));
    }
    setEl("rmb-set-save").onclick = () => applySettingsFromUi(false, false);
    setEl("rmb-set-notify-perm").onclick = async () => {
      try {
        if (typeof Notification === "undefined") { log("Уведомления браузера недоступны в этом окружении"); return; }
        if (Notification.permission === "granted") { log("Уведомления уже разрешены"); return; }
        const p = await Notification.requestPermission();
        log(p === "granted" ? "Уведомления разрешены" : "Уведомления не разрешены (можно включить в настройках браузера)");
      } catch (e) { log("Не удалось запросить уведомления: " + (e.message || e)); }
    };
    setEl("rmb-export-txt").onclick = () => {
      const g = st.lastG;
      downloadFile(`rus-svodka-ход-${g && g.day != null ? g.day : "x"}.txt`, buildSummaryText(), "text/plain;charset=utf-8");
    };
    setEl("rmb-export-csv").onclick = () => {
      const g = st.lastG;
      downloadFile(`rus-istoriya-ход-${g && g.day != null ? g.day : "x"}.csv`, buildHistoryCsv(), "text/csv;charset=utf-8");
    };
    applyTheme();
    setTab(st.tab);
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
      summaryText: buildSummaryText,
      historyCsv: buildHistoryCsv,
      exportTxt: () => {
        const g = st.lastG;
        return downloadFile(`rus-svodka-ход-${g && g.day != null ? g.day : "x"}.txt`, buildSummaryText(), "text/plain;charset=utf-8");
      },
      exportCsv: () => {
        const g = st.lastG;
        return downloadFile(`rus-istoriya-ход-${g && g.day != null ? g.day : "x"}.csv`, buildHistoryCsv(), "text/csv;charset=utf-8");
      },
      describe: (g, c) => describe(st.staticData, g, c),
      destroy: () => {
        stop();
        st.ui?.root?.remove();
        document.getElementById("rmb-style")?.remove();
        st.ui = null;
        delete window.__rusMonitorBot;
      }
    };
    log("Монитор запущен" + (CFG.autoBuyEnabled ? " (авто-закупка зерна включена)" : " (наблюдение, авто-покупка выключена)"));
    start();
  })();
})();
