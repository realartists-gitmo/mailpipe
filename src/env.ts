import { Effect, Layer, Logger } from "effect";
import { Discord } from "./discord.js";
import { Kv } from "./kv.js";
import type { Mailpipe } from "./mailpipe.js";

export interface Env {
  EMAIL_KV: KVNamespace;
  MAILPIPE: DurableObjectNamespace<Mailpipe>;
  DISCORD_BOT_TOKEN: string;
  DISCORD_APP_ID: string;
  DISCORD_PUBLIC_KEY: string;
}

export const run = <A, E>(env: Env, eff: Effect.Effect<A, E, Kv | Discord>) =>
  Effect.runPromise(
    eff.pipe(
      Effect.provide(
        Layer.mergeAll(Kv.layer(env.EMAIL_KV), Discord.layer(env.DISCORD_BOT_TOKEN), Logger.layer([Logger.consoleJson])),
      ),
    ),
  );
