import type { Draft } from "./ui";

/** Splits a shell command into words, following quotes, backslashes and line continuations. */
function words(command: string): string[] {
  const out: string[] = [];
  let word = "";
  let started = false;
  const push = () => { if (started) out.push(word); word = ""; started = false; };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (c === "'" || (c === "$" && command[i + 1] === "'")) {
      const ansi = c === "$";
      if (ansi) i++;
      started = true;
      for (i++; i < command.length && command[i] !== "'"; i++) {
        if (ansi && command[i] === "\\") {
          const next = command[++i];
          word += next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : (next ?? "");
        } else word += command[i];
      }
    } else if (c === '"') {
      started = true;
      for (i++; i < command.length && command[i] !== '"'; i++) {
        if (command[i] === "\\" && '"\\$`\n'.includes(command[i + 1] ?? "")) { i++; if (command[i] !== "\n") word += command[i]; }
        else word += command[i];
      }
    } else if (c === "\\") {
      const next = command[++i];
      if (next === "\r" && command[i + 1] === "\n") i++;
      else if (next !== undefined && next !== "\n") { word += next; started = true; }
    } else if (/\s/.test(c)) push();
    else { word += c; started = true; }
  }
  push();
  return out;
}

const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
/** Options that take a value which does not change the request sent from here. */
const SKIP_VALUE = new Set(["-o", "--output", "-m", "--max-time", "--connect-timeout", "-w", "--write-out", "--retry", "-x", "--proxy", "-c", "--cookie-jar", "--cacert", "--resolve"]);

/** Reads a cURL command. Throws a readable message when it holds something that cannot be sent. */
export function parseCurl(command: string): Pick<Draft, "method" | "url" | "headers" | "body"> {
  const [first, ...rest] = words(command.trim());
  if (first !== "curl") throw new Error("Start with the word curl.");
  let method = "";
  let url = "";
  const headers: string[] = [];
  const data: string[] = [];
  let asQuery = false;
  const args = rest.flatMap((arg) => {
    // --name=value and -XPOST are the same as two separate words.
    const long = arg.match(/^(--[a-z-]+)=([\s\S]*)$/);
    if (long) return [long[1]!, long[2]!];
    const short = arg.match(/^(-[XHdubAe])([\s\S]+)$/);
    return short ? [short[1]!, short[2]!] : [arg];
  });
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const value = () => {
      const next = args[++i];
      if (next === undefined) throw new Error(`${arg} needs a value after it.`);
      return next;
    };
    if (arg === "-X" || arg === "--request") method = value().toUpperCase();
    else if (arg === "-H" || arg === "--header") headers.push(value());
    else if (/^(-d|--data|--data-raw|--data-binary|--data-ascii|--json|--data-urlencode)$/.test(arg)) {
      const text = value();
      if (text.startsWith("@") && arg !== "--data-raw") throw new Error("This command reads its body from a file. Paste the body into the Body field instead.");
      if (arg === "--json") headers.push("Content-Type: application/json", "Accept: application/json");
      const equals = text.indexOf("=");
      data.push(arg === "--data-urlencode" ? (equals > 0 ? `${text.slice(0, equals)}=${encodeURIComponent(text.slice(equals + 1))}` : encodeURIComponent(text)) : text);
    } else if (arg === "-u" || arg === "--user") headers.push(`Authorization: Basic ${btoa(String.fromCharCode(...new TextEncoder().encode(value())))}`);
    else if (arg === "-b" || arg === "--cookie") headers.push(`Cookie: ${value()}`);
    else if (arg === "-A" || arg === "--user-agent") headers.push(`User-Agent: ${value()}`);
    else if (arg === "-e" || arg === "--referer") headers.push(`Referer: ${value()}`);
    else if (arg === "--url") url = value();
    else if (arg === "-G" || arg === "--get") asQuery = true;
    else if (arg === "-I" || arg === "--head") method ||= "HEAD";
    else if (arg === "-F" || arg === "--form") throw new Error("File and form uploads (-F) are not supported.");
    else if (SKIP_VALUE.has(arg)) value();
    else if (!arg.startsWith("-")) url ||= arg;
  }
  if (!url) throw new Error("There is no URL in this command.");
  let body = data.join("&");
  if (asQuery && body) { url += (url.includes("?") ? "&" : "?") + body; body = ""; }
  method ||= body ? "POST" : "GET";
  if (!METHODS.includes(method)) throw new Error(`The method ${method} is not supported.`);
  if (body && !headers.some((h) => /^content-type:/i.test(h))) headers.push("Content-Type: application/x-www-form-urlencoded");
  return { method: method as Draft["method"], url, headers: headers.join("\n"), body };
}
