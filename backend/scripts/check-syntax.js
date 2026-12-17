"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const backendDirectory = path.resolve(__dirname, "..");
const sourceDirectories = ["src", "tests"];

function findJavaScriptFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return findJavaScriptFiles(entryPath);
    return entry.isFile() && entry.name.endsWith(".js") ? [entryPath] : [];
  });
}

const files = sourceDirectories.flatMap((directory) => (
  findJavaScriptFiles(path.join(backendDirectory, directory))
));

if (files.length === 0) {
  console.error("No backend JavaScript source or test files were found.");
  process.exitCode = 1;
} else {
  for (const file of files) {
    const result = spawnSync(process.execPath, ["--check", file], { stdio: "inherit" });
    if (result.error) {
      console.error(`Could not check ${file}: ${result.error.message}`);
      process.exitCode = 1;
      break;
    }
    if (result.status !== 0) {
      process.exitCode = result.status || 1;
      break;
    }
  }
}
