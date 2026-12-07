#!/usr/bin/env node
/**
 * Remove a–g@example.com test accounts and their labs.
 *
 *   node scripts/delete-test-users.mjs
 */

import { createClient } from "@supabase/supabase-js";
import { TEST_EMAILS } from "./accounts.mjs";
import { requireSupabaseAdmin } from "./_load-env.mjs";

const { url, key } = requireSupabaseAdmin();
const admin = createClient(url, key, { auth: { persistSession: false } });

async function listAllUsers() {
  const users = [];
  let page = 1;
  while (true) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    users.push(...data.users);
    if (data.users.length < 1000) break;
    page += 1;
  }
  return users;
}

/** The data server (OCI PostgREST), where the account's rows live; Supabase holds only sign-in. */
const dataUrl = (process.env.NEXT_PUBLIC_DATA_URL ?? `${url}/rest/v1`).replace(/\/+$/, "");

/** Calls one data-server RPC as the service role; a refusal throws with the server's message. */
async function dataRpc(name, args, email) {
  const res = await fetch(`${dataUrl}/rpc/${name}`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`${email} ${name}: ${res.status} ${await res.text()}`);
}

/** The same steps as account deletion in the relay: data, then the server's copy of the user, then sign-in. */
async function purgeUser(userId, email) {
  await dataRpc("delete_user_account_data", { p_user_id: userId }, email);
  await dataRpc("delete_auth_user_mirror", { p_user_id: userId }, email);

  const { error: delErr } = await admin.auth.admin.deleteUser(userId);
  if (delErr) {
    const detail = delErr.message || delErr.status || JSON.stringify(delErr);
    throw new Error(`${email} auth delete: ${detail}`);
  }
}

async function main() {
  const users = await listAllUsers();
  const targets = users.filter((u) => TEST_EMAILS.includes(u.email?.toLowerCase() ?? ""));

  if (targets.length === 0) {
    console.log("No a–g@example.com accounts found.");
    return;
  }

  const order = [...TEST_EMAILS].reverse();
  const sorted = order
    .map((email) => targets.find((u) => u.email?.toLowerCase() === email))
    .filter(Boolean);

  for (const user of sorted) {
    await purgeUser(user.id, user.email);
    console.log(`Deleted ${user.email}`);
  }

  console.log(`\nRemoved ${targets.length} test account(s). Run: node scripts/seed-test-users.mjs`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
