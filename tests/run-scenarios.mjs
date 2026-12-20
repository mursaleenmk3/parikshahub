import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

const scenarios = [
  ["01", "Payment", ".env", "tests/scenario-01.mjs"],
  ["02", "Allocation", "services/logistics/.env", "tests/scenario-02.ts"],
  ["04", "Crash recovery", "services/logistics/.env", "tests/scenario-04.ts"],
  ["07", "Resumable upload", "services/evaluation/.env", "tests/scenario-07.ts"],
  ["10", "Result revision", "services/evaluation/.env", "tests/scenario-10.ts"],
  ["candidate", "Candidate regression", "services/evaluation/.env", "tests/candidate-allocated.ts"],
  ["random", "Randomized invariants", "services/logistics/.env", "tests/randomized-allocation.ts"],
];

function verifyTestMode() {
  const result = spawnSync("docker", [
    "compose", "exec", "-T", "rabbitmq",
    "rabbitmqctl", "-q", "list_queues",
    "name", "messages_ready",
    "messages_unacknowledged", "consumers",
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 70000,
  });

  if (result.status !== 0) {
    throw new Error("Unable to inspect RabbitMQ queues");
  }

  const queue = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .find((fields) => fields[0] === "logistics.admit-card-jobs");

  if (
    !queue ||
    Number(queue[1]) !== 0 ||
    Number(queue[2]) !== 0 ||
    Number(queue[3]) !== 0
  ) {
    throw new Error(
      "Scenario 04 requires an empty admit card queue " +
      "with zero consumers. Use npm run dev:test."
    );
  }
}

function main() {
  const requested = process.argv.slice(2);

  for (const id of requested) {
    if (!scenarios.some((scenario) => scenario[0] === id)) {
      throw new Error(`Unknown scenario: ${id}`);
    }
  }

  const selected = requested.length
    ? scenarios.filter((scenario) =>
        requested.includes(scenario[0])
      )
    : scenarios;

  if (selected.some((scenario) => scenario[0] === "04")) {
    verifyTestMode();
  }

  const results = [];

  for (const [id, name, envFile, file] of selected) {
    console.log(`\nRunning ${id} - ${name}`);

    const args = [`--env-file=${envFile}`];

    if (file.endsWith(".ts")) {
      args.push("--import", "tsx");
    }

    if (id === "candidate") {
      args.push("--test");
    }

    args.push(file);

    const started = Date.now();

    const result = spawnSync(process.execPath, args, {
      cwd: root,
      stdio: "inherit",
    });

    results.push({
      scenario: id,
      name,
      status: result.status === 0 ? "PASS" : "FAIL",
      seconds: ((Date.now() - started) / 1000).toFixed(2),
    });
  }

  console.table(results);

  const passed = results.filter(
    (result) => result.status === "PASS"
  ).length;

  console.log(`${passed}/${results.length} tests passed`);

  process.exitCode = passed === results.length ? 0 : 1;
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
