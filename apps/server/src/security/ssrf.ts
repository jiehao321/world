import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { performance } from 'node:perf_hooks';
import { LLM_INFERENCE_TIMEOUT_MS, LLM_MAX_RESPONSE_BYTES } from '@world/shared';

const MAX_OUTBOUND_URL_LENGTH = 560;

export interface DnsLookupAddress {
  address: string;
  family: 4 | 6;
}

export type DnsResolverFn = (hostname: string) => Promise<readonly DnsLookupAddress[]>;

export type SsrfErrorCode =
  | 'INVALID_URL'
  | 'SSRF_BLOCKED'
  | 'DNS_FAILED'
  | 'REDIRECT_BLOCKED'
  | 'TIMEOUT'
  | 'RESPONSE_TOO_LARGE'
  | 'NETWORK_ERROR';

export class SsrfFetchError extends Error {
  readonly code: SsrfErrorCode;

  constructor(code: SsrfErrorCode, message: string) {
    super(message);
    this.name = 'SsrfFetchError';
    this.code = code;
  }
}

export interface SsrfValidationOptions {
  allowPrivateHosts?: boolean;
  lookup?: DnsResolverFn;
}

export interface SsrfPinnedFetchOptions extends SsrfValidationOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface SsrfPinnedFetchResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  pinnedAddress: string;
}

export interface ResolvedOutboundTarget {
  url: URL;
  hostname: string;
  pinnedAddress: string;
  pinnedFamily: 4 | 6;
  resolvedAddresses: readonly DnsLookupAddress[];
}

function isRestrictedIpv4Octets(octets: readonly [number, number, number, number]): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 unspecified / this-network
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1 (RFC5737)
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 relay anycast
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2 (RFC5737)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3 (RFC5737)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved & broadcast
  return false;
}

function parseIpv4Octets(raw: string): [number, number, number, number] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (!match) return null;
  const a = Number(match[1]);
  const b = Number(match[2]);
  const c = Number(match[3]);
  const d = Number(match[4]);
  if (
    !Number.isInteger(a) ||
    !Number.isInteger(b) ||
    !Number.isInteger(c) ||
    !Number.isInteger(d) ||
    a < 0 ||
    a > 255 ||
    b < 0 ||
    b > 255 ||
    c < 0 ||
    c > 255 ||
    d < 0 ||
    d > 255
  ) {
    return null;
  }
  return [a, b, c, d];
}

export function parseIpv6Groups(raw: string): number[] | null {
  const clean = raw.toLowerCase();
  const doubleColonParts = clean.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseSegmentList = (part: string): number[] | null => {
    if (part === '') return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i] ?? '';
      if (token.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4Octets(token);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSegmentList(doubleColonParts[0] ?? '');
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSegmentList(doubleColonParts[0] ?? '');
  const right = parseSegmentList(doubleColonParts[1] ?? '');
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isRestrictedIpv6Groups(groups: readonly number[]): boolean {
  if (groups.length !== 8) return true;
  const g0 = groups[0] ?? 0;
  const g1 = groups[1] ?? 0;
  const g2 = groups[2] ?? 0;
  const g3 = groups[3] ?? 0;
  const g4 = groups[4] ?? 0;
  const g5 = groups[5] ?? 0;

  // ::/96 covers unspecified (::), loopback (::1), AND all deprecated IPv4-compatible IPv6 (::7f00:1, ::127.0.0.1, etc.)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return true;
  }

  // ::ffff:0:0/96 IPv4-mapped IPv6
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return true;
  }

  // ::ffff:0:0:0/96 IPv4-translated (SIIT)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return true;
  }

  // NAT64 well-known & local-use prefixes (64:ff9b::/96 & 64:ff9b:1::/48)
  if (g0 === 0x0064 && g1 === 0xff9b) {
    if ((g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) || g2 === 0x0001) {
      return true;
    }
  }

  // 100::/64 discard-only prefix
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) {
    return true;
  }

  // 2001:0::/32 Teredo (embeds obfuscated IPv4)
  if (g0 === 0x2001 && g1 === 0x0000) {
    return true;
  }

  // 2001:2::/48 BMWG benchmarking (RFC5180)
  if (g0 === 0x2001 && g1 === 0x0002 && g2 === 0x0000) {
    return true;
  }

  // 2001:db8::/32 documentation prefix (RFC3849)
  if (g0 === 0x2001 && g1 === 0x0db8) {
    return true;
  }

  // 2002::/16 6to4 (check embedded IPv4 address)
  if (g0 === 0x2002) {
    const embedded: [number, number, number, number] = [
      (g1 >> 8) & 0xff,
      g1 & 0xff,
      (g2 >> 8) & 0xff,
      g2 & 0xff,
    ];
    if (isRestrictedIpv4Octets(embedded)) {
      return true;
    }
  }

  // ULA (fc00::/7), link-local (fe80::/10), deprecated site-local (fec0::/10), multicast (ff00::/8)
  if ((g0 & 0xfe00) === 0xfc00) return true;
  if ((g0 & 0xffc0) === 0xfe80) return true;
  if ((g0 & 0xffc0) === 0xfec0) return true;
  if ((g0 & 0xff00) === 0xff00) return true;

  return false;
}

/**
 * Returns true if `rawIp` is private, loopback, link-local/metadata, CGNAT, multicast, ULA,
 * NAT64, documentation/benchmarking, IPv4-mapped IPv6, IPv4-compatible IPv6, or unparseable (fail-closed).
 */
export function isRestrictedIpAddress(rawIp: string): boolean {
  const trimmed = rawIp.trim();
  const stripped =
    trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;

  // Zone-scoped IPv6 addresses (e.g. fe80::1%eth0) are always local/restricted
  if (stripped.length === 0 || stripped.includes('%')) {
    return true;
  }

  const v4 = parseIpv4Octets(stripped);
  if (v4) {
    return isRestrictedIpv4Octets(v4);
  }

  if (stripped.includes(':')) {
    const groups = parseIpv6Groups(stripped);
    if (!groups) return true;
    return isRestrictedIpv6Groups(groups);
  }

  // Fail closed on unknown address format
  return true;
}

function stripBrackets(hostname: string): string {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

function isRestrictedHostnameLabel(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.+$/, '');
  return (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.home.arpa')
  );
}

/**
 * Synchronous syntactic & literal-IP SSRF validation (ARCHITECTURE.md §5.2).
 * Blocks non-HTTPS (unless allowPrivateHosts), credentials, control chars, reserved domains,
 * and ALL literal restricted IPv4/IPv6 addresses including IPv4-compatible IPv6 (`[::7f00:1]`).
 */
export function parseAndValidateOutboundUrl(
  rawUrl: string,
  allowPrivateHosts = false,
): { url: URL; hostname: string } {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_OUTBOUND_URL_LENGTH) {
    throw new SsrfFetchError('INVALID_URL', 'Invalid outbound URL length.');
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 31 || code === 127) {
      throw new SsrfFetchError('INVALID_URL', 'Outbound URL contains illegal control characters.');
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SsrfFetchError('INVALID_URL', 'Malformed outbound URL.');
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new SsrfFetchError('INVALID_URL', 'Embedded credentials in URL are forbidden.');
  }

  const allowedProtocols = allowPrivateHosts ? ['https:', 'http:'] : ['https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new SsrfFetchError(
      'SSRF_BLOCKED',
      allowPrivateHosts
        ? 'Only HTTP and HTTPS protocols are permitted.'
        : 'Only HTTPS protocol is permitted unless ALLOW_PRIVATE_LLM_HOSTS=true.',
    );
  }

  const hostname = stripBrackets(parsed.hostname);
  if (hostname.length === 0) {
    throw new SsrfFetchError('INVALID_URL', 'Outbound URL is missing hostname.');
  }

  if (!allowPrivateHosts) {
    if (isRestrictedHostnameLabel(hostname)) {
      throw new SsrfFetchError('SSRF_BLOCKED', 'Private or local hostname is forbidden.');
    }
    const ipVersion = net.isIP(hostname);
    if (ipVersion !== 0 && isRestrictedIpAddress(hostname)) {
      throw new SsrfFetchError('SSRF_BLOCKED', 'Target IP address is in a restricted range.');
    }
  }

  return { url: parsed, hostname };
}

async function defaultDnsLookup(hostname: string): Promise<readonly DnsLookupAddress[]> {
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return results
    .filter((entry) => entry.family === 4 || entry.family === 6)
    .map((entry) => ({
      address: entry.address,
      family: entry.family as 4 | 6,
    }));
}

/**
 * Resolves the target hostname via DNS, rejects if ANY resolved IP falls into a restricted
 * range (when `!allowPrivateHosts`), and returns ALL validated addresses so Node 22 Happy
 * Eyeballs can fail over cleanly across dual-stack `AAAA` + `A` records without re-querying DNS.
 */
export async function validateAndResolveOutboundUrl(
  rawUrl: string,
  options: SsrfValidationOptions = {},
): Promise<ResolvedOutboundTarget> {
  const allowPrivateHosts = options.allowPrivateHosts === true;
  const { url, hostname } = parseAndValidateOutboundUrl(rawUrl, allowPrivateHosts);

  const ipVersion = net.isIP(hostname);
  if (ipVersion === 4 || ipVersion === 6) {
    if (!allowPrivateHosts && isRestrictedIpAddress(hostname)) {
      throw new SsrfFetchError('SSRF_BLOCKED', 'Target IP address is in a restricted range.');
    }
    const single: DnsLookupAddress = { address: hostname, family: ipVersion };
    return {
      url,
      hostname,
      pinnedAddress: hostname,
      pinnedFamily: ipVersion,
      resolvedAddresses: [single],
    };
  }

  const resolver = options.lookup ?? defaultDnsLookup;
  let addresses: readonly DnsLookupAddress[];
  try {
    addresses = await resolver(hostname);
  } catch {
    throw new SsrfFetchError('DNS_FAILED', 'Unable to resolve target hostname.');
  }

  if (addresses.length === 0) {
    throw new SsrfFetchError('DNS_FAILED', 'DNS returned no addresses for target hostname.');
  }

  const validated: DnsLookupAddress[] = [];
  for (const entry of addresses) {
    if (entry.family !== 4 && entry.family !== 6) {
      throw new SsrfFetchError('SSRF_BLOCKED', 'Unsupported address family returned by DNS.');
    }
    if (!allowPrivateHosts && isRestrictedIpAddress(entry.address)) {
      throw new SsrfFetchError(
        'SSRF_BLOCKED',
        'Resolved DNS address falls into a restricted network range.',
      );
    }
    validated.push({ address: entry.address, family: entry.family });
  }

  const chosen = validated[0]!;
  return {
    url,
    hostname,
    pinnedAddress: chosen.address,
    pinnedFamily: chosen.family,
    resolvedAddresses: validated,
  };
}

/**
 * SSRF-hardened HTTP/HTTPS client with DNS validation, IP pinning (anti-DNS-rebinding),
 * full dual-stack Happy Eyeballs support over validated records, explicit Host header + TLS SNI,
 * redirect rejection, monotonic total deadline timeout, and bounded response size (ARCHITECTURE.md §5.2).
 */
export async function ssrfPinnedFetch(
  rawUrl: string,
  options: SsrfPinnedFetchOptions = {},
): Promise<SsrfPinnedFetchResponse> {
  const totalTimeoutMs = Math.max(50, Math.floor(options.timeoutMs ?? LLM_INFERENCE_TIMEOUT_MS));
  const startedAt = performance.now();

  let dnsTimer: ReturnType<typeof setTimeout> | null = null;
  const resolved = await Promise.race([
    validateAndResolveOutboundUrl(rawUrl, {
      allowPrivateHosts: options.allowPrivateHosts,
      lookup: options.lookup,
    }),
    new Promise<never>((_resolve, reject) => {
      dnsTimer = setTimeout(() => {
        reject(
          new SsrfFetchError('TIMEOUT', `DNS resolution timed out after ${totalTimeoutMs}ms.`),
        );
      }, totalTimeoutMs);
      dnsTimer.unref();
    }),
  ]).finally(() => {
    if (dnsTimer !== null) clearTimeout(dnsTimer);
  });

  const elapsedMs = performance.now() - startedAt;
  const timeoutMs = Math.floor(totalTimeoutMs - elapsedMs);
  if (timeoutMs <= 0) {
    throw new SsrfFetchError('TIMEOUT', `Outbound request timed out after ${totalTimeoutMs}ms.`);
  }
  const maxResponseBytes = Math.max(
    1,
    Math.floor(options.maxResponseBytes ?? LLM_MAX_RESPONSE_BYTES),
  );
  const method = options.method ?? 'POST';
  const isHttps = resolved.url.protocol === 'https:';
  const defaultPort = isHttps ? 443 : 80;
  const port = resolved.url.port !== '' ? Number(resolved.url.port) : defaultPort;

  const outgoingHeaders: Record<string, string> = {};
  if (options.headers) {
    for (const [k, v] of Object.entries(options.headers)) {
      const lowerKey = k.toLowerCase();
      if (lowerKey !== 'host' && lowerKey !== 'content-length') {
        outgoingHeaders[k] = v;
      }
    }
  }
  outgoingHeaders.Host = resolved.url.host;
  if (options.body !== undefined) {
    outgoingHeaders['Content-Length'] = String(Buffer.byteLength(options.body, 'utf8'));
  }

  // Custom DNS lookup pinned strictly to validated IPs; returns full validated list when `{ all: true }`
  // so Node 22 Happy Eyeballs can fail over cleanly across dual-stack AAAA + A records.
  const pinnedLookup: NonNullable<http.RequestOptions['lookup']> = (
    _hostname,
    lookupOptions,
    callback,
  ) => {
    const wantsAll =
      typeof lookupOptions === 'object' &&
      lookupOptions !== null &&
      'all' in lookupOptions &&
      lookupOptions.all === true;
    if (wantsAll) {
      (callback as (err: NodeJS.ErrnoException | null, addresses: DnsLookupAddress[]) => void)(
        null,
        resolved.resolvedAddresses.map((entry) => ({ ...entry })),
      );
      return;
    }
    (callback as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(
      null,
      resolved.pinnedAddress,
      resolved.pinnedFamily,
    );
  };

  return new Promise<SsrfPinnedFetchResponse>((resolvePromise, rejectPromise) => {
    let settled = false;
    let activeRes: http.IncomingMessage | null = null;
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null;

    const finishReject = (err: SsrfFetchError): void => {
      if (settled) return;
      settled = true;
      if (deadlineTimer !== null) clearTimeout(deadlineTimer);
      rejectPromise(err);
    };

    const finishResolve = (result: SsrfPinnedFetchResponse): void => {
      if (settled) return;
      settled = true;
      if (deadlineTimer !== null) clearTimeout(deadlineTimer);
      resolvePromise(result);
    };

    const requestOptions: https.RequestOptions = {
      protocol: resolved.url.protocol,
      hostname: resolved.hostname,
      port,
      path: `${resolved.url.pathname}${resolved.url.search}`,
      method,
      headers: outgoingHeaders,
      agent: false,
      lookup: pinnedLookup,
      ...(isHttps
        ? {
            servername: net.isIP(resolved.hostname) === 0 ? resolved.hostname : undefined,
            rejectUnauthorized: true,
          }
        : {}),
    };

    let req: http.ClientRequest;
    try {
      req = isHttps ? https.request(requestOptions) : http.request(requestOptions);
    } catch (err: unknown) {
      const errCode =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (errCode === 'ERR_INVALID_CHAR' || errCode === 'ERR_HTTP_INVALID_HEADER_VALUE') {
        finishReject(
          new SsrfFetchError('INVALID_URL', 'Outbound request headers contain illegal characters.'),
        );
      } else {
        finishReject(new SsrfFetchError('NETWORK_ERROR', 'Failed to initialize outbound request.'));
      }
      return;
    }

    deadlineTimer = setTimeout(() => {
      activeRes?.destroy();
      req.destroy();
      finishReject(
        new SsrfFetchError('TIMEOUT', `Outbound request timed out after ${timeoutMs}ms.`),
      );
    }, timeoutMs);
    deadlineTimer.unref();

    req.on('response', (res) => {
      activeRes = res;
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.destroy();
        req.destroy();
        finishReject(
          new SsrfFetchError('REDIRECT_BLOCKED', 'Outbound HTTP redirects are strictly forbidden.'),
        );
        return;
      }

      const contentLengthHeader = res.headers['content-length'];
      if (typeof contentLengthHeader === 'string') {
        const declaredLen = Number(contentLengthHeader);
        if (Number.isFinite(declaredLen) && declaredLen > maxResponseBytes) {
          res.destroy();
          req.destroy();
          finishReject(
            new SsrfFetchError(
              'RESPONSE_TOO_LARGE',
              `Upstream response exceeds ${maxResponseBytes} byte limit.`,
            ),
          );
          return;
        }
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;

      res.on('data', (chunk: Buffer | string) => {
        if (settled) return;
        const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
        totalBytes += buf.length;
        if (totalBytes > maxResponseBytes) {
          res.destroy();
          req.destroy();
          finishReject(
            new SsrfFetchError(
              'RESPONSE_TOO_LARGE',
              `Upstream response exceeded ${maxResponseBytes} byte limit.`,
            ),
          );
          return;
        }
        chunks.push(buf);
      });

      res.on('end', () => {
        finishResolve({
          status,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
          pinnedAddress: resolved.pinnedAddress,
        });
      });

      res.on('error', () => {
        finishReject(new SsrfFetchError('NETWORK_ERROR', 'Upstream response stream failed.'));
      });
    });

    req.on('error', () => {
      finishReject(new SsrfFetchError('NETWORK_ERROR', 'Upstream network request failed.'));
    });

    if (options.body !== undefined) {
      req.write(options.body, 'utf8');
    }
    req.end();
  });
}
