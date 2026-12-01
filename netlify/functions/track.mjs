// Receives batched events from /t.js and stores each batch in Netlify Blobs.
// No cookies or IPs are stored: the visitor is a daily-rotating, salted hash.
import { getStore } from "@netlify/blobs";
import { createHash, randomBytes } from "node:crypto";

const BOT = /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|embedly|whatsapp|telegram|discord|curl|wget|python|java\/|go-http/i;

function uaInfo(ua) {
  const os = /android/i.test(ua) ? "Android" : /iphone|ipad|ipod/i.test(ua) ? "iOS" : /windows/i.test(ua) ? "Windows"
    : /mac os/i.test(ua) ? "macOS" : /linux/i.test(ua) ? "Linux" : "Other";
  const br = /edg\//i.test(ua) ? "Edge" : /opr\/|opera/i.test(ua) ? "Opera" : /samsungbrowser/i.test(ua) ? "Samsung"
    : /instagram/i.test(ua) ? "Instagram app" : /fban|fbav/i.test(ua) ? "Facebook app" : /tiktok|musical_ly/i.test(ua) ? "TikTok app"
    : /chrome|crios/i.test(ua) ? "Chrome" : /firefox|fxios/i.test(ua) ? "Firefox" : /safari/i.test(ua) ? "Safari" : "Other";
  return { os, br };
}

const clip = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");

export default async (req, context) => {
  if (req.method !== "POST") return new Response("ok");
  const ua = req.headers.get("user-agent") || "";
  if (!ua || BOT.test(ua)) return new Response(null, { status: 204 });
  const raw = await req.text();
  if (raw.length > 60000) return new Response(null, { status: 413 });
  let b;
  try { b = JSON.parse(raw); } catch { return new Response(null, { status: 400 }); }
  if (!b || typeof b.pid !== "string") return new Response(null, { status: 400 });

  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const salt = process.env.STATS_SALT || "comic-shelf";
  const v = createHash("sha256").update(`${salt}|${day}|${context.ip || ""}|${ua}`).digest("hex").slice(0, 16);
  const { os, br } = uaInfo(ua);

  const rec = {
    v, pid: clip(b.pid, 24), at: now.getTime(),
    path: clip(b.path, 80), ref: clip(b.ref, 80), w: +b.w || 0, device: clip(b.device, 10), lang: clip(b.lang, 5),
    utm: b.utm && typeof b.utm === "object" ? { s: clip(b.utm.s, 40), m: clip(b.utm.m, 40), c: clip(b.utm.c, 60) } : {},
    country: context.geo?.country?.code || "", countryName: context.geo?.country?.name || "", city: context.geo?.city || "",
    os, br, pv: !!b.pv, scroll: Math.min(100, +b.scroll || 0), time: Math.min(7200, +b.time || 0),
    events: Array.isArray(b.events) ? b.events.slice(0, 60) : []
  };

  const store = getStore("stats");
  await store.setJSON(`e/${day}/${now.getTime()}-${randomBytes(4).toString("hex")}`, rec);
  return new Response(null, { status: 204 });
};

export const config = { path: "/api/track" };
