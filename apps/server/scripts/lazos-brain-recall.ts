// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date -- a one-shot script the person runs.
/**
 * The Brain's recall test: runs each question in an eval file through Brain search and reports
 * recall@k (a hit is any expected entity id in the top k). Defaults to the fixture Brain:
 *   node apps/server/scripts/lazos-brain-recall.ts [--brain <brain dir>] [--eval <eval.json>]
 * Exits non-zero when recall falls below the file's `minRecall`.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  type BrainEntity,
  idOfPath,
  KIND_FOLDERS,
  parseEntity,
  type RecallCase,
  recallAtK,
} from "@t3tools/shared/lazosBrain";

import { buildBrainIndex } from "../src/lazos/brainIndex.ts";

const fixtures = NodePath.join(import.meta.dirname, "../src/lazos/fixtures");
const arg = (name: string) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};
const brainDir = NodePath.resolve(arg("--brain") ?? NodePath.join(fixtures, "brain"));
const evalPath = NodePath.resolve(
  arg("--eval") ?? NodePath.join(fixtures, "brainRecall.eval.json"),
);

const entities: BrainEntity[] = [];
for (const folder of Object.values(KIND_FOLDERS)) {
  const dir = NodePath.join(brainDir, folder);
  if (!NodeFS.existsSync(dir)) continue;
  for (const name of NodeFS.readdirSync(dir).filter((entry) => entry.endsWith(".md"))) {
    const id = idOfPath(`${folder}/${name}`);
    const entity =
      id === null ? null : parseEntity(NodeFS.readFileSync(NodePath.join(dir, name), "utf8"), id);
    if (entity !== null) entities.push(entity);
  }
}

const suite = JSON.parse(NodeFS.readFileSync(evalPath, "utf8")) as {
  readonly k?: number;
  readonly minRecall?: number;
  readonly cases: ReadonlyArray<RecallCase>;
};
const k = suite.k ?? 5;
const index = buildBrainIndex(entities, new Date().toISOString().slice(0, 10));
const report = recallAtK(
  suite.cases,
  (entry) =>
    index
      .search({
        query: entry.question,
        limit: k,
        ...(entry.kinds === undefined ? {} : { kinds: entry.kinds }),
      })
      .map((hit) => hit.id),
  k,
);
index.close();

console.log(`${entities.length} entities, ${suite.cases.length} questions`);
for (const miss of report.misses)
  console.log(`miss: "${miss.question}" -> ${miss.got.join(", ") || "nothing"}`);
console.log(`recall@${k}: ${(report.recall * 100).toFixed(1)}%`);
if (suite.minRecall !== undefined && report.recall < suite.minRecall) process.exit(1);
