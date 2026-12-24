const PORTS = new Set(["", "80", "443", "3000", "8000", "8080", "8443"]);
const PRIVATE_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan"];

function isPrivateIPv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0)) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

/** Returns why a URL may not be called, or null when it is fine. */
export function blockedReason(input: string, ownHost: string): string | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return "This is not a complete URL. Start it with https://";
  }
  // The URL parser has already turned forms such as 0x7f.1 into 127.0.0.1.
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" && url.protocol !== "http:") return "Only http and https URLs can be called.";
  if (url.username || url.password) return "Send credentials in a header, not in the URL.";
  if (!PORTS.has(url.port)) return `Port ${url.port} is not allowed.`;
  if (host.startsWith("[")) return "Use a host name instead of an IPv6 address.";
  if (host === "localhost" || !host.includes(".") || PRIVATE_SUFFIXES.some((s) => host.endsWith(s)) || isPrivateIPv4(host)) {
    return "Tapwire cannot reach private addresses. Use the command-line tool to forward to localhost.";
  }
  if (host === ownHost || host.endsWith(`.${ownHost}`)) return "Tapwire cannot call itself, because that could loop.";
  return null;
}
