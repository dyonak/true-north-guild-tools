import { NextRequest } from "next/server";
import { loadConfig } from "@tn/config";
import { platformUrl } from "@tn/db";
import { handlers } from "@/auth";

/**
 * With many guilds Auth.js has no fixed AUTH_URL (it answers on the DKPHall site
 * and on custom domains with direct login), and Next.js gives route handlers
 * its own listening address (http://localhost:3000) as the request URL. Rebuild
 * the URL from the address the visitor used, so redirects stay on that site.
 */
function publicRequest(req: NextRequest): NextRequest {
  const base = platformUrl(loadConfig());
  if (!base) return req; // single guild: AUTH_URL is set
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0]!.trim();
  if (!host) return req;
  const protocol = new URL(base).protocol;
  return new NextRequest(new URL(`${req.nextUrl.pathname}${req.nextUrl.search}`, `${protocol}//${host}`), req);
}

export const GET = (req: NextRequest) => handlers.GET(publicRequest(req));
export const POST = (req: NextRequest) => handlers.POST(publicRequest(req));
