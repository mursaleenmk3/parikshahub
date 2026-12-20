import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { Prisma } from "../../generated/prisma";
import { prisma } from "../db";

const router = Router();

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  throw new Error("JWT_SECRET is missing");
}

const registerSchema = z.object({
  name: z.string().trim().min(2),
  email: z.string().trim().toLowerCase().email(),
  phone: z.string().regex(/^\d{10}$/),
  dateOfBirth: z.iso.date(),
  password: z.string().min(8).refine(
    (value) => Buffer.byteLength(value) <= 72
  ),
});

router.post("/register", async (req, res) => {
  const result = registerSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({
      message: "Invalid registration data",
      errors: result.error.flatten(),
    });
  }

  const { password, dateOfBirth, ...data } = result.data;

  try {
    const passwordHash = await bcrypt.hash(password, 12);

    const candidate = await prisma.candidate.create({
      data: {
        ...data,
        dateOfBirth: new Date(dateOfBirth),
        passwordHash,
      },
      select: {
        id: true,
        name: true,
        email: true,
      },
    });

    return res.status(201).json(candidate);
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return res.status(409).json({
        message: "Email already registered",
      });
    }

    return res.status(500).json({
      message: "Registration failed",
    });
  }
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1),
});

router.post("/login", async (req, res) => {
  const result = loginSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({ message: "Invalid input" });
  }

  const { email, password } = result.data;

  const candidate = await prisma.candidate.findUnique({
    where: { email },
  });

  if (
    !candidate ||
    !(await bcrypt.compare(password, candidate.passwordHash))
  ) {
    return res.status(401).json({
      message: "Invalid credentials",
    });
  }

  const token = jwt.sign(
    { sub: candidate.id, role: "candidate" },
    JWT_SECRET,
    { expiresIn: "2h" }
  );

  return res.json({ token });
});

export default router;