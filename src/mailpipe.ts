import { DurableObject } from "cloudflare:workers";
import { Effect, Semaphore } from "effect";
import { deliver } from "./delivery.js";
import type { Discord, EmailPayload } from "./discord.js";
import { run, type Env } from "./env.js";
import * as Forwarding from "./forwarding.js";
import type { Kv } from "./kv.js";
import { Store } from "./store.js";

/**
 * One instance per coordination atom:
 * - `channel:<id>` serializes deliveries into a channel (spec/Delivery.tla, Lock = TRUE)
 * - `forwarding` owns the forwarding list (spec/Forwarding.tla, Atomic = TRUE)
 * Each RPC holds the instance's FIFO lock for its whole run: awaited Discord/KV I/O would
 * otherwise let the next request interleave.
 */
export class Mailpipe extends DurableObject<Env> {
  readonly #lock = Semaphore.makeUnsafe(1);

  #run<A, E>(eff: Effect.Effect<A, E, Store | Kv | Discord>, legacy?: KVNamespace) {
    return run(
      this.env,
      eff.pipe(
        Effect.tapError((e) => Effect.logError("mailpipe rpc failed", e)),
        Semaphore.withPermit(this.#lock),
        Effect.provide(Store.layer(this.ctx.storage.kv, legacy)),
      ),
    );
  }

  deliver(channelId: string, payload: EmailPayload) {
    return this.#run(deliver(channelId, payload), this.env.EMAIL_KV);
  }

  forwarding(cmd: Forwarding.Command) {
    return this.#run(Forwarding.run(cmd));
  }

  forwardingList() {
    return this.#run(Forwarding.load);
  }
}
