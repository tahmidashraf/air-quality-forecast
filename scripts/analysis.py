"""Next-day PM2.5 forecasting across 12 Beijing monitoring stations.

Data: Beijing Multi-Site Air Quality, UCI Machine Learning Repository (CC BY 4.0),
Zhang et al. (2017), Proc. R. Soc. A 473: 20170457. Hourly readings, Mar 2013 - Feb 2017.

Usage: python scripts/analysis.py <folder with the 12 PRSA_Data_*.csv files>
Writes docs/data/*.json for the website.
"""
import json, sys, glob, os
import numpy as np
import pandas as pd
from sklearn.linear_model import Ridge
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score, precision_score, recall_score
from sklearn.inspection import permutation_importance
from xgboost import XGBRegressor

SEED = 42
rng = np.random.default_rng(SEED)
OUT = os.path.join(os.path.dirname(__file__), "..", "docs", "data")
os.makedirs(OUT, exist_ok=True)

files = sorted(glob.glob(os.path.join(sys.argv[1], "PRSA_Data_*.csv")))
assert len(files) == 12, f"expected 12 station files, found {len(files)}"
raw = pd.concat([pd.read_csv(f) for f in files], ignore_index=True)
raw["time"] = pd.to_datetime(raw[["year", "month", "day", "hour"]])
stations = sorted(raw["station"].unique())
POLL = ["PM2.5", "PM10", "SO2", "NO2", "CO", "O3"]
MET = ["TEMP", "PRES", "DEWP", "RAIN", "WSPM"]

# ---------------------------------------------------------------- data quality
missing = (raw.groupby("station")[POLL + MET + ["wd"]].apply(lambda d: d.isna().mean() * 100)).round(2)

# ---------------------------------------------------------------- hourly patterns
raw["season"] = raw["month"].map({12: "Winter", 1: "Winter", 2: "Winter", 3: "Spring", 4: "Spring", 5: "Spring",
                                  6: "Summer", 7: "Summer", 8: "Summer", 9: "Autumn", 10: "Autumn", 11: "Autumn"})
diurnal = raw.groupby(["season", "hour"])["PM2.5"].mean().unstack(0).round(1)

# ---------------------------------------------------------------- daily table
WD = {"N": 0, "NNE": 22.5, "NE": 45, "ENE": 67.5, "E": 90, "ESE": 112.5, "SE": 135, "SSE": 157.5, "S": 180,
      "SSW": 202.5, "SW": 225, "WSW": 247.5, "W": 270, "WNW": 292.5, "NW": 315, "NNW": 337.5}
ang = np.deg2rad(raw["wd"].map(WD))
raw["wind_u"] = raw["WSPM"] * np.sin(ang)
raw["wind_v"] = raw["WSPM"] * np.cos(ang)
raw["date"] = raw["time"].dt.normalize()
g = raw.groupby(["station", "date"])
daily = g.agg(pm25=("PM2.5", "mean"), n_obs=("PM2.5", "count"), TEMP=("TEMP", "mean"), PRES=("PRES", "mean"),
              DEWP=("DEWP", "mean"), RAIN=("RAIN", "sum"), WSPM=("WSPM", "mean"), wind_u=("wind_u", "mean"),
              wind_v=("wind_v", "mean"), pm10=("PM10", "mean"), no2=("NO2", "mean"), co=("CO", "mean")).reset_index()
daily.loc[daily["n_obs"] < 18, "pm25"] = np.nan          # need 18 of 24 hours for a valid daily mean
daily = daily.sort_values(["station", "date"])
s = daily.groupby("station")["pm25"]
for k in [1, 2, 3, 7]:
    daily[f"pm25_lag{k-1}" if k > 1 else "pm25_today"] = s.shift(k - 1)
daily["pm25_roll3"] = s.transform(lambda x: x.rolling(3, min_periods=2).mean())
daily["pm25_roll7"] = s.transform(lambda x: x.rolling(7, min_periods=4).mean())
daily["target"] = s.shift(-1)                             # tomorrow's daily mean
daily["doy_sin"] = np.sin(2 * np.pi * daily["date"].dt.dayofyear / 365.25)
daily["doy_cos"] = np.cos(2 * np.pi * daily["date"].dt.dayofyear / 365.25)
daily["dow"] = daily["date"].dt.dayofweek
FEATS = ["pm25_today", "pm25_lag1", "pm25_lag2", "pm25_lag6", "pm25_roll3", "pm25_roll7", "TEMP", "PRES", "DEWP",
         "RAIN", "WSPM", "wind_u", "wind_v", "pm10", "no2", "co", "doy_sin", "doy_cos", "dow"]
LABEL = {"pm25_today": "PM2.5 today", "pm25_lag1": "PM2.5 1 day ago", "pm25_lag2": "PM2.5 2 days ago",
         "pm25_lag6": "PM2.5 6 days ago", "pm25_roll3": "PM2.5 3-day mean", "pm25_roll7": "PM2.5 7-day mean",
         "TEMP": "Temperature", "PRES": "Pressure", "DEWP": "Dew point", "RAIN": "Rainfall", "WSPM": "Wind speed",
         "wind_u": "Wind east-west", "wind_v": "Wind north-south", "pm10": "PM10 today", "no2": "NO2 today",
         "co": "CO today", "doy_sin": "Season (sin)", "doy_cos": "Season (cos)", "dow": "Day of week"}
data = daily.dropna(subset=["target", "pm25_today"]).copy()
data["month"] = data["date"].dt.month

SPLIT = pd.Timestamp("2016-03-01")
tr, te = data[data["date"] < SPLIT], data[data["date"] >= SPLIT]

def metrics(y, p):
    return {"MAE": round(float(mean_absolute_error(y, p)), 2),
            "RMSE": round(float(np.sqrt(mean_squared_error(y, p))), 2),
            "R2": round(float(r2_score(y, p)), 3)}

def boot_mae(y, p, n=1000):
    y, p = np.asarray(y), np.asarray(p)
    idx = rng.integers(0, len(y), (n, len(y)))
    m = np.abs(y[idx] - p[idx]).mean(1)
    return [round(float(np.percentile(m, 2.5)), 2), round(float(np.percentile(m, 97.5)), 2)]

def xgb():
    return XGBRegressor(n_estimators=600, learning_rate=0.03, max_depth=6, subsample=0.8, colsample_bytree=0.8,
                        min_child_weight=5, random_state=SEED, n_jobs=-1, tree_method="hist")

# ---------------------------------------------------------------- baselines and models (temporal split)
clim = tr.groupby(["station", "month"])["target"].mean()
pred = {
    "Persistence (tomorrow = today)": te["pm25_today"].values,
    "Climatology (station-month mean)": te.set_index(["station", "month"]).index.map(clim).values,
}
Xtr, Xte = tr[FEATS].fillna(tr[FEATS].median()), te[FEATS].fillna(tr[FEATS].median())
ridge = make_pipeline(StandardScaler(), Ridge(alpha=1.0)).fit(Xtr, tr["target"])
pred["Ridge regression"] = ridge.predict(Xte)
model = xgb().fit(tr[FEATS], tr["target"])
pred["Gradient boosting (XGBoost)"] = model.predict(te[FEATS])
results = []
for name, p in pred.items():
    m = metrics(te["target"], p); m["MAE_CI"] = boot_mae(te["target"], p); m["model"] = name
    results.append(m)
best = pred["Gradient boosting (XGBoost)"]
skill = round(1 - results[3]["MAE"] / results[0]["MAE"], 3)

# unhealthy-day alert (China AQI: PM2.5 > 75 ug/m3 is 'lightly polluted' or worse)
yb, pb = te["target"].values > 75, best > 75
alert = {"threshold": 75, "precision": round(float(precision_score(yb, pb)), 3), "recall": round(float(recall_score(yb, pb)), 3),
         "share_unhealthy_days": round(float(yb.mean()), 3)}
yb2, pb2 = te["target"].values > 75, te["pm25_today"].values > 75
alert["persistence_precision"] = round(float(precision_score(yb2, pb2)), 3)
alert["persistence_recall"] = round(float(recall_score(yb2, pb2)), 3)

# ---------------------------------------------------------------- leave-one-station-out
per_station = []
for st in stations:
    a, b = tr[tr["station"] != st], te[te["station"] == st]
    loso = xgb().fit(a[FEATS], a["target"]).predict(b[FEATS])
    inside = model.predict(b[FEATS])
    per_station.append({"station": st, "n_test_days": int(len(b)),
                        "mean_pm25": round(float(b["target"].mean()), 1),
                        "MAE_all_stations": round(float(mean_absolute_error(b["target"], inside)), 2),
                        "MAE_station_held_out": round(float(mean_absolute_error(b["target"], loso)), 2),
                        "MAE_persistence": round(float(mean_absolute_error(b["target"], b["pm25_today"])), 2)})

# ---------------------------------------------------------------- feature importance
sub = te.sample(min(4000, len(te)), random_state=SEED)
pi = permutation_importance(model, sub[FEATS], sub["target"], n_repeats=8, random_state=SEED,
                            scoring="neg_mean_absolute_error", n_jobs=-1)
imp = sorted([{"feature": LABEL[f], "mae_increase": round(float(m), 2)} for f, m in zip(FEATS, pi.importances_mean)],
             key=lambda d: -d["mae_increase"])

# ---------------------------------------------------------------- series for the site
te = te.assign(xgb=best)
series = {st: {"date": te.loc[te.station == st, "date"].dt.strftime("%Y-%m-%d").tolist(),
               "actual": te.loc[te.station == st, "target"].round(1).tolist(),
               "forecast": te.loc[te.station == st, "xgb"].round(1).tolist(),
               "persistence": te.loc[te.station == st, "pm25_today"].round(1).tolist()} for st in stations}
monthly = data.groupby([data["date"].dt.to_period("M").astype(str)])["pm25"].mean().round(1)

summary = {
    "dataset": {"name": "Beijing Multi-Site Air Quality", "source": "UCI Machine Learning Repository", "license": "CC BY 4.0",
                "stations": len(stations), "hourly_rows": int(len(raw)), "station_days": int(len(daily)),
                "start": str(raw["time"].min().date()), "end": str(raw["time"].max().date()),
                "train_days": int(len(tr)), "test_days": int(len(te)), "test_period": "2016-03-01 to 2017-02-27"},
    "models": results, "skill_vs_persistence": skill, "alert": alert,
    "mean_pm25_test": round(float(te["target"].mean()), 1),
}
dump = lambda n, o: json.dump(o, open(os.path.join(OUT, n), "w"), indent=1)
dump("summary.json", summary)
dump("stations.json", per_station)
dump("importance.json", imp)
dump("series.json", series)
dump("monthly.json", {"month": monthly.index.tolist(), "pm25": monthly.tolist()})
dump("diurnal.json", {"hour": diurnal.index.tolist(), **{c: diurnal[c].tolist() for c in diurnal.columns}})
dump("missing.json", {"station": missing.index.tolist(), "columns": missing.columns.tolist(), "values": missing.values.tolist()})
print(json.dumps(summary, indent=1)); print(pd.DataFrame(per_station)); print(imp[:6])
