/* Web Worker: runs Python (Pyodide 0.29.2) off the main thread.
   Messages in : {type:"init", packages:[...], code:"<python source>"}  |  {type:"call", id, fn, args, bytes}
   Messages out: {type:"progress", msg, pct} | {type:"ready"} | {type:"result", id, json} | {type:"error", id, error} */
const PYODIDE = "https://cdn.jsdelivr.net/pyodide/v0.29.2/full/";
importScripts(PYODIDE + "pyodide.js");
let py = null;
const progress = (msg, pct) => postMessage({ type: "progress", msg, pct });
self.jsProgress = progress;   // callable from Python as js.jsProgress(msg, pct)

self.onmessage = async e => {
  const m = e.data;
  if (m.type === "init") {
    try {
      progress("Starting Python in your browser", 4);
      py = await loadPyodide({ indexURL: PYODIDE });
      progress("Loading " + m.packages.join(", "), 12);
      let n = 0;
      await py.loadPackage(m.packages, { messageCallback: s => { if (/^Loaded/.test(s)) progress(s.replace(/^Loaded /, "Loaded "), Math.min(88, 12 + (++n) * 6)); }, errorCallback: () => {} });
      progress("Preparing the analysis code", 92);
      await py.runPythonAsync(m.code);
      progress("Ready", 100);
      postMessage({ type: "ready" });
    } catch (err) { postMessage({ type: "error", id: -1, error: String(err && err.message || err) }); }
    return;
  }
  if (m.type === "call") {
    try {
      const fn = py.globals.get(m.fn);
      if (!fn) throw new Error("Unknown function " + m.fn);
      const out = fn(JSON.stringify(m.args || {}), m.bytes ? py.toPy(m.bytes) : null);
      postMessage({ type: "result", id: m.id, json: out });
    } catch (err) {
      // Python exceptions: show only the last line (the message the tool raised on purpose)
      let s = String(err && err.message || err); const lines = s.trim().split("\n"); s = lines[lines.length - 1].replace(/^\w+Error: /, "");
      postMessage({ type: "error", id: m.id, error: s });
    }
  }
};
