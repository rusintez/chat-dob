import { readdirSync, readFileSync } from "node:fs";

const MIN_COVERAGE = 95;
const LCOV_FILE = "coverage/lcov.info";
const SOURCE_ROOTS = ["packages/chat-dob/src", "apps/bridge/src"];

// Runtime-only modules (workerd/DO drivers, workflow classes, Baileys shims)
// and type-only or re-export modules are validated live or have no code to
// cover, so they are outside the unit-coverage policy.
const EXCLUDED_FILES = new Set([
  "packages/chat-dob/src/core/bridge-do.ts",
  "packages/chat-dob/src/core/sql.ts",
  "packages/chat-dob/src/telegram/bridge.ts",
  "packages/chat-dob/src/telegram/index.ts",
  "packages/chat-dob/src/telegram/types.ts",
  "packages/chat-dob/src/whatsapp/index.ts",
  "packages/chat-dob/src/whatsapp/media-workflow.ts",
  "packages/chat-dob/src/whatsapp/qr.ts",
  "packages/chat-dob/src/whatsapp/wa-bridge.ts",
  "packages/chat-dob/src/whatsapp/wa-types.ts",
  "packages/chat-dob/src/rag/corpus-workflow.ts",
  "packages/chat-dob/src/rag/rag-index-workflow.ts",
  "packages/chat-dob/src/rag/workflows.ts",
  "packages/chat-dob/src/rag/index.ts",
  "packages/chat-dob/src/index.ts",
  "packages/chat-dob/src/agents/index.ts",
  "packages/chat-dob/src/chat-sdk/index.ts",
  "apps/bridge/src/index.ts",
]);

const EXCLUDED_PATTERNS = [/\/whatsapp\/shims\//, /\.d\.ts$/];

type IFileCoverage = {
  readonly file: string;
  readonly lines: number;
  readonly coveredLines: number;
  readonly functions: number;
  readonly coveredFunctions: number;
};

type ITotals = {
  readonly lines: number;
  readonly coveredLines: number;
  readonly functions: number;
  readonly coveredFunctions: number;
};

const isExcluded = (file: string) => {
  return (
    EXCLUDED_FILES.has(file) ||
    EXCLUDED_PATTERNS.some((rule) => rule.test(file))
  );
};

const listSourceFiles = (root: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = `${root}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listSourceFiles(path));
    else if (entry.name.endsWith(".ts")) out.push(path);
  }
  return out;
};

const parseNumber = (record: string, key: string) => {
  const match = new RegExp(`^${key}:(\\d+)$`, "m").exec(record);
  return match ? Number(match[1]) : 0;
};

const parseLcov = ({ text }: { readonly text: string }) => {
  const records = new Map<string, IFileCoverage>();
  for (const block of text.split("end_of_record")) {
    const file = /^SF:(.+)$/m.exec(block)?.[1];
    if (!file) continue;
    records.set(file, {
      file,
      lines: parseNumber(block, "LF"),
      coveredLines: parseNumber(block, "LH"),
      functions: parseNumber(block, "FNF"),
      coveredFunctions: parseNumber(block, "FNH"),
    });
  }
  return records;
};

const sumCoverage = ({ files }: { readonly files: IFileCoverage[] }) => {
  const totals = {
    lines: 0,
    coveredLines: 0,
    functions: 0,
    coveredFunctions: 0,
  };
  for (const file of files) {
    totals.lines += file.lines;
    totals.coveredLines += file.coveredLines;
    totals.functions += file.functions;
    totals.coveredFunctions += file.coveredFunctions;
  }
  return totals;
};

const formatPercent = ({
  covered,
  total,
}: {
  readonly covered: number;
  readonly total: number;
}) => {
  if (total === 0) return "100.00";
  return ((covered / total) * 100).toFixed(2);
};

const collectIncludedFiles = () => {
  const files = SOURCE_ROOTS.flatMap((root) => listSourceFiles(root))
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => !isExcluded(file))
    .toSorted();
  return files;
};

const reportFiles = ({
  records,
  included,
}: {
  readonly records: Map<string, IFileCoverage>;
  readonly included: string[];
}) => {
  const missing = included.filter((file) => !records.has(file));
  if (missing.length > 0) {
    console.error(
      "Coverage data missing for source files (import them in tests):",
    );
    for (const file of missing) console.error(`  ${file}`);
  }
  const covered: IFileCoverage[] = [];
  for (const file of included) {
    const record = records.get(file);
    if (!record) continue;
    covered.push(record);
  }
  return { missing, files: covered };
};

const printSummary = ({
  totals,
  files,
}: {
  readonly totals: ITotals;
  readonly files: IFileCoverage[];
}) => {
  const linePercent = formatPercent({
    covered: totals.coveredLines,
    total: totals.lines,
  });
  const functionPercent = formatPercent({
    covered: totals.coveredFunctions,
    total: totals.functions,
  });
  console.log(`Coverage (lines): ${linePercent}% (min ${MIN_COVERAGE}%)`);
  console.log(
    `Coverage (functions): ${functionPercent}% (min ${MIN_COVERAGE}%)`,
  );
  const lowest = [...files]
    .toSorted((a, b) => a.coveredLines / a.lines - b.coveredLines / b.lines)
    .slice(0, 5);
  console.log("Lowest line coverage:");
  for (const file of lowest) {
    const percent = formatPercent({
      covered: file.coveredLines,
      total: file.lines,
    });
    console.log(`  ${percent.padStart(6)}% ${file.file}`);
  }
  return (
    totals.coveredLines / totals.lines >= MIN_COVERAGE / 100 &&
    totals.coveredFunctions / totals.functions >= MIN_COVERAGE / 100
  );
};

const run = () => {
  let text = "";
  try {
    text = readFileSync(LCOV_FILE, "utf8");
  } catch {
    console.error(`Missing ${LCOV_FILE}; run "bun run test:coverage".`);
    process.exit(1);
  }
  const records = parseLcov({ text });
  const included = collectIncludedFiles();
  const report = reportFiles({ records, included });
  const totals = sumCoverage({ files: report.files });
  const passed = printSummary({ totals, files: report.files });
  if (report.missing.length > 0 || !passed) process.exit(1);
};

run();
