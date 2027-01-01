import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = dirname(dirname(fileURLToPath(import.meta.url)));
const examplePath = join(appDir, ".dev.vars.example");
const targetPath = join(appDir, ".dev.vars");
const FALLBACK_EXAMPLE = "BRIDGE_TOKEN=change-me\n";

function readToken(text) {
  const match = /^BRIDGE_TOKEN=(.*)$/m.exec(text);
  return match ? match[1].trim() : "";
}

function hasRealToken(text) {
  const token = readToken(text);
  return token.length > 0 && token !== "change-me";
}

function tokenLine() {
  return `BRIDGE_TOKEN=${randomBytes(24).toString("hex")}`;
}

function buildDevVars(existing) {
  const fallback = existsSync(examplePath)
    ? readFileSync(examplePath, "utf8")
    : FALLBACK_EXAMPLE;
  const source = existing ?? fallback;
  if (/^BRIDGE_TOKEN=/m.test(source)) {
    return source.replace(/^BRIDGE_TOKEN=.*$/m, () => tokenLine());
  }
  const body = source.endsWith("\n") ? source : `${source}\n`;
  return `${body}${tokenLine()}\n`;
}

function printNextSteps() {
  console.log(`Next steps:
  1. bun run --filter @rusintez/chat-dob build
  2. (cd apps/bridge && bunx wrangler r2 bucket create chat-dob-media)
     (cd apps/bridge && bunx wrangler r2 bucket create chat-dob-corpus)
  3. (cd apps/bridge && bunx wrangler dev)
  4. open http://localhost:8787/qr and paste the token from .dev.vars
  5. task pair   # or POST /start, then scan the QR from /qr
  6. task deploy # or: (cd apps/bridge && bunx wrangler deploy)`);
}

function main() {
  const existing = existsSync(targetPath)
    ? readFileSync(targetPath, "utf8")
    : null;
  if (existing !== null && hasRealToken(existing)) {
    console.log(`.dev.vars already has a BRIDGE_TOKEN: ${targetPath}`);
  } else {
    writeFileSync(targetPath, buildDevVars(existing), { mode: 0o600 });
    console.log(`wrote ${targetPath} with a fresh BRIDGE_TOKEN`);
  }
  printNextSteps();
}

main();
