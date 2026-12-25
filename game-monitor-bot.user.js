// ==UserScript==
// @name         Русь. Время Орды — мобильный монитор-бот
// @namespace    local.rus-monitor
// @version      1.1.1
// @description  Чужие походы из /api/state + расчёт натиска/обороны, оценка защитников и целей + опциональная автоторговля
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
    current: [],
    summary: "",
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

  const KIND_LABEL = { inf: "пехота", rng: "стрелки", cav: "конница", siege: "осадные", fleet: "флот", transport: "обоз" };
  const MODE_LABEL = { attack: "атака", raid: "набег", reinforce: "усиление", settle: "освоение", intercept: "перехват", horde_action: "Орда" };
  const REL_LABEL = { war: "война", alliance: "союз", nap: "пакт", peace: "мир" };
  const fmt1 = n => (Math.round(Number(n || 0) * 10) / 10).toLocaleString("ru-RU");
  const fmt2 = n => (Math.round(Number(n || 0) * 100) / 100).toLocaleString("ru-RU");
  const pct = n => (Number(n) > 0 ? "+" : "") + fmt1(n) + "%";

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
    return {
      id: c.target,
      name: prov.name || stp.name || c.target,
      terrain,
      fort: Number(prov.fort || 0),
      gar: Number(prov.gar || 0),
      reb,
      self,
      ownerId,
      ownerName: self ? (g.me && g.me.realm && g.me.realm.name || "ваша держава") : (realm ? realm.name : (ownerId ? ownerId : "мятежники")),
      rel: self ? "self" : (realm && realm.rel || ""),
      realm: realm || null
    };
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
    lines.push(`  Цель: ${t.name} · ${ownerTxt} · ${t.terrain} · ${fortTxt}`);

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
      } else {
        lines.push("  " + d.line);
      }
    } else {
      lines.push("  " + d.line);
    }
    return lines.join("\n");
  }

  function buildSummary(data, g) {
    const myId = g.me && g.me.realm ? g.me.realm.id : null;
    const lines = [];
    const r = g.me && g.me.army_rating;
    if (r) {
      lines.push(`Ваша рать (точно): ⚔ натиск ${fmt1(r.attack)} · 🛡 оборона ${fmt1(r.defense)} · мощь ${fmt1(r.power)}`);
      const ex = [];
      if (Number.isFinite(r.base)) ex.push(`отряды ${fmt1(r.base)}${Number.isFinite(r.gear) ? ` + снаряжение ${fmt1(r.gear)}` : ""}`);
      if (Number.isFinite(r.morale)) ex.push(`дух ${fmt1(r.morale)}${Number.isFinite(r.morale_pct) ? ` (${pct(r.morale_pct)})` : ""}`);
      if (Number.isFinite(r.piety)) ex.push(`благочестие ${fmt1(r.piety)}${Number.isFinite(r.piety_pct) ? ` (${pct(r.piety_pct)})` : ""}`);
      if (Number.isFinite(r.happiness)) ex.push(`настроение ${fmt1(r.happiness)}${Number.isFinite(r.happiness_pct) ? ` (${pct(r.happiness_pct)})` : ""}`);
      if (Number.isFinite(r.smith_pct)) ex.push(`кузни ${pct(r.smith_pct)}`);
      if (Number.isFinite(r.atk_reform_pct) || Number.isFinite(r.def_reform_pct)) ex.push(`реформы +${fmt1(r.atk_reform_pct || 0)}% натиск / +${fmt1(r.def_reform_pct || 0)}% оборона`);
      if (r.famine) ex.push("голод");
      if (Number.isFinite(r.deployed) && r.deployed > 0) ex.push(`в походах ${fmt1(r.deployed)}`);
      if (ex.length) lines.push("  " + ex.join(" · "));
    }

    const camps = g.world.campaigns || [];
    const foreign = camps.filter(c => c.realm !== myId);
    const own = camps.filter(c => c.realm === myId);
    const fPow = emptyPower();
    const onUsAtk = emptyPower();
    let attacksOnUs = 0, reinforceUs = 0, onAllies = 0, onRebs = 0;
    for (const c of foreign) {
      const p = powerOf(data, g, c.units);
      addPower(fPow, p);
      const t = targetInfo(data, g, c);
      const isAttack = c.mode === "attack" || c.mode === "raid";
      if (t.self && isAttack) { attacksOnUs++; addPower(onUsAtk, p); }
      else if (t.self && c.mode === "reinforce") reinforceUs++;
      else if (t.reb) onRebs++;
      else if (t.rel === "alliance") onAllies++;
    }
    const fparts = [`Чужие походы: ${foreign.length}`, `боевых сотен ${fmt1(fPow.landCount)}`, `база ⚔ ${fmt1(fPow.atk)} / 🛡 ${fmt1(fPow.def)}`];
    if (fPow.navalCount) fparts.push(`флот ${fmt1(fPow.navalCount)}`);
    if (fPow.transportCount) fparts.push(`обоз ${fmt1(fPow.transportCount)}`);
    if (fPow.unknownCount) fparts.push(`❓ ${fmt1(fPow.unknownCount)}`);
    lines.push(fparts.join(" · "));
    if (foreign.length) {
      const det = [
        `⚠ атак на нашу область: ${attacksOnUs}${attacksOnUs ? ` (⚔ ${fmt1(onUsAtk.atk)})` : ""}`,
        `＋ подкреплений к нам: ${reinforceUs}`,
        `по мятежникам: ${onRebs}`,
        `по союзникам: ${onAllies}`
      ];
      lines.push("  " + det.join(" · "));
      if (attacksOnUs && r && onUsAtk.atk > 0) {
        const def = Number(r.defense);
        const atk = onUsAtk.atk;
        const ratio = def / atk;
        lines.push(`  Оборона ${fmt1(def)} против их натиска ${fmt1(atk)} (база) → ${ratio >= 1 ? "перевес наш" : "перевес врага"} ×${fmt2(ratio >= 1 ? ratio : 1 / ratio)}`);
      }
    }
    if (own.length) {
      const oPow = emptyPower();
      for (const c of own) addPower(oPow, powerOf(data, g, c.units));
      lines.push(`Ваши походы: ${own.length} · боевых сотен ${fmt1(oPow.landCount)} · база ⚔ ${fmt1(oPow.atk)} / 🛡 ${fmt1(oPow.def)}`);
    }
    let rebCount = 0, rebGar = 0;
    for (const p of Object.values(g.world.prov || {})) {
      if (p.reb && p.gar > 0) { rebCount++; rebGar += Number(p.gar) || 0; }
    }
    if (rebCount) {
      const u = data && data.rules && data.rules.units && data.rules.units.opolchenie || { atk: 1, def: 2 };
      lines.push(`Мятежники: ${rebCount} обл. · ${fmt1(rebGar)} сотен · база ⚔ ${fmt1(rebGar * (Number(u.atk) || 0))} / 🛡 ${fmt1(rebGar * (Number(u.def) || 0))}`);
    }
    lines.push("«База» — по уставным atk/def отрядов; дух, реформы, снаряжение и порядок чужих держав сервер не отдаёт.");
    return lines.join("\n");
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
      st.current = foreign.map(c => describe(data, g, c));
      st.summary = buildSummary(data, g);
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
    if (st.ui.summary) st.ui.summary.textContent = st.summary || "Расчёт…";
    st.ui.list.textContent = st.current.length ? st.current.join("\n\n") : "Чужих походов нет";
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
    root.style.cssText = "position:fixed;right:10px;bottom:70px;z-index:2147483647;font:13px/1.35 system-ui,Arial,sans-serif;max-width:min(94vw,420px);";

    const panel = document.createElement("div");
    panel.style.cssText = "display:none;margin-bottom:8px;background:#fffdf5;border:1px solid #c9b58a;border-radius:14px;box-shadow:0 8px 28px rgba(0,0,0,.35);padding:10px;color:#2b1d10;";

    const head = document.createElement("div");
    head.textContent = "🤖 Монитор чужих походов";
    head.style.cssText = "font-weight:700;font-size:14px;margin-bottom:2px;";

    const status = document.createElement("div");
    status.style.cssText = "font-size:12px;color:#6b5b45;margin-bottom:6px;";
    status.textContent = "Запуск…";

    const summary = document.createElement("div");
    summary.style.cssText = "white-space:pre-wrap;font-size:12px;line-height:1.35;color:#3d2c17;background:#f8f2e2;border-radius:8px;padding:6px 8px;margin-bottom:6px;max-height:28vh;overflow:auto;";
    summary.textContent = "Расчёт…";

    const list = document.createElement("div");
    list.style.cssText = "white-space:pre-wrap;font-size:12px;line-height:1.38;border-top:1px solid #e2d5b8;border-bottom:1px solid #e2d5b8;padding:6px 0;max-height:38vh;overflow:auto;";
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
    logs.style.cssText = "white-space:pre-wrap;font-size:11px;line-height:1.3;color:#4a4032;max-height:110px;overflow:auto;background:#f8f2e2;border-radius:8px;padding:6px;";

    panel.append(head, status, summary, list, controls, logs);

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

    st.ui = { root, panel, status, summary, list, logs, toggle, autoChk };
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
      describe: (g, c) => describe(st.staticData, g, c),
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
