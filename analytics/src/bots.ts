export type BotReason = 'webdriver' | 'crawler' | 'hosting';

// "bot" ends most crawlers' names (Googlebot, bingbot, GPTBot). Cubot is a
// phone maker.
const CRAWLER =
  /(?<!\bcu)bot\b|crawl|spider|slurp|headless|lighthouse|pagespeed|pingdom|prerender|phantomjs|facebookexternalhit|python|curl\/|wget/i;

// Networks that rent servers, where a browser is more likely a script than a
// reader. Owners checked against RIPEstat's AS overview on 2027-01-02
// (https://stat.ripe.net/data/as-overview/data.json?resource=AS16509).
//
// Left out on purpose, because readers' traffic leaves from them: Cloudflare
// (13335), Fastly (54113), and Akamai (36183, 20940), which carry iCloud
// Private Relay and WARP; M247 (9009) and Datacamp (212238), which carry
// consumer VPNs; and Google's own network (15169).
const HOSTING = new Set([
  16509, // Amazon
  14618, // Amazon
  396982, // Google Cloud
  8075, // Microsoft
  31898, // Oracle
  14061, // DigitalOcean
  63949, // Akamai Linode
  20473, // Vultr
  24940, // Hetzner
  213230, // Hetzner Cloud
  16276, // OVH
  12876, // Scaleway
  51167, // Contabo
  40021, // Contabo
  197540, // netcup
  60781, // Leaseweb
  30633, // Leaseweb
  37963, // Alibaba
  45102, // Alibaba
  45090, // Tencent
  132203, // Tencent
  136907, // Huawei Cloud
]);

/** The first reason a visit looks automated, or null. */
export function botReason(visit: {
  webdriver: boolean;
  userAgent: string;
  asn: number | undefined;
}): BotReason | null {
  if (visit.webdriver) return 'webdriver';
  if (!visit.userAgent || CRAWLER.test(visit.userAgent)) return 'crawler';
  if (visit.asn !== undefined && HOSTING.has(visit.asn)) return 'hosting';
  return null;
}
