import { cpSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(
  new URL("../vendor/baileys-core", import.meta.url),
);
const dest = fileURLToPath(
  new URL("../dist/vendor/baileys-core", import.meta.url),
);

mkdirSync(dest, { recursive: true });
cpSync(source, dest, { recursive: true });
console.log("copied vendor/baileys-core into dist/");
