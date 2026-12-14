/* Forecast Studio front end: file handling, Chronos-Bolt in ONNX Runtime Web, results */
(() => {
  const K = window.KIT, E = window.ENGINE; E.workerUrl = window.ENGINE_WORKER;
  const $ = id => document.getElementById(id);
  const MODEL = "../models/chronos-bolt-small.int8.onnx";
  let bytes = null, fileName = "", info = null, result = null, prep = null, session = null;

  const prog = $("prog"), bar = prog.querySelector("i"), msg = prog.querySelector(".msg");
  const setProg = (m, p) => { prog.classList.add("on"); msg.textContent = m; if (p != null) bar.style.width = Math.max(2, Math.min(100, p)) + "%"; };
  const fail = e => { $("err").textContent = e.message || String(e); $("err").classList.add("on"); prog.classList.remove("on"); $("run").disabled = false; };
  const clearErr = () => $("err").classList.remove("on");
  let phase = "load";   // maps engine progress (0-100) onto one bar
  E.onProgress((m, p) => setProg(m, phase === "eval" ? 82 + p * .18 : phase === "prep" ? 2 + p * .08 : p * .5));
  const engine = () => E.start(["pandas", "lightgbm"], "forecast.py?v=3");
  engine().catch(() => {});   // start warming up Python as soon as the page opens

  // ------------------------------------------------ Chronos session (downloaded once, then cached by the browser)
  const loadModel = async () => {
    if (session) return session;
    const r = await fetch(MODEL); if (!r.ok) throw new Error("Could not download the forecasting model.");
    const total = +r.headers.get("content-length") || 48e6, reader = r.body.getReader(), parts = []; let got = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; setProg(`Downloading Chronos-Bolt model ${(got / 1e6).toFixed(0)} / ${(total / 1e6).toFixed(0)} MB`, 50 + 25 * got / total); }
    const buf = new Uint8Array(got); let o = 0; parts.forEach(p => { buf.set(p, o); o += p.length; });
    ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/";
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
    setProg("Starting the model", 76);
    session = await ort.InferenceSession.create(buf, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    return session;
  };
  const chronos = async ctxs => {
    const s = await loadModel(), n = ctxs.length, L = ctxs[0].length, data = new Float32Array(n * L);
    ctxs.forEach((c, i) => c.forEach((v, j) => data[i * L + j] = v == null ? NaN : v));
    setProg(`Running Chronos-Bolt on ${n} contexts`, 80);
    const out = await s.run({ context: new ort.Tensor("float32", data, [n, L]) });
    const q = out.quantiles.data, Q = out.quantiles.dims[1], H = out.quantiles.dims[2];
    return Array.from({ length: n }, (_, i) => Array.from({ length: Q }, (_, k) => Array.from(q.subarray(i * Q * H + k * H, i * Q * H + (k + 1) * H))));
  };

  // ------------------------------------------------ file input
  const onFile = async (file, name) => {
    clearErr(); $("results").classList.remove("on"); $("mapping").style.display = "none";
    try {
      bytes = file instanceof Uint8Array ? file : await E.readBytes(file); fileName = name || file.name;
      $("fileinfo").innerHTML = `<b>${fileName}</b> · ${(bytes.length / 1024).toFixed(0)} KB`;
      setProg("Reading the file", 10); await engine();
      info = await E.call("inspect", {}, bytes); prog.classList.remove("on");
      $("fileinfo").innerHTML = `<b>${fileName}</b> · ${info.rows.toLocaleString()} rows · ${info.columns.length} columns`;
      $("preview").innerHTML = `<table><thead><tr>${info.columns.map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>${info.preview.map(r => `<tr>${r.map(v => `<td>${v}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
      $("mDate").innerHTML = info.dates.map(c => `<option>${c}</option>`).join("");
      $("mTarget").innerHTML = info.numeric.map(c => `<option${c === info.guess_target ? " selected" : ""}>${c}</option>`).join("");
      $("mapping").style.display = "block";
    } catch (e) { fail(e); }
  };
  E.dropzone($("drop"), f => onFile(f));
  document.querySelectorAll("[data-sample]").forEach(b => b.onclick = async e => { e.stopPropagation(); try { setProg("Loading the sample", 5); onFile(await E.fetchBytes(b.dataset.sample), b.dataset.sample.split("/").pop()); } catch (er) { fail(er); } });

  // ------------------------------------------------ run
  $("run").onclick = async () => {
    clearErr(); $("run").disabled = true; $("results").classList.remove("on");
    try {
      phase = "prep"; setProg("Preparing the series", 2);
      prep = await E.call("prepare", { date: $("mDate").value, target: $("mTarget").value, agg: $("mAgg").value, horizon: +$("mH").value || null, dayfirst: $("mDay").checked }, bytes);
      const q = await chronos(prep.contexts);
      phase = "eval"; result = await E.call("evaluate", { chronos: q }); phase = "load";
      show(); prog.classList.remove("on");
    } catch (e) { fail(e); }
    $("run").disabled = false;
  };

  // ------------------------------------------------ results
  const nice = v => v == null ? "–" : Math.abs(v) >= 1000 ? v.toLocaleString(undefined, { maximumFractionDigits: 0 }) : (+v).toPrecision(4).replace(/\.?0+$/, "");
  const fmtT = (v, full) => { const d = new Date(v.replace(" ", "T")); if (isNaN(d)) return v; const hourly = /hour|minute/.test(prep.freq);
    return full ? d.toLocaleString(undefined, hourly ? { dateStyle: "medium", timeStyle: "short" } : { dateStyle: "medium" }) : hourly ? d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit" }) : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "2-digit" }); };
  let cFinal, cLast;
  const show = () => {
    const R = result, F = R.final, H = R.history, best = R.table.find(r => r.model === R.best), naive = R.table.find(r => r.model === "Seasonal naive");
    $("results").classList.add("on"); $("nWin").textContent = prep.windows;
    const gain = naive ? (1 - best.MAE / naive.MAE) * 100 : 0;
    $("rTitle").textContent = `${R.best} forecast your data best`;
    $("rText").textContent = `On ${prep.n.toLocaleString()} ${prep.freq} points (${prep.start.slice(0, 10)} to ${prep.end.slice(0, 10)}), forecasting ${prep.horizon} steps ahead, it had a mean absolute error of ${nice(best.MAE)}` +
      (best.model !== "Seasonal naive" ? `, ${gain.toFixed(0)}% lower than repeating the last season` : "") + `. Its 80% interval covered ${best.coverage80.toFixed(0)}% of actual values.` +
      (prep.missing > 5 ? ` Note: ${prep.missing}% of time steps had no value.` : "") + (best.MAE_sd > best.MAE * .5 ? " Errors varied a lot between windows, so treat the ranking with care." : "");
    const tb = $("tRes").querySelector("tbody"); tb.innerHTML = "";
    R.table.forEach(r => { const tr = document.createElement("tr"); if (r.model === R.best) tr.className = "best";
      tr.innerHTML = `<td>${r.model}</td><td class="n">${nice(r.MAE)}</td><td class="n">${r.MASE == null ? "–" : r.MASE.toFixed(2)}</td><td class="n">${r.sMAPE.toFixed(1)}%</td><td class="n">${r.coverage80.toFixed(0)}%</td>`; tb.appendChild(tr); });
    const n0 = H.t.length, x = [...H.t, ...F.t], pad = Array(n0).fill(null), join = arr => [...pad.slice(0, n0 - 1), H.y[n0 - 1], ...arr];
    const opts = { x, height: 360, xTicks: 7, xFmt: fmtT, yFmt: nice,
      ranges: [{ lo: join(F.chronos_lo), hi: join(F.chronos_hi), color: "rgba(139,92,246,.16)" }],
      series: [{ name: "History", data: [...H.y, ...Array(F.t.length).fill(null)], color: "#94a3b8", width: 1.6 }, { name: "Seasonal naive", data: join(F.naive), color: "#f59e0b", width: 1.4, dash: [4, 4] },
        { name: "LightGBM", data: join(F.lgbm), color: "#0ea5e9", width: 2 }, { name: "Chronos-Bolt", data: join(F.chronos), color: "#8b5cf6", width: 2.4 }], vLine: n0 - 1, vLineLabel: "forecast →" };
    if (!cFinal) cFinal = K.lineChart($("cFinal"), opts); else Object.assign(cFinal.o, opts); cFinal.play(1600);
    $("finalNote").textContent = `Shaded band: Chronos-Bolt 80% interval (10th to 90th percentile). Horizon ${prep.horizon} ${prep.freq} steps.`;
    const L = R.last_window, o2 = { x: L.t, height: 300, xTicks: 5, xFmt: fmtT, yFmt: nice, ranges: [{ lo: L.chronos_lo, hi: L.chronos_hi, color: "rgba(139,92,246,.14)" }],
      series: [{ name: "Actual", data: L.actual, color: document.documentElement.dataset.theme === "dark" ? "#e6edf7" : "#111827", width: 2.2 }, { name: "LightGBM", data: L.lgbm, color: "#0ea5e9", width: 1.8 }, { name: "Chronos", data: L.chronos, color: "#8b5cf6", width: 2 }] };
    if (!cLast) cLast = K.lineChart($("cLast"), o2); else Object.assign(cLast.o, o2); cLast.play(1400);
    $("results").scrollIntoView({ behavior: "smooth", block: "start" });
  };
  $("dlCsv").onclick = () => { const F = result.final; E.download("forecast.csv", E.csv(["timestamp", "chronos_median", "chronos_p10", "chronos_p90", "lightgbm", "lightgbm_lo80", "lightgbm_hi80", "seasonal_naive"],
    F.t.map((t, i) => [t, F.chronos[i], F.chronos_lo[i], F.chronos_hi[i], F.lgbm[i], F.lgbm_lo[i], F.lgbm_hi[i], F.naive[i]].map(v => typeof v === "number" ? +v.toFixed(4) : v)))); };
  $("dlPdf").onclick = async () => { const b = result.table.find(r => r.model === result.best);
    await E.pdfReport({ title: "AirCast Forecast Studio report", subtitle: `${fileName} · ${$("mTarget").value} · ${prep.n} ${prep.freq} points · horizon ${prep.horizon}`,
      stats: [[result.best.split(" (")[0], "Best method in the backtest"], [nice(b.MAE), "Mean absolute error"], [b.MASE == null ? "–" : b.MASE.toFixed(2), "MASE (below 1 beats seasonal naive)"], [b.coverage80.toFixed(0) + "%", "80% interval coverage"]],
      canvases: [$("cFinal"), $("cLast")], table: { head: ["Method", "MAE", "MASE", "sMAPE", "Coverage 80%"], rows: result.table.map(r => [r.model, nice(r.MAE), r.MASE == null ? "-" : r.MASE.toFixed(2), r.sMAPE.toFixed(1) + "%", r.coverage80.toFixed(0) + "%"]) },
      notes: [$("rText").textContent, "Backtest: rolling origin over the last windows; LightGBM intervals are split-conformal, calibrated on earlier windows; Chronos-Bolt intervals are its 10th to 90th percentiles."], file: "forecast-report.pdf", accent: [14, 165, 233] }); };
})();
