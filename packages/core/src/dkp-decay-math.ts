/**
 * The arithmetic of DKP decay, with nothing but types imported, so the
 * Settings page can run it in the browser: the charts there use exactly what
 * the bot uses.
 */
import type { DkpDecaySettings } from "@tn/config";

export interface DecayResult {
  /** DKP taken (0 = none). */
  amount: number;
  /** The part of the balance that was protected as recently earned. */
  protectedAmount: number;
  /** True when the floor cut the amount short. */
  floored: boolean;
}

/**
 * What one balance loses. `recent` is the DKP earned inside the protected
 * stretch (awards net of corrections; spending and decay don't count).
 * Rounded to the nearest whole DKP.
 */
export function decayFor(balance: number, recent: number, d: Pick<DkpDecaySettings, "percent" | "protectRecent" | "floorEnabled" | "floor">): DecayResult {
  const none = { amount: 0, protectedAmount: 0, floored: false };
  if (balance <= 0) return none;
  if (d.floorEnabled && balance <= d.floor) return none;
  const protectedAmount = d.protectRecent ? Math.min(balance, Math.max(0, recent)) : 0;
  // Hundredths of a percent as a whole number, so 12.5% of 8 isn't thrown off by floating point.
  let amount = Math.round(((balance - protectedAmount) * Math.round(d.percent * 100)) / 10_000);
  let floored = false;
  if (d.floorEnabled && amount > balance - d.floor) {
    amount = balance - d.floor;
    floored = true;
  }
  return amount > 0 ? { amount, protectedAmount, floored } : { ...none, protectedAmount };
}

/** "5% weekly" / "2.5% monthly". */
export function decayRateText(d: Pick<DkpDecaySettings, "percent" | "period">) {
  return `${d.percent}% ${d.period}`;
}

/** "3 months" / "1 week". */
export function decayProtectText(d: Pick<DkpDecaySettings, "protectLength" | "protectUnit">) {
  return `${d.protectLength} ${d.protectLength === 1 ? d.protectUnit.slice(0, -1) : d.protectUnit}`;
}

/** The decay options the arithmetic needs (no schedule state). */
export type DecayRules = Pick<DkpDecaySettings, "period" | "percent" | "protectRecent" | "protectLength" | "protectUnit" | "floorEnabled" | "floor">;

export interface DecayExample {
  /** DKP held at the start; counted as old, so never protected. */
  start: number;
  perWeek: number;
  /** They earn for this many months, then stop. */
  earnMonths: number;
  /** How long to follow them. */
  months: number;
}

export interface DecayPoint {
  month: number;
  balance: number;
  /** The part of the balance that is protected as recently earned. */
  protectedAmount: number;
}

const WEEK = 7;
const MONTH = 365 / 12;

/**
 * An example member's balance at the end of each month under these rules
 * (null = no decay). They earn at the end of each week; decay follows at the
 * end of each week or month, worked out the way the bot does it (decayFor).
 */
export function simulateDecay(example: DecayExample, rules: DecayRules | null): DecayPoint[] {
  const end = example.months * MONTH;
  const earnUntil = Math.min(example.earnMonths, example.months) * MONTH;
  const window = rules ? rules.protectLength * (rules.protectUnit === "weeks" ? WEEK : MONTH) : 0;
  const earned: { at: number; amount: number }[] = [];
  const recentAt = (t: number) => {
    let sum = 0;
    for (let i = earned.length - 1; i >= 0 && earned[i]!.at > t - window + 1e-9; i--) sum += earned[i]!.amount;
    return sum;
  };
  let balance = Math.round(example.start);
  const protectedAt = (t: number) => (rules?.protectRecent ? Math.min(Math.max(balance, 0), recentAt(t)) : 0);
  const points: DecayPoint[] = [{ month: 0, balance, protectedAmount: 0 }];
  // Walk the weeks and month ends in order; on the same day earning comes first, then decay, then the month's reading.
  let week = 1;
  for (let month = 1; month <= example.months; month++) {
    const monthEnd = month * MONTH;
    for (; week * WEEK <= monthEnd + 1e-9 && week * WEEK <= end + 1e-9; week++) {
      const t = week * WEEK;
      if (t <= earnUntil + 1e-9 && example.perWeek > 0) {
        earned.push({ at: t, amount: Math.round(example.perWeek) });
        balance += Math.round(example.perWeek);
      }
      if (rules?.period === "weekly") balance -= decayFor(balance, recentAt(t), rules).amount;
    }
    if (rules?.period === "monthly") balance -= decayFor(balance, recentAt(monthEnd), rules).amount;
    points.push({ month, balance, protectedAmount: protectedAt(monthEnd) });
  }
  return points;
}
