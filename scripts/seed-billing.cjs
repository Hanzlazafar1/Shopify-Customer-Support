const { PrismaClient } = require("@prisma/client");
const db = new PrismaClient();

async function main() {
  await db.billingSettings.upsert({
    where: { id: "default" },
    update: {},
    create: {
      id: "default",
      currency: "USD",
      trialEnabled: true,
      trialDays: 7,
    },
  });

  const plans = [
    {
      code: "basic",
      name: "Basic",
      description: "AI chat widget + core support categories",
      monthlyPriceUsd: 9.99,
      annualPriceUsd: 99,
      hasEmailSupport: false,
      maxCategories: 3,
      sortOrder: 1,
    },
    {
      code: "pro",
      name: "Pro",
      description: "All categories + order tracking + priority updates",
      monthlyPriceUsd: 19.99,
      annualPriceUsd: 199,
      hasEmailSupport: true,
      maxCategories: -1,
      sortOrder: 2,
    },
    {
      code: "business",
      name: "Business",
      description: "Everything in Pro + email support for merchants",
      monthlyPriceUsd: 39.99,
      annualPriceUsd: 399,
      hasEmailSupport: true,
      maxCategories: -1,
      sortOrder: 3,
    },
  ];

  for (const p of plans) {
    await db.plan.upsert({
      where: { code: p.code },
      update: {},
      create: p,
    });
  }

  console.log(await db.billingSettings.findMany());
  console.log(
    await db.plan.findMany({
      select: { code: true, monthlyPriceUsd: true, annualPriceUsd: true },
    }),
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await db.$disconnect();
  });
