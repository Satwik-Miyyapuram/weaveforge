#!/usr/bin/env node
/**
 * Copies the built help site and demo to the OCI host, where the compose
 * stack mounts them read-only at /srv/docs and /srv/demo (infra/oci/docker-compose.yml).
 *
 *   DEPLOY_HOST, DEPLOY_USER, DEPLOY_PATH   required; DEPLOY_PATH is the compose directory
 *   DEPLOY_SSH_KEY                          optional path to a private key file
 *   DEPLOY_KNOWN_HOSTS                      optional path to a known_hosts file
 *
 *   node scripts/user-docs/deploy.mjs --dry-run   print the rsync commands only
 *   node scripts/user-docs/deploy.mjs             run them
 *
 * Only the two site directories are written, and --delete is scoped to them.
 * Nothing here runs ssh by itself; the manual GitHub workflow does, with
 * secrets from the `docs-hosting` environment.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REQUIRED = ["DEPLOY_HOST", "DEPLOY_USER", "DEPLOY_PATH"];
const SAFE_USER = /^[A-Za-z0-9._-]+$/;
const SAFE_HOST = /^[A-Za-z0-9._:-]+$/;
const UNSAFE_SSH_ARG = /[\u0000-\u001f\u007f'"`$;&|<>()\\]/;

function assertSafeValue(name, value, pattern) {
  const trimmed = value.trim();
  if (!pattern.test(trimmed) || trimmed.startsWith("-")) {
    throw new Error(`${name} contains invalid characters`);
  }
  return trimmed;
}

function validateSshPath(name, value) {
  const trimmed = value.trim();
  if (!trimmed || UNSAFE_SSH_ARG.test(trimmed) || trimmed.startsWith("-")) {
    throw new Error(`${name} contains invalid characters`);
  }
  return trimmed;
}

function quoteSshPath(name, value) {
  return `'${validateSshPath(name, value)}'`;
}

/**
 * @returns {{ src: string, dest: string, ssh: string, args: string[] }[]}
 */
export function planDeploy(env, argv) {
  for (const key of REQUIRED) {
    if (!env[key]?.trim()) throw new Error(`${key} is not set`);
  }
  const user = assertSafeValue("DEPLOY_USER", env.DEPLOY_USER, SAFE_USER);
  const host = assertSafeValue("DEPLOY_HOST", env.DEPLOY_HOST, SAFE_HOST);
  const remotePath = env.DEPLOY_PATH.trim().replace(/\/+$/, "");
  if (
    !remotePath ||
    remotePath.startsWith("-") ||
    /[\s\r\n\0'"`$;&|<>()\\]/.test(remotePath) ||
    remotePath.split("/").includes("..")
  ) {
    throw new Error("DEPLOY_PATH contains invalid characters");
  }
  const base = `${user}@${host}:${remotePath}`;
  const opts = ["-o StrictHostKeyChecking=yes", "-o BatchMode=yes"];
  if (env.DEPLOY_KNOWN_HOSTS?.trim()) {
    // Double-quote inside single quotes: rsync strips the outer single quotes
    // and passes `UserKnownHostsFile="<path>"` to ssh -o so OpenSSH's readconf
    // treats a path containing spaces as one filename instead of splitting it.
    const knownHosts = validateSshPath("DEPLOY_KNOWN_HOSTS", env.DEPLOY_KNOWN_HOSTS);
    opts.push(`-o 'UserKnownHostsFile="${knownHosts}"'`);
  }
  if (env.DEPLOY_SSH_KEY?.trim()) {
    opts.unshift(`-i ${quoteSshPath("DEPLOY_SSH_KEY", env.DEPLOY_SSH_KEY)}`);
  }
  const ssh = ["ssh", ...opts].join(" ");
  return [
    { src: "docs/.site/", dest: `${base}/docs-site/` },
    { src: "docs/.site-demo/", dest: `${base}/demo-site/` },
  ].map(({ src, dest }) => ({ src, dest, ssh, args: ["-az", "--delete", "-e", ssh, src, dest] }));
}

function main(argv) {
  const plan = planDeploy(process.env, argv);
  for (const step of plan) {
    console.log(`rsync ${step.args.join(" ")}`);
    if (argv.includes("--dry-run")) continue;
    const result = spawnSync("rsync", step.args, { stdio: "inherit", shell: false });
    if (result.error) {
      console.error(result.error.message);
      process.exit(1);
    }
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
