import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { minify } from "html-minifier-terser";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = resolve(root, "templates/amigo-secreto.html");
const outputPath = resolve(root, "templates/amigo-secreto.min.html");
const placeholderPattern = /\{\{[a-z][a-z0-9_]*\}\}/gi;
const minifierOptions = {
  collapseWhitespace: true,
  conservativeCollapse: true,
  ignoreCustomFragments: [/\{\{[\s\S]*?\}\}/],
  minifyCSS: true,
  removeComments: true,
};

function getPlaceholders(html) {
  const markup = html.replace(/<!--[\s\S]*?-->/g, "");
  return [...markup.matchAll(placeholderPattern)].map(([placeholder]) => placeholder);
}

function parseArguments(argumentsList) {
  if (argumentsList.length === 0) {
    return { checkOnly: false };
  }

  if (argumentsList.length === 1 && argumentsList[0] === "--check") {
    return { checkOnly: true };
  }

  throw new Error("Usage: npm run minify:html [-- --check]");
}

async function main() {
  const { checkOnly } = parseArguments(process.argv.slice(2));
  const source = await readFile(sourcePath, "utf8");

  if (/<\s*script\b/i.test(source)) {
    throw new Error("The email template must not contain JavaScript.");
  }

  const minified = await minify(source, minifierOptions);
  if (getPlaceholders(source).join("\n") !== getPlaceholders(minified).join("\n")) {
    throw new Error("Minification changed or removed template placeholders.");
  }
  if (minified.length >= source.length) {
    throw new Error("Minification did not reduce the template size.");
  }

  const expectedOutput = `${minified}\n`;
  if (checkOnly) {
    const currentOutput = await readFile(outputPath, "utf8");
    if (currentOutput !== expectedOutput) {
      throw new Error("The minified template is out of date. Run `npm run minify:html`.");
    }

    process.stdout.write("The minified email template is up to date.\n");
    return;
  }

  await writeFile(outputPath, expectedOutput, "utf8");
  process.stdout.write("Generated templates/amigo-secreto.min.html\n");
}

main().catch((error) => {
  process.stderr.write(`HTML minification failed: ${error.message}\n`);
  process.exitCode = 1;
});
