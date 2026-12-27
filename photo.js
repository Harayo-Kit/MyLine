"use strict";
/* MyLine photo editor + viewer. Canvas-based, no external library.
   ML_PHOTO_EDIT(file,{aspect}) -> Promise<File|null>
   ML_PHOTO_VIEW(urls,index)    -> large viewer with swipe / arrows */
(function () {
  const FILTERS = [
    ["normal", "filterNormal", ""],
    ["warm", "filterWarm", "sepia(.35) saturate(1.25) hue-rotate(-8deg)"],
    ["cool", "filterCool", "saturate(1.1) hue-rotate(12deg) contrast(1.05)"],
    ["vivid", "filterVivid", "saturate(1.65) contrast(1.12)"],
    ["mono", "filterMono", "grayscale(1) contrast(1.08)"],
    ["rose", "filterRose", "sepia(.28) saturate(1.35) hue-rotate(-18deg)"],
  ];
  const tt = (k, fb) => (typeof t === "function" ? t(k) : fb);
  const escA = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

  function overlay(id, cls, html) {
    document.getElementById(id)?.remove();
    const el = document.createElement("div");
    el.id = id; el.className = cls; el.innerHTML = html;
    document.body.appendChild(el);
    document.body.classList.add("sheet-locked");
    return el;
  }
  function closeOverlay(el) {
    el.remove();
    if (!document.querySelector(".pe-overlay,.pv-viewer"))
      document.body.classList.remove("sheet-locked");
  }

  /* ---------------- Editor ---------------- */
  window.ML_PHOTO_EDIT = function (file, opts = {}) {
    return new Promise((resolve) => {
      if (!file || !file.type.startsWith("image/") || file.type === "image/gif") {
        resolve(file || null); return;
      }
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => start();
      img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;

      function start() {
        const st = {
          aspect: opts.aspect || null, /* null=free, 1, 0.8 */
          rot: 0, straight: 0, zoom: 1, ox: 0, oy: 0,
          filter: "normal", bright: 100,
        };
        const el = overlay("photoEditor", "pe-overlay", `
        <div class="pe-head">
          <button type="button" class="pe-btn pe-cancel">✕ ${tt("peCancel", "Cancel")}</button>
          <strong>${tt("peTitle", "Edit photo")}</strong>
          <button type="button" class="pe-btn pe-done">${tt("peDone", "Done")} ✓</button>
        </div>
        <div class="pe-stage"><canvas class="pe-canvas"></canvas>
          <div class="pe-frame"></div>
          <p class="pe-hint">${tt("peHint", "Drag to move · slider to zoom")}</p>
        </div>
        <div class="pe-tools">
          <div class="pe-row pe-aspects">
            <button type="button" data-aspect="free">${tt("peFree", "Free")}</button>
            <button type="button" data-aspect="1">1:1</button>
            <button type="button" data-aspect="0.8">4:5</button>
            <button type="button" class="pe-rotate">⟳ ${tt("peRotate", "Rotate")}</button>
          </div>
          <label class="pe-slider"><span>${tt("peZoom", "Zoom")}</span>
            <input type="range" class="pe-zoom" min="100" max="300" value="100"></label>
          <label class="pe-slider"><span>${tt("peStraight", "Straighten")}</span>
            <input type="range" class="pe-straight" min="-15" max="15" value="0"></label>
          <label class="pe-slider"><span>${tt("peBright", "Brightness")}</span>
            <input type="range" class="pe-bright" min="50" max="150" value="100"></label>
          <div class="pe-row pe-filters">${FILTERS.map(([id, key]) =>
            `<button type="button" data-filter="${id}">${tt(key, id)}</button>`).join("")}
          </div>
        </div>`);
        const canvas = el.querySelector(".pe-canvas");
        const frame = el.querySelector(".pe-frame");
        const stage = el.querySelector(".pe-stage");
        const ctx = canvas.getContext("2d");

        function frameSize() {
          const sw = stage.clientWidth, sh = stage.clientHeight;
          const asp = st.aspect || (img.naturalWidth / img.naturalHeight);
          let w = Math.min(sw - 24, (sh - 24) * asp);
          let h = w / asp;
          if (h > sh - 24) { h = sh - 24; w = h * asp; }
          return { w, h, asp };
        }
        function draw(c, W, H) {
          const { asp } = frameSize();
          const scaleBase = Math.max(W / img.naturalWidth, H / img.naturalHeight);
          const s = scaleBase * st.zoom;
          const f = FILTERS.find(([id]) => id === st.filter)[2];
          c.save();
          c.clearRect(0, 0, W, H);
          c.fillStyle = "#111"; c.fillRect(0, 0, W, H);
          c.filter = `brightness(${st.bright}%) ${f}`.trim();
          c.translate(W / 2 + st.ox * (W / frameSize().w), H / 2 + st.oy * (H / frameSize().h));
          c.rotate((st.rot + st.straight) * Math.PI / 180);
          c.drawImage(img, -img.naturalWidth * s / 2, -img.naturalHeight * s / 2,
            img.naturalWidth * s, img.naturalHeight * s);
          c.restore();
          if (st.filter === "rose" || st.filter === "warm") {
            c.save(); c.globalCompositeOperation = "overlay";
            c.fillStyle = st.filter === "rose" ? "rgba(225,29,99,.28)" : "rgba(255,150,50,.22)";
            c.fillRect(0, 0, W, H); c.restore();
          }
          return asp;
        }
        function render() {
          const { w, h } = frameSize();
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          canvas.width = w * dpr; canvas.height = h * dpr;
          canvas.style.width = w + "px"; canvas.style.height = h + "px";
          frame.style.width = w + "px"; frame.style.height = h + "px";
          draw(ctx, canvas.width, canvas.height);
          el.querySelectorAll("[data-aspect]").forEach((b) =>
            b.classList.toggle("active",
              (b.dataset.aspect === "free" && !st.aspect) ||
              Number(b.dataset.aspect) === st.aspect));
          el.querySelectorAll("[data-filter]").forEach((b) =>
            b.classList.toggle("active", b.dataset.filter === st.filter));
        }
        render();
        window.addEventListener("resize", render);

        el.querySelectorAll("[data-aspect]").forEach((b) =>
          b.addEventListener("click", () => {
            st.aspect = b.dataset.aspect === "free" ? null : Number(b.dataset.aspect);
            st.ox = st.oy = 0; render();
          }));
        el.querySelector(".pe-rotate").addEventListener("click", () => {
          st.rot = (st.rot + 90) % 360; st.ox = st.oy = 0; render();
        });
        el.querySelector(".pe-zoom").addEventListener("input", (e) => {
          st.zoom = e.target.value / 100; render();
        });
        el.querySelector(".pe-straight").addEventListener("input", (e) => {
          st.straight = Number(e.target.value); render();
        });
        el.querySelector(".pe-bright").addEventListener("input", (e) => {
          st.bright = Number(e.target.value); render();
        });
        el.querySelectorAll("[data-filter]").forEach((b) =>
          b.addEventListener("click", () => { st.filter = b.dataset.filter; render(); }));

        let drag = null;
        canvas.addEventListener("pointerdown", (e) => {
          drag = { x: e.clientX, y: e.clientY, ox: st.ox, oy: st.oy };
          canvas.setPointerCapture(e.pointerId);
        });
        canvas.addEventListener("pointermove", (e) => {
          if (!drag) return;
          st.ox = drag.ox + (e.clientX - drag.x);
          st.oy = drag.oy + (e.clientY - drag.y);
          render();
        });
        canvas.addEventListener("pointerup", () => { drag = null; });
        canvas.addEventListener("pointercancel", () => { drag = null; });

        function finish(out) {
          window.removeEventListener("resize", render);
          URL.revokeObjectURL(url);
          closeOverlay(el);
          resolve(out);
        }
        el.querySelector(".pe-cancel").addEventListener("click", () => finish(null));
        el.querySelector(".pe-done").addEventListener("click", () => {
          const { asp } = frameSize();
          const W = Math.round(Math.min(1600, Math.max(720, img.naturalWidth)));
          const H = Math.round(W / asp);
          const out = document.createElement("canvas");
          out.width = W; out.height = H;
          draw(out.getContext("2d"), W, H);
          out.toBlob((blob) => {
            if (!blob) { finish(file); return; }
            const name = (file.name || "photo").replace(/\.[^.]+$/, "") + ".jpg";
            finish(new File([blob], name, { type: "image/jpeg" }));
          }, "image/jpeg", 0.9);
        });
      }
    });
  };

  /* ---------------- Viewer ---------------- */
  window.ML_PHOTO_VIEW = function (urls, index = 0, opts = {}) {
    const list = (urls || []).filter(Boolean);
    if (!list.length) return;
    let i = Math.min(Math.max(0, index), list.length - 1);
    const el = overlay("photoViewer", "pv-viewer", `
      <button type="button" class="pv-view-close" aria-label="Close">✕</button>
      <div class="pv-view-count"></div>
      <img class="pv-view-img" alt="">
      <button type="button" class="pv-view-nav pv-view-prev" aria-label="Previous">‹</button>
      <button type="button" class="pv-view-nav pv-view-next" aria-label="Next">›</button>
      <div class="pv-view-reactions"></div>
      <div class="pv-view-dots"></div>`);
    const img = el.querySelector(".pv-view-img");
    function show() {
      img.src = list[i];
      el.querySelector(".pv-view-count").textContent = `${i + 1} / ${list.length}`;
      el.querySelector(".pv-view-prev").classList.toggle("hidden", list.length < 2);
      el.querySelector(".pv-view-next").classList.toggle("hidden", list.length < 2);
      el.querySelector(".pv-view-dots").innerHTML = list.map((_, n) =>
        `<span class="${n === i ? "active" : ""}"></span>`).join("");
      const bar = el.querySelector(".pv-view-reactions");
      bar.innerHTML = (opts.ownerId && window.ML_PHOTO_REACTION_BAR)
        ? window.ML_PHOTO_REACTION_BAR(opts.ownerId, list[i]) : "";
      bar.querySelectorAll("[data-photo-react]").forEach((b) =>
        b.addEventListener("click", async (e) => {
          e.stopPropagation();
          if (window.ML_PHOTO_REACT)
            await window.ML_PHOTO_REACT(opts.ownerId, list[i], b.dataset.photoReact);
          show();
        }));
    }
    const step = (d) => { i = (i + d + list.length) % list.length; show(); };
    el.querySelector(".pv-view-close").addEventListener("click", () => closeOverlay(el));
    el.querySelector(".pv-view-prev").addEventListener("click", () => step(-1));
    el.querySelector(".pv-view-next").addEventListener("click", () => step(1));
    el.addEventListener("click", (e) => { if (e.target === el) closeOverlay(el); });
    let tx = null;
    el.addEventListener("touchstart", (e) => { tx = e.touches[0].clientX; }, { passive: true });
    el.addEventListener("touchend", (e) => {
      if (tx == null) return;
      const dx = e.changedTouches[0].clientX - tx; tx = null;
      if (Math.abs(dx) > 45) step(dx < 0 ? 1 : -1);
    }, { passive: true });
    const key = (e) => {
      if (!document.body.contains(el)) { document.removeEventListener("keydown", key); return; }
      if (e.key === "Escape") closeOverlay(el);
      if (e.key === "ArrowRight") step(1);
      if (e.key === "ArrowLeft") step(-1);
    };
    document.addEventListener("keydown", key);
    show();
  };
})();
