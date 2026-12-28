// Returns aggregated stats for the dashboard at /stats/. Protected by the STATS_KEY env var.
// Finished days are summarised once and cached as s/<day>; today is always computed live.
import { getStore } from "@netlify/blobs";
import { timingSafeEqual } from "node:crypto";

const POINT_CAP = 4000;
const VOL_ID = /^[a-z0-9]{1,20}-v\d{1,3}$/;
const inc = (o, k, n = 1) => { if (k === undefined || k === null || k === "") return; o[k] = (o[k] || 0) + n; };

function emptyDay(day) {
  return {
    day, pv: 0, visitors: [], pages: {}, refs: {}, utm: {}, countries: {}, cities: {}, devices: {}, browsers: {}, os: {}, langs: {},
    hours: Array(24).fill(0), timeSum: 0, timeN: 0, scroll: { "25": 0, "50": 0, "75": 0, "100": 0 },
    clicks: {}, points: [], dlgPoints: [], events: {}, evVisitors: {}, books: {}, bookFinish: {},
    focusDepth: {}, volDepth: {}, vols: {}, outbound: {}, gateSecs: 0, gateN: 0, focusSecs: 0, focusN: 0
  };
}

async function mapLimit(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

async function summariseDay(store, day) {
  const { blobs } = await store.list({ prefix: `e/${day}/` });
  const recs = (await mapLimit(blobs, 25, b => store.get(b.key, { type: "json" }).catch(() => null))).filter(Boolean);
  const s = emptyDay(day);
  const visitors = new Set(), evV = {};
  const volBest = new Map(); // visitor|volume -> deepest page, so each person counts once per volume per day
  const views = new Map(); // pid -> merged page view

  for (const r of recs) {
    let pv = views.get(r.pid);
    if (!pv) { pv = { ...r, events: [], time: 0, scroll: 0, pvSeen: false }; views.set(r.pid, pv); }
    pv.time = Math.max(pv.time, r.time || 0);
    pv.scroll = Math.max(pv.scroll, r.scroll || 0);
    pv.pvSeen = pv.pvSeen || r.pv;
    pv.at = Math.min(pv.at, r.at);
    pv.events.push(...(r.events || []));
  }

  for (const pv of views.values()) {
    visitors.add(pv.v);
    s.pv++;
    inc(s.pages, pv.path);
    if (pv.ref) inc(s.refs, pv.ref);
    if (pv.utm?.s) inc(s.utm, [pv.utm.s, pv.utm.m, pv.utm.c].filter(Boolean).join(" / "));
    inc(s.countries, pv.country ? `${pv.country}|${pv.countryName}` : "??|Unknown");
    if (pv.city) inc(s.cities, `${pv.city}, ${pv.country}`);
    inc(s.devices, pv.device); inc(s.browsers, pv.br); inc(s.os, pv.os); inc(s.langs, pv.lang);
    s.hours[new Date(pv.at).getUTCHours()]++;
    if (pv.time > 0) { s.timeSum += pv.time; s.timeN++; }
    for (const b of [25, 50, 75, 100]) if (pv.scroll >= b) s.scroll[b]++;

    let focusBest = 0, volPageBest = 0;
    for (const e of pv.events) {
      inc(s.events, e.t);
      (evV[e.t] ||= new Set()).add(pv.v);
      if (e.t === "click") {
        inc(s.clicks, `${pv.path}|${e.dlg || ""}|${e.el || "(empty area)"}`);
        const pt = { p: pv.path, d: pv.device, x: e.x, y: e.y, h: e.h };
        if (e.dlg) { pt.g = e.dlg; if (s.dlgPoints.length < POINT_CAP) s.dlgPoints.push(pt); }
        else if (s.points.length < POINT_CAP) s.points.push(pt);
      }
      if (e.t === "book_open") inc(s.books, e.book);
      if (e.t === "book_finish") inc(s.bookFinish, e.src ? e.src.split("/")[1] : e.book);
      if (e.t === "focus_page") focusBest = Math.max(focusBest, e.page || 0);
      if (e.t === "vol_page") volPageBest = Math.max(volPageBest, e.page || 0);
      if (e.t === "vol_read" && VOL_ID.test(e.vol) && e.page >= 1 && e.of >= e.page && e.of <= 200) {
        const k = `${pv.v}|${e.vol}`, prev = volBest.get(k);
        if (!prev || e.page > prev.page) volBest.set(k, { vol: e.vol, page: e.page, of: e.of });
      }
      if (e.t === "outbound") inc(s.outbound, e.href);
      if (e.t === "gate_close") { s.gateSecs += e.secs || 0; s.gateN++; }
      if (e.t === "focus_close") { s.focusSecs += e.secs || 0; s.focusN++; }
    }
    if (focusBest) inc(s.focusDepth, focusBest);
    if (volPageBest) { s.volDepth[pv.path] ||= {}; inc(s.volDepth[pv.path], volPageBest); }
  }
  for (const { vol, page, of } of volBest.values()) {
    const o = (s.vols[vol] ||= { opened: 0, started: 0, finished: 0, pageSum: 0, of: 0 });
    o.opened++; o.pageSum += page; o.of = Math.max(o.of, of);
    if (page >= 2) o.started++;
    if (page === of) o.finished++;
  }
  s.visitors = [...visitors];
  for (const k in evV) s.evVisitors[k] = [...evV[k]];
  return s;
}

function mergeObj(a, b) { for (const k in b) a[k] = (a[k] || 0) + b[k]; }

export default async (req) => {
  const key = process.env.STATS_KEY || "";
  const given = req.headers.get("x-stats-key") || "";
  const ok = key && given.length === key.length && timingSafeEqual(Buffer.from(given), Buffer.from(key));
  if (!ok) return Response.json({ error: "unauthorized" }, { status: 401 });

  const url = new URL(req.url);
  const days = Math.min(365, Math.max(1, +url.searchParams.get("days") || 30));
  const store = getStore("stats");
  const today = new Date().toISOString().slice(0, 10);
  const dayList = [];
  for (let i = days - 1; i >= 0; i--) dayList.push(new Date(Date.now() - i * 864e5).toISOString().slice(0, 10));

  const summaries = await mapLimit(dayList, 6, async day => {
    if (day !== today) {
      const cached = await store.get(`s/${day}`, { type: "json" }).catch(() => null);
      if (cached) return cached;
    }
    const s = await summariseDay(store, day);
    if (day !== today) await store.setJSON(`s/${day}`, s);
    return s;
  });

  const tot = emptyDay("total");
  const visitors = new Set(), evV = {};
  const series = [];
  for (const s of summaries) {
    series.push({ day: s.day, pv: s.pv, uv: s.visitors.length, signups: s.events.signup_success || 0, submits: s.events.signup_submit || 0 });
    tot.pv += s.pv; s.visitors.forEach(v => visitors.add(v));
    for (const f of ["pages", "refs", "utm", "countries", "cities", "devices", "browsers", "os", "langs", "clicks", "events", "books", "bookFinish", "focusDepth", "outbound", "scroll"]) mergeObj(tot[f], s[f]);
    for (const p in s.volDepth) mergeObj(tot.volDepth[p] ||= {}, s.volDepth[p]);
    for (const v in s.vols || {}) { // days cached before volume tracking have no vols
      const { of, ...counts } = s.vols[v], o = (tot.vols[v] ||= { of: 0 });
      mergeObj(o, counts); o.of = Math.max(o.of, of);
    }
    s.hours.forEach((n, i) => (tot.hours[i] += n));
    for (const f of ["timeSum", "timeN", "gateSecs", "gateN", "focusSecs", "focusN"]) tot[f] += s[f];
    for (const k in s.evVisitors) { const set = (evV[k] ||= new Set()); s.evVisitors[k].forEach(v => set.add(v)); }
    if (tot.points.length < POINT_CAP * 2) tot.points.push(...s.points.slice(0, POINT_CAP * 2 - tot.points.length));
    if (tot.dlgPoints.length < POINT_CAP * 2) tot.dlgPoints.push(...s.dlgPoints.slice(0, POINT_CAP * 2 - tot.dlgPoints.length));
  }
  tot.uv = visitors.size;
  tot.evUV = Object.fromEntries(Object.entries(evV).map(([k, v]) => [k, v.size]));
  delete tot.visitors; delete tot.evVisitors;
  return Response.json({ days, from: dayList[0], to: today, series, total: tot }, { headers: { "cache-control": "no-store" } });
};

export const config = { path: "/api/stats" };
