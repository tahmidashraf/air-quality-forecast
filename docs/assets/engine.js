/* Main-thread side of the in-browser Python engine, plus shared tool helpers:
   file drop zone, CSV preview, downloads. No data ever leaves the browser. */
(() => {
  const E = window.ENGINE = {};
  let worker, readyP, seq = 0; const pending = new Map(); let listeners = [];
  E.onProgress = f => listeners.push(f);
  E.start = (packages, pyUrl) => {
    if (readyP) return readyP;
    readyP = (async () => {
      const code = await fetch(pyUrl).then(r => { if (!r.ok) throw new Error("Could not load " + pyUrl); return r.text(); });
      worker = new Worker(E.workerUrl || "assets/engine.worker.js");
      return new Promise((res, rej) => {
        worker.onmessage = e => {
          const m = e.data;
          if (m.type === "progress") listeners.forEach(f => f(m.msg, m.pct));
          else if (m.type === "ready") res();
          else if (m.type === "result") { const p = pending.get(m.id); pending.delete(m.id); p && p.res(JSON.parse(m.json)); }
          else if (m.type === "error") { if (m.id === -1) rej(new Error(m.error)); else { const p = pending.get(m.id); pending.delete(m.id); p && p.rej(new Error(m.error)); } }
        };
        worker.onerror = e => rej(new Error(e.message || "The Python engine failed to start"));
        worker.postMessage({ type: "init", packages, code });
      });
    })();
    return readyP;
  };
  E.call = (fn, args, bytes) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); worker.postMessage({ type: "call", id, fn, args, bytes }); });

  // ---------------- drop zone
  E.dropzone = (el, onFile, accept = ".csv,.txt,.tsv") => {
    const inp = document.createElement("input"); inp.type = "file"; inp.accept = accept; inp.hidden = true; el.appendChild(inp);
    el.addEventListener("click", e => { if (e.target.closest("button,a")) return; inp.click(); });
    inp.onchange = () => inp.files[0] && onFile(inp.files[0]);
    ["dragenter", "dragover"].forEach(t => el.addEventListener(t, e => { e.preventDefault(); el.classList.add("over"); }));
    ["dragleave", "drop"].forEach(t => el.addEventListener(t, e => { e.preventDefault(); el.classList.remove("over"); }));
    el.addEventListener("drop", e => { const f = e.dataTransfer.files[0]; f && onFile(f); });
  };
  E.readBytes = async file => {
    if (file.size > 150 * 1024 * 1024) throw new Error("This file is larger than 150 MB. Please upload a smaller extract.");
    return new Uint8Array(await file.arrayBuffer());
  };
  E.fetchBytes = async url => new Uint8Array(await fetch(url).then(r => { if (!r.ok) throw new Error("Could not load the sample file"); return r.arrayBuffer(); }));

  // ---------------- downloads
  E.download = (name, text, type = "text/csv") => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500); };
  E.loadJsPDF = () => window.jspdf ? Promise.resolve() : new Promise((res, rej) => { const s = document.createElement("script"); s.src = "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js"; s.onload = res; s.onerror = () => rej(new Error("Could not load the PDF library")); document.head.appendChild(s); });
  // A4 report: title block, key numbers, chart images (canvases), a table, notes
  E.pdfReport = async ({ title, subtitle, stats = [], canvases = [], table, notes = [], file, accent = [14, 165, 233] }) => {
    await E.loadJsPDF();
    const doc = new window.jspdf.jsPDF({ unit: "mm", format: "a4" }), W = 210, M = 14; let y = 0;
    doc.setFillColor(...accent); doc.rect(0, 0, W, 26, "F"); doc.setTextColor(255); doc.setFont("helvetica", "bold"); doc.setFontSize(16); doc.text(title, M, 12);
    doc.setFont("helvetica", "normal"); doc.setFontSize(9.5); doc.text(subtitle || "", M, 19); doc.text(new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC", W - M, 19, { align: "right" });
    y = 34; doc.setTextColor(20);
    const bw = (W - 2 * M - (stats.length - 1) * 4) / Math.max(1, stats.length);
    stats.forEach((s, i) => { const x = M + i * (bw + 4); doc.setDrawColor(225); doc.roundedRect(x, y, bw, 18, 2, 2); doc.setFont("helvetica", "bold"); doc.setFontSize(13); doc.text(String(s[0]), x + 3, y + 8); doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(110); doc.text(doc.splitTextToSize(String(s[1]), bw - 5), x + 3, y + 13); doc.setTextColor(20); });
    y += stats.length ? 24 : 0;
    for (const c of canvases) { if (!c) continue; const h = (W - 2 * M) * c.height / c.width; if (y + h > 280) { doc.addPage(); y = 16; } doc.addImage(c.toDataURL("image/png"), "PNG", M, y, W - 2 * M, h); y += h + 5; }
    if (table) { if (y > 250) { doc.addPage(); y = 16; } doc.setFontSize(8.5); const cw = (W - 2 * M) / table.head.length;
      doc.setFont("helvetica", "bold"); table.head.forEach((h, i) => doc.text(String(h), M + i * cw, y)); y += 5; doc.setFont("helvetica", "normal");
      table.rows.slice(0, 40).forEach(r => { if (y > 282) { doc.addPage(); y = 16; } r.forEach((v, i) => doc.text(String(v), M + i * cw, y)); y += 4.6; }); y += 3; }
    doc.setFontSize(8); doc.setTextColor(100); notes.forEach(n => { const l = doc.splitTextToSize(n, W - 2 * M); if (y + l.length * 4 > 288) { doc.addPage(); y = 16; } doc.text(l, M, y); y += l.length * 4 + 1; });
    doc.setFontSize(7); doc.text("Generated in your browser. Your data was not uploaded anywhere.", M, 292);
    doc.save(file || "report.pdf");
  };
  E.csv = (cols, rows) => [cols.join(","), ...rows.map(r => r.map(v => v == null ? "" : (typeof v === "string" && /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v)).join(","))].join("\n");
})();
