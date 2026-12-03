import * as EmailValidator from "email-validator";
import { Data, Effect, Schema } from "effect";
import { Store } from "./store.js";

/**
 * Forwarding list as an explicit state machine: per address Absent ⇄ Present(owner).
 * `apply` is the pure transition; `run` loads, applies, and persists.
 * Lives in the `forwarding` Durable Object, which runs one command at a time (spec/Forwarding.tla).
 */
const Email = Schema.String.check(
  Schema.makeFilter(EmailValidator.validate, { message: "invalid email" }),
);
const Entry = Schema.Struct({ email: Email, userId: Schema.String, addedAt: Schema.String });
export type Entry = typeof Entry.Type;
/** The stored forwarding_list value. */
export const List = Schema.fromJsonString(Schema.Array(Entry));
const KEY = "forwarding_list";

/** Address → list entry; throws on an invalid address. `userId` is the Discord owner. */
export const intoEntry = (email: string, userId = "", addedAt = new Date().toISOString()): Entry =>
  Entry.make({ email, userId, addedAt });

export type Command = Data.TaggedEnum<{
  Add: { readonly email: string; readonly userId: string; readonly at: string };
  Remove: { readonly email: string; readonly userId: string };
}>;
export const Command = Data.taggedEnum<Command>();

type Transition = readonly [next: ReadonlyArray<Entry> | null, reply: string];

/** Pure transition: next list (null when unchanged) and the user-facing reply. */
export const apply = (list: ReadonlyArray<Entry>, cmd: Command): Transition =>
  Command.$match(cmd, {
    Add: ({ email, userId, at }): Transition =>
      !Schema.is(Email)(email)
        ? [null, `Invalid email address: \`${email}\``]
        : list.some((e) => e.email === email)
          ? [null, `\`${email}\` is already in the forwarding list.`]
          : [
              [...list, intoEntry(email, userId, at)],
              `Done — emails will be forwarded to \`${email}\`.`,
            ],
    Remove: ({ email, userId }): Transition => {
      const next = list.filter((e) => e.email !== email || e.userId !== userId);
      return next.length < list.length
        ? [next, `Removed \`${email}\` from the forwarding list.`]
        : [null, `\`${email}\` not found in your forwarding list or was added by another user.`];
    },
  });

export const load = Store.use((s) => s.get(KEY)).pipe(
  Effect.flatMap((raw) => (raw ? Schema.decodeEffect(List)(raw) : Effect.succeed([]))),
);

export const run = Effect.fn("forwarding")(function* (cmd: Command) {
  const [next, reply] = apply(yield* load, cmd);
  if (next) yield* Store.use((s) => Effect.flatMap(Schema.encodeEffect(List)(next), (v) => s.put(KEY, v)));
  return reply;
});
