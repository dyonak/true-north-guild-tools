import { addZonedDays, zonedParts, zonedTimeToUtc } from "./zoned-time";

/** The parts of a Discord scheduled event's recurrence_rule that we read. */
export interface DiscordRecurrenceRule {
  start: string;
  end?: string | null;
  /** 0 yearly, 1 monthly, 2 weekly, 3 daily */
  frequency: number;
  interval?: number | null;
  /** 0 = Monday … 6 = Sunday */
  by_weekday?: number[] | null;
  by_n_weekday?: { n: number; day: number }[] | null;
  by_month?: number[] | null;
  by_month_day?: number[] | null;
  count?: number | null;
}

export interface DiscordEventTiming {
  scheduled_start_time: string;
  recurrence_rule?: DiscordRecurrenceRule | null;
}

const MAX_STEPS = 2000;

/** Discord weekday (Monday = 0) of a zoned calendar date. */
function discordWeekday(year: number, month: number, day: number) {
  return (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7;
}

/**
 * Start times of a Discord scheduled event that fall in [from, to). A one-off
 * event has one start. A recurring event is expanded from its rule, keeping
 * the wall-clock time in the guild's time zone (so DST doesn't shift it).
 */
export function discordOccurrences(ev: DiscordEventTiming, from: Date, to: Date, timeZone: string): Date[] {
  const rule = ev.recurrence_rule;
  const first = new Date(ev.scheduled_start_time);
  if (!rule) return first >= from && first < to ? [first] : [];

  const base = new Date(rule.start || ev.scheduled_start_time);
  const end = rule.end ? new Date(rule.end) : null;
  const limit = rule.count ?? Infinity;
  const p = zonedParts(base, timeZone);
  const out: Date[] = [];
  let n = 0;
  const take = (d: Date) => {
    if (d < base) return true;
    if (end && d > end) return false;
    if (n >= limit) return false;
    n++;
    if (d >= to) return false;
    if (d >= from) out.push(d);
    return true;
  };

  if (rule.frequency === 2 || rule.frequency === 3) {
    // Weekly: every `interval` weeks on the rule's day. Daily: every day in by_weekday (all days if none).
    const weekly = rule.frequency === 2;
    const step = weekly ? 7 * Math.max(1, rule.interval ?? 1) : 1;
    const days = rule.by_weekday?.length ? rule.by_weekday : null;
    let day = 0;
    if (weekly && days) {
      // Move to the rule's weekday if the base isn't on it.
      const wd = discordWeekday(p.year, p.month, p.day);
      day = (days[0]! - wd + 7) % 7;
    }
    for (let i = 0; i < MAX_STEPS; i++, day += step) {
      const d = addZonedDays(base, day, timeZone);
      if (!weekly && days) {
        const q = zonedParts(d, timeZone);
        if (!days.includes(discordWeekday(q.year, q.month, q.day))) continue;
      }
      if (!take(d)) break;
    }
    return out;
  }

  if (rule.frequency === 1) {
    // Monthly on the nth weekday (e.g. 2nd Tuesday), else on the base's day of the month.
    const nth = rule.by_n_weekday?.[0];
    for (let i = 0; i < MAX_STEPS / 10; i++) {
      const y = p.year + Math.floor((p.month - 1 + i) / 12);
      const m = ((p.month - 1 + i) % 12) + 1;
      let day = p.day;
      if (nth) {
        const firstWd = discordWeekday(y, m, 1);
        day = 1 + ((nth.day - firstWd + 7) % 7) + (nth.n - 1) * 7;
        if (day > new Date(Date.UTC(y, m, 0)).getUTCDate()) continue; // no 5th weekday this month
      }
      if (!take(zonedTimeToUtc(y, m, day, p.hour, p.minute, timeZone))) break;
    }
    return out;
  }

  if (rule.frequency === 0) {
    const month = rule.by_month?.[0] ?? p.month;
    const day = rule.by_month_day?.[0] ?? p.day;
    for (let i = 0; i < 50; i++) {
      if (!take(zonedTimeToUtc(p.year + i, month, day, p.hour, p.minute, timeZone))) break;
    }
    return out;
  }

  return first >= from && first < to ? [first] : [];
}
