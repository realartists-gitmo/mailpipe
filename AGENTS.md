# Learning more about Effect

This repository uses the Effect Typescript library.

Before writing any Effect code, first read `node_modules/effect/AGENTS.md`
**completely**, and follow the links in the file when required.

If you need to learn more about particular Effect apis and concepts that the
guide doesn't cover, search through the source code in `node_modules/effect/src`.

# State machines

Stateful flows are explicit `Data.TaggedEnum` machines with a TLA+ model in
`spec/`; change both together:

- `src/delivery.ts` ↔ `spec/Delivery.tla` (email → Discord channel/thread)
- `src/forwarding.ts` ↔ `spec/Forwarding.tla` (forwarding list)

Both run inside the `Mailpipe` Durable Object (`src/mailpipe.ts`): one instance
per channel (`channel:<id>`) plus one `forwarding` instance, each running one RPC
at a time. Their state lives in DO storage (`src/store.ts`), never in KV — KV is
eventually consistent and has no compare-and-set. KV holds only the guild registry.

Check with TLC (`*.cfg` must pass; `*_race.cfg` must fail, showing the lock is needed):

    java -cp tla2tools.jar tlc2.TLC -config spec/Delivery.cfg spec/Delivery.tla
