/* Comic Shelf stats tracker.
   Cookie-free: no cookies, no IDs stored in the browser. The server derives an anonymous
   daily visitor hash. Events are batched per page view and sent with sendBeacon.
   Opt out on this browser: open /stats/ and press "Don't count my visits". */
(function () {
  try {
    if (localStorage.getItem("stats-ignore") === "1") return;
  } catch (e) {}
  if (/[?&]nostats\b/.test(location.search) || window.top !== window.self) return;
  if (navigator.webdriver) return;

  var ENDPOINT = "/api/track";
  var pid = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  var start = Date.now(), hiddenAt = 0, hiddenTotal = 0;
  var maxScroll = 0, queue = [], sentPV = false;
  var path = location.pathname.replace(/index\.html$/, "") || "/";
  var w = window.innerWidth;
  var device = w < 700 ? "mobile" : w < 1100 ? "tablet" : "desktop";

  function ev(type, data) {
    var e = { t: type, ts: Date.now() - start };
    if (data) for (var k in data) e[k] = data[k];
    queue.push(e);
    if (queue.length >= 25) flush(false);
  }
  window.csTrack = ev;

  function ref() {
    try {
      if (!document.referrer) return "";
      var r = new URL(document.referrer);
      return r.host === location.host ? "" : r.host.replace(/^www\./, "");
    } catch (e) { return ""; }
  }
  var q = new URLSearchParams(location.search);
  var base = {
    pid: pid, path: path, ref: ref(), w: w, device: device,
    lang: (navigator.language || "").slice(0, 5),
    utm: { s: q.get("utm_source") || q.get("ref") || "", m: q.get("utm_medium") || "", c: q.get("utm_campaign") || "" }
  };

  function flush(final) {
    var now = Date.now();
    var active = now - start - hiddenTotal - (hiddenAt ? now - hiddenAt : 0);
    if (!queue.length && !final && sentPV) return;
    var body = JSON.stringify(Object.assign({}, base, {
      pv: !sentPV, events: queue.splice(0), scroll: maxScroll,
      time: Math.round(active / 1000), final: !!final
    }));
    sentPV = true;
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(ENDPOINT, new Blob([body], { type: "text/plain" }))) return;
    } catch (e) {}
    try { fetch(ENDPOINT, { method: "POST", body: body, keepalive: true }); } catch (e) {}
  }

  /* ---- scroll depth ---- */
  function onScroll() {
    var d = document.documentElement;
    var h = Math.max(d.scrollHeight, document.body ? document.body.scrollHeight : 0);
    var pct = Math.min(100, Math.round((window.scrollY + window.innerHeight) / h * 100));
    if (pct > maxScroll) maxScroll = pct;
  }
  window.addEventListener("scroll", onScroll, { passive: true });

  /* ---- clicks: what was clicked and where ---- */
  function label(el) {
    var a = el.getAttribute("aria-label");
    var txt = (a || el.innerText || el.value || el.alt || "").replace(/\s+/g, " ").trim();
    if (!txt && el.querySelector) { var img = el.querySelector("img[alt]"); if (img) txt = img.alt; }
    if (!txt) txt = el.id ? "#" + el.id : el.tagName.toLowerCase();
    return txt.slice(0, 60);
  }
  document.addEventListener("click", function (e) {
    var t = e.target;
    var el = t.closest && (t.closest("a,button,input,select,textarea,label,summary,[data-open],[data-focus],[data-vol2]") || t.closest("img"));
    var dlg = t.closest && t.closest("dialog[open]");
    var d = document.documentElement;
    var data = {
      el: el ? label(el) : "",
      tag: el ? el.tagName.toLowerCase() : t.tagName.toLowerCase(),
      href: el && el.tagName === "A" ? (el.getAttribute("href") || "").slice(0, 120) : "",
      x: Math.round(e.pageX / d.scrollWidth * 1000) / 1000,
      y: Math.round(e.pageY),
      h: d.scrollHeight
    };
    if (dlg) { data.dlg = dlg.id || "dialog"; data.x = Math.round(e.clientX / window.innerWidth * 1000) / 1000; data.y = Math.round(e.clientY / window.innerHeight * 1000) / 1000; data.h = 0; }
    ev("click", data);
    if (el && el.tagName === "A" && el.host && el.host !== location.host) ev("outbound", { href: el.href.slice(0, 160) });
  }, true);

  /* ---- site-specific events (main page) ---- */
  document.addEventListener("click", function (e) {
    var t = e.target.closest && e.target.closest("[data-open],[data-focus],[data-vol2],[data-vol]");
    if (!t) return;
    if (t.dataset.open) ev("book_open", { book: t.dataset.open });
    else if (t.hasAttribute("data-focus")) ev("focus_open");
    else if (t.hasAttribute("data-vol2")) ev("vol2_click");
    else if (t.dataset.vol) ev("book_vol", { vol: +t.dataset.vol + 1 });
  }, true);

  function watchDialog(id, name) {
    var d = document.getElementById(id);
    if (!d) return;
    var openedAt = 0;
    new MutationObserver(function () {
      if (d.open && !openedAt) { openedAt = Date.now(); ev(name + "_show"); }
      else if (!d.open && openedAt) { ev(name + "_close", { secs: Math.round((Date.now() - openedAt) / 1000) }); openedAt = 0; }
    }).observe(d, { attributes: true, attributeFilter: ["open"] });
  }

  /* Every volume, same event: vol_read {vol: "mom-v4", page: deepest page so far, of: pages}.
     Page 1 means "opened"; page === of means "finished". */
  var volBest = {};
  function volRead(vol, page, of) {
    if (page <= (volBest[vol] || 0)) return;
    volBest[vol] = page;
    ev("vol_read", { vol: vol, page: page, of: of });
  }
  function deepest(imgs) {
    for (var i = imgs.length; i > 0; i--) if (imgs[i - 1].getBoundingClientRect().top < window.innerHeight * 0.5) return i;
    return 1;
  }
  function watchVolumes() {
    function watch(id, find) {
      var d = document.getElementById(id);
      if (!d) return;
      var check = function () {
        var f = d.open && find(d);
        if (f && f.imgs.length) volRead(f.vol, deepest(f.imgs), f.imgs.length);
      };
      d.addEventListener("scroll", check, { passive: true });
      new MutationObserver(check).observe(d, { attributes: true, attributeFilter: ["open"], childList: true, subtree: true });
      check();
    }
    watch("reader", function (d) {
      var imgs = d.querySelectorAll(".art-page");
      var m = imgs.length && /books\/([a-z0-9]+-v\d+)\//.exec(imgs[0].getAttribute("src"));
      return m && { vol: m[1], imgs: imgs };
    });
    watch("focusReader", function (d) { return { vol: "focus-v1", imgs: d.querySelectorAll(".fr-pages > img") }; });
  }

  /* Focus Vol. 1 in-page reader: deepest page reached */
  function watchFocusPages() {
    var fr = document.getElementById("focusReader");
    if (!fr) return;
    var imgs = [].slice.call(fr.querySelectorAll(".fr-pages > img")), best = 0;
    fr.addEventListener("scroll", function () {
      for (var i = 0; i < imgs.length; i++) {
        if (imgs[i].getBoundingClientRect().top < window.innerHeight * 0.5 && i + 1 > best) {
          best = i + 1;
          if (best % 5 === 0 || best === imgs.length) ev("focus_page", { page: best, of: imgs.length });
        }
      }
    }, { passive: true });
  }

  /* Book reader: deepest page reached in a multi-page volume */
  function watchBookPages() {
    var r = document.getElementById("reader");
    if (!r) return;
    var best = 0, key = "";
    r.addEventListener("scroll", function () {
      var pages = r.querySelectorAll(".art-page");
      if (!pages.length) return;
      var k = (document.getElementById("rTitle") || {}).textContent + "|" + pages[0].getAttribute("src");
      if (k !== key) { key = k; best = 0; }
      for (var i = 0; i < pages.length; i++) {
        if (pages[i].getBoundingClientRect().top < window.innerHeight * 0.5 && i + 1 > best) {
          best = i + 1;
          if (best === pages.length) ev("book_finish", { book: location.hash.replace("#book-", ""), src: pages[0].getAttribute("src") });
        }
      }
    }, { passive: true });
  }

  /* Standalone volume pages (/volume-1/, /volume-2/): deepest page */
  function watchFigures() {
    var figs = document.querySelectorAll(".pages figure");
    if (!figs.length || !("IntersectionObserver" in window)) return;
    var best = 0, m = /^\/volume-(\d+)\//.exec(path), vol = m && "focus-v" + m[1];
    if (vol) volRead(vol, 1, figs.length);
    var io = new IntersectionObserver(function (list) {
      list.forEach(function (en) {
        if (!en.isIntersecting) return;
        var i = [].indexOf.call(figs, en.target) + 1;
        if (vol) volRead(vol, i, figs.length);
        if (i > best) { best = i; if (best % 5 === 0 || best === figs.length) ev("vol_page", { page: best, of: figs.length }); }
      });
    }, { threshold: 0.4 });
    figs.forEach(function (f) { io.observe(f); });
  }

  /* Signup form */
  function watchForm() {
    var f = document.getElementById("form");
    if (!f) return;
    var started = false;
    f.addEventListener("input", function () { if (!started) { started = true; ev("signup_start", { where: f.closest("dialog") ? "popup" : "hero" }); } });
    f.addEventListener("submit", function () { ev("signup_submit", { where: f.closest("dialog") ? "popup" : "hero" }); flush(false); }, true);
    var ok = document.querySelector(".ml-subscribe-form-48889442 .row-success");
    if (ok) new MutationObserver(function () {
      if (ok.style.display === "block") { ev("signup_success"); flush(false); }
    }).observe(ok, { attributes: true, attributeFilter: ["style"] });
  }

  function init() {
    watchDialog("reader", "reader");
    watchDialog("focusReader", "focus");
    watchDialog("gatePop", "gate");
    watchVolumes();
    watchFocusPages();
    watchBookPages();
    watchFigures();
    watchForm();
    onScroll();
    flush(false);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") { hiddenAt = Date.now(); flush(true); }
    else if (hiddenAt) { hiddenTotal += Date.now() - hiddenAt; hiddenAt = 0; }
  });
  window.addEventListener("pagehide", function () { flush(true); });
  setInterval(function () { flush(false); }, 15000);
})();
