# AirCast: next-day PM2.5 forecasting for 12 Beijing stations

**Live site:** https://tahmidashraf.github.io/air-quality-forecast/

AirCast forecasts tomorrow's average PM2.5 at 12 air-quality monitoring stations in Beijing from today's pollution and weather. It is tested the way a forecast would be used: on a full year the model never saw, and on stations left out of training.

## Results (test year: March 2016 to February 2017)

| Model | MAE (µg/m³) | RMSE | R² |
|---|---|---|---|
| Persistence (tomorrow = today) | 44.4 | 66.2 | 0.16 |
| Climatology (station-month mean) | 49.9 | 69.3 | 0.08 |
| Ridge regression | 38.1 | 55.4 | 0.41 |
| **Gradient boosting (XGBoost)** | **36.8** | **53.7** | **0.45** |

- The XGBoost model's error is **17% lower than persistence**, the baseline any forecast has to beat.
- For **unhealthy-day alerts** (daily mean above 75 µg/m³, China's threshold for light pollution), the model catches 79% of such days, against 61% for persistence.
- **Stations left out of training:** when one station is held out and the model is trained on the other 11, its error rises only slightly. The model has learned the weather and pollution relationship, not just each site.
- Today's PM2.5 matters most, followed by the north–south wind component. Northerly winds clear Beijing's air.

Exact figures, including 95% bootstrap intervals, are written to `docs/data/summary.json` by the script.

## How it works

1. **Data.** 420,768 hourly readings (March 2013 to February 2017) of PM2.5, PM10, SO₂, NO₂, CO, O₃ and weather. A day counts only if at least 18 of its 24 hours were recorded.
2. **Features.** Lagged PM2.5 (today, and 1, 2 and 6 days ago), 3- and 7-day means, today's weather, wind split into east–west and north–south components, and season. No future information is used.
3. **Validation.** A time split (training before March 2016, testing after it) plus leave-one-station-out.
4. **Baselines.** Persistence, climatology and ridge regression, compared with XGBoost.

## Run it

```bash
pip install -r requirements.txt
python scripts/analysis.py <folder with the 12 PRSA_Data_*.csv files>
```

The script writes the JSON files that the website in `docs/` reads. To view the site locally, serve `docs/` with any static server.

## Data and licence

Beijing Multi-Site Air Quality, UCI Machine Learning Repository, licensed CC BY 4.0. Zhang, S. et al. (2017), *Proceedings of the Royal Society A* 473: 20170457. The raw data is not included in this repository; download it from UCI.

Code: MIT licence.
