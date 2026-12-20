import {
  existsSync,
  copyFileSync,
} from "node:fs";

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = fileURLToPath(new URL("../", import.meta.url));

const npmPath = process.env.npm_execpath;

if (!npmPath) {
  throw new Error("Run this script using npm run start:local");
}

function run(command, args, cwd = root) {
  console.log(`\n> ${command} ${args.join(" ")}`);

  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
  });

  if (result.error) throw result.error;

  if (result.status !== 0) {
    throw new Error(`Command failed: ${command} ${args.join(" ")}`);
  }
}

function npm(args, cwd = root) {
  run(process.execPath, [npmPath, ...args], cwd);
}

function createEnvironmentFiles() {
  const directories = [
    "",
    "services/application",
    "services/logistics",
    "services/evaluation",
    "simulators/payment-gateway",
  ];

  for (const directory of directories) {
    const target = join(root, directory, ".env");
    const example = join(root, directory, ".env.example");

    if (!existsSync(target)) {
      if (!existsSync(example)) {
        throw new Error(`Missing environment template: ${example}`);
      }

      copyFileSync(example, target);
      console.log(`Created: ${target}`);
    }
  }
}

async function waitForService(name, args) {
  const deadline = Date.now() + 180000;

  while (Date.now() < deadline) {
    const result = spawnSync("docker", args, {
      cwd: root,
      stdio: "ignore",
      timeout: 10000,
    });

    if (result.status === 0) {
      console.log(`${name} is ready`);
      return;
    }

    await sleep(2000);
  }

  throw new Error(`${name} did not become ready`);
}

async function main() {
  console.log("Starting ParikshaHub setup");

  // 1. Configure local environments
  createEnvironmentFiles();

  // 2. Install locked dependencies
  npm(["ci"]);

  // 3. Start infrastructure
  run("docker", ["compose", "up", "-d"]);

  // 4. Wait for infrastructure
  await waitForService("PostgreSQL", [
    "compose", "exec", "-T", "postgres",
    "pg_isready", "-h", "127.0.0.1",
    "-U", "postgres",
  ]);

  await waitForService("RabbitMQ", [
    "compose", "exec", "-T", "rabbitmq",
    "rabbitmq-diagnostics", "-q", "check_running",
  ]);

  // 5. Generate Prisma clients and apply migrations
  for (const service of [
    "application",
    "logistics",
    "evaluation",
  ]) {
    const directory = join(root, "services", service);

    npm(["exec", "--", "prisma", "generate"], directory);

    npm(["exec", "--", "prisma", "migrate", "deploy"], directory);
  }

  // 6. Seed examination centres and seats
  npm(["run", "seed", "-w", "services/logistics"]);

  // 7. Start all application processes
  console.log("\nSetup completed. Starting services...");
  console.log("Frontend: http://localhost:5173");

  npm(["run", "dev:all"]);
}

main().catch((error) => {
  console.error("Setup failed:", error.message);
  process.exitCode = 1;
});