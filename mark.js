/* "Mark as read" on the /volume-N/ pages. Same storage as the shelf: comic-read = {"focus-v2": true, ...}. */
(function () {
  var btn = document.querySelector("[data-mark]");
  if (!btn) return;
  var key = btn.dataset.mark, name = "Vol. " + key.split("-v")[1], on = false;
  function load() { try { return JSON.parse(localStorage.getItem("comic-read") || "{}") || {}; } catch (e) { return {}; } }
  function render() {
    btn.setAttribute("aria-pressed", on);
    btn.textContent = on ? "✓ " + name + " read" : "Mark " + name + " as read";
  }
  function sync() { on = !!load()[key]; render(); }
  btn.addEventListener("click", function () {
    var read = load();
    on = read[key] = !read[key];
    try { localStorage.setItem("comic-read", JSON.stringify(read)); } catch (e) {}
    render();
  });
  window.addEventListener("pageshow", sync);
  window.addEventListener("storage", sync);
  sync();
})();
