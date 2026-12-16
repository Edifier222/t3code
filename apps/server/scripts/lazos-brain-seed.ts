// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date -- a one-shot script the person runs.
/**
 * Seeds the LazOS Brain from the person's own about-me.md, with no agent and no server:
 *   node apps/server/scripts/lazos-brain-seed.ts <lazos dir>      (e.g. ~/.t3/lazos)
 * Every email listed there becomes a `person` in <lazos dir>/brain/people, tagged from the heading
 * it sits under (direct reports, vendors, ...). A known email updates its person. Safe to re-run.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  BRAIN_DIR_NAME,
  type BrainEntity,
  entityPath,
  idOfPath,
  KIND_FOLDERS,
  parseEntity,
  seedFromAboutMe,
  serializeEntity,
} from "@t3tools/shared/lazosBrain";

const target = process.argv[2];
if (!target) {
  console.error("Usage: node apps/server/scripts/lazos-brain-seed.ts <lazos dir>");
  process.exit(1);
}
const lazosDir = NodePath.resolve(target);
const aboutMePath = NodePath.join(lazosDir, "about-me.md");
if (!NodeFS.existsSync(aboutMePath)) {
  console.error(`No ${aboutMePath} to seed from.`);
  process.exit(1);
}
const brainDir = NodePath.join(lazosDir, BRAIN_DIR_NAME);

const entities = new Map<string, BrainEntity>();
for (const folder of Object.values(KIND_FOLDERS)) {
  const dir = NodePath.join(brainDir, folder);
  if (!NodeFS.existsSync(dir)) continue;
  for (const name of NodeFS.readdirSync(dir).filter((entry) => entry.endsWith(".md"))) {
    const id = idOfPath(`${folder}/${name}`);
    const entity =
      id === null ? null : parseEntity(NodeFS.readFileSync(NodePath.join(dir, name), "utf8"), id);
    if (entity !== null) entities.set(entity.id, entity);
  }
}

const today = new Date().toISOString().slice(0, 10);
const result = seedFromAboutMe(NodeFS.readFileSync(aboutMePath, "utf8"), entities, today);
for (const entity of result.upserts) {
  const relative = entityPath(entity.id);
  if (relative === null) continue;
  const filePath = NodePath.join(brainDir, relative);
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, serializeEntity(entity));
  console.log(
    `${entities.has(entity.id) ? "updated" : "added"} ${entity.id} [${entity.tags.join(", ")}]`,
  );
}
console.log(`${result.created} added, ${result.updated} updated, in ${brainDir}`);
