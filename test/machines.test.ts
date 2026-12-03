import { describe, expect, it } from "bun:test";
import { Effect, Layer, Schema } from "effect";
import { deliver } from "../src/delivery.js";
import { Discord, type EmailPayload } from "../src/discord.js";
import { apply, Command, intoEntry, List } from "../src/forwarding.js";
import { Store } from "../src/store.js";

const email = (over: Partial<EmailPayload>): EmailPayload => ({
  from: "a@x.com",
  to: "b@x.com",
  cc: null,
  subject: "Hi",
  text: "hello",
  attachments: [],
  messageId: null,
  inReplyTo: null,
  references: null,
  ...over,
});

/** Runs deliveries against in-memory DO storage, a legacy KV, and a Discord that records calls. */
const world = () => {
  const storage = new Map<string, { v: string; exp?: number }>();
  const legacy = new Map<string, string>();
  const calls: string[] = [];
  let n = 0;
  const layer = Layer.mergeAll(
    Store.layer(
      { get: (k: string) => storage.get(k), put: (k: string, v: never) => storage.set(k, v), delete: (k: string) => storage.delete(k) } as never,
      { get: async (k: string) => legacy.get(k) ?? null } as never,
    ),
    Layer.succeed(
      Discord,
      Discord.of({
        send: (ch, _p, f) => Effect.sync(() => (calls.push(`send ${ch} [${f}]`), `m${++n}`)),
        createThread: (ch, m) => Effect.sync(() => (calls.push(`thread ${ch} ${m}`), `t${++n}`)),
        react: (ch, m) => Effect.sync(() => void calls.push(`react ${ch} ${m}`)),
        followers: () => Effect.succeed(["u1"]),
      }),
    ),
  );
  const run = (p: EmailPayload) => Effect.runPromise(deliver("c", p).pipe(Effect.provide(layer)));
  return { storage, legacy, calls, run };
};

describe("delivery machine", () => {
  it("opens a thread for a new conversation, then routes the reply into it with followers pinged", async () => {
    const w = world();
    await w.run(email({ messageId: "<root@x>" }));
    await w.run(email({ messageId: "<r1@x>", inReplyTo: "<root@x>", references: "<root@x>" }));
    expect(w.calls).toEqual(["send c []", "thread c m1", "react c m1", "send t2 [u1]"]);
    expect(w.storage.get("thread:c:r1@x")?.v).toBe("t2");
  });

  it("posts without a thread when the email has no Message-ID", async () => {
    const w = world();
    await w.run(email({}));
    expect(w.calls).toEqual(["send c []"]);
    expect(w.storage.size).toBe(0);
  });

  it("resolves the newest References entry, falling back to pre-migration KV links", async () => {
    const w = world();
    w.legacy.set("thread:c:old@x", "tOld").set("thread:c:new@x", "tNew");
    await w.run(email({ references: "<old@x> <new@x>" }));
    expect(w.calls).toEqual(["send tNew []"]);
  });

  it("stops pinging followers once the follow key expires", async () => {
    const w = world();
    w.storage.set("thread:c:root@x", { v: "t9" }).set("follow:t9", { v: "m0", exp: Date.now() - 1 });
    await w.run(email({ inReplyTo: "<root@x>" }));
    expect(w.calls).toEqual(["send t9 []"]);
  });
});

describe("forwarding machine", () => {
  const list = [intoEntry("a@x.com", "u1", "t")];

  it("rejects duplicates and invalid addresses without writing", () => {
    expect(apply(list, Command.Add({ email: "a@x.com", userId: "u2", at: "t" }))[0]).toBeNull();
    expect(apply(list, Command.Add({ email: "nope", userId: "u2", at: "t" }))[0]).toBeNull();
  });

  it("only lets the owner remove an address", () => {
    expect(apply(list, Command.Remove({ email: "a@x.com", userId: "u2" }))[0]).toBeNull();
    expect(apply(list, Command.Remove({ email: "a@x.com", userId: "u1" }))[0]).toEqual([]);
  });

  it("round-trips the stored list and refuses invalid addresses", () => {
    const body = Schema.encodeSync(List)([intoEntry("s@x.com", "u1")]);
    expect(Schema.decodeSync(List)(body)[0]).toMatchObject({ email: "s@x.com", userId: "u1" });
    expect(() => intoEntry("not-an-email")).toThrow();
  });
});
