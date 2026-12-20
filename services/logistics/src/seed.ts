import "dotenv/config";
import { prisma } from "./db";

const centres = [
  { id: "VJP-01", name: "Vijayapura Centre", district: "Vijayapura" },
  { id: "BAG-01", name: "Bagalkot Centre", district: "Bagalkot" },
  { id: "KLB-01", name: "Kalaburagi Centre", district: "Kalaburagi" },
];

const shifts = [
  { number: 1, startsAt: "2027-01-15T09:00:00+05:30" },
  { number: 2, startsAt: "2027-01-15T14:00:00+05:30" },
  { number: 3, startsAt: "2027-01-16T09:00:00+05:30" },
];

async function seed() {
  for (const centre of centres) {
    await prisma.centre.upsert({
      where: { id: centre.id },
      update: {},
      create: centre,
    });

    for (const shift of shifts) {
      const shiftId = `${centre.id}-SHIFT-${shift.number}`;

      await prisma.centreShift.upsert({
        where: { id: shiftId },
        update: {},
        create: {
          id: shiftId,
          centreId: centre.id,
          examId: "EXAM-2026",
          shiftNumber: shift.number,
          startsAt: new Date(shift.startsAt),
        },
      });

      await prisma.seat.createMany({
        data: Array.from({ length: 40 }, (_, index) => ({
          id: `${shiftId}-SEAT-${index + 1}`,
          centreShiftId: shiftId,
          seatNumber: index + 1,
          groundFloor: index < 12,
          scribeSupported: index < 6,
        })),
        skipDuplicates: true,
      });
    }
  }

  console.log("Centres:", await prisma.centre.count());
  console.log("Shifts:", await prisma.centreShift.count());
  console.log("Seats:", await prisma.seat.count());
  console.log("Eligible candidates:", await prisma.eligibleApplication.count());
}

seed()
  .catch(console.error)
  .finally(() => prisma.$disconnect());