# FlashAlpha chart API

The read API behind the chart widget. Base URL: `https://charts.flashalpha.com`. Every answer is JSON, field names in
snake_case, times in UTC ISO 8601. A `null` value means "unknown"; it is never filled with the previous value.

## Keys

Send the key in the `X-Api-Key` header (CORS allows `GET` from any origin with this header).

| Key | Where | What it can do |
|---|---|---|
| Secret API key (your FlashAlpha account key) | servers only | read every layer of your plan; mint embed keys |
| Embed key `fa_pk_…` | public pages | read every layer of the plan it was minted with, only from the domains it lists (checked on `Origin`, else `Referer`; subdomains included); cannot mint keys; never reaches the main FlashAlpha API |

### Mint an embed key

`POST /v1/embed-keys` with the secret key.

```http
POST /v1/embed-keys
X-Api-Key: <secret key>
Content-Type: application/json

{ "domains": ["example.com"], "ttl_seconds": 3600 }
```

- `domains`: 1 to 10 host names (no scheme, no path), at least two labels (`example.com`); a bare TLD, `localhost` and IP
  addresses are refused.
- `ttl_seconds` (optional): 300 up to 30 days; default 30 days. A site with a backend mints short-lived keys per page view;
  a static site mints a 30-day key and renews it.
- `plan` (optional): a plan up to yours (`free`, `basic`, ...), for a page that should show fewer layers.
- `delay_minutes` (optional): 15 to 1440. A delayed key reads nothing newer than now minus the delay (`/latest` is refused
  with `403 delayed_key`), and may live up to 365 days.

Answer `200`:

```json
{ "key": "fa_pk_…", "id": "424fba899475ef1f", "plan": "growth", "domains": ["example.com"], "expires_at": "2026-12-16T10:00:00Z",
  "delay_minutes": 0 }
```

The key carries the plan it was minted with until it expires. Errors: `403 secret_key_required` (an embed key tried to mint),
`400 domains_required`, `400 invalid_ttl`, `400 invalid_plan`, `400 invalid_delay`, `404 embed_keys_off`. FlashAlpha can revoke a key by its `id`.

## Plans and layers

| Plan | Layers |
|---|---|
| Free | bars only |
| Basic | `exposure` (walls, gamma flip, max pain, net GEX, regime, 0DTE magnet, vanna / charm / delta exposure) on scope `all` |
| Growth | plus `strikes`, `events`, `daily`, `metrics`, `expiries`, and the scopes `zero_dte`, `front`, `monthly` |
| Alpha, Enterprise | plus basis `live` |

A layer above the key's plan answers `{"status": "gated"}` in `layers` and has no data. `/v1/charts` also returns `plan`.

## Endpoints

### `GET /v1/symbols`

The symbols the engine serves. `first_bar` older than 10 days is the date of the first daily bar (00:00 UTC of that
session); `last_bar` is the newest 1m bar, or the date of the last daily bar (00:00 UTC) when the symbol has no 1m bar in
the last 10 days (no longer traded, or a longer gap).

`?preview=1` also lists the symbols in preview (now: the 37 futures, see "Futures"), after the listed ones, each with
`"preview": true`. Without the flag (or with any other value) the answer is the public list, unchanged. The widget sends
the flag only when it is mounted with `preview: true`.

```json
[{ "symbol": "SPX", "asset_class": "index", "enabled_from": "2026-01-02", "first_bar": "2025-11-03T00:00:00Z",
   "last_bar": "2026-11-13T20:59:00Z", "sources": ["quotes", "trades"], "reconciled_through": "2026-11-12" }]
```

### `GET /v1/bars/{symbol}`

OHLCV bars.

| Parameter | Default | |
|---|---|---|
| `resolution` | required | `1m 5m 15m 1h 1d 1w 1M` |
| `from`, `to` | last 5 days (intraday) or 2 years (daily and up), ending now | ISO 8601 UTC. On 5m, 15m and 1h the window is at most 31, 62 and 366 days, its newest part kept: a longer one is cut with status 200, the answer's `from` is where it starts and the body has `"truncated": true` (absent otherwise). Page back with `to` = the answer's `from` |
| `sessions` | none | intraday, 1 to 5: the window starts at 00:00 ET of the Nth latest trading session up to `to` (exchange calendar: weekends and holidays skipped; today counts once its session has opened), and `from` is ignored. `5` is TradingView's 5D. `400 invalid_sessions` outside 1 to 5 |
| `limit` | 5000 | at most 10000 |
| `session` | `rth` | `rth` (09:30–16:00 ET) or `eth` (04:00–20:00 ET) |
| `adjust` | `none` intraday, `split` daily | `none`, `split`, `all` (splits and dividends) |

```json
{ "symbol": "SPY", "resolution": "5m", "session": "rth", "adjust": "none", "from": "…", "to": "…", "count": 78,
  "bars": [{ "ts": "2026-11-13T14:30:00Z", "closed": true, "open": 671.2, "high": 671.9, "low": 670.8, "close": 671.5,
             "volume": 1203344, "vwap": 671.4, "buyVolume": 600112, "sellVolume": 580210, "tradeCount": 9120, "source": "trades" }] }
```

Bar fields are camelCase here (`buyVolume`, `sellVolume`, `tradeCount`: the ingest's bar names), while the live feed
(`/v1/live`, see realtime.md) sends the same bar with snake_case names (`buy_volume`, `sell_volume`, `trade_count`) like
the rest of this API. Both wire formats stay as they are; a client reading both maps the three names.

`ts` is the start of the bar; daily bars carry the ET session date at 00:00 UTC. `source` is `trades`, `quotes` (bars from
quote samples: no volume) or a mix. `GET /v1/bars/{symbol}/latest?resolution=1m` returns `{ symbol, resolution, bar }` with
the newest bar, the open minute included (`closed: false`); `bar` is null when the symbol has no bar in the last 10 days
(1d: the last year).

### `GET /v1/charts/{symbol}`

Options-positioning layers for a window.

| Parameter | Default | |
|---|---|---|
| `resolution` | `5m` | `1m 5m 15m 1h 1d 1w`; `exposure`, `strikes` are intraday only; `metrics` intraday and 1d (each day's last value) |
| `from`, `to` | last 5 days, ending now | ISO 8601 UTC; the window is at most 5 days on 1m, 31 on 5m, 62 on 15m, 366 on 1h, 3660 on 1d and 1w (`400 range_too_long` with `max_days`) |
| `sessions` | none | intraday, 1 to 5 trading sessions up to `to`, as on `/v1/bars` (`from` ignored; may exceed the 1m cap over a holiday weekend) |
| `layers` | `exposure` | comma list of `exposure`, `strikes`, `events`, `daily`, `metrics`, `expiries` |
| `scope` | `all` | expiries: `all`, `zero_dte`, `front`, `monthly` |
| `basis` | `settled` | open interest: `settled` (last close) or `live` (with today's flow) |
| `session` | `rth` | `rth` or `eth` |
| `metrics` | none | with `layers=metrics`: up to 8 column names from `/v1/metrics/columns` |
| `model_ver` | newest in the window | pin a model version |

Answer:

```json
{
  "symbol": "SPX", "resolution": "5m", "scope": "all", "basis": "settled", "session": "rth", "from": "…", "to": "…",
  "plan": "growth", "model_ver": "gex-2026.10",
  "exposure": [{
    "ts": "2026-11-13T19:55:00Z",
    "spot": { "first": 5051.2, "min": 5049.8, "max": 5056.5, "last": 5056.5 },
    "net_gex": { "first": -1.2e7, "min": -2.0e7, "max": -1.1e7, "last": -1.75e7 },
    "gamma_flip": { "first": 5030, "min": 5030, "max": 5035, "last": 5030, "status": "available" },
    "regime": "negative_gamma", "call_wall": 5100, "put_wall": 5000, "walls": "oi", "call_wall_gex": 5075, "put_wall_gex": 5025,
    "max_pain": 5050, "zero_dte_magnet": 5055,
    "net_dex": 1.1e9, "net_vex": -3.2e8, "net_chex": 4.0e7,
    "as_of": "2026-11-13T19:59:00Z", "data_quality_score": 0.98, "snapshot_age_s": 12
  }],
  "strikes": [{ "ts": "2026-11-13T19:55:00Z", "rows": [[5050, 1.2e8, 10234, 8122, 2.1e9, -3.0e7, 4.0e6], [5055, -4.0e7, 7120, 9001, -1.4e9, 1.2e7, null]] }],
  "events": [{ "ts": "…", "kind": "call_wall", "event": "rejected", "level_id": "…", "level": 5075, "prev_level": null,
               "strength": 0.7, "detail": null, "model_ver": "…" }],
  "daily": [{ "ts": "2026-11-13T00:00:00Z", "open_call_wall": 5075, "open_put_wall": 5025, "open_gamma_flip": 5030,
              "max_pain": 5050, "iv30": 14.2, "rv20": 11.8, "vrp": 2.4, "expected_move_1d": 38.5, "opex": false, "earnings": null }],
  "metrics": [{ "ts": "…", "values": { "zero_dte_vol_context_vix": 15.3 } }],
  "expiries": { "ts": "2026-11-13T19:45:00.000000Z", "expirations": ["2026-11-13", "2026-11-14", "2026-11-21"],
                "strikes": [5050, 5055], "cells": [[5050, 0, 1.2e8, 2.1e9, -3.0e7, 4.0e6], [5055, 2, -4.0e7, null, null, null]] },
  "layers": {
    "exposure": { "status": "ok", "count": 78, "last_ts": "…", "missing_minutes": 0, "source": "sampler" },
    "strikes": { "status": "ok", "count": 78, "last_ts": "…" }
  }
}
```

- `exposure`: one row per bar. `call_wall` / `put_wall` are the open-interest walls when `walls` is `"oi"`: the strike with
  the most call OI at or above spot and the one with the most put OI at or below it, from the session's settled OI (strikes
  within 10 % of the opening spot); a strike changes side only once a whole bar is more than 0.5 % past it, so the walls do
  not flip while spot sits on a big strike. With `walls: "gex"` (no strike data for the session, the screener rows, the
  `live` basis) they are the gamma walls of `/v1/exposure/levels`, which every row also has as `call_wall_gex` /
  `put_wall_gex`. `call_wall_gex`, `put_wall_gex`, `max_pain` and `zero_dte_magnet` are the strike held most minutes
  in the bar, `gamma_flip.last` is the bar's median flip (on 1m the minute's own; when the bar's minutes split evenly
  between two flips more than 0.1 % apart, the one nearer the previous bar's flip) and `gamma_flip.status` the status held
  most of the minutes that have a flip (all minutes when none has one); the other fields are the last value in the bar. `spot`, `net_gex` and `gamma_flip` also give
  first / min / max. `gamma_flip.status` is `available` once the flip is certified. `regime` is `positive_gamma` or
  `negative_gamma`.
  `layers.exposure.source` says where the rows come from. `sampler`: `exposure_1m`, written by the exposure sampler for a
  few tickers. `screener`: on scope `all`, basis `settled`, when the window has no `exposure_1m` row, the rows are built
  from the screener's per-minute `ticker_metrics_1m` rows (producers `*-screener`, ~280 tickers, no extra production-API
  load), same shape: `regime` is `positive_gamma` when spot ≥ flip, `as_of` is the bucket's last minute,
  `data_quality_score`, `snapshot_age_s` and `model_ver` are null, and `missing_minutes` is not reported. The screener
  writes around the clock: `session=rth` keeps its rows from 09:30 to 16:00 ET of trading days (13:00 on early-close
  days), `eth` from 04:00 to 20:00 ET of trading days; neither keeps any on weekends and holidays. Strikes, the
  heatmap (`expiries`), events, the `zero_dte` scope and the `live` basis stay sampler-only.
- `strikes`: per bar, the last 5-minute snapshot per strike: `[strike, net_gex, call_oi, put_oi, net_dex, net_vex, net_chex]`
  (gamma, delta, vanna and charm exposure), strikes within 2% of the window's price range. `span_s`: seconds a snapshot
  covers; a window over more than one session gets 15-minute snapshots at least, and a long one coarser still (at most 600
  per answer: two months of 15m bars get 30-minute ones), so the row cap never cuts days off. Exposures have 4
  significant digits and open interest is whole.
- `events`: level touches, rejections, breaks, flip crossings, regime flips, and day markers (`kind: "marker"`: opex, earnings,
  expiry roll, OI change; `detail` is JSON text).
- `daily`: one row per session (open levels, expected move, IV30, RV20, VRP, VIX state, opex, earnings).
- `expiries`: the latest strike × expiry snapshot in the window (taken every 15 minutes in RTH; any resolution, it is not a
  series): the first 8 expirations, strikes within 10% of spot, `cells` as `[strike, expiration_index, net_gex, net_dex,
  net_vex, net_chex]` (`expiration_index` points into `expirations`). `null` with status `missing` when the window has none.
- `layers.{name}.status`: `ok`, `partial` (exposure with missing minutes), `missing` (no rows), `gated` (not in the plan),
  `unsupported_resolution`, `unavailable` (this layer could not be read just now; it has no data key, the other layers
  are served; ask again).

### `GET /v1/metrics/columns`

The per-minute metric columns `metrics=` accepts: `{ "columns": ["summary_hedging_estimate_spot_up_1pct_notional_usd", …] }`.
`hedge_flow_cumulative` and `hedge_flow_bar` are the 0DTE hedging flow (dealers' estimated signed delta-dollars on today's expiry, cumulative since the open and the last bar; `hedge_flow_call_cumulative` / `hedge_flow_put_cumulative`: its call and put legs),
as of the minute, about 2 minutes behind; no value without a same-day expiry; on 1d each session's total.

### Futures (`{ROOT}=F`)

A CME future is a continuous front-contract symbol, `ES=F`. It is served only once it is released (the ticker list of the
engine); until then it answers `404 unknown_symbol` and is absent from `/v1/symbols`, like any unknown name. Keys, plans,
the delay of a delayed key, limits and errors are the same as for a stock. The window caps are smaller (below).

**Preview** (2026-12-02): a ticker marked `"preview": true` in the list is readable and not listed. `/v1/bars/{symbol}`,
`/latest` and `/v1/charts/{symbol}` answer for it exactly as for a released one; `/v1/symbols` does not contain it and a
`/v1/live` `sub` for it answers `unknown_symbol`. The 37 futures are in preview now, so the answers below are live for a
reader who knows the symbol; none is in `/v1/symbols` without `?preview=1`. The chart widget draws them like any symbol
(price and volume, no options layers): `/chart.html?symbol=ES=F` opens one, and `/chart.html?preview=1` lists them in the
symbol search under "Futures". The team's page to inspect the data is `/futures.html` (not
linked, not indexed): it asks for an API key once, keeps it in the browser, and reads only `/v1/bars` of the same host:
the minutes of the newest session, the chart's resolution (1m, 5m, 1h) and the last 45 days of 1d. "Load older" on the 1d
chart asks the 62 days before the oldest loaded day. A 503 is shown with a "Retry" button; the page does not retry by
itself, and it aborts the reads of a symbol the user has left. `/futures.html#ES=F` opens a symbol.

**`GET /v1/symbols`**: the fields of a stock entry plus `name`, `price_decimals`, `session` and `product_group`. A
released future is in the list; one in preview only with `?preview=1`, and then with `"preview": true` (a released one
has no such field). A future the exposure sampler takes (`Chart:Exposure:Futures`, the worker's and every reader's
setting) also has `"exposure": true`: `/v1/charts` has its GEX layers. Any other entry has no such field.

```json
{ "symbol": "ES=F", "asset_class": "future", "enabled_from": "2025-11-26", "first_bar": "2025-11-26T00:00:00Z",
  "last_bar": "2026-12-01T15:42:00Z", "sources": ["trades"], "reconciled_through": null,
  "name": "E-mini S&P 500", "price_decimals": 2,
  "session": { "timezone": "America/New_York", "hours": [["18:00", "17:00"]] },
  "product_group": "Equity index", "preview": true }
```

`product_group` is one of `Equity index`, `Rates`, `FX`, `Energy`, `Metals`, `Grains`, `Livestock`, `Crypto` (the futures
list of the engine says it per root). The preview entries cost two more queries (the settlements, one row per symbol and
date, and the last 10 days of `futures_bars_1m`: about 0.5 M rows, 10 ms warm and 0.4 s cold on a table of the
production size), asked only when a reader sends `preview=1` and then at most once a minute. They are kept apart from
the public answer, whose bytes and two queries do not change. When they fail the futures are listed without
`first_bar` and `last_bar`.

`session.hours` are the trading hours of the product group in New York time, open and close, Sunday evening to Friday:
`[["18:00","17:00"]]` (index, rates, FX, energy, metals, crypto), `[["20:00","08:45"],["09:30","14:20"]]` (grains: ZC ZS ZW
ZM ZL), `[["09:30","14:05"]]` (livestock: HE LE). They are information: no bar is dropped or judged by them, and CME
holidays are not in them. `first_bar` is the first CME trade date with a settlement (00:00 UTC), `last_bar` the newest 1m
bar of the last 10 days. `reconciled_through` is always null.

**`GET /v1/bars/{symbol}`**: the same parameters and the same body as for a stock, so one client draws both. The body
of a future (range and `/latest`) ends with four more fields, so a client that was given only the symbol can draw it:
`assetClass` (`"future"`), `priceDecimals`, `name` and `sessionHours` (the `session` object of `/v1/symbols`; `session`
is taken in this body). They are camelCase like the bar fields here. A stock body never has them.

- Every minute of the CME session is returned. `session` is accepted (`rth` or `eth`) and not applied; the answer says
  `"session": "cme"`. `adjust` is accepted and not applied; the answer says `"adjust": "none"`.
- 1m is one bar per minute with a trade (a minute without one has no bar). 5m, 15m and 1h are rolled up from them into
  buckets on the UTC clock (a 1h bar starts on the hour, never at :30).
- Each 1m, 5m, 15m, 1h and 1d bar has two more fields: `contract` (the CME contract the bar is from, `ESZ6`; it changes on
  a roll) and `tradeDate` (the CME trade date, `2026-12-01`). A rolled-up bar carries those of its last minute.
- `sessions=N`: the window starts at the start of the Nth latest CME trade date up to `to`. A trade date starts at 18:00
  ET the evening before (Monday's on Friday 18:00 ET; in practice trading starts Sunday 18:00 ET). The newest trade date
  counts once its trading has opened (the first open of `session.hours`: Sunday 18:00 ET for Monday's on ES, 09:30 ET of
  the day itself for livestock), as a stock's day does; before that the window ends with the last traded session, so
  `sessions=1` on a weekend is Friday's. Weekdays only, no holiday calendar.
- 1d is one bar per CME trade date, `ts` = the trade date at 00:00 UTC. The running trade date is built from its minutes
  when it is read; the earlier ones are stored days (a late minute is in its day about 30 s later; in US regular hours only for the
  last 7 days, an older day is built again after the close).
  `closed` is false until the trade date is over (18:00 ET of its day). `closeKind` says what `close` is:
  `settlement_final` or `settlement_preliminary` (the CME settlement, once the trade date is over and a settlement is
  stored; `high` or `low` is widened to hold it), or `last` (the last trade: the running trade date, and a date with no
  settlement stored). `volume` is the sum of the minutes; `vwap`, `buyVolume` and `sellVolume` are null. After 18:00 ET
  the running bar is tomorrow's date, so its `ts` is ahead of the clock until 00:00 UTC.
- A 1d bar whose trade date is over and has a settlement row also carries that row (2026-12-02): `settlement` (the
  price, the same as `close`), `settlementFinal` (true once CME's final settlement is stored, false while it is the
  preliminary one), `openInterest` and `clearedVolume` (CME's figures for the trade date, whole contracts). A field
  with no value is left out of the bar, never sent as null or 0: CME publishes the final settlement in the evening and
  the open interest the morning after, so the newest closed day usually has `settlement` and no `openInterest` yet. The
  running trade date has none of the four, also when its settlement row is already stored (the same rule as
  `closeKind`), and so has the 1d bar of `/latest`. A delayed reader gets them for the trade dates that were over at
  its cutoff. A settlement row has no publish time, so for such a date it gets the row as it is stored now: a value
  CME published inside the delay (the final settlement, the open interest) can show up to the delay early.
- 1w and 1M are folded from those days (weeks start on Monday) and have no `contract`, `tradeDate`, `closeKind`,
  `settlement`, `settlementFinal` or `clearedVolume`. They carry `openInterest`: open interest is a level, not a sum,
  so it is the value of the last day of the period that has one (left out when no day has one).
- **Window caps** (2026-12-02). An intraday bar of a future is built from its minutes when it is read, so a window is at
  most: 1m 3 days, 5m 10 days, 15m 31 days, 1h 62 days. 1d, 1w and 1M are read from stored days and have no cap, like
  a stock's 1d (with no `from`: two years). Only while the stored days are not built whole yet (the first 10 to 15
  minutes after the first deploy; after a first deploy in US regular hours until the close), or when their builder has
  been down for more than 7 days, they are cut to 62 days (1w and 1M start
  at the week or month the cut falls in, so that period is whole: about 9 weeks, 3 months). A longer window is cut to its newest part with status
  200, the answer's `from` is where it starts and the body has `"truncated": true`, as for a stock rollup. With no
  `from` an intraday window is the last 5 days (1m: 3), and nothing is marked as cut; a 1d, 1w or 1M read with no
  `from` that gets 62 days and not its two years has `"truncated": true`. Page back
  with `to` = the answer's `from`, or `to` = the `ts` of the oldest bar. A `sessions` window is never cut.
- **Busy**: each reader process runs one intraday read of a future at a time (all futures together; 1m `/latest`, the
  1d, 1w and 1M reads from stored days and every stock read are not counted). A read that has waited 2 s for its turn is answered like a database that does
  not answer: the last good answer of the same query with `X-Chart-Stale`, else `503 questdb_unavailable`. Ask again
  later; do not retry in a loop. An answer is shared for 30 s per symbol, resolution and window, like a stock's.
- `/latest`: 1m is the newest stored minute, `closed: true`, about 15 to 75 seconds behind (the feed posts a minute 15 s
  after it closes; there is no open minute in memory). 1d is the running trade date; `bar` is null with no bar in the
  last 5 days. 5m, 15m, 1h and 1d of `/latest` count as one of the reads above and are not cached.

```json
{ "symbol": "ES=F", "resolution": "1d", "session": "cme", "adjust": "none", "from": "…", "to": "…", "count": 1,
  "bars": [{ "ts": "2026-12-01T00:00:00Z", "closed": true, "open": 6001, "high": 6012.5, "low": 5999, "close": 6012.5,
             "volume": 700000, "vwap": null, "buyVolume": null, "sellVolume": null, "tradeCount": 900, "source": "trades",
             "contract": "ESH7", "tradeDate": "2026-12-01", "closeKind": "settlement_preliminary",
             "settlement": 6012.5, "settlementFinal": false }],
  "assetClass": "future", "priceDecimals": 2, "name": "E-mini S&P 500",
  "sessionHours": { "timezone": "America/New_York", "hours": [["18:00", "17:00"]] } }
```

A stock or index bar never has `contract`, `tradeDate`, `closeKind` or one of the four settlement fields.

**`GET /v1/charts/{symbol}`**: a future the exposure sampler takes (`"exposure": true` in `/v1/symbols`) has `exposure`,
`strikes`, `expiries`, `metrics`, `levels_daily` (one row per trade date at its 17:00 ET close), `daily` (the open row 5
minutes after the 18:00 ET open, the close row with the session range after 17:00 ET) and `events`, all over its CME
session, sampled in its trading hours from the day the sampler started on it (no history before). They are read on the CME session (`"session": "cme"` whatever is asked; `sessions=N` counts CME trade dates),
each bucket with its own levels (no session-fixed levels: CME open interest lands during the session), the strike band
from its sampled spot, no screener fallback and no `missing_minutes`. A future the sampler does not take answers every
layer `"status": "missing"` with `count` 0 and an empty list (`expiries`: null) without a read. A future's `/v1/bars`
answer also says `"exposure": true` when the sampler takes it. A minute whose futures options feed is over 10 minutes old
(a CME holiday or a halt) is not stored. Every layer
of a future needs the **Growth** plan or higher (`gated` below it), as the API's futures data does; `unsupported_resolution`
is answered as for a stock.

**`/v1/live`**: no live bars for a future yet. A `sub` for a released future is accepted and stays silent; poll
`/v1/bars/{symbol}/latest`. The widget (1.5.0) opens no live connection for a future; it asks `/v1/charts` only for a
future with `"exposure": true` (the release after 1.5.4), for the GEX indicators picked, and refreshes them by polling.
Its VWAP for a future (1.5.2) is computed in the browser from the bars' `vwap`, `volume`, `tradeDate` and `contract`.
Its Open interest pane (1.5.3, on 1d and 1w) draws the `openInterest` of the daily bars.

## Errors and limits

Every error is `{ "error": "<code>" }` with the HTTP status.

| Status | Codes |
|---|---|
| 400 | `invalid_resolution`, `invalid_range`, `range_too_long`, `invalid_ttl`, `invalid_layers`, `invalid_scope_or_basis`, `invalid_session`, `invalid_adjust` |
| 401 | `api_key_required`, `invalid_api_key`, `invalid_embed_key`, `embed_key_expired`, `embed_key_revoked` |
| 403 | `origin_not_allowed` (embed key on another domain), `delayed_key` (a delayed key on `/latest` or minting) |
| 404 | `unknown_symbol` |
| 429 | `too_many_requests` (per key: 600 a minute for embed keys and API keys), `too_many_key_lookups` (unknown keys per client) |
| 503 | `auth_unavailable`, `questdb_unavailable` (retry) |

Answers are not cached by browsers or proxies (`Cache-Control: no-store`). The server shares `/v1/bars` and `/v1/charts`
answers for 30 seconds per window and plan. `from` and `to` are moved up to the bar's bucket first (a minute for 1m and
for `/v1/charts`, the bucket for 5m and 15m, 30 minutes for 1h, the UTC day for 1d, 1w and 1M), which reads the same bars;
the answer's `from` and `to` name that window.

When the database does not answer, `/v1/bars` and `/v1/charts` return the last good answer of the same window and plan
(at most 15 minutes old) with status 200 and the header `X-Chart-Stale: <age in seconds>` instead of 503. The header is
readable cross-origin.
