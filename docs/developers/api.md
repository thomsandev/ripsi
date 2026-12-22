# REST and streaming API

`@ripsi/api` serves indexed Ripsi data over HTTP. The beta instance is at `https://ripsi-api.onrender.com`. All endpoints are `GET`, return JSON, and need no authentication. Source: `services/api/src/server.ts`.

{% hint style="info" %}
The beta instance runs on a free host that sleeps after 15 minutes without requests. The first request after a sleep takes about one minute and can return HTTP 502 while the service starts.
{% endhint %}

## Service

| Endpoint | Returns |
|---|---|
| `/v1/health` | Service status and the last indexed slot |
| `/v1/stats` | Pool count, total liquidity, trade count and other totals |

## Pools

| Endpoint | Query parameters | Returns |
|---|---|---|
| `/v1/pools` | `q`, `sort`, `order`, `page`, `limit`, `minLiquidity`, `quote`, `tab`, `lp`, `lockedMin`, `includeSuspect`, `includeUnverified`, `hideNsfw`, `listedOnly` | A page of pools with price, liquidity in USD, price changes and `squeeze` |
| `/v1/pools/:id` | none | One pool |
| `/v1/pools/:id/ohlc` | `tf` is one of `1m`, `5m`, `15m`, `1h`, `4h`, `1d`. `limit`. | Candles |
| `/v1/pools/:id/trades` | `limit`, `before` | Recent trades |
| `/v1/pools/:id/series` | `range` is one of `1d`, `7d`, `30d` | A price series for charts and the simulator |
| `/v1/lp/pools` | none | Pools that accept liquidity |

`squeeze` is `fees_usd_24h ÷ liquidity_usd × 100 × 365`.

## Locks

| Endpoint | Query parameters |
|---|---|
| `/v1/locks/config` | none |
| `/v1/locks` | `limit`, `status` |
| `/v1/locks/recent` | `limit`, `status` |
| `/v1/locks/owner/:owner` | `status`, `limit` |
| `/v1/locks/pool/:pool` | none |
| `/v1/locks/lock/:id` | none |

## Staking

| Endpoint | Query parameters |
|---|---|
| `/v1/staking/pools` | none. `/v1/stake/pools` is an alias. |
| `/v1/staking/positions` | `owner` |

## Band

| Endpoint | Query parameters |
|---|---|
| `/v1/band/config` | none |
| `/v1/band/positions` | `owner`, `status` |
| `/v1/band/positions/:id` | none |
| `/v1/band/pool/:pool` | `lower`, `upper` |
| `/v1/band/volatility/:pool` | none |
| `/v1/boosts` | none |
| `/v1/boosts/positions` | `owner` |

## DCA and orders

| Endpoint | Query parameters |
|---|---|
| `/v1/dca/plans` | `owner`, `status` |
| `/v1/dca/pool/:pool` | none |
| `/v1/orders` | `owner`, `pool` |

## Wallets

| Endpoint | Returns |
|---|---|
| `/v1/wallets/:wallet/history` | Every indexed action by or for the wallet |

## Event stream

`/v1/stream` is a Server-Sent Events stream. The server sends a `hello` event on connect, then one event for each indexed change, with a JSON `data` payload. A comment line keeps the connection open. The web app uses the stream to refresh pages without polling.

```js
const es = new EventSource('https://ripsi-api.onrender.com/v1/stream');
es.onmessage = (e) => console.log(JSON.parse(e.data));
```

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8787` | Listen port |
| `HOST` | `0.0.0.0` | Listen address |
| `SOLANA_RPC_URL` | `https://api.devnet.solana.com` | RPC endpoint |
| `DB_PATH` | `./data/juice.db` | SQLite file |
| `POLL_INTERVAL_MS` | `4000` | Indexer poll interval |
| `SOL_USD` | unset | Pins the SOL price. When unset, the API polls CoinGecko and Coinbase every 60 seconds. |
| `PRICE_FEED` | on | Set to `0` to turn off the live price feed. |
