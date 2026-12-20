import "dotenv/config";
import { prisma } from "./db";
import { runAllocation } from "./runAllocation";

async function main() {
  const result = await runAllocation("EXAM-2026");
  console.log(result);
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());