import { readFile, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import process from "node:process";
import { minify } from "html-minifier-terser";

const placeholderPattern = /\{\{[a-z][a-z0-9_]*\}\}/gi;
const minifierOptions = {
  collapseWhitespace: true,
  conservativeCollapse: true,
  ignoreCustomFragments: [/\{\{[\s\S]*?\}\}/],
  minifyCSS: true,
  removeComments: true,
};

function defaultOutputPath(inputPath) {
  if (!inputPath.endsWith(".html")) {
    throw new Error("An output path is required when the input does not end in .html.");
  }
  return `${inputPath.slice(0, -".html".length)}.min.html`;
}

function parseArguments(argumentsList) {
  const checkOnly = argumentsList[0] === "--check";
  const paths = checkOnly ? argumentsList.slice(1) : argumentsList;
  if (paths.length < 1 || paths.length > 2) {
    throw new Error("Usage: node scripts/minify-html.mjs [--check] <input> [output]");
  }

  const inputPath = resolve(paths[0]);
  const outputPath = paths[1] ? resolve(paths[1]) : resolve(defaultOutputPath(paths[0]));
  if (inputPath === outputPath) {
    throw new Error("The input and output paths must differ.");
  }

  return { checkOnly, inputPath, outputPath };
}

function getPlaceholders(html) {
  const markup = html.replace(/<!--[\s\S]*?-->/g, "");
  return [...markup.matchAll(placeholderPattern)].map(([placeholder]) => placeholder);
}

async function main() {
  const { checkOnly, inputPath, outputPath } = parseArguments(process.argv.slice(2));
  const outputLabel = relative(process.cwd(), outputPath);
  const source = await readFile(inputPath, "utf8");

  if (/<\s*script\b/i.test(source)) {
    throw new Error("The email template must not contain JavaScript.");
  }

  const minified = await minify(source, minifierOptions);
  if (getPlaceholders(source).join("\n") !== getPlaceholders(minified).join("\n")) {
    throw new Error("Minification changed or removed template placeholders.");
  }

  const expectedOutput = `${minified.trimEnd()}\n`;
  if (checkOnly) {
    const currentOutput = await readFile(outputPath, "utf8");
    if (currentOutput !== expectedOutput) {
      throw new Error(
        `The minified output is out of date. Regenerate ${outputLabel} with the same input and output paths.`,
      );
    }

    process.stdout.write(`The minified output is up to date: ${outputLabel}\n`);
    return;
  }

  await writeFile(outputPath, expectedOutput, "utf8");
  process.stdout.write(`Generated ${outputLabel}\n`);
}

main().catch((error) => {
  process.stderr.write(`HTML minification failed: ${error.message}\n`);
  process.exitCode = 1;
});
