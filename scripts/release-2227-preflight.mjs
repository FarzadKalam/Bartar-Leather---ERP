import { readFileSync } from 'node:fs';

const readLocalSql = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const assertions = readLocalSql('../tests/fixtures/2227-stage-supply-assertions.sql');
const settings = "SET LOCAL lock_timeout = '4s';\nSET LOCAL statement_timeout = '45s';\nSET LOCAL search_path = public, pg_temp;\n";
const controlStatement = /^\s*(?:BEGIN|COMMIT|ROLLBACK|ABORT|START TRANSACTION)\s*;/im;

if (!/\nROLLBACK;\s*$/.test(assertions) || controlStatement.test(assertions.replace(/\nROLLBACK;\s*$/, ''))) {
  throw new Error('Stage supply assertions must end in ROLLBACK and never commit');
}

const mode = process.argv[2];
if (mode === '--installed') {
  process.stdout.write('BEGIN READ ONLY;\n' + settings + assertions);
} else if (mode === '--migration') {
  const migration = readLocalSql('../migrations/20261220_stage_supply_delivery.sql');
  const transaction = migration.match(/^\s*BEGIN;\n([\s\S]*)\nCOMMIT;\s*$/);
  if (!transaction || controlStatement.test(transaction[1])) {
    throw new Error('Review transaction boundaries before generating the stage supply preflight');
  }
  process.stdout.write('BEGIN;\n' + settings + transaction[1] + '\n' + assertions);
} else {
  throw new Error('Usage: node scripts/release-2227-preflight.mjs --migration|--installed');
}
