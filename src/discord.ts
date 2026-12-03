import {
  $channels$_$messages,
  $channels$_$messages$_$reactions$_,
  $channels$_$messages$_$reactions$_$me,
  $channels$_$messages$_$threads,
  createRest,
  Embed,
} from "discord-hono";
import { Context, Effect, Layer, Schema } from "effect";
import type { Address } from "postal-mime";

const FOLLOW_EMOJI = encodeURIComponent("📬");
const MAX_FILES = 10;
const MAX_FILE_SIZE = 25 * 1024 * 1024;
const DESC_LIMIT = 4096;
const THREAD_NAME_LIMIT = 100;
const QUOTE_MARKERS = [
  /^On .+ wrote:\s*$/m, // Gmail, Apple Mail
  /^-{3,}\s*Original Message\s*-{3,}/m, // Outlook
  /^From:\s.+\nSent:\s.+\nTo:\s/m, // Outlook header block
];

export interface EmailAttachment {
  readonly filename: string;
  readonly mimeType: string;
  readonly content: Uint8Array;
}

export interface EmailPayload {
  readonly from: string;
  readonly to: string;
  readonly cc: string | null;
  readonly subject: string;
  readonly text: string | null;
  readonly attachments: ReadonlyArray<EmailAttachment>;
  readonly messageId: string | null;
  readonly inReplyTo: string | null;
  readonly references: string | null;
}

export class DiscordError extends Schema.TaggedError<DiscordError>()("DiscordError", {
  status: Schema.Number,
  body: Schema.String,
}) {}

/** Splits email text into [latest reply, quoted history]. */
const splitQuote = (text: string): ReadonlyArray<string> => {
  for (const re of QUOTE_MARKERS) {
    const m = re.exec(text);
    if (m) return [text.slice(0, m.index), text.slice(m.index + m[0].length)];
  }
  const lines = text.split("\n");
  const qi = lines.findIndex((l) => l.startsWith(">"));
  if (qi <= 0) return [text, ""];
  return [
    lines.slice(0, qi).join("\n"),
    lines
      .slice(qi)
      .map((l) => l.replace(/^>\s?/, ""))
      .join("\n"),
  ];
};

const describe = (text: string | null) => {
  const [reply, quoted] = text?.trim() ? splitQuote(text).map((s) => s.trim()) : [];
  const desc =
    (reply || "[no text content]") + (quoted ? `\n\n-- Replying to --\n\n${quoted}` : "");
  return desc.length > DESC_LIMIT ? desc.slice(0, DESC_LIMIT - 13) + "\n[truncated]" : desc;
};

/** Formats postal-mime addresses (groups flattened) as a comma-separated string. */
export const formatAddresses = (addresses: Address[] | undefined) =>
  addresses
    ?.flatMap((a) => (a.address ? [a] : (a.group ?? [])))
    .map((a) => (a.name ? `${a.name} <${a.address}>` : a.address))
    .join(", ") || null;

export const threadName = (subject: string) => {
  const s = subject.replace(/\s+/g, " ").trim() || "(no subject)";
  return s.length <= THREAD_NAME_LIMIT ? s : s.slice(0, THREAD_NAME_LIMIT - 3).trimEnd() + "...";
};

const message = (p: EmailPayload, followers: ReadonlyArray<string>) => {
  const files: { blob: Blob; name: string }[] = [];
  const skipped: string[] = [];
  for (const a of p.attachments) {
    const size = a.content.byteLength;
    if (size > MAX_FILE_SIZE)
      skipped.push(`[too large: ${a.filename} (${(size / 1048576).toFixed(1)}MB)]`);
    else if (files.length >= MAX_FILES) skipped.push(`[skipped: ${a.filename}]`);
    else files.push({ blob: new Blob([a.content], { type: a.mimeType }), name: a.filename });
  }
  const footer = [
    p.attachments.length ? `${p.attachments.length} attachment(s)` : "",
    skipped.join(", "),
  ]
    .filter(Boolean)
    .join(" | ");
  const embed = new Embed()
    .title(p.subject || "(no subject)")
    .description(describe(p.text))
    .color(0x0099ff)
    .fields(
      { name: "From", value: p.from, inline: true },
      { name: "To", value: p.to, inline: true },
      ...(p.cc ? [{ name: "CC", value: p.cc, inline: true }] : []),
    );
  if (footer) embed.footer({ text: footer });
  const content = followers.length
    ? `Subscribers: ${followers.map((id) => `<@${id}>`).join(" ")}`
    : undefined;
  return {
    body: { ...(content && { content }), embeds: [embed] },
    files: files.length ? files : undefined,
  };
};

interface Res<T> {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
  json(): Promise<T>;
}

export class Discord extends Context.Service<
  Discord,
  {
    /** Posts an email embed; returns the message id. */
    send(
      channelId: string,
      p: EmailPayload,
      followers: ReadonlyArray<string>,
    ): Effect.Effect<string, DiscordError>;
    /** Opens a thread on a message; returns the thread id. */
    createThread(
      channelId: string,
      messageId: string,
      name: string,
    ): Effect.Effect<string, DiscordError>;
    /** Adds the follow emoji so users can subscribe. */
    react(channelId: string, messageId: string): Effect.Effect<void, DiscordError>;
    /** Non-bot users who reacted with the follow emoji. */
    followers(
      channelId: string,
      messageId: string,
    ): Effect.Effect<ReadonlyArray<string>, DiscordError>;
  }
>()("mailpipe/Discord") {
  static readonly layer = (token: string) =>
    Layer.sync(Discord, () => {
      const rest = createRest(token);
      const call = <T>(req: () => Promise<Res<T>>) =>
        Effect.gen(function* () {
          const res = yield* Effect.tryPromise({
            try: req,
            catch: (e) => new DiscordError({ status: 0, body: String(e) }),
          });
          if (!res.ok)
            return yield* new DiscordError({
              status: res.status,
              body: yield* Effect.promise(() => res.text()),
            });
          return res;
        });
      const json = <T>(req: () => Promise<Res<T>>) =>
        Effect.flatMap(call(req), (res) => Effect.promise(() => res.json()));
      return Discord.of({
        send: (channelId, p, followers) => {
          const { body, files } = message(p, followers);
          return json(() => rest("POST", $channels$_$messages, [channelId], body, files)).pipe(
            Effect.map((m) => m.id),
          );
        },
        createThread: (channelId, messageId, name) =>
          json(() =>
            rest("POST", $channels$_$messages$_$threads, [channelId, messageId], {
              name,
              auto_archive_duration: 1440,
            }),
          ).pipe(Effect.map((t) => t.id)),
        react: (channelId, messageId) =>
          Effect.asVoid(
            call(() =>
              rest("PUT", $channels$_$messages$_$reactions$_$me, [
                channelId,
                messageId,
                FOLLOW_EMOJI,
              ]),
            ),
          ),
        followers: (channelId, messageId) =>
          json(() =>
            rest("GET", $channels$_$messages$_$reactions$_, [
              channelId,
              messageId,
              FOLLOW_EMOJI,
              { limit: 100 },
            ]),
          ).pipe(
            Effect.map((users: ReadonlyArray<{ id: string; bot?: boolean }>) =>
              users.filter((u) => !u.bot).map((u) => u.id),
            ),
          ),
      });
    });
}
