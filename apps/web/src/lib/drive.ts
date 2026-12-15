import "server-only";
import { google } from "googleapis";
import { loadConfig } from "@tn/config";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

export function driveConfigured() {
  const c = loadConfig();
  return !!(c.google.clientId && c.google.clientSecret);
}

export function oauthClient() {
  const c = loadConfig();
  return new google.auth.OAuth2(c.google.clientId, c.google.clientSecret, `${c.web.url.replace(/\/$/, "")}/api/drive/callback`);
}
