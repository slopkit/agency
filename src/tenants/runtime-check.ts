/**
 * Checks an owner's own Rig runtime before the hosted relay saves it: https,
 * not on a SlopKit runtime's domain (its host's last two labels), no address on a blocked network, and the
 * runtime accepts the token. The address check keeps tenants from pointing the
 * relay at agentix or at anything internal.
 *
 * Addresses are checked when the runtime is saved, not on every wake.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import type { HostedRuntime } from "./hosted.ts";

export type RuntimeCheckDeps = {
  lookup?: (host: string) => Promise<string[]>;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

/** Always refused, whatever the deploy configures. */
const ALWAYS_BLOCKED = [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16",
  "172.16.0.0/12", "192.168.0.0/16", "::/128", "::1/128", "fc00::/7", "fe80::/10",
  "::/96", "64:ff9b::/96", "2002::/16", "224.0.0.0/4", "ff00::/8",
  "255.255.255.255/32", "192.0.0.0/24", "198.18.0.0/15",
];

/** CIDRs from `KIT_HOSTED_BLOCKED_NETS`; a bare address is a single host. */
export function blockedNetsFromEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const entries = (env.KIT_HOSTED_BLOCKED_NETS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return entries.map((entry) => {
    const [net = "", bits, ...rest] = entry.split("/");
    const family = isIP(net);
    const max = family === 6 ? 128 : 32;
    const valid = family !== 0 && rest.length === 0 &&
      (bits === undefined || (/^\d+$/.test(bits) && Number(bits) <= max));
    if (!valid) throw new Error(`KIT_HOSTED_BLOCKED_NETS: ${entry} is not an address or CIDR`);
    return `${net}/${bits ?? max}`;
  });
}

function blockList(extra: string[]): BlockList {
  const list = new BlockList();
  for (const cidr of [...ALWAYS_BLOCKED, ...extra]) {
    const [net, bits] = cidr.split("/");
    const family = isIP(net ?? "") === 6 ? "ipv6" : "ipv4";
    list.addSubnet(net as string, Number(bits), family);
  }
  return list;
}

/** `::ffff:10.0.0.5` is checked as `10.0.0.5`. */
function unmapped(address: string): string {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  return m ? (m[1] as string) : address;
}

async function defaultLookup(host: string): Promise<string[]> {
  try {
    return (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);
  } catch {
    return [];
  }
}

export async function checkOwnRuntime(
  input: { url: string; token: string },
  policy: { offered: HostedRuntime[]; blockedNets: string[] },
  deps: RuntimeCheckDeps = {},
): Promise<{ ok: true; url: string } | { ok: false; problem: string }> {
  const no = (problem: string) => ({ ok: false as const, problem });
  let url: URL;
  try {
    url = new URL(input.url.trim());
  } catch {
    return no("the runtime URL is not a URL");
  }
  if (url.protocol !== "https:") return no("the runtime URL must be https");
  if (!input.token.trim()) return no("the runtime token is empty");
  const bare = (h: string) => h.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const host = bare(url.hostname);
  // A SlopKit runtime's registrable domain (its last two labels, e.g.
  // slopkit.dev) is SlopKit's: no own runtime may sit on it or under it.
  const slopkitDomain = (h: string) => isIP(h) ? h : h.split(".").slice(-2).join(".");
  const onSlopKit = (offeredHost: string) => {
    const domain = slopkitDomain(offeredHost);
    return host === offeredHost || host === domain || (!isIP(domain) && host.endsWith(`.${domain}`));
  };
  if (policy.offered.some((r) => onSlopKit(bare(new URL(r.url).hostname)))) {
    return no("that host is a SlopKit runtime; ask SlopKit to attach it");
  }
  const addresses = isIP(host) ? [host] : await (deps.lookup ?? defaultLookup)(host);
  if (!addresses.length) return no("the runtime's host does not resolve");
  const blocked = blockList(policy.blockedNets);
  for (const raw of addresses) {
    const address = unmapped(raw);
    const family = isIP(address) === 6 ? "ipv6" : "ipv4";
    if (blocked.check(address, family)) return no("the runtime's host resolves to a blocked network");
  }
  const base = url.toString().replace(/\/+$/, "");
  let status: number;
  try {
    const res = await (deps.fetch ?? fetch)(`${base}/v1/sessions`, {
      headers: { authorization: `Bearer ${input.token.trim()}`, accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(deps.timeoutMs ?? 5_000),
    });
    status = res.status;
  } catch {
    return no("the runtime did not answer");
  }
  if (status < 200 || status > 299) return no(`the runtime answered GET /v1/sessions with HTTP ${status}`);
  return { ok: true, url: base };
}
