import "server-only";
import { revalidatePath } from "next/cache";
import { UserError } from "@tn/core";

export interface ActionState {
  ok?: string;
  error?: string;
  /** Changes on every result so forms can reset after success. */
  at?: number;
}

/** Runs a server action body, turning UserErrors into a message for the form. */
export async function runAction(fn: () => Promise<string | void>, revalidate: string[] = []): Promise<ActionState> {
  try {
    const ok = (await fn()) ?? "Saved.";
    for (const path of revalidate) revalidatePath(path, "layout");
    return { ok, at: Date.now() };
  } catch (err) {
    if (err instanceof UserError) return { error: err.message, at: Date.now() };
    if (err && typeof err === "object" && "digest" in err) throw err; // redirect() and notFound()
    console.error(err);
    return { error: "Something went wrong. The error was logged.", at: Date.now() };
  }
}

export function str(fd: FormData, key: string): string | undefined {
  const v = fd.get(key);
  if (typeof v !== "string") return undefined;
  return v.trim();
}

export function optInt(fd: FormData, key: string): number | null | undefined {
  const v = str(fd, key);
  if (v === undefined) return undefined;
  if (v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new UserError(`${key} must be a whole number.`);
  return n;
}
