import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";

export const requireAuth: RequestHandler = (req, res, next) => {
  const authorization = req.headers.authorization;

  if (!authorization?.startsWith("Bearer ")) {
    res.status(401).json({
      message: "Authentication required",
    });
    return;
  }

  const token = authorization.slice(7);

  try {
    const payload = jwt.verify(
      token,
      process.env.JWT_SECRET!,
      { algorithms: ["HS256"] }
    );

    if (
      typeof payload === "string" ||
      payload.role !== "candidate" ||
      typeof payload.sub !== "string"
    ) {
      res.status(403).json({ message: "Access denied" });
      return;
    }

    res.locals.candidateId = payload.sub;

    next();
  } catch {
    res.status(401).json({
      message: "Invalid or expired token",
    });
  }
};