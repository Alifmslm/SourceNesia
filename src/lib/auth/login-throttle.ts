import "server-only";
import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { db } from "@/lib/db";

/*
 * Slows down password guessing.
 *   per account + address: 10 failures in 15 minutes
 *   per address:           50 failures in 15 minutes (a shared office or campus network stays usable)
 * The account alone is never locked: anyone could then lock the public demo
 * accounts, or another user, by typing wrong passwords.
 */
const WINDOW_MS = 15 * 60_000;
export const MAX_ACCOUNT_FAILURES = 10;
const MAX_IP_FAILURES = 50;

const hash = (s: string) => createHash("sha256").update(s).digest("hex");

/** Records the attempt before the password is checked, so parallel guesses cannot slip past the limit. */
export async function beginLoginAttempt(email: string) {
  // Vercel sets x-forwarded-for itself, so a visitor cannot forge it there.
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() || "local";
  const accountKey = hash(`${email.toLowerCase()}|${ip}`);
  const ipKey = hash(ip);
  const since = new Date(Date.now() - WINDOW_MS);

  await db.loginAttempt.deleteMany({ where: { createdAt: { lt: since } } });
  const { id } = await db.loginAttempt.create({ data: { accountKey, ipKey }, select: { id: true } });
  const [account, address] = await Promise.all([
    db.loginAttempt.count({ where: { accountKey, createdAt: { gte: since } } }),
    db.loginAttempt.count({ where: { ipKey, createdAt: { gte: since } } }),
  ]);
  const allowed = account <= MAX_ACCOUNT_FAILURES && address <= MAX_IP_FAILURES;
  // A refused attempt is not counted, so the wait does not grow with every click.
  if (!allowed) await db.loginAttempt.deleteMany({ where: { id } });
  return { allowed, succeeded: () => db.loginAttempt.deleteMany({ where: { accountKey } }) };
}
