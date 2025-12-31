import { ESLint } from "eslint";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const RULE_ID = "codebase-rules/no-style-typography";
const LEGACY_TAG = "legacy/2026-05-03";
const RULE_OVERRIDE = `{"${RULE_ID}": "error", "codebase-rules/no-style-spread-in-components": "off"}`;

const ESLINT_ARGS = [
  "eslint",
  "src/",
  "--format",
  "json",
  "--rule",
  RULE_OVERRIDE,
];

function parseStdout(rawText) {
  const results = JSON.parse(rawText);
  return collectTargetWarnings(results);
}

function collectTargetWarnings(results) {
  const byFile = new Map();
  let warningCount = 0;

  for (const item of results) {
    for (const message of item.messages || []) {
      if (message?.ruleId !== RULE_ID) continue;
      if (!Number.isInteger(message.line)) continue;
      warningCount += 1;
      if (!byFile.has(item.filePath)) {
        byFile.set(item.filePath, new Set());
      }
      byFile.get(item.filePath).add(message.line);
    }
  }

  const grouped = new Map();
  for (const [filePath, lines] of byFile.entries()) {
    grouped.set(filePath, [...lines].sort((a, b) => b - a));
  }

  return { warningCount, grouped };
}

async function runEslintForSummary() {
  try {
    const stdout = execFileSync("npx", ESLINT_ARGS, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return parseStdout(stdout);
  } catch (err) {
    const output = `${err.stdout || ""}${err.stderr || ""}`;
    const looksLikePluginError = String(output).includes(
      "A configuration object specifies rule"
    );

    if (!looksLikePluginError) {
      throw err;
    }

    const eslint = new ESLint({
      overrideConfigFile: path.resolve(process.cwd(), "eslint.config.js"),
    });
    const results = await eslint.lintFiles(["src/"]);
    return collectTargetWarnings(results);
  }
}

function detectLineEnding(content) {
  const match = content.match(/\r\n|\n/);
  return match ? match[0] : "\n";
}

function hasDisableNextLine(lines, index) {
  if (index <= 0) return false;
  const prev = lines[index - 1] || "";
  return /eslint-disable-next-line\b/.test(prev);
}

function buildDisableComment(indent, isJsxLine) {
  if (isJsxLine) {
    return `${indent}{/* eslint-disable-next-line ${RULE_ID} -- ${LEGACY_TAG} */}`;
  }
  return `${indent}// eslint-disable-next-line ${RULE_ID} -- ${LEGACY_TAG}`;
}

function lineHasDirective(line) {
  return /eslint-disable-next-line\b/.test(line || "");
}

function lineHasLineDirective(line) {
  return /^\s*\/\/\s*eslint-disable-next-line\b/.test(line || "");
}

function insertDisableComments(byFile) {
  const summary = {
    modifiedFiles: [],
    totalInserted: 0,
  };

  const files = [...byFile.keys()].sort();

  for (const filePath of files) {
    const raw = fs.readFileSync(filePath, "utf8");
    const newline = detectLineEnding(raw);
    const workingLines = raw.split(/\r?\n/);
    let insertedForFile = 0;

    for (const lineNumber of byFile.get(filePath) || []) {
      const idx = lineNumber - 1;
      if (!Number.isInteger(idx) || idx < 0 || idx >= workingLines.length) {
        continue;
      }

      const targetLine = workingLines[idx] || "";
      const isJsxLine = /^\s*</.test(targetLine);
      const previousLine = workingLines[idx - 1] || "";

      if (hasDisableNextLine(workingLines, idx)) {
        if (isJsxLine && lineHasLineDirective(previousLine)) {
          workingLines[idx - 1] = buildDisableComment(
            targetLine.match(/^[ \t]*/)?.[0] || "",
            true
          );
          insertedForFile += 1;
        }
        continue;
      }

      const indentMatch = targetLine.match(/^[ \t]*/);
      const indent = indentMatch ? indentMatch[0] : "";
      const comment = buildDisableComment(indent, isJsxLine);
      workingLines.splice(idx, 0, comment);
      insertedForFile += 1;
    }

    if (insertedForFile > 0) {
      const hadTrailingNewline = /\r?\n$/.test(raw);
      const next = workingLines.join(newline);
      fs.writeFileSync(
        filePath,
        `${next}${hadTrailingNewline ? newline : ""}`,
        "utf8"
      );
      summary.modifiedFiles.push({
        filePath: path.relative(process.cwd(), filePath),
        insertedCount: insertedForFile,
      });
      summary.totalInserted += insertedForFile;
    }
  }

  return summary;
}

function formatSummary(result) {
  return JSON.stringify(result);
}

async function run() {
  const before = await runEslintForSummary();
  const modifiedFiles = insertDisableComments(before.grouped);
  const after = await runEslintForSummary();

  const summary = {
    beforeWarnings: before.warningCount,
    afterWarnings: after.warningCount,
    modifiedFiles: modifiedFiles.modifiedFiles,
    filesModifiedCount: modifiedFiles.modifiedFiles.length,
    totalCommentsInserted: modifiedFiles.totalInserted,
  };

  console.log("Phase A.4 grandparent codemod summary:");
  console.log(formatSummary(summary));
  for (const item of summary.modifiedFiles) {
    console.log(`${item.filePath}: ${item.insertedCount}`);
  }
}

run().catch((err) => {
  console.error("Failed running phase A.4 codemod");
  console.error(err);
  process.exit(1);
});
