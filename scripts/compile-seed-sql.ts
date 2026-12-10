import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileSeedSql,
  renderSeedReviewMarkdown,
  validateSeedEntries,
  type SeedReviewDocument,
} from "../shared/seed-compiler.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, "..");
const defaultInputPath = resolve(projectRoot, "../tsalongs-doc/seed-review.json");
const defaultReportPath = resolve(projectRoot, "../tsalongs-doc/SEED_REVIEW.md");
const defaultOutputSqlPath = resolve(projectRoot, "worker/migrations/0002_seed_recipes.sql");

function parseArgs(argv: string[]) {
  const opts = {
    input: defaultInputPath,
    output: defaultOutputSqlPath,
    report: defaultReportPath,
    checkOnly: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") opts.checkOnly = true;
    else if (arg === "--input" && argv[i + 1]) opts.input = resolve(argv[++i]);
    else if (arg === "--output" && argv[i + 1]) opts.output = resolve(argv[++i]);
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.input)) {
    console.error(
      `未找到审校文件：${opts.input}\n请先运行 \`npm run seed:probe\` 生成审校文件。`
    );
    process.exit(1);
  }

  const doc = JSON.parse(readFileSync(opts.input, "utf8")) as SeedReviewDocument;
  if (!doc || doc.version !== 1 || !Array.isArray(doc.entries)) {
    console.error("审校文件格式错误：须包含 version=1 与 entries 数组。");
    process.exit(1);
  }

  const validation = validateSeedEntries(doc.entries);
  if (!validation.valid) {
    console.error("种子审校校验未通过：");
    for (const err of validation.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  for (const warn of validation.warnings) {
    console.warn(`[警告] ${warn}`);
  }

  if (opts.checkOnly) {
    console.log(
      `校验通过：${validation.recipes.length} 条已批准配方，新增 ${validation.firstDiscoveries.length} 字（全服共 ${validation.unlockedChars.length} 字）。`
    );
    return;
  }

  const { sql } = compileSeedSql(doc.entries, {
    createdAt: 0,
    modelTag: "seed",
    flavors: doc.flavors,
  });
  mkdirSync(dirname(opts.output), { recursive: true });
  writeFileSync(opts.output, sql, "utf8");
  writeFileSync(opts.report, renderSeedReviewMarkdown(doc), "utf8");

  console.log(
    `已生成 ${opts.output}（${validation.recipes.length} 条配方，新增 ${validation.firstDiscoveries.length} 字）并更新审校报告。`
  );
}

main();
