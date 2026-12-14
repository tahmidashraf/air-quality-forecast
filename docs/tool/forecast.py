"""AirCast Forecast Studio: runs in the browser (Pyodide). Nothing is uploaded.

inspect(args, bytes)   -> columns, preview, guessed date/target columns
prepare(args, bytes)   -> regular series, backtest plan, Chronos contexts (Chronos itself runs in JavaScript)
evaluate(args, None)   -> baselines + LightGBM + Chronos results, metrics, intervals, final forecast
"""
import io, json, math, warnings
import numpy as np, pandas as pd

warnings.filterwarnings("ignore")
try:
    import js
    def progress(msg, pct): js.jsProgress(msg, pct)
except Exception:
    def progress(msg, pct): pass

CTX = 512
STATE = {}

def _read(b):
    raw = bytes(b)
    for enc in ("utf-8-sig", "latin-1"):
        try:
            txt = raw.decode(enc); break
        except UnicodeDecodeError:
            continue
    df = pd.read_csv(io.StringIO(txt), sep=None, engine="python")
    df.columns = [str(c).strip() for c in df.columns]
    import re
    eu = re.compile(r"^\s*-?(\d{1,3}(\.\d{3})+|\d+)(,\d+)?\s*$")     # 1.234,56 or 104,53 (decimal comma)
    for c in df.columns:
        if df[c].dtype == object:
            v = df[c].dropna().astype(str)
            if len(v) and v.str.contains(",").mean() > .5 and v.map(lambda x: bool(eu.match(x))).mean() > .9:
                df[c] = pd.to_numeric(v.str.replace(".", "", regex=False).str.replace(",", ".", regex=False), errors="coerce").reindex(df.index)
    if df.shape[1] < 2: raise ValueError("The file needs at least two columns: a date or time column and a numeric column.")
    return df

def _parse_dates(s, dayfirst=None):
    s = s.astype(str)
    if dayfirst is None:                                    # pick the reading that parses more values
        a = pd.to_datetime(s, errors="coerce", format="mixed", dayfirst=False); b = pd.to_datetime(s, errors="coerce", format="mixed", dayfirst=True)
        def score(x):   # more parsed values first, then dates that run in order, then regular gaps
            d = x.dropna().diff().dropna()
            ordered = float(max((d > pd.Timedelta(0)).mean(), (d < pd.Timedelta(0)).mean())) if len(d) else 0.0
            regular = float(d.value_counts(normalize=True).iloc[0]) if len(d) else 0.0
            return (int(x.notna().sum()), round(ordered, 3), round(regular, 3))
        return (b, True) if score(b) > score(a) else (a, False)
    return pd.to_datetime(s, errors="coerce", format="mixed", dayfirst=dayfirst), dayfirst

def _is_date(s):
    if pd.api.types.is_numeric_dtype(s): return False
    p, _ = _parse_dates(s.head(500))
    return p.notna().mean() > .9

def inspect(args, b):
    df = _read(b)
    dates = [c for c in df.columns if _is_date(df[c])]
    nums = [c for c in df.columns if pd.api.types.is_numeric_dtype(df[c]) and df[c].notna().sum() > 10]
    if not dates and len(df.columns) >= 3 and {"year", "month", "day"} <= {c.lower() for c in df.columns}: dates = ["(year, month, day, hour columns)"]
    if not dates: raise ValueError("No date or time column found. Add a column such as 2024-01-31 or 31/01/2024 14:00.")
    if not nums: raise ValueError("No numeric column found to forecast.")
    prev = df.head(8).astype(str).values.tolist()
    return json.dumps({"rows": int(len(df)), "columns": list(df.columns), "dates": dates, "numeric": nums, "preview": prev,
                       "guess_target": next((c for c in nums if c.lower() not in ("no", "year", "month", "day", "hour", "id", "index")), nums[0])})

FREQS = [  # (median gap in hours, pandas freq, label, season length, default horizon)
    (1 / 60, "min", "minute", 60, 60), (1 / 4, "15min", "15-minute", 96, 64), (1, "h", "hourly", 24, 24),
    (24, "D", "daily", 7, 14), (24 * 7, "W", "weekly", 52, 8), (24 * 30.4, "MS", "monthly", 12, 12), (24 * 91, "QS", "quarterly", 4, 4), (24 * 365, "YS", "yearly", 1, 3)]

def prepare(args, b):
    a = json.loads(args); df = _read(b); tcol = a["target"]; agg = a.get("agg", "mean")
    progress("Reading dates", 10)
    if a["date"] == "(year, month, day, hour columns)":
        low = {c.lower(): c for c in df.columns}
        t = pd.to_datetime(dict(year=df[low["year"]], month=df[low["month"]], day=df[low["day"]], hour=df[low["hour"]] if "hour" in low else 0), errors="coerce")
    else:
        t, used_dayfirst = _parse_dates(df[a["date"]], True if a.get("dayfirst") else None)
    y = pd.to_numeric(df[tcol], errors="coerce")
    bad_dates = int(t.isna().sum())
    s = pd.Series(y.values, index=t).loc[t.notna().values].sort_index()
    if len(s) < 30: raise ValueError(f"Only {len(s)} usable rows. Forecasting needs at least 30 time points.")
    gaps = s.index.to_series().diff().dropna().dt.total_seconds() / 3600
    gaps = gaps[gaps > 0]
    if gaps.empty: raise ValueError("All rows share the same timestamp. Check the date column.")
    med = float(gaps.median())
    f = min(FREQS, key=lambda r: abs(math.log(max(med, 1e-6) / r[0])))
    _, freq, label, season, hdef = f
    r = s.resample(freq)
    s = r.sum(min_count=1) if agg == "sum" else r.max() if agg == "max" else r.min() if agg == "min" else r.mean()
    s = s.astype(float)
    n = len(s); miss = float(s.isna().mean())
    if miss > .5: raise ValueError(f"{miss:.0%} of the {label} time points have no value. Choose a coarser time step or another column.")
    h = int(a.get("horizon") or hdef); h = max(1, min(64, h))
    k_eval, k_cal = 5, 5
    need = (k_eval + k_cal) * h + 3 * season + 30
    if n < need:
        k_eval = k_cal = max(1, (n - 3 * season - 30) // (2 * h))
        if k_eval < 1 or n < 2 * h + 3 * season + 20: raise ValueError(f"The series has {n} {label} points; with a horizon of {h} it needs at least {2 * h + 3 * season + 20}. Shorten the horizon.")
    ends_eval = [n - h * (k_eval - i) for i in range(k_eval)]          # each window forecasts [e, e+h)
    ends_cal = [ends_eval[0] - h * (k_cal - i) for i in range(k_cal)]
    vals = s.values
    def ctx(e):
        c = vals[max(0, e - CTX):e]; c = np.concatenate([np.full(CTX - len(c), np.nan), c])
        return [None if np.isnan(v) else float(v) for v in c]
    STATE.update(s=s, freq=freq, label=label, season=season, h=h, ends_eval=ends_eval, ends_cal=ends_cal)
    fut = pd.date_range(s.index[-1], periods=h + 1, freq=freq)[1:]
    progress("Series ready", 100)
    return json.dumps({"n": n, "freq": label, "season": season, "horizon": h, "missing": round(miss * 100, 2), "bad_dates": bad_dates,
                       "start": str(s.index[0]), "end": str(s.index[-1]), "windows": len(ends_eval), "cal_windows": len(ends_cal),
                       "contexts": [ctx(e) for e in ends_eval] + [ctx(n)], "future": [str(x) for x in fut]})

# ------------------------------------------------------------------ models
def _seasonal_naive(hist, h, m):
    hist = pd.Series(hist).ffill().bfill().values
    if len(hist) >= m and m > 1: return np.array([hist[len(hist) - m + (i % m)] for i in range(h)])
    return np.repeat(hist[-1], h)

def _feats(y, idx, m, freq):
    lags = sorted({1, 2, 3, m, 2 * m} - {0}) if m > 1 else [1, 2, 3, 7]
    X = {f"lag{l}": y.shift(l) for l in lags}
    X["roll3"] = y.shift(1).rolling(3, min_periods=1).mean()
    X["rollm"] = y.shift(1).rolling(max(m, 4), min_periods=2).mean()
    X["rollsd"] = y.shift(1).rolling(max(m, 4), min_periods=2).std()
    if freq in ("min", "15min", "h"): X["hour"] = idx.hour
    if freq in ("min", "15min", "h", "D"): X["dow"] = idx.dayofweek
    X["month"] = idx.month
    return pd.DataFrame(X, index=idx), lags

def _lgbm_forecast(s, e, h, m, freq):
    import lightgbm as lgb
    hist = s.iloc[:e]
    hist = hist.iloc[-4000:]                                   # keep the browser fast
    X, lags = _feats(hist, hist.index, m, freq)
    ok = hist.notna() & X[[f"lag{lags[0]}"]].notna().all(1)
    if ok.sum() < 30: return _seasonal_naive(hist.values, h, m)
    mdl = lgb.LGBMRegressor(n_estimators=200, learning_rate=.05, num_leaves=31, min_child_samples=10, subsample=.8, subsample_freq=1,
                            colsample_bytree=.9, verbose=-1, n_jobs=1).fit(X[ok], hist[ok])
    ext = hist.copy(); idx = pd.date_range(hist.index[-1], periods=h + 1, freq=freq)[1:]
    out = []
    tail = 2 * max(m, 4) + 8                                    # features only need the last two seasons
    for t in idx:                                               # recursive: each step feeds the next
        ext.loc[t] = np.nan
        w = ext.iloc[-tail:]
        Xt, _ = _feats(w, w.index, m, freq)
        p = float(mdl.predict(Xt.iloc[[-1]])[0]); ext.loc[t] = p; out.append(p)
    return np.array(out)

def _metrics(y, p, scale, lo=None, hi=None):
    ok = ~np.isnan(y); y, p = y[ok], p[ok]
    if not len(y): return None
    r = {"MAE": float(np.mean(np.abs(y - p))), "RMSE": float(np.sqrt(np.mean((y - p) ** 2))),
         "sMAPE": float(np.mean(2 * np.abs(y - p) / (np.abs(y) + np.abs(p) + 1e-9)) * 100), "MASE": float(np.mean(np.abs(y - p)) / scale) if scale > 0 else None}
    if lo is not None:
        lo, hi = lo[ok], hi[ok]; r["coverage80"] = float(np.mean((y >= lo) & (y <= hi)) * 100); r["width80"] = float(np.mean(hi - lo))
    return r

def evaluate(args, _):
    a = json.loads(args); S = STATE; s, h, m, freq = S["s"], S["h"], S["season"], S["freq"]; vals = s.values
    nonneg = bool(np.nanmin(vals) >= 0)                                    # e.g. pollution, sales: never forecast below zero
    clip = (lambda x: np.maximum(x, 0)) if nonneg else (lambda x: x)
    ch = [clip(np.array(q, dtype=float)[:, :h]) for q in a["chronos"]]     # list of (9, h), eval windows + final
    first = S["ends_cal"][0]
    hist0 = pd.Series(vals[:first]).ffill().bfill().values
    scale = float(np.mean(np.abs(hist0[m:] - hist0[:-m]))) if len(hist0) > m and m > 1 else float(np.mean(np.abs(np.diff(hist0))))
    # conformal calibration for LightGBM and seasonal naive (absolute residual quantile per horizon step)
    res = {"lgbm": [], "naive": []}
    for i, e in enumerate(S["ends_cal"]):
        progress(f"Calibrating intervals ({i + 1}/{len(S['ends_cal'])})", 5 + 35 * i / len(S["ends_cal"]))
        y = vals[e:e + h]
        res["lgbm"].append(np.abs(y - _lgbm_forecast(s, e, h, m, freq))); res["naive"].append(np.abs(y - _seasonal_naive(vals[:e], h, m)))
    q = {k: np.nanquantile(np.vstack(v), .8, axis=0) for k, v in res.items()}
    rows = {"Seasonal naive": [], "LightGBM (lag features)": [], "Chronos-Bolt (foundation model)": []}
    last = None
    for i, e in enumerate(S["ends_eval"]):
        progress(f"Backtesting window {i + 1}/{len(S['ends_eval'])}", 40 + 50 * i / len(S["ends_eval"]))
        y = vals[e:e + h]
        pn = _seasonal_naive(vals[:e], h, m); pl = clip(_lgbm_forecast(s, e, h, m, freq)); qc = ch[i]
        rows["Seasonal naive"].append(_metrics(y, pn, scale, clip(pn - q["naive"]), pn + q["naive"]))
        rows["LightGBM (lag features)"].append(_metrics(y, pl, scale, clip(pl - q["lgbm"]), pl + q["lgbm"]))
        rows["Chronos-Bolt (foundation model)"].append(_metrics(y, qc[4], scale, qc[0], qc[8]))
        if i == len(S["ends_eval"]) - 1:
            last = {"t": [str(x) for x in s.index[e:e + h]], "actual": [None if np.isnan(v) else float(v) for v in y],
                    "naive": pn.tolist(), "lgbm": pl.tolist(), "chronos": qc[4].tolist(), "chronos_lo": qc[0].tolist(), "chronos_hi": qc[8].tolist(),
                    "lgbm_lo": clip(pl - q["lgbm"]).tolist(), "lgbm_hi": (pl + q["lgbm"]).tolist()}
    table = []
    for k, v in rows.items():
        v = [r for r in v if r]
        if not v: continue
        agg = {m_: float(np.mean([r[m_] for r in v if r.get(m_) is not None])) for m_ in ("MAE", "RMSE", "sMAPE", "MASE", "coverage80", "width80")}
        maes = np.array([r["MAE"] for r in v]); agg["MAE_sd"] = float(maes.std(ddof=1)) if len(maes) > 1 else 0.0
        table.append({"model": k, **{x: round(y_, 4) for x, y_ in agg.items()}})
    best = min(table, key=lambda r: r["MAE"])
    progress("Fitting the final forecast", 92)
    n = len(vals); pn = _seasonal_naive(vals, h, m); pl = clip(_lgbm_forecast(s, n, h, m, freq)); qc = ch[-1]
    tail = s.iloc[-min(len(s), max(4 * h, 3 * m, 60)):]
    fut = pd.date_range(s.index[-1], periods=h + 1, freq=freq)[1:]
    final = {"t": [str(x) for x in fut], "naive": pn.tolist(), "lgbm": pl.tolist(), "lgbm_lo": clip(pl - q["lgbm"]).tolist(), "lgbm_hi": (pl + q["lgbm"]).tolist(),
             "chronos": qc[4].tolist(), "chronos_lo": qc[0].tolist(), "chronos_hi": qc[8].tolist()}
    progress("Done", 100)
    return json.dumps({"table": table, "best": best["model"], "scale": scale, "nonnegative": nonneg, "last_window": last, "final": final,
                       "history": {"t": [str(x) for x in tail.index], "y": [None if np.isnan(v) else float(v) for v in tail.values]}})
