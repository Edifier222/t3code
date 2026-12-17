/**
 * The LazOS Brain on the wire: people, Projects, threads, tickets and orgs as Markdown files, an
 * `_inbox/` of proposed changes awaiting the person's review, and the one Signal shape every
 * source maps onto. The rules over them live in `@t3tools/shared/lazosBrain`.
 */
import * as Schema from "effect/Schema";

import { Reply } from "./lazosReplies.ts";

export const BrainKind = Schema.Literals(["person", "project", "thread", "ticket", "org"]);
export type BrainKind = typeof BrainKind.Type;

/**
 * A dated fact. `validTo` absent means it still holds. Nothing is deleted: a fact that stops
 * being true gets a `validTo`, and its successor starts that day.
 */
export const BrainFact = Schema.Struct({
  text: Schema.String,
  /** `YYYY-MM-DD`. */
  validFrom: Schema.String,
  validTo: Schema.optionalKey(Schema.String),
  /** Where it was learned, such as `gmail:<threadId>` or `about-me.md`. */
  source: Schema.optionalKey(Schema.String),
});
export type BrainFact = typeof BrainFact.Type;

export const BrainEntity = Schema.Struct({
  /** `<kind>:<slug>`, stable for the life of the entity. */
  id: Schema.String,
  kind: BrainKind,
  title: Schema.String,
  aliases: Schema.Array(Schema.String),
  /** Such as `direct-report`, `vendor`, `internal`. */
  tags: Schema.Array(Schema.String),
  /**
   * Hard keys, canonical: `email:<address>`, `slack-user:<id>`, `jira:<KEY-1>`,
   * `github:<url>`, `gmail-thread:<id>`, `slack-thread:<channel>:<ts>`.
   */
  keys: Schema.Array(Schema.String),
  facts: Schema.Array(BrainFact),
  /** Free Markdown under the title, outside the Facts section. */
  notes: Schema.String,
  updated: Schema.String,
});
export type BrainEntity = typeof BrainEntity.Type;

export const BrainFactInput = Schema.Struct({
  text: Schema.String,
  validFrom: Schema.optional(Schema.String),
  source: Schema.optional(Schema.String),
});
export type BrainFactInput = typeof BrainFactInput.Type;

/** A change to the Brain. Agents can only propose one; the person approves it from `_inbox/`. */
export const BrainChange = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("create"),
    kind: BrainKind,
    title: Schema.String,
    aliases: Schema.optional(Schema.Array(Schema.String)),
    tags: Schema.optional(Schema.Array(Schema.String)),
    keys: Schema.optional(Schema.Array(Schema.String)),
    facts: Schema.optional(Schema.Array(BrainFactInput)),
    notes: Schema.optional(Schema.String),
  }),
  /** A new fact; `replaces` names the text of a current fact it ends. */
  Schema.Struct({
    type: Schema.Literal("fact"),
    entityId: Schema.String,
    text: Schema.String,
    validFrom: Schema.optional(Schema.String),
    source: Schema.optional(Schema.String),
    replaces: Schema.optional(Schema.String),
  }),
  /** Adds aliases, tags or hard keys to an entity. */
  Schema.Struct({
    type: Schema.Literal("add"),
    entityId: Schema.String,
    aliases: Schema.optional(Schema.Array(Schema.String)),
    tags: Schema.optional(Schema.Array(Schema.String)),
    keys: Schema.optional(Schema.Array(Schema.String)),
  }),
  /** Two entities are the same: `fromId` folds into `intoId` and its file goes. */
  Schema.Struct({
    type: Schema.Literal("merge"),
    fromId: Schema.String,
    intoId: Schema.String,
  }),
]);
export type BrainChange = typeof BrainChange.Type;

/** One file in `<brain>/_inbox/`. */
export const BrainProposal = Schema.Struct({
  id: Schema.String,
  proposedAt: Schema.String,
  /** The agent thread, or `seed`. */
  proposedBy: Schema.String,
  why: Schema.String,
  change: BrainChange,
});
export type BrainProposal = typeof BrainProposal.Type;

/** A change waiting in `_inbox/`, as agents may see it so they don't propose it twice. */
export const PendingBrainChange = Schema.Struct({
  type: Schema.Literals(["create", "fact", "add", "merge"]),
  kind: Schema.optionalKey(BrainKind),
  /** The new entity's title, or the entity id the change is for. */
  title: Schema.String,
  keys: Schema.Array(Schema.String),
});
export type PendingBrainChange = typeof PendingBrainChange.Type;

export const BrainHit = Schema.Struct({
  id: Schema.String,
  kind: BrainKind,
  title: Schema.String,
  tags: Schema.Array(Schema.String),
  keys: Schema.Array(Schema.String),
  /** The entity's current facts, so who-is-who needs no second call. */
  facts: Schema.Array(Schema.String),
  snippet: Schema.String,
});
export type BrainHit = typeof BrainHit.Type;

export const SignalSource = Schema.Literals([
  "gmail",
  "slack",
  "calendar",
  "granola",
  "jira",
  "github",
]);
export type SignalSource = typeof SignalSource.Type;

export const SignalParty = Schema.Struct({ name: Schema.String, address: Schema.String });
export type SignalParty = typeof SignalParty.Type;

/** Anything that reaches the person from a connected tool, in one shape. */
export const Signal = Schema.Struct({
  source: SignalSource,
  /** The source's own id: a Gmail thread, a Slack `channel:ts`, a Jira key. */
  ref: Schema.String,
  from: SignalParty,
  to: Schema.Array(SignalParty),
  at: Schema.String,
  text: Schema.String,
  /** Canonical hard keys the Signal carries, as on `BrainEntity.keys`. */
  links: Schema.Array(Schema.String),
});
export type Signal = typeof Signal.Type;

export const LazosBrainSearchInput = Schema.Struct({
  query: Schema.String,
  kinds: Schema.optional(Schema.Array(BrainKind)),
  limit: Schema.optional(Schema.Int),
});
export type LazosBrainSearchInput = typeof LazosBrainSearchInput.Type;

export const LazosBrainSearchResult = Schema.Struct({ hits: Schema.Array(BrainHit) });
export type LazosBrainSearchResult = typeof LazosBrainSearchResult.Type;

export const LazosBrainGetResult = Schema.Struct({
  entity: BrainEntity,
  /** Replies linked to it by hard keys, newest first. */
  replies: Schema.Array(Reply),
  /** Other entities sharing a key with it, such as the ticket a thread names. */
  related: Schema.Array(BrainHit),
});
export type LazosBrainGetResult = typeof LazosBrainGetResult.Type;

export const LazosBrainInboxResult = Schema.Struct({
  proposals: Schema.Array(BrainProposal),
  /** `_inbox/` files that don't parse, left for the person to fix or delete. */
  unreadable: Schema.Array(Schema.String),
});
export type LazosBrainInboxResult = typeof LazosBrainInboxResult.Type;

export const LazosBrainReviewInput = Schema.Struct({
  id: Schema.String,
  action: Schema.Literals(["approve", "reject"]),
  /** Approve only: the change as the person edited it. */
  change: Schema.optional(BrainChange),
});
export type LazosBrainReviewInput = typeof LazosBrainReviewInput.Type;

export const LazosBrainReviewResult = Schema.Struct({
  /** The entities the approval wrote. */
  changed: Schema.Array(Schema.String),
});
export type LazosBrainReviewResult = typeof LazosBrainReviewResult.Type;

export const LazosBrainSeedResult = Schema.Struct({
  created: Schema.Number,
  updated: Schema.Number,
});
export type LazosBrainSeedResult = typeof LazosBrainSeedResult.Type;

export class LazosBrainError extends Schema.TaggedError<LazosBrainError>()("LazosBrainError", {
  message: Schema.String,
}) {}
