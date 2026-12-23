import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const check = args[0] === "--check";
const isUnittest = args[0] === "-m" && args[1] === "unittest";
const optionalGate = check || isUnittest;

function probePython(candidate) {
  const res = spawnSync(candidate, ["-B", "-c", "import sys; print(f'{sys.version_info[0]}.{sys.version_info[1]}')"], {
    encoding: "utf8",
  });
  if (res.error || res.status !== 0) return null;
  return { command: candidate, version: res.stdout.trim() };
}

function findPython() {
  const candidates = process.env.INVOICE_PYTHON
    ? [process.env.INVOICE_PYTHON]
    : ["python3", "python"];
  const found = [];
  for (const candidate of candidates) {
    const info = probePython(candidate);
    if (info) {
      if (info.version === "3.13") return { selected: info, found: [...found, info] };
      found.push(info);
    }
  }
  return { selected: null, found };
}

function warnSkip(reason) {
  console.warn("\n================================================================");
  console.warn("WARNING: Skipping @agent-store/invoice-worker " + (check ? "check" : "tests"));
  console.warn(`Reason: ${reason}`);
  console.warn("To enable the invoice worker:");
  console.warn("  1. Install Python 3.13 and set INVOICE_PYTHON to its full path.");
  console.warn("  2. Install pinned deps: node workers/invoice/python.mjs -m pip install --only-binary=:all: -r workers/invoice/requirements.txt");
  console.warn("  3. Set INVOICE_TESSDATA to the directory containing pinned eng.traineddata.");
  console.warn("  See workers/invoice/README.md for details.");
  console.warn("================================================================\n");
  process.exit(0);
}

const { selected, found } = findPython();

if (!selected) {
  const detected = found.length > 0
    ? `found ${found.map((f) => `${f.command} (${f.version})`).join(", ")}, but Python 3.13 is required`
    : "no python3/python interpreter found on PATH (or INVOICE_PYTHON is invalid)";
  if (optionalGate) {
    warnSkip(detected);
  }
  console.error(`ERROR: Invoice worker requires Python 3.13 (${detected}).`);
  process.exit(1);
}

if (isUnittest) {
  const deps = spawnSync(selected.command, ["-B", "-c", "import PIL, pypdf, pypdfium2, tesserocr"], { encoding: "utf8" });
  if (deps.status !== 0) {
    warnSkip(`pinned Python dependencies missing in ${selected.command} (run pip install -r workers/invoice/requirements.txt)`);
  }
  const tessdata = process.env.INVOICE_TESSDATA;
  if (!tessdata || !existsSync(join(tessdata, "eng.traineddata"))) {
    warnSkip("INVOICE_TESSDATA is not set or eng.traineddata was not found in that directory");
  }
}

const child = spawnSync(
  selected.command,
  check
    ? ["-B", "-c", "import pathlib, sys; assert sys.version_info[:2] == (3, 13); [compile(p.read_bytes(), str(p), 'exec') for pattern in ('*.py', 'tests/*.py') for p in pathlib.Path('.').glob(pattern)]"]
    : ["-B", ...args],
  { stdio: "inherit" },
);
if (child.error) console.error(child.error.message);
process.exitCode = child.status ?? 1;
