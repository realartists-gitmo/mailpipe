import { Context, Effect, Layer, Schema } from "effect";

export class KvError extends Schema.TaggedError<KvError>()("KvError", {
  key: Schema.String,
  cause: Schema.Defect(),
}) {}

export class Kv extends Context.Service<
  Kv,
  {
    get(key: string): Effect.Effect<string | null, KvError>;
    put(key: string, value: string, ttlSeconds?: number): Effect.Effect<void, KvError>;
    del(key: string): Effect.Effect<void, KvError>;
    keys(prefix: string): Effect.Effect<ReadonlyArray<string>, KvError>;
  }
>()("mailpipe/Kv") {
  static readonly layer = (kv: KVNamespace) => {
    const use = <A>(key: string, f: () => Promise<A>) =>
      Effect.tryPromise({ try: f, catch: (cause) => new KvError({ key, cause }) });
    return Layer.succeed(
      Kv,
      Kv.of({
        get: (k) => use(k, () => kv.get(k)),
        put: (k, v, ttl) => use(k, () => kv.put(k, v, ttl ? { expirationTtl: ttl } : undefined)),
        del: (k) => use(k, () => kv.delete(k)),
        keys: (p) => use(p, async () => (await kv.list({ prefix: p })).keys.map((k) => k.name)),
      }),
    );
  };
}
