/**
 * The Brain's search index: an in-memory SQLite FTS5 table built from the Markdown entities.
 * It is derived, so it is rebuilt from the files whenever they change and never written to disk.
 */
import * as NodeSqlite from "node:sqlite";

import type { BrainEntity, BrainHit, BrainKind } from "@t3tools/contracts";
import {
  BRAIN_KINDS,
  currentFacts,
  ftsQuery,
  keyIndex,
  keysInQuery,
  linkKeys,
} from "@t3tools/shared/lazosBrain";

export interface BrainIndex {
  readonly search: (input: {
    readonly query: string;
    readonly kinds?: ReadonlyArray<BrainKind> | undefined;
    readonly limit?: number | undefined;
  }) => ReadonlyArray<BrainHit>;
  readonly hitOf: (id: string) => BrainHit | null;
  readonly close: () => void;
}

/** Title and aliases weigh most, then tags and keys, then what is true now, then history. */
const WEIGHTS = "0, 0, 10.0, 8.0, 5.0, 4.0, 3.0, 1.0, 1.0";
const MAX_LIMIT = 100;
const HIT_FACTS = 5;

const keyText = (key: string) => key.slice(key.indexOf(":") + 1);

export function buildBrainIndex(entities: ReadonlyArray<BrainEntity>, today: string): BrainIndex {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  db.exec(
    "CREATE VIRTUAL TABLE entities USING fts5(id UNINDEXED, kind UNINDEXED, title, aliases, tags, keys, facts, history, notes, tokenize = 'unicode61 remove_diacritics 2')",
  );
  const insert = db.prepare(
    "INSERT INTO entities (id, kind, title, aliases, tags, keys, facts, history, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  db.exec("BEGIN");
  for (const entity of entities) {
    const current = currentFacts(entity, today);
    insert.run(
      entity.id,
      entity.kind,
      entity.title,
      entity.aliases.join(" "),
      entity.tags.map((tag) => tag.replace(/-/g, " ")).join(" "),
      entity.keys.map(keyText).join(" "),
      current.map((fact) => fact.text).join("\n"),
      entity.facts
        .filter((fact) => !current.includes(fact))
        .map((fact) => fact.text)
        .join("\n"),
      entity.notes,
    );
  }
  db.exec("COMMIT");
  const keys = keyIndex(entities);
  const select = (kinds: ReadonlyArray<BrainKind>) =>
    db.prepare(
      `SELECT id, snippet(entities, -1, '', '', '…', 12) AS snippet FROM entities WHERE entities MATCH ?${kinds.length === 0 ? "" : ` AND kind IN (${kinds.map(() => "?").join(", ")})`} ORDER BY bm25(entities, ${WEIGHTS}) LIMIT ?`,
    );

  const hit = (entity: BrainEntity, snippet: string): BrainHit => ({
    id: entity.id,
    kind: entity.kind,
    title: entity.title,
    tags: entity.tags,
    keys: entity.keys,
    facts: currentFacts(entity, today)
      .slice(-HIT_FACTS)
      .map((fact) => fact.text),
    snippet,
  });

  return {
    search: ({ query, kinds, limit }) => {
      const max = Math.min(Math.max(limit ?? 5, 1), MAX_LIMIT);
      const allowed = (entity: BrainEntity | undefined): entity is BrainEntity =>
        entity !== undefined &&
        (kinds === undefined || kinds.length === 0 || kinds.includes(entity.kind));
      // A hard key in the query is an exact answer and ranks above any text match.
      const hits: BrainHit[] = linkKeys(keysInQuery(query), keys)
        .map((id) => byId.get(id))
        .filter(allowed)
        .map((entity) => hit(entity, entity.keys.map(keyText).join(", ")));
      const match = ftsQuery(query);
      if (match !== null) {
        const wanted = kinds ?? [];
        const rows = select(wanted).all(match, ...wanted, max + hits.length) as Array<{
          id: string;
          snippet: string;
        }>;
        for (const row of rows) {
          const entity = byId.get(row.id);
          if (!allowed(entity) || hits.some((entry) => entry.id === row.id)) continue;
          hits.push(hit(entity, row.snippet));
        }
      }
      // An empty search browses: every entity, by kind and then title.
      if (query.trim() === "")
        for (const entity of [...byId.values()].sort(
          (a, b) =>
            BRAIN_KINDS.indexOf(a.kind) - BRAIN_KINDS.indexOf(b.kind) ||
            a.title.localeCompare(b.title),
        ))
          if (allowed(entity)) hits.push(hit(entity, ""));
      return hits.slice(0, max);
    },
    hitOf: (id) => {
      const entity = byId.get(id);
      return entity === undefined ? null : hit(entity, "");
    },
    close: () => db.close(),
  };
}
