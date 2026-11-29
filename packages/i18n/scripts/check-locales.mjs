import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../src/", import.meta.url);
const read = locale => JSON.parse(readFileSync(new URL(locale + ".json", root), "utf8"));
const english = read("en");
const required = Object.keys(english);
const locales = ["cs", "fr", "tr", "vi", "zh-CN"];
const placeholders = text => (text.match(/\{\w+\}/g) ?? []).sort().join(" ");
const [flag, requested] = process.argv.slice(2);
if (flag && (flag !== "--missing" || !locales.includes(requested))) {
  console.error("Usage: node " + fileURLToPath(import.meta.url) + " [--missing <locale>]");
  process.exit(2);
}
for (const locale of requested ? [requested] : locales) {
  const dictionary = read(locale);
  for (const [key, value] of Object.entries(dictionary)) {
    if (!Object.hasOwn(english, key) || typeof value !== "string" || !value.trim() || placeholders(key) !== placeholders(value)) {
      console.error(locale + " has an invalid translation for " + JSON.stringify(key));
      process.exitCode = 1;
    }
  }
  const missing = required.filter(key => !Object.hasOwn(dictionary, key));
  if (flag === "--missing") console.log(JSON.stringify(missing, null, 2));
  else {
    console.log(locale + "  " + (required.length - missing.length) + "/" + required.length + " entries");
    if (missing.length) {
      console.error(locale + " is missing " + missing.length + " entries. Run with --missing " + locale + " to list them.");
      process.exitCode = 1;
    }
  }
}
