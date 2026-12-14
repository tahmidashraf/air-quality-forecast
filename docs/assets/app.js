/* AirCast site: hero wind-field animation + result charts */
(async () => {
  const K = window.KIT, css = K.css;
  const get = n => fetch("data/" + n + "?v=1").then(r => r.json());
  const [S, ST, IMP, SER, MON, DI, MIS] = await Promise.all(["summary.json", "stations.json", "importance.json", "series.json", "monthly.json", "diurnal.json", "missing.json"].map(get));

  // ------------------------------------------------ hero: curl-noise wind field with pollution particles
  const fx = document.getElementById("fx");
  (() => {
    let P = [], nodes = [], W = 0, H = 0;
    const col = v => v < .25 ? [16, 185, 129] : v < .5 ? [234, 179, 8] : v < .75 ? [249, 115, 22] : [239, 68, 68];
    const field = (x, y, t) => { // smooth pseudo-curl field from layered sines
      const s = .0022; const a = Math.sin(x * s + t * .18) + Math.cos(y * s * 1.3 - t * .13) + Math.sin((x + y) * s * .7 + t * .07);
      return a * Math.PI;
    };
    const spawn = p => { p.x = Math.random() * W; p.y = Math.random() * H; p.life = 60 + Math.random() * 200; p.v = Math.random(); return p; };
    K.hero(fx, {
      resize(w, h) {
        W = w; H = h; const n = Math.min(2600, Math.floor(w * h / 520)); P = Array.from({ length: n }, () => spawn({}));
        const cx = w < 760 ? w * .5 : w * .78, cy = h * (w < 760 ? .82 : .5), rx = w < 760 ? w * .42 : w * .17, ry = w < 760 ? h * .12 : h * .3;
        nodes = Array.from({ length: 12 }, (_, i) => ({ x: cx + rx * Math.cos(i / 12 * 6.283) * (.6 + .4 * ((i * 7) % 5) / 4), y: cy + ry * Math.sin(i / 12 * 6.283) * (.6 + .4 * ((i * 3) % 4) / 3), ph: Math.random() * 6 }));
      },
      draw(c, w, h, t, m) {
        const dark = document.documentElement.dataset.theme === "dark";
        c.fillStyle = dark ? "rgba(11,16,32,0.08)" : "rgba(246,247,251,0.09)"; c.fillRect(0, 0, w, h);
        for (const p of P) {
          let a = field(p.x, p.y, t), vx = Math.cos(a) * 1.3, vy = Math.sin(a) * 1.3;
          const dx = p.x - m.x, dy = p.y - m.y, d2 = dx * dx + dy * dy;
          if (d2 < 22000) { const f = (22000 - d2) / 22000; vx += -dy * .02 * f + dx * .01 * f; vy += dx * .02 * f + dy * .01 * f; }
          const nx = p.x + vx, ny = p.y + vy;
          const [r, g, b] = col(p.v);
          c.strokeStyle = `rgba(${r},${g},${b},${dark ? .75 : .7})`; c.lineWidth = 1.5;
          c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(nx, ny); c.stroke();
          p.x = nx; p.y = ny; p.life--; p.v = Math.min(1, Math.max(0, p.v + (Math.random() - .5) * .01));
          if (p.life < 0 || p.x < 0 || p.x > w || p.y < 0 || p.y > h) spawn(p);
        }
        nodes.forEach((n, i) => {
          const pulse = (Math.sin(t * 1.6 + n.ph) + 1) / 2;
          c.beginPath(); c.arc(n.x, n.y, 4 + pulse * 18, 0, 7); c.strokeStyle = `rgba(14,165,233,${.35 * (1 - pulse)})`; c.lineWidth = 1.5; c.stroke();
          c.beginPath(); c.arc(n.x, n.y, 3.5, 0, 7); c.fillStyle = dark ? "#e6edf7" : "#0f172a"; c.fill();
          const nb = nodes[(i + 1) % 12]; c.strokeStyle = dark ? "rgba(139,92,246,.18)" : "rgba(99,102,241,.16)"; c.lineWidth = 1; c.beginPath(); c.moveTo(n.x, n.y); c.lineTo(nb.x, nb.y); c.stroke();
        });
      }
    });
  })();

  // ------------------------------------------------ headline numbers
  const M = Object.fromEntries(S.models.map(m => [m.model, m])), best = M["Gradient boosting (XGBoost)"], pers = M["Persistence (tomorrow = today)"];
  const setCount = (id, v, dec, suf) => { const el = document.getElementById(id); el.dataset.count = v; el.dataset.dec = dec || 0; if (suf) el.dataset.suf = suf; };
  setCount("kMae", best.MAE, 1); setCount("kSkill", Math.round(S.skill_vs_persistence * 100), 0, "%");
  document.getElementById("kSkillL").textContent = `Lower error than persistence (${pers.MAE.toFixed(1)})`;
  setCount("kRecall", Math.round(S.alert.recall * 100), 0, "%");
  document.getElementById("kRecallL").textContent = `Unhealthy days caught (persistence: ${Math.round(S.alert.persistence_recall * 100)}%)`;
  setCount("kDays", S.dataset.test_days, 0);

  // table
  const tb = document.querySelector("#tModels tbody");
  S.models.forEach(m => { const tr = document.createElement("tr"); if (m === best) tr.className = "best";
    tr.innerHTML = `<td>${m.model}</td><td class="n">${m.MAE.toFixed(1)} <span style="color:var(--mute)">(${m.MAE_CI[0].toFixed(1)}–${m.MAE_CI[1].toFixed(1)})</span></td><td class="n">${m.RMSE.toFixed(1)}</td><td class="n">${m.R2.toFixed(2)}</td>`; tb.appendChild(tr); });
  document.getElementById("alertNote").textContent = `Unhealthy-day alert (daily mean above ${S.alert.threshold} µg/m³, ${Math.round(S.alert.share_unhealthy_days * 100)}% of test days): the model catches ${Math.round(S.alert.recall * 100)}% of them with ${Math.round(S.alert.precision * 100)}% precision; persistence catches ${Math.round(S.alert.persistence_recall * 100)}% with ${Math.round(S.alert.persistence_precision * 100)}%.`;

  const short = s => s.replace(" (tomorrow = today)", "").replace(" (station-month mean)", "").replace("Gradient boosting (XGBoost)", "XGBoost");
  const models = K.barChart(document.getElementById("cModels"), { labels: S.models.map(m => short(m.model)), values: S.models.map(m => m.MAE), labelW: 130, fmt: v => v.toFixed(1),
    color: (i) => i === 3 ? "#0ea5e9" : i === 2 ? "#8b5cf6" : "#94a3b8" });
  K.observe(document.getElementById("cModels").closest(".card"), () => models.play());

  // ------------------------------------------------ station explorer
  const grid = document.getElementById("stGrid"), names = Object.keys(SER);
  const stMae = Object.fromEntries(ST.map(s => [s.station, s]));
  let chart;
  const pick = st => {
    grid.querySelectorAll(".stbtn").forEach(b => b.classList.toggle("on", b.dataset.st === st));
    const d = SER[st], s = stMae[st];
    document.getElementById("stTitle").textContent = st + " station, test year";
    document.getElementById("stKpi").innerHTML = `<span><b>${s.MAE_all_stations.toFixed(1)}</b>forecast MAE</span><span><b>${s.MAE_persistence.toFixed(1)}</b>persistence MAE</span><span><b>${s.mean_pm25}</b>mean PM2.5</span><span><b>${s.n_test_days}</b>days</span>`;
    const opts = { x: d.date, height: 330, xTicks: 7, yLine: 75, yLineLabel: "75 µg/m³", yMin: 0,
      xFmt: (v, full) => { const dt = new Date(v); return full ? dt.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : dt.toLocaleDateString(undefined, { month: "short", year: "2-digit" }); },
      yFmt: v => Math.round(v), series: [{ name: "Actual", data: d.actual, color: "#94a3b8", width: 1.6, fill: true }, { name: "Forecast", data: d.forecast, color: "#0ea5e9", width: 2.2 }] };
    if (!chart) { chart = K.lineChart(document.getElementById("cSeries"), opts); K.observe(document.getElementById("seriesCard"), () => chart.play(2600)); }
    else { Object.assign(chart.o, opts); chart.play(1800); }
  };
  names.forEach(st => { const b = document.createElement("button"); b.className = "stbtn"; b.dataset.st = st; b.innerHTML = `${st}<small>MAE ${stMae[st].MAE_all_stations.toFixed(1)}</small>`; b.onclick = () => pick(st); grid.appendChild(b); });
  pick("Dongsi");

  // ------------------------------------------------ held-out stations
  const sb = K.groupBars(document.getElementById("cStations"), { labels: ST.map(s => s.station), height: 330,
    series: [{ name: "Persistence", data: ST.map(s => s.MAE_persistence), color: "#cbd5e1" }, { name: "Station held out", data: ST.map(s => s.MAE_station_held_out), color: "#8b5cf6" }, { name: "All stations", data: ST.map(s => s.MAE_all_stations), color: "#0ea5e9" }] });
  K.observe(document.getElementById("stationsCard"), () => sb.play());

  // ------------------------------------------------ drivers
  const top = IMP.slice(0, 10);
  const ib = K.barChart(document.getElementById("cImp"), { labels: top.map(d => d.feature), values: top.map(d => Math.max(0, d.mae_increase)), labelW: 150, fmt: v => "+" + v.toFixed(1), color: "#8b5cf6" });
  K.observe(document.getElementById("impCard"), () => ib.play());
  const dr = K.radial(document.getElementById("cDiurnal"), { height: 360, center: "PM2.5 by hour",
    series: [["Winter", "#38bdf8"], ["Spring", "#84cc16"], ["Summer", "#f97316"], ["Autumn", "#d946ef"]].map(([k, c]) => ({ name: k, data: DI[k], color: c })) });
  K.observe(document.getElementById("diurnalCard"), () => dr.play());
  const mo = K.lineChart(document.getElementById("cMonthly"), { x: MON.month, height: 260, xTicks: 8, yMin: 0, yFmt: v => Math.round(v),
    xFmt: (v, full) => { const [y, m] = v.split("-"); return full ? new Date(+y, +m - 1).toLocaleDateString(undefined, { month: "long", year: "numeric" }) : new Date(+y, +m - 1).toLocaleDateString(undefined, { month: "short", year: "2-digit" }); },
    series: [{ name: "Mean PM2.5", data: MON.pm25, color: "#0ea5e9", fill: true, width: 2.4 }] });
  K.observe(document.getElementById("monthlyCard"), () => mo.play(2200));

  // ------------------------------------------------ missing data heatmap
  const keep = ["PM2.5", "PM10", "SO2", "NO2", "CO", "O3", "TEMP", "PRES", "DEWP", "RAIN", "WSPM", "wd"], idx = keep.map(k => MIS.columns.indexOf(k));
  const hm = K.heatmap(document.getElementById("cMissing"), { rows: MIS.station, cols: keep, values: MIS.values.map(r => idx.map(j => r[j])), labelW: 112, cell: 24,
    color: f => `rgba(139,92,246,${.08 + .92 * Math.min(1, f)})`, showVal: v => v.toFixed(1), tipFmt: v => v.toFixed(2) + "% missing" });
  K.observe(document.getElementById("missingCard"), () => hm.play());
})();
