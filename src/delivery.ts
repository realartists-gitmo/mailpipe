import { Data, Effect } from "effect";
import { Discord, threadName, type DiscordError, type EmailPayload } from "./discord.js";
import type { KvError } from "./kv.js";
import { Store } from "./store.js";

/**
 * Delivery of one email to one channel, as an explicit state machine.
 * Model-checked in spec/Delivery.tla — keep the two in sync.
 *
 *   Resolving ─mapped─▶ Replying ───────────────────▶ Done
 *       └──unmapped──▶ Posting ──no Message-ID──────▶ Done
 *                         └─▶ Threading ─▶ Linking ─▶ Done
 *
 * Runs inside the channel's Durable Object, one delivery at a time (see src/mailpipe.ts).
 * Any Discord/storage failure outside the explicitly caught ones aborts the machine.
 */
export type State = Data.TaggedEnum<{
  Resolving: {};
  Replying: { readonly threadId: string };
  Posting: {};
  Threading: { readonly rootId: string };
  Linking: { readonly rootId: string; readonly threadId: string };
  Done: {};
}>;
export const State = Data.taggedEnum<State>();

const FOLLOW_TTL_SECONDS = 7 * 24 * 60 * 60;
const norm = (id: string) => id.trim().replace(/^<|>$/g, "");
const ids = (v: string | null) =>
  (v?.match(/<[^>]+>/g) ?? v?.split(/\s+/) ?? []).map(norm).filter(Boolean);
const threadKey = (channelId: string, messageId: string) => `thread:${channelId}:${messageId}`;
const followKey = (threadId: string) => `follow:${threadId}`;
const warn = (msg: string) => (cause: unknown) => Effect.logWarning(msg, cause);

export const deliver = Effect.fn("deliver")(function* (channelId: string, p: EmailPayload) {
  const kv = yield* Store;
  const discord = yield* Discord;
  const msgId = p.messageId ? norm(p.messageId) : "";
  const link = (threadId: string) =>
    msgId ? kv.put(threadKey(channelId, msgId), threadId) : Effect.void;

  const step = (s: State): Effect.Effect<State, KvError | DiscordError> =>
    State.$match(s, {
      Resolving: () =>
        Effect.gen(function* () {
          for (const id of new Set([...ids(p.inReplyTo), ...ids(p.references).reverse()])) {
            const threadId = yield* kv.get(threadKey(channelId, id));
            if (threadId) return State.Replying({ threadId });
          }
          return State.Posting();
        }),
      Replying: ({ threadId }) =>
        Effect.gen(function* () {
          const root = yield* kv.get(followKey(threadId));
          const followers = root
            ? yield* discord
                .followers(channelId, root)
                .pipe(Effect.catch((e) => Effect.as(warn("get followers failed")(e), [])))
            : [];
          yield* discord.send(threadId, p, followers);
          yield* link(threadId);
          return State.Done();
        }),
      Posting: () =>
        Effect.map(discord.send(channelId, p, []), (rootId) =>
          msgId ? State.Threading({ rootId }) : State.Done(),
        ),
      Threading: ({ rootId }) =>
        Effect.map(discord.createThread(channelId, rootId, threadName(p.subject)), (threadId) =>
          State.Linking({ rootId, threadId }),
        ),
      Linking: ({ rootId, threadId }) =>
        Effect.gen(function* () {
          yield* link(threadId);
          yield* discord
            .react(channelId, rootId)
            .pipe(
              Effect.catch((e) =>
                e.status === 429 ? Effect.void : warn("add reaction failed")(e),
              ),
            );
          yield* kv.put(followKey(threadId), rootId, FOLLOW_TTL_SECONDS);
          return State.Done();
        }),
      Done: (s) => Effect.succeed(s),
    });

  for (let s: State = State.Resolving(); s._tag !== "Done"; s = yield* step(s)) {
    yield* Effect.logInfo("delivery", channelId, s);
  }
});
