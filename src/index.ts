import { DiscordHono, type CommandContext } from "discord-hono";
import { Effect, Schema } from "effect";
import PostalMime from "postal-mime";
import { formatAddresses, type EmailPayload } from "./discord.js";
import { run, type Env } from "./env.js";
import * as Forwarding from "./forwarding.js";
import { Kv } from "./kv.js";

export { Mailpipe } from "./mailpipe.js";

type App = { Bindings: Env; Variables: { email: string } };

const Guild = Schema.fromJsonString(Schema.Struct({ channel_id: Schema.String }));
const forwardingDo = (env: Env) => env.MAILPIPE.getByName("forwarding");

const reply = (c: CommandContext<App>, msg: Promise<string>) =>
  msg.then((m) => c.flags("EPHEMERAL").res(m));

/** Guild interactions carry the caller in `member.user`; DMs in `user`. */
const userId = (i: { member?: { user: { id: string } }; user?: { id: string } }) =>
  (i.member?.user ?? i.user)?.id;

const forwarding = (c: CommandContext<App>, cmd: (userId: string) => Forwarding.Command) => {
  const id = userId(c.interaction);
  return reply(
    c,
    id ? forwardingDo(c.env).forwarding(cmd(id)) : Promise.resolve("Error: Could not identify user."),
  );
};

const app = new DiscordHono<App>({
  discordEnv: (env) => ({
    APPLICATION_ID: env.DISCORD_APP_ID,
    PUBLIC_KEY: env.DISCORD_PUBLIC_KEY,
    TOKEN: env.DISCORD_BOT_TOKEN,
  }),
})
  .command("setup", (c) => {
    const { guild_id, channel_id } = c.interaction;
    return reply(
      c,
      run(
        c.env,
        Kv.use((kv) => kv.put(`guild:${guild_id}`, JSON.stringify({ channel_id, guild_id }))).pipe(
          Effect.as(`Done — emails will be posted to <#${channel_id}>.`),
        ),
      ),
    );
  })
  .command("remove", (c) =>
    reply(
      c,
      run(
        c.env,
        Kv.use((kv) => kv.del(`guild:${c.interaction.guild_id}`)).pipe(
          Effect.as("Removed — this server will no longer receive email notifications."),
        ),
      ),
    ),
  )
  .command("forward", (c) =>
    forwarding(c, (userId) =>
      Forwarding.Command.Add({ email: c.var.email, userId, at: new Date().toISOString() }),
    ),
  )
  .autocomplete(
    "unforward",
    async (c) => {
      const id = userId(c.interaction);
      const focused = String(c.focused?.value ?? "").toLowerCase();
      const entries = id ? await forwardingDo(c.env).forwardingList() : [];
      const choices = entries
        .filter((e) => e.userId === id && e.email.toLowerCase().includes(focused))
        .map((e) => ({ name: e.email, value: e.email }));
      return c.resAutocomplete({ choices });
    },
    (c) => forwarding(c, (userId) => Forwarding.Command.Remove({ email: c.var.email, userId })),
  );

export default {
  fetch: app.fetch,

  email: (message: ForwardableEmailMessage, env: Env, ctx: ExecutionContext) =>
    run(
      env,
      Effect.gen(function* () {
        yield* Effect.logInfo("email received", {
          from: message.from,
          to: message.to,
          size: message.rawSize,
        });
        const parsed = yield* Effect.promise(() => PostalMime.parse(message.raw));

        const targets = yield* Effect.promise(() => forwardingDo(env).forwardingList());
        const [, failed] = yield* Effect.partition(
          targets,
          ({ email }) => Effect.tryPromise(() => message.forward(email)),
          { concurrency: "unbounded" },
        );
        yield* Effect.logInfo("email forwarded", { targets: targets.length, failed: failed.length });

        const payload: EmailPayload = {
          from: parsed.from?.address ?? message.from,
          to: formatAddresses(parsed.to) ?? message.to,
          cc: formatAddresses(parsed.cc),
          subject: parsed.subject ?? "(no subject)",
          text: parsed.text ?? null,
          attachments: parsed.attachments.map((a) => ({
            filename: a.filename ?? "attachment",
            mimeType: a.mimeType ?? "application/octet-stream",
            content:
              typeof a.content === "string"
                ? new TextEncoder().encode(a.content)
                : new Uint8Array(a.content),
          })),
          messageId: parsed.messageId ?? null,
          inReplyTo: parsed.inReplyTo ?? null,
          references: parsed.references ?? null,
        };

        const guilds = yield* Kv.use((kv) => kv.keys("guild:"));
        yield* Effect.logInfo("discord notify start", { subject: payload.subject, guilds: guilds.length });
        const notify = Effect.partition(
          guilds,
          (key) =>
            Kv.use((kv) => kv.get(key)).pipe(
              Effect.flatMap((raw) => (raw ? Schema.decodeEffect(Guild)(raw) : Effect.succeed(null))),
              Effect.flatMap((g) =>
                g
                  ? Effect.tryPromise(() =>
                      env.MAILPIPE.getByName(`channel:${g.channel_id}`).deliver(g.channel_id, payload),
                    )
                  : Effect.void,
              ),
              Effect.tapError((e) => Effect.logError("discord send failed", key, e)),
            ),
          { concurrency: "unbounded" },
        ).pipe(
          Effect.flatMap(([, failed]) =>
            Effect.logInfo("discord notify complete", { total: guilds.length, failed: failed.length }),
          ),
        );
        ctx.waitUntil(run(env, notify));
      }),
    ),
};
