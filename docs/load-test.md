# Load test: order throughput

2000 orders from 50 concurrent buyers (`scripts/load-orders.mjs`), measured until every order left `PENDING`.

## Result (2026-11-30)

Medians of three runs, after two warm-up runs, each version on a fresh database.

| | before | after |
|---|---|---|
| Orders settled per second, end to end | 73 | **286** (3.9x) |
| Time to settle 2000 orders | 27.2 s | **7.0 s** |
| `POST /orders` per second | 684 | 506 |
| `POST /orders` p95 | 106 ms | 157 ms |

## What was wrong

1. `OutboxPublisher` sent one batch of 50 per 500 ms poll, a ceiling below 100 events per second no matter how fast the rest was.
2. The scheduled `poll()` called `publishPending()` from inside the class, so `@Transactional` never applied and the `for update skip locked` locks of [ADR 0002](adr/0002-hand-written-transactional-outbox.md) were released right after the select. With more than one `api` instance this allows the same row to be published in parallel. The existing tests called `publishPending()` through the Spring proxy and could not see it.

The fix opens the transaction explicitly and keeps taking batches while they come full, for up to 2 s per poll. `OutboxPublisherTests` covers both.

## The cost

During the burst the API accepts orders more slowly (p95 up 51 ms). The likely reason is that publishing and consuming now run at the same time as order creation on the same machine; this was not profiled.

## Limits of the measurement

One developer machine (Ryzen 5 5600), everything in containers, load generator on the same host, one product, every payment approved, one instance of each service. The numbers compare the two versions; they are not a capacity claim.

## Run it

On a separate Compose project, so your own data is untouched. [`compose.load.yaml`](../scripts/compose.load.yaml) publishes the `api` on port 18080 and lifts the rate limit.

```bash
docker compose -p stockrush-load -f compose.yaml -f scripts/compose.load.yaml up -d --build --wait api
```

```bash
node scripts/load-orders.mjs
```

```bash
docker compose -p stockrush-load -f compose.yaml -f scripts/compose.load.yaml down -v
```

For the table: run twice to warm up, then take the median of three runs.
