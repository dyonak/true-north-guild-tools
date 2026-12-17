import "server-only";
import { google } from "googleapis";
import { loadConfig } from "@tn/config";
import { googleCredentials } from "@tn/core";
import { platformDb } from "@tn/db";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

export function driveCallbackUrl() {
  return `${loadConfig().web.url.replace(/\/$/, "")}/api/drive/callback`;
}

/** The Google OAuth client from the Backups page (or config.yml), or null when none is set. */
export async function oauthClient() {
  const creds = await googleCredentials(platformDb(), loadConfig());
  if (!creds) return null;
  return new google.auth.OAuth2(creds.clientId, creds.clientSecret, driveCallbackUrl());
}
