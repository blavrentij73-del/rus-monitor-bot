// ==UserScript==
// @name         Русь. Время Орды — мобильный монитор-бот
// @namespace    local.rus-monitor
// @version      1.3.0
// @description  Монитор чужих походов + советник стратегии (кого нанять, что улучшить) + расчёт натиска/обороны + опциональная автоторговля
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
    advisorHtml: "",
    unitsHtml: "",
    summaryHtml: "",
    cardsHtml: "",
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

  function advisorModel(data, g, summary) {
    const me = g.me;
    if (!me || !me.realm) return null;
    const res = me.realm.res || {};
    const ap = Number(me.realm.ap) || 0;
    const rules = data.rules && data.rules.units || {};
    const techs = me.realm.techs || [];
    const bt = me.btotals || {};
    const comp = landComposition(me, data);
    const attacksOnUs = summary.foreign.attacksOnUs;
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
      const statScore = needDefense ? (dw * 2 + aw) : (aw * 2 + dw);
      const score = (statScore / w) * gapFactor;
      avail.push({ k, name: u.name || k, atk: aw, def: dw, kind: u.kind, cost, maxAff, score, gapFactor, isSupport, w });
    }
    avail.sort((a, b) => b.score - a.score);
    const picks = avail.filter(x => !x.isSupport && x.maxAff > 0).slice(0, 4);

    const budget = { ...res };
    let apLeft = ap;
    const spend = (cost, mult) => {
      for (const r of Object.keys(cost || {})) budget[r] = (Number(budget[r]) || 0) - (Number(cost[r]) || 0) * mult;
    };
    const plan = [];
    let totalAtkGain = 0, totalDefGain = 0;

    const eqs = equipmentAdvice(data, g, needDefense);
    let eqPick = null;
    if (apLeft >= 1) {
      eqPick = eqs.find(e => canAffordCost(e.cost, budget, 1)) || null;
      if (eqPick) {
        spend(eqPick.cost, 1);
        apLeft -= 1;
        totalAtkGain += eqPick.gainAtk;
        totalDefGain += eqPick.gainDef;
        plan.push({ type: "equip", e: eqPick });
      }
    }

    const defCand = avail.filter(x => !x.isSupport && x.maxAff > 0).sort((a, b) => (b.def / b.w) - (a.def / a.w))[0] || null;
    const atkCand = avail.find(x => !x.isSupport && x.maxAff > 0 && (!defCand || x.k !== defCand.k)) || null;
    const order = [];
    if (needDefense) {
      if (defCand) order.push({ u: defCand, cap: 10 });
      if (atkCand) order.push({ u: atkCand, cap: 8 });
    } else {
      if (atkCand) order.push({ u: atkCand, cap: 8 });
      if (defCand) order.push({ u: defCand, cap: 8 });
    }
    for (const step of order) {
      if (apLeft < 1) break;
      const qty = Math.min(maxAffordableCost(step.u.cost, budget), step.cap);
      if (qty < 1) continue;
      spend(step.u.cost, qty);
      apLeft -= 1;
      const ga = step.u.atk * qty;
      const gd = step.u.def * qty;
      totalAtkGain += ga;
      totalDefGain += gd;
      plan.push({ type: "unit", u: step.u, qty, gainAtk: ga, gainDef: gd });
    }
    let altEquip = null;
    if (apLeft >= 1) altEquip = eqs.find(e => (!eqPick || e.key !== eqPick.key) && canAffordCost(e.cost, budget, 1)) || null;

    const warnings = [];
    if ((Number(res.grain) || 0) < 100) {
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

    return { headline, tone, date: g.date || "", season: g.season || "", wars, resChips, plan, totalAtkGain, totalDefGain, altEquip, warnings, picks, avail, comp, needDefense };
  }

  function renderAdvisorHtml(m) {
    if (!m) return "";
    const parts = [];
    parts.push(`<div class="rmb-adv-head"><span class="rmb-adv-icon">🧭</span><div><div class="rmb-adv-title">Советник</div><div class="rmb-adv-date">${esc([m.season, m.date].filter(Boolean).join(" · "))}</div></div></div>`);
    parts.push(`<div class="rmb-alert ${m.tone === "red" ? "red" : "green"}">${esc(m.headline)}</div>`);
    if (m.wars.length) parts.push(`<div class="rmb-adv-wars">⚔ Война: ${esc(m.wars.join(", "))}</div>`);
    parts.push(`<div class="rmb-tags rmb-res">${m.resChips.map(ch => `<span class="rmb-tag${ch.warn ? " warn" : ""}">${ch.icon} ${esc(ch.text)}</span>`).join("")}</div>`);
    if (m.plan.length) {
      parts.push('<div class="rmb-section-title" style="margin-top:8px">Что сделать сейчас</div>');
      const items = m.plan.map((st, i) => {
        if (st.type === "equip") {
          const e = st.e;
          const eff = [];
          if (e.bAtk) eff.push(`+${fmt1(e.bAtk)}% к натиску ${fmt1(e.cnt)} отр. (≈ +${fmt1(e.gainAtk)} к базе)`);
          if (e.bDef) eff.push(`+${fmt1(e.bDef)}% к обороне ${fmt1(e.cnt)} отр. (≈ +${fmt1(e.gainDef)} к базе)`);
          return `<li class="rmb-plan-item"><span class="rmb-plan-num">${i + 1}</span><div class="rmb-plan-body"><b>🛠 Улучшить снаряжение: ${esc(e.name)} → ур. ${e.nextLevel}</b><div class="rmb-plan-detail">${esc(eff.join(" · "))}.<br>Цена: ${esc(fmtCost(e.cost))} · 1 ОД</div></div></li>`;
        }
        const u = st.u;
        return `<li class="rmb-plan-item"><span class="rmb-plan-num">${i + 1}</span><div class="rmb-plan-body"><b>👥 Нанять: ${esc(u.name)} ×${st.qty}</b><div class="rmb-plan-detail">+${esc(fmt1(st.gainAtk))} к натиску и +${esc(fmt1(st.gainDef))} к обороне (база).<br>Всего: ${esc(fmtCost(scaledCost(u.cost, st.qty)))} · 1 ОД</div></div></li>`;
      });
      parts.push(`<ol class="rmb-plan">${items.join("")}</ol>`);
      parts.push(`<div class="rmb-plan-total">Итого по плану: <b>+${esc(fmt1(m.totalAtkGain))}</b> к натиску и <b>+${esc(fmt1(m.totalDefGain))}</b> к обороне (база) · шагов: ${m.plan.length} · ОД: ${m.plan.length}</div>`);
    }
    if (m.altEquip) {
      const e = m.altEquip;
      const eff = [];
      if (e.bAtk) eff.push(`+${fmt1(e.bAtk)}% к натиску ${fmt1(e.cnt)} отр. (≈ +${fmt1(e.gainAtk)})`);
      if (e.bDef) eff.push(`+${fmt1(e.bDef)}% к обороне ${fmt1(e.cnt)} отр. (≈ +${fmt1(e.gainDef)})`);
      parts.push(`<div class="rmb-adv-note">💡 Ещё выгодно: <b>${esc(e.name)} → ур. ${e.nextLevel}</b> — ${esc(eff.join(", "))}. Цена: ${esc(fmtCost(e.cost))} · 1 ОД.</div>`);
    }
    for (const w of m.warnings) parts.push(`<div class="rmb-adv-warn">⚠ ${esc(w)}</div>`);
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

  function verdictHtml(p, d) {
    if (!(d && d.def != null && d.def > 0 && p.landCount > 0)) return "";
    const ratio = p.atk / d.def;
    const attacker = ratio >= 1;
    const txt = attacker ? `Перевес атакующего ×${fmt2(ratio)}` : `Перевес защитника ×${fmt2(1 / ratio)}`;
    return `<div class="rmb-verdict ${attacker ? "atk" : "def"}">${esc(txt)}</div>`;
  }

  function campaignHtml(data, g, c) {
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

    const d = defenderEstimate(data, g, t);
    let action = "";
    if (isAttack) {
      let defLine = "";
      if (d.kind === "reb") defLine = `🛡 Гарнизон: <b>${esc(fmt1(t.gar))} сотен</b> ополчения → оборона <b>≈${esc(fmt1(d.def))}</b>`;
      else if (d.kind === "self") defLine = `🛡 Ваша рать: <b>⚔ ${esc(fmt1(d.atk))} / 🛡 ${esc(fmt1(d.def))}</b>${t.fort ? ` <span class="rmb-muted">(с острогом)</span>` : ""}`;
      else defLine = `🛡 ${esc(d.line.replace(/^Защитники — /, ""))}`;
      action = `<div class="rmb-defblock"><div class="rmb-def-line">${defLine}</div>${verdictHtml(p, d)}</div>`;
    } else if (isReinf) {
      const where = t.self ? "＋ Подкрепление в вашу область" : (t.reb ? "＋ Усиление мятежников" : `＋ Подкрепление державе ${esc(t.ownerName)}`);
      action = `<div class="rmb-inline-alert${t.self ? " green" : ""}">${where}</div>`;
    } else {
      action = `<div class="rmb-def-line rmb-muted">🛡 ${esc(d.line)}</div>`;
    }

    const det = [];
    det.push(`Состав: ${fmtUnits(data, g, c.units)}`);
    if (sub.length) det.push(`Отряды: ${sub.join(" · ")}`);
    const rline = [`Держава: ${realm ? realm.name : c.realm}${relTxt ? ` [${relTxt}]` : ""}`];
    if (realm && realm.army != null) rline.push(`рать ≈${fmt1(realm.army)} сотен (оценка)`);
    if (realm && realm.fleet != null) rline.push(`флот ${fmt1(realm.fleet)}`);
    if (realm && realm.transport != null) rline.push(`обоз ${fmt1(realm.transport)}`);
    det.push(rline.join(" · "));
    det.push(`Цель: ${t.name} · ${t.reb ? "мятежники" : (t.self ? "наша область" : `держава ${t.ownerName}${relLabel(t.rel) ? ` [${relLabel(t.rel)}]` : ""}`)} · ${t.terrain} · ${t.fort ? `острог ${t.fort} (+${Math.round(t.fort * rate * 100)}% к обороне)` : "острог 0"}`);
    det.push(d.line);
    if (isAttack && d.def != null && d.def > 0 && p.landCount > 0) det.push(`Оценка боя (база, без бонусов и местного ополчения): натиск ${fmt1(p.atk)} против обороны ${fmt1(d.def)}`);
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
  <div class="rmb-target">${ownerBadge} <span class="rmb-badge">${esc(t.terrain)}</span>${fortBadge ? ` ${fortBadge}` : ""}</div>
  ${action}
  <details>
    <summary>Подробнее</summary>
    <div class="rmb-details">${det.map(esc).join("\n")}</div>
  </details>
</div>`;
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
      st.currentCount = foreign.length;
      const sm = summaryModel(data, g);
      st.summaryHtml = renderSummaryHtml(sm);
      let adv = null;
      try { adv = advisorModel(data, g, sm); } catch (e) { adv = null; log("Советник: " + (e.message || e)); }
      st.advisorHtml = adv ? renderAdvisorHtml(adv) : "";
      st.unitsHtml = adv ? renderUnitsHtml(adv) : "";
      st.cardsHtml = foreign.map(c => campaignHtml(data, g, c)).join("");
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
    if (st.ui.units) st.ui.units.innerHTML = st.unitsHtml || "";
    if (st.ui.summary) st.ui.summary.innerHTML = st.summaryHtml || '<div class="rmb-empty">Расчёт…</div>';
    if (st.ui.list) {
      const head = `<div class="rmb-section-title">🚩 Чужие походы <span class="rmb-tiny">${st.currentCount ? `${st.currentCount} на радаре` : ""}</span></div>`;
      const body = st.cardsHtml || '<div class="rmb-empty">Чужих походов сейчас нет — можно спокойно заниматься хозяйством 🌿</div>';
      st.ui.list.innerHTML = head + body + '<div class="rmb-foot">Цифры «база» — по уставным натиску и обороне отрядов. Полная раскладка — в «Подробнее» внутри карточки похода.</div>';
    }
    st.ui.toggle.textContent = st.timer ? "⏸ Пауза" : "▶ Запустить";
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

  const CSS = `
#rmb-root{position:fixed;right:10px;bottom:70px;z-index:2147483647;font:13px/1.4 system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;max-width:min(94vw,430px);color:#2b1d10}
#rmb-panel{display:none;margin-bottom:8px;background:#fffdf5;border:1px solid #c9b58a;border-radius:16px;box-shadow:0 10px 30px rgba(0,0,0,.35);overflow:hidden}
.rmb-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;background:#3c2414;color:#fdf6e3}
.rmb-title{font-weight:700;font-size:14px;white-space:nowrap}
.rmb-chip{font-size:11px;background:rgba(255,255,255,.16);border-radius:999px;padding:2px 8px;white-space:nowrap}
.rmb-body{padding:10px 12px 8px;display:flex;flex-direction:column;gap:10px;max-height:74vh;overflow-y:auto;-webkit-overflow-scrolling:touch}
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
.rmb-controls{display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:8px 12px;border-top:1px solid #e3d6bb;background:#faf3e3}
.rmb-btn{border:1px solid #c9b58a;background:#fffdf5;color:#2b1d10;border-radius:9px;padding:5px 10px;font-size:12px;font-weight:600;line-height:1.3}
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
.rmb-adv-warn{font-size:11.5px;border-radius:8px;padding:5px 8px;margin-top:6px;background:#fbe9df;color:#8a3b1f;line-height:1.4}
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
.rmb-fab{width:48px;height:48px;border-radius:50%;border:0;background:#3c2414;color:#fff;font-size:21px;box-shadow:0 4px 14px rgba(0,0,0,.35);margin-left:auto;display:block}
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

    const body = document.createElement("div");
    body.className = "rmb-body";

    const advisor = document.createElement("div");
    advisor.id = "rmb-advisor";
    advisor.className = "rmb-advisor";

    const summary = document.createElement("div");
    summary.id = "rmb-summary";
    summary.className = "rmb-summary";
    summary.innerHTML = '<div class="rmb-empty">Расчёт…</div>';

    const units = document.createElement("div");
    units.id = "rmb-units";
    units.className = "rmb-units";

    const list = document.createElement("div");
    list.id = "rmb-list";
    list.className = "rmb-list";

    const logsWrap = document.createElement("details");
    logsWrap.className = "rmb-logs-wrap";
    const logsSum = document.createElement("summary");
    logsSum.textContent = "📜 Журнал событий";
    const logs = document.createElement("div");
    logs.id = "rmb-logs";
    logs.className = "rmb-details rmb-logs-body";
    logsWrap.append(logsSum, logs);

    body.append(advisor, summary, units, list, logsWrap);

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
    autoLbl.append(autoChk, document.createTextNode(`Авто-покупка: 1 зерно ≤ ${CFG.maxUnitPrice} сер.`));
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

    panel.append(head, body, controls);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "rmb-fab";
    btn.textContent = "🤖";
    btn.title = "Монитор и советник";
    btn.onclick = () => {
      panel.style.display = panel.style.display === "none" ? "block" : "none";
      renderStatus();
      renderLogs();
    };

    root.append(panel, btn);
    document.body.appendChild(root);

    st.ui = { root, panel, status, advisor, summary, units, list, logs, toggle, autoChk };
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
        document.getElementById("rmb-style")?.remove();
        st.ui = null;
        delete window.__rusMonitorBot;
      }
    };
    log("Монитор запущен (наблюдение, авто-покупка выключена)");
    start();
  })();
})();
