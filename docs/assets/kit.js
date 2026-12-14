/* Shared JS kit: theme, reveal-on-scroll, count-up, animated canvas charts, tooltips. No dependencies. */
(() => {
  const K = window.KIT = {};
  const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  K.css = css;
  K.reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  K.ease = t => 1 - Math.pow(1 - t, 3);
  K.easeIO = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  // ---------- theme
  const root = document.documentElement;
  try { const s = localStorage.getItem("ds-theme"); if (s) root.dataset.theme = s; else if (matchMedia("(prefers-color-scheme: dark)").matches) root.dataset.theme = "dark"; } catch (e) {}
  K.onTheme = [];
  document.addEventListener("click", e => {
    const b = e.target.closest("[data-theme-toggle]"); if (!b) return;
    root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
    try { localStorage.setItem("ds-theme", root.dataset.theme); } catch (e) {}
    K.onTheme.forEach(f => f());
  });

  // ---------- nav shadow
  const nav = document.querySelector(".nav");
  if (nav) addEventListener("scroll", () => nav.classList.toggle("scrolled", scrollY > 10), { passive: true });

  // ---------- reveal + count-up
  const fmt = (v, d) => v.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
  K.countUp = el => {
    const end = parseFloat(el.dataset.count), d = +(el.dataset.dec || 0), pre = el.dataset.pre || "", suf = el.dataset.suf || "";
    if (K.reduced) { el.textContent = pre + fmt(end, d) + suf; return; }
    const t0 = performance.now(), dur = 1400;
    const step = now => { const t = Math.min(1, (now - t0) / dur); el.textContent = pre + fmt(end * K.ease(t), d) + suf; if (t < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  };
  K.revealers = new Map();
  const io = new IntersectionObserver(es => es.forEach(e => {
    if (!e.isIntersecting) return;
    e.target.classList.add("in");
    e.target.querySelectorAll("[data-count]").forEach(K.countUp);
    if (e.target.matches("[data-count]")) K.countUp(e.target);
    const f = K.revealers.get(e.target); if (f) { f(); K.revealers.delete(e.target); }
    io.unobserve(e.target);
  }), { threshold: .18 });
  K.observe = (el, fn) => { if (fn) K.revealers.set(el, fn); io.observe(el); };
  addEventListener("DOMContentLoaded", () => document.querySelectorAll(".rv,[data-count]").forEach(el => io.observe(el)));

  // ---------- tooltip
  const tip = document.createElement("div"); tip.className = "tip"; document.body.appendChild(tip);
  K.tip = (html, x, y) => { if (html == null) { tip.style.opacity = 0; return; } tip.innerHTML = html; const w = tip.offsetWidth; tip.style.left = Math.min(innerWidth - w - 8, x + 14) + "px"; tip.style.top = (y - 10 - tip.offsetHeight) + "px"; tip.style.opacity = 1; };

  // ---------- canvas helper
  K.setup = (cv, h) => {
    const dpr = Math.min(2, devicePixelRatio || 1), w = cv.clientWidth; h = h || cv.clientHeight || 300;
    cv.width = w * dpr; cv.height = h * dpr; cv.style.height = h + "px";
    const c = cv.getContext("2d"); c.setTransform(dpr, 0, 0, dpr, 0, 0); return { c, w, h };
  };
  K.animate = (dur, draw, done) => {
    if (K.reduced) { draw(1); done && done(); return; }
    const t0 = performance.now(); let raf;
    const f = now => { const t = Math.min(1, (now - t0) / dur); draw(t); if (t < 1) raf = requestAnimationFrame(f); else done && done(); };
    raf = requestAnimationFrame(f); return () => cancelAnimationFrame(raf);
  };
  const nice = (lo, hi, n = 5) => { const span = hi - lo || 1, step0 = span / n, mag = Math.pow(10, Math.floor(Math.log10(step0))), r = step0 / mag;
    const step = (r > 5 ? 10 : r > 2 ? 5 : r > 1 ? 2 : 1) * mag; const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step; const t = []; for (let v = a; v <= b + 1e-9; v += step) t.push(+v.toFixed(10)); return t; };
  K.nice = nice;

  // ---------- line chart (animated draw, hover crosshair)
  K.lineChart = (cv, o) => {
    const state = { o, prog: 0 };
    const render = (p = state.prog) => {
      state.prog = p;
      const { c, w, h } = K.setup(cv, o.height || 320), P = { l: 52, r: 16, t: 14, b: 34 };
      const n = o.x.length, all = o.series.flatMap(s => s.data).concat((o.ranges || []).flatMap(r => r.lo.concat(r.hi))).filter(v => v != null);
      const ticks = nice(o.yMin ?? Math.min(0, ...all), o.yMax ?? Math.max(...all));
      const y0 = ticks[0], y1 = ticks[ticks.length - 1];
      const X = i => P.l + (w - P.l - P.r) * (n === 1 ? .5 : i / (n - 1)), Y = v => P.t + (h - P.t - P.b) * (1 - (v - y0) / (y1 - y0));
      c.font = "12px " + css("--mono"); c.fillStyle = css("--mute"); c.strokeStyle = css("--line"); c.lineWidth = 1;
      ticks.forEach(t => { c.beginPath(); c.moveTo(P.l, Y(t)); c.lineTo(w - P.r, Y(t)); c.stroke(); c.textAlign = "right"; c.fillText(o.yFmt ? o.yFmt(t) : t, P.l - 8, Y(t) + 4); });
      c.textAlign = "center"; const every = Math.ceil(n / (o.xTicks || 6));
      for (let i = 0; i < n; i += every) c.fillText(o.xFmt ? o.xFmt(o.x[i]) : o.x[i], X(i), h - 12);
      (o.bands || []).forEach(b => { c.fillStyle = b.color; c.fillRect(P.l, Y(b.to), w - P.l - P.r, Y(b.from) - Y(b.to)); });
      if (o.yLine != null) { c.setLineDash([4, 4]); c.strokeStyle = css("--warn"); c.beginPath(); c.moveTo(P.l, Y(o.yLine)); c.lineTo(w - P.r, Y(o.yLine)); c.stroke(); c.setLineDash([]); c.fillStyle = css("--warn"); c.textAlign = "left"; c.fillText(o.yLineLabel || "", P.l + 6, Y(o.yLine) - 6); }
      if (o.vLine != null) { const vx = X(o.vLine); c.save(); c.setLineDash([4, 4]); c.strokeStyle = css("--mute"); c.beginPath(); c.moveTo(vx, P.t); c.lineTo(vx, h - P.b); c.stroke(); c.setLineDash([]); c.fillStyle = css("--mute"); c.textAlign = "left"; c.fillText(o.vLineLabel || "", vx + 5, P.t + 12); c.restore(); }
      const upto = p * (n - 1);
      (o.ranges || []).forEach(r => {   // shaded uncertainty band between r.lo and r.hi
        c.save(); c.beginPath(); c.rect(0, 0, X(upto) + 1, h); c.clip(); c.beginPath(); let st = false;
        r.lo.forEach((v, i) => { if (v == null) return; st ? c.lineTo(X(i), Y(v)) : (c.moveTo(X(i), Y(v)), st = true); });
        for (let i = r.hi.length - 1; i >= 0; i--) if (r.hi[i] != null) c.lineTo(X(i), Y(r.hi[i]));
        c.closePath(); c.fillStyle = r.color; c.fill(); c.restore(); });
      o.series.forEach(s => {
        c.save(); c.beginPath(); c.rect(0, 0, X(upto) + 1, h); c.clip();
        if (s.fill) { c.beginPath(); let st = false; s.data.forEach((v, i) => { if (v == null) return; st ? c.lineTo(X(i), Y(v)) : (c.moveTo(X(i), Y(v)), st = true); }); c.lineTo(X(n - 1), Y(y0)); c.lineTo(X(0), Y(y0)); c.closePath();
          const gr = c.createLinearGradient(0, P.t, 0, h - P.b); gr.addColorStop(0, s.color + "55"); gr.addColorStop(1, s.color + "00"); c.fillStyle = gr; c.fill(); }
        c.beginPath(); let st = false; s.data.forEach((v, i) => { if (v == null) { st = false; return; } st ? c.lineTo(X(i), Y(v)) : (c.moveTo(X(i), Y(v)), st = true); });
        c.strokeStyle = s.color; c.lineWidth = s.width || 2; c.setLineDash(s.dash || []); c.lineJoin = "round"; c.globalAlpha = s.alpha ?? 1; c.stroke(); c.restore();
      });
      if (p < 1 && p > 0) { const i = Math.floor(upto); o.series.forEach(s => { const v = s.data[i]; if (v == null) return; c.beginPath(); c.arc(X(upto), Y(v), 4, 0, 7); c.fillStyle = s.color; c.fill(); }); }
      if (state.hover != null && p === 1) { const i = state.hover; c.strokeStyle = css("--mute"); c.setLineDash([3, 3]); c.beginPath(); c.moveTo(X(i), P.t); c.lineTo(X(i), h - P.b); c.stroke(); c.setLineDash([]);
        o.series.forEach(s => { const v = s.data[i]; if (v == null) return; c.beginPath(); c.arc(X(i), Y(v), 4.5, 0, 7); c.fillStyle = s.color; c.fill(); c.strokeStyle = css("--card"); c.lineWidth = 2; c.stroke(); }); }
      state.X = X; state.n = n; state.P = P; state.w = w;
    };
    cv.onmousemove = e => { if (state.prog < 1) return; const r = cv.getBoundingClientRect(), x = e.clientX - r.left; const i = Math.max(0, Math.min(state.n - 1, Math.round((x - state.P.l) / (state.w - state.P.l - state.P.r) * (state.n - 1))));
      state.hover = i; render(1); K.tip(`<b>${o.xFmt ? o.xFmt(o.x[i], true) : o.x[i]}</b><br>` + o.series.filter(s => !s.noTip).map(s => `<span style="color:${s.color}">●</span> ${s.name}: ${s.data[i] == null ? "–" : (o.yFmt ? o.yFmt(s.data[i]) : s.data[i])}`).join("<br>"), e.clientX, e.clientY); };
    cv.onmouseleave = () => { state.hover = null; K.tip(null); render(1); };
    state.play = (dur = 1800) => K.animate(dur, t => render(K.easeIO(t)));
    state.render = render; state.update = no => { Object.assign(o, no); render(1); };
    addEventListener("resize", () => render()); K.onTheme.push(() => render());
    render(0); return state;
  };

  // ---------- bar chart (horizontal, animated grow)
  K.barChart = (cv, o) => {
    const st = { p: 0 };
    const render = (p = st.p) => {
      st.p = p; const rowH = o.rowH || 34, { c, w, h } = K.setup(cv, o.labels.length * rowH + 26), L = o.labelW || 190, R = 64;
      const max = o.max ?? Math.max(...o.values); c.font = "13px " + css("--font");
      o.labels.forEach((lb, i) => {
        const y = i * rowH + 6, v = o.values[i], bw = (w - L - R) * (v / max) * K.ease(Math.min(1, Math.max(0, p * 1.4 - i * .06)));
        c.fillStyle = css("--ink2"); c.textAlign = "right"; c.textBaseline = "middle"; c.fillText(lb, L - 10, y + rowH / 2 - 3);
        c.fillStyle = css("--line"); c.beginPath(); c.roundRect(L, y + 6, w - L - R, rowH - 18, 6); c.fill();
        const col = typeof o.color === "function" ? o.color(i, v) : o.color || css("--acc");
        const gr = c.createLinearGradient(L, 0, L + bw, 0); gr.addColorStop(0, col + "aa"); gr.addColorStop(1, col);
        c.fillStyle = gr; c.beginPath(); c.roundRect(L, y + 6, Math.max(0, bw), rowH - 18, 6); c.fill();
        c.fillStyle = css("--ink"); c.textAlign = "left"; c.font = "600 12.5px " + css("--mono"); c.fillText(o.fmt ? o.fmt(v * Math.min(1, p * 1.2)) : v, L + bw + 8, y + rowH / 2 - 3); c.font = "13px " + css("--font");
      });
    };
    st.play = (dur = 1400) => K.animate(dur, t => render(t)); st.render = render;
    addEventListener("resize", () => render()); K.onTheme.push(() => render()); render(0); return st;
  };

  // ---------- grouped vertical bars (animated)
  K.groupBars = (cv, o) => {
    const st = { p: 0 };
    const render = (p = st.p) => {
      st.p = p; const { c, w, h } = K.setup(cv, o.height || 300), P = { l: 46, r: 10, t: 12, b: 64 };
      const max = Math.max(...o.series.flatMap(s => s.data)), y00 = o.yMin || 0, ticks = nice(y00, max), y1 = ticks[ticks.length - 1], yb = ticks[0];
      const Y = v => P.t + (h - P.t - P.b) * (1 - (v - yb) / (y1 - yb)), gw = (w - P.l - P.r) / o.labels.length, bw = Math.min(22, gw / (o.series.length + 1));
      c.font = "11.5px " + css("--mono"); c.strokeStyle = css("--line"); c.fillStyle = css("--mute");
      ticks.forEach(t => { c.beginPath(); c.moveTo(P.l, Y(t)); c.lineTo(w - P.r, Y(t)); c.stroke(); c.textAlign = "right"; c.fillText(t, P.l - 6, Y(t) + 4); });
      o.labels.forEach((lb, i) => {
        const x0 = P.l + gw * i + (gw - bw * o.series.length) / 2;
        o.series.forEach((s, k) => { const q = K.ease(Math.min(1, Math.max(0, p * 1.6 - i * .05))), v = yb + (s.data[i] - yb) * q; c.fillStyle = s.color; c.beginPath(); c.roundRect(x0 + k * bw, Y(v), bw - 3, Y(yb) - Y(v), [4, 4, 0, 0]); c.fill();
          if (o.valFmt && q > .98) { c.fillStyle = css("--ink"); c.font = "600 11.5px " + css("--mono"); c.textAlign = "center"; c.fillText(o.valFmt(s.data[i]), x0 + k * bw + (bw - 3) / 2, Y(v) - 6); c.font = "11.5px " + css("--mono"); } });
        c.save(); c.translate(P.l + gw * i + gw / 2, h - P.b + 10); c.rotate(-Math.PI / 4); c.textAlign = "right"; c.fillStyle = css("--ink2"); c.font = "11.5px " + css("--font"); c.fillText(lb, 0, 0); c.restore();
      });
      st.geom = { P, gw, w, h };
    };
    cv.onmousemove = e => { if (!st.geom) return; const r = cv.getBoundingClientRect(), i = Math.floor((e.clientX - r.left - st.geom.P.l) / st.geom.gw);
      if (i < 0 || i >= o.labels.length) return K.tip(null); K.tip(`<b>${o.labels[i]}</b><br>` + o.series.map(s => `<span style="color:${s.color}">●</span> ${s.name}: ${s.data[i]}`).join("<br>"), e.clientX, e.clientY); };
    cv.onmouseleave = () => K.tip(null);
    st.play = (dur = 1500) => K.animate(dur, t => render(t)); addEventListener("resize", () => render()); K.onTheme.push(() => render()); render(0); return st;
  };

  // ---------- radial (24h clock) chart
  K.radial = (cv, o) => {
    const st = { p: 0 };
    const render = (p = st.p) => {
      st.p = p; const { c, w, h } = K.setup(cv, o.height || 340), cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 30, r0 = R * .22;
      const all = o.series.flatMap(s => s.data), mn = Math.min(...all) * .92, max = Math.max(...all) * 1.03;
      c.strokeStyle = css("--line"); c.fillStyle = css("--mute"); c.font = "11px " + css("--mono"); c.textAlign = "center"; c.textBaseline = "middle";
      [.25, .5, .75, 1].forEach(f => { c.beginPath(); c.arc(cx, cy, r0 + (R - r0) * f, 0, 7); c.stroke(); c.fillText(Math.round(mn + (max - mn) * f), cx + 4, cy - (r0 + (R - r0) * f) - 7); });
      for (let hr = 0; hr < 24; hr += 3) { const a = hr / 24 * 2 * Math.PI - Math.PI / 2; c.beginPath(); c.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); c.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); c.stroke(); c.fillText(String(hr).padStart(2, "0") + ":00", cx + Math.cos(a) * (R + 16), cy + Math.sin(a) * (R + 16)); }
      o.series.forEach((s, k) => {
        const q = K.ease(Math.min(1, Math.max(0, p * 1.5 - k * .15)));
        c.beginPath(); s.data.forEach((v, i) => { const a = i / 24 * 2 * Math.PI - Math.PI / 2, rr = r0 + (R - r0) * ((v - mn) / (max - mn)) * q; i ? c.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr) : c.moveTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr); });
        c.closePath(); c.fillStyle = s.color + "22"; c.fill(); c.strokeStyle = s.color; c.lineWidth = 2.2; c.stroke();
      });
      c.fillStyle = css("--ink"); c.font = "600 13px " + css("--font"); c.fillText(o.center || "", cx, cy);
    };
    st.play = (dur = 1800) => K.animate(dur, t => render(t)); addEventListener("resize", () => render()); K.onTheme.push(() => render()); render(0); return st;
  };

  // ---------- heatmap
  K.heatmap = (cv, o) => {
    const st = { p: 0 };
    const render = (p = st.p) => {
      st.p = p; const L = o.labelW || 120, T = 64, cell = o.cell || 26, { c, w } = K.setup(cv, T + o.rows.length * cell + 6);
      const cw = (w - L) / o.cols.length, max = o.max ?? Math.max(...o.values.flat());
      c.font = "11.5px " + css("--font"); c.fillStyle = css("--ink2"); c.textBaseline = "middle";
      o.cols.forEach((cl, j) => { c.save(); c.translate(L + cw * j + cw / 2, T - 8); c.rotate(-Math.PI / 4); c.textAlign = "left"; c.fillText(cl, 0, 0); c.restore(); });
      o.rows.forEach((rw, i) => { c.textAlign = "right"; c.fillStyle = css("--ink2"); c.fillText(rw, L - 8, T + i * cell + cell / 2);
        o.cols.forEach((cl, j) => { const v = o.values[i][j], q = K.ease(Math.min(1, Math.max(0, p * 2 - (i + j) * .03)));
          c.fillStyle = o.color(v / max, v); c.globalAlpha = q; c.beginPath(); c.roundRect(L + cw * j + 1.5, T + i * cell + 1.5, cw - 3, cell - 3, 5); c.fill(); c.globalAlpha = 1;
          if (o.showVal && cw > 34) { c.fillStyle = v / max > .55 ? "#fff" : css("--ink2"); c.textAlign = "center"; c.font = "10.5px " + css("--mono"); c.fillText(o.showVal(v), L + cw * j + cw / 2, T + i * cell + cell / 2); c.font = "11.5px " + css("--font"); } }); });
      st.g = { L, T, cell, cw };
    };
    cv.onmousemove = e => { const g = st.g; if (!g) return; const r = cv.getBoundingClientRect(), j = Math.floor((e.clientX - r.left - g.L) / g.cw), i = Math.floor((e.clientY - r.top - g.T) / g.cell);
      if (i < 0 || j < 0 || i >= o.rows.length || j >= o.cols.length) return K.tip(null); K.tip(`<b>${o.rows[i]}</b> · ${o.cols[j]}<br>${o.tipFmt ? o.tipFmt(o.values[i][j]) : o.values[i][j]}`, e.clientX, e.clientY); };
    cv.onmouseleave = () => K.tip(null);
    st.play = (dur = 1400) => K.animate(dur, t => render(t)); addEventListener("resize", () => render()); K.onTheme.push(() => render()); render(0); return st;
  };

  // ---------- scatter (animated fly-in)
  K.scatter = (cv, o) => {
    const st = { p: 0 };
    const render = (p = st.p) => {
      st.p = p; const { c, w, h } = K.setup(cv, o.height || 320), P = { l: 52, r: 14, t: 12, b: 36 };
      const xs = o.points.map(d => d.x), ys = o.points.map(d => d.y), tx = nice(o.xMin ?? Math.min(...xs), o.xMax ?? Math.max(...xs)), ty = nice(o.yMin ?? Math.min(...ys), o.yMax ?? Math.max(...ys));
      const X = v => P.l + (w - P.l - P.r) * (v - tx[0]) / (tx[tx.length - 1] - tx[0]), Y = v => P.t + (h - P.t - P.b) * (1 - (v - ty[0]) / (ty[ty.length - 1] - ty[0]));
      c.font = "11.5px " + css("--mono"); c.strokeStyle = css("--line"); c.fillStyle = css("--mute");
      ty.forEach(t => { c.beginPath(); c.moveTo(P.l, Y(t)); c.lineTo(w - P.r, Y(t)); c.stroke(); c.textAlign = "right"; c.fillText(t, P.l - 6, Y(t) + 4); });
      tx.forEach(t => { c.textAlign = "center"; c.fillText(t, X(t), h - 14); });
      if (o.diag) { c.setLineDash([5, 5]); c.strokeStyle = css("--mute"); c.beginPath(); const a = Math.max(tx[0], ty[0]), b = Math.min(tx[tx.length - 1], ty[ty.length - 1]); c.moveTo(X(a), Y(a)); c.lineTo(X(b), Y(b)); c.stroke(); c.setLineDash([]); }
      o.points.forEach((d, i) => { const q = K.ease(Math.min(1, Math.max(0, p * 1.8 - (i / o.points.length) * .8))); c.globalAlpha = (o.alpha ?? .55) * q;
        c.fillStyle = d.c || o.color || css("--acc"); c.beginPath(); c.arc(X(d.x), Y(ty[0] + (d.y - ty[0]) * q), o.r || 2.6, 0, 7); c.fill(); });
      c.globalAlpha = 1; c.fillStyle = css("--mute"); c.font = "12px " + css("--font"); c.textAlign = "center"; if (o.xLabel) c.fillText(o.xLabel, (P.l + w) / 2, h - 1);
      if (o.yLabel) { c.save(); c.translate(12, (P.t + h - P.b) / 2); c.rotate(-Math.PI / 2); c.fillText(o.yLabel, 0, 0); c.restore(); }
    };
    st.play = (dur = 1600) => K.animate(dur, t => render(t)); addEventListener("resize", () => render()); K.onTheme.push(() => render()); render(0); return st;
  };

  // ---------- run a hero animation on a full-size canvas, paused when off screen
  K.hero = (cv, frame) => {
    let W, H, c, vis = true, t0 = performance.now();
    const size = () => { const dpr = Math.min(2, devicePixelRatio || 1); W = cv.clientWidth; H = cv.clientHeight; cv.width = W * dpr; cv.height = H * dpr; c = cv.getContext("2d"); c.setTransform(dpr, 0, 0, dpr, 0, 0); frame.resize && frame.resize(W, H); };
    size(); addEventListener("resize", size);
    const mouse = { x: -1e4, y: -1e4 }; cv.parentElement.addEventListener("pointermove", e => { const r = cv.getBoundingClientRect(); mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top; });
    cv.parentElement.addEventListener("pointerleave", () => { mouse.x = mouse.y = -1e4; });
    new IntersectionObserver(es => vis = es[0].isIntersecting).observe(cv);
    const loop = now => { if (vis) frame.draw(c, W, H, (now - t0) / 1000, mouse); requestAnimationFrame(loop); };
    if (K.reduced) frame.draw(c, W, H, 4, mouse); else requestAnimationFrame(loop);
  };
})();
