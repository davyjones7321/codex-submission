import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const envPath = join(rootDir, ".env");
const envExamplePath = join(rootDir, ".env.example");

function checkNodeAndPnpm() {
  const major = Number(process.versions.node.split(".")[0]);
  if (major !== 24) {
    console.error(`ERROR: Node 24.x is required (detected ${process.versions.node}).`);
    process.exit(1);
  }
  const pnpm = spawnSync(process.platform === "win32" ? "pnpm.cmd" : "pnpm", ["--version"], {
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (pnpm.status !== 0) {
    console.error("ERROR: pnpm is required (install via: corepack enable && corepack prepare pnpm@9.15.4 --activate).");
    process.exit(1);
  }
  console.log(`[setup] Node ${process.versions.node}, pnpm ${pnpm.stdout.trim()}`);
}

function loadDotEnv(path) {
  const values = {};
  for (const rawLine of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    values[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return values;
}

function ensureEnvFile() {
  if (existsSync(envPath)) {
    console.log("[setup] Keeping existing .env (never overwritten).");
    return loadDotEnv(envPath);
  }
  let template = readFileSync(envExamplePath, "utf8");
  const uploadDir = join(tmpdir(), "agent-store-uploads");
  mkdirSync(uploadDir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(uploadDir, 0o700);

  const hexKeys = [
    "CONTENT_ENCRYPTION_KEY",
    "API_KEY_HMAC_KEY",
    "REQUEST_HMAC_KEY",
    "OWNER_SESSION_KEY",
    "PAYMENT_BINDING_KEY",
  ];
  for (const key of hexKeys) {
    template = template.replace(new RegExp(`^${key}=.*$`, "m"), `${key}=${randomBytes(32).toString("hex")}`);
  }
  template = template.replace(/^TRANSIENT_UPLOAD_GENERATION=.*$/m, `TRANSIENT_UPLOAD_GENERATION=${randomUUID()}`);
  template = template.replace(/^TRANSIENT_UPLOAD_DIR=.*$/m, `TRANSIENT_UPLOAD_DIR=${uploadDir}`);
  writeFileSync(envPath, template, { mode: 0o600 });
  console.log("[setup] Generated .env from .env.example with fresh random 64-char hex secrets.");
  return loadDotEnv(envPath);
}

function ensureUploadDir(uploadDir) {
  if (!uploadDir) return;
  mkdirSync(uploadDir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(uploadDir, 0o700);
}

function hasDocker() {
  const res = spawnSync("docker", ["compose", "version"], { encoding: "utf8" });
  if (res.status !== 0) return false;
  const info = spawnSync("docker", ["info"], { encoding: "utf8" });
  return info.status === 0;
}

function printFallbackAndExit() {
  console.error("\n================================================================");
  console.error("ERROR: Docker (with a running daemon) was not detected.");
  console.error("Local PostgreSQL 17 is required to run migrations and the API.");
  console.error("");
  console.error("Choose ONE of these options:");
  console.error("  Option A — Install Docker and re-run `pnpm setup:local`:");
  console.error("    - Windows: https://docs.docker.com/desktop/setup/install/windows-install/");
  console.error("    - Linux:   https://docs.docker.com/engine/install/");
  console.error("");
  console.error("  Option B — Use a managed PostgreSQL 17 URL (e.g., Supabase Session pooler, port 5432):");
  console.error("    1. Put your MIGRATION_DATABASE_URL, DATABASE_URL, and COORDINATOR_DATABASE_URL in .env");
  console.error("    2. Run: node --env-file=.env db/migrate.mjs");
  console.error("");
  console.error("  Option C — Install PostgreSQL 17 locally, create database `agent_store`,");
  console.error("    run docker/postgres/01-init.sql as superuser, then run:");
  console.error("    node --env-file=.env db/migrate.mjs");
  console.error("================================================================\n");
  process.exit(1);
}

checkNodeAndPnpm();
const envValues = ensureEnvFile();
ensureUploadDir(envValues.TRANSIENT_UPLOAD_DIR);

if (!hasDocker()) {
  printFallbackAndExit();
}

console.log("[setup] Starting PostgreSQL 17 via docker compose...");
const up = spawnSync("docker", ["compose", "up", "-d", "--wait", "postgres"], {
  cwd: rootDir,
  stdio: "inherit",
});
if (up.status !== 0) {
  console.error("ERROR: Failed to start PostgreSQL via docker compose.");
  process.exit(up.status ?? 1);
}

console.log("[setup] Running database migrations...");
const migrate = spawnSync(process.execPath, [join(rootDir, "db/migrate.mjs")], {
  cwd: rootDir,
  stdio: "inherit",
  env: { ...process.env, ...envValues },
});
if (migrate.status !== 0) {
  console.error("ERROR: Database migrations failed.");
  process.exit(migrate.status ?? 1);
}

console.log("\n[setup] Local environment ready!");
console.log("Next steps:");
console.log("  1. pnpm build");
console.log("  2. pnpm seed:dev          # creates a test tenant, Rs 100 credit lot, and API key");
console.log("  3. pnpm --filter @agent-store/api start   (with --env-file=.env)");
console.log("  4. pnpm --filter @agent-store/web dev");
