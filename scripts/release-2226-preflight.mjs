import { readFileSync } from 'node:fs';

const readLocalSql = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const assertions = readLocalSql('../tests/fixtures/2226-purchase-preflight-assertions.sql');
const start = "BEGIN;\nSET LOCAL lock_timeout = '4s';\nSET LOCAL statement_timeout = '45s';\n";

if (!/\nROLLBACK;\s*$/.test(assertions) || /^\s*COMMIT;/m.test(assertions)) {
  throw new Error('The purchase preflight assertions must end with ROLLBACK and must never commit');
}

const mode = process.argv[2];
if (mode === '--installed') {
  process.stdout.write(start + assertions);
} else if (mode === '--migration') {
  const migration = readLocalSql('../migrations/20261219_purchase_bundle_location.sql');
  const transaction = migration.match(/^BEGIN;\n([\s\S]*)\nCOMMIT;\s*$/);
  if (!transaction || /^\s*(BEGIN|COMMIT|ROLLBACK);/m.test(transaction[1])) {
    throw new Error('Review transaction boundaries before generating the purchase preflight');
  }
  process.stdout.write(start + transaction[1] + '\n' + assertions);
} else {
  throw new Error('Usage: node scripts/release-2226-preflight.mjs --migration|--installed');
}
