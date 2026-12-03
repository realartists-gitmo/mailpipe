import { Clock, Context, Effect, Layer } from "effect";
import { KvError } from "./kv.js";

/**
 * Strongly consistent storage of one Durable Object instance. Keys the object never wrote fall back to
 * the pre-migration KV namespace (when given), so conversations threaded before the move keep threading.
 */
export class Store extends Context.Service<
  Store,
  {
    get(key: string): Effect.Effect<string | null, KvError>;
    put(key: string, value: string, ttlSeconds?: number): Effect.Effect<void>;
  }
>()("mailpipe/Store") {
  static readonly layer = (storage: SyncKvStorage, legacy?: KVNamespace) =>
    Layer.succeed(
      Store,
      Store.of({
        get: (key) =>
          Effect.gen(function* () {
            const row = storage.get<{ v: string; exp?: number }>(key);
            if (row) {
              if (row.exp === undefined || row.exp > (yield* Clock.currentTimeMillis)) return row.v;
              storage.delete(key);
              return null;
            }
            if (!legacy) return null;
            return yield* Effect.tryPromise({ try: () => legacy.get(key), catch: (cause) => new KvError({ key, cause }) });
          }),
        put: (key, v, ttl) =>
          Effect.map(Clock.currentTimeMillis, (now) => storage.put(key, ttl ? { v, exp: now + ttl * 1000 } : { v })),
      }),
    );
}
