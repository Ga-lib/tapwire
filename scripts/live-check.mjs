// Walks through a deployed Tapwire in Chrome and cleans up after itself.
// Usage: node scripts/live-check.mjs [address] [expected commit]
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const address = (process.argv[2] ?? "https://tapwire.pages.dev").replace(/\/$/, "");
const commit = process.argv[3];

for (let left = 24; ; left--) {
  const health = await fetch(`${address}/api/health`).then((r) => r.json()).catch((error) => ({ error: String(error) }));
  if (health.ok && (!commit || health.version === commit)) break;
  if (left === 0) {
    assert(health.ok, `The site is not healthy: ${JSON.stringify(health)}`);
    console.log(`::warning::Commit ${commit} is not live yet, so this checks ${health.version} instead.`);
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 10_000));
}

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage();
const problems = [];
page.on("pageerror", (error) => problems.push(error.message));
page.on("console", (message) => { if (message.type() === "error") problems.push(message.text()); });
const step = async (name, work) => { await work(); console.log(`ok  ${name}`); };
let key;

try {
  await step("create a webhook URL", async () => {
    await page.goto(address);
    await page.getByRole("button", { name: "Create my webhook URL" }).click();
    await page.getByText("Live", { exact: true }).waitFor();
    key = await page.evaluate(() => localStorage.getItem("tapwire.key"));
  });
  const hook = (await page.locator(".url").textContent()).trim();
  await step("copy the URL", async () => {
    await page.getByRole("button", { name: "Copy URL" }).click();
    await page.getByRole("button", { name: "Copied" }).waitFor();
  });
  await step("receive a webhook over the live connection", async () => {
    const response = await fetch(`${hook}/orders?from=check`, { method: "POST", body: '{"total":1850}' });
    assert.equal(response.status, 200);
    await page.getByText("/orders").click();
    await page.getByText("1850").waitFor();
  });
  await step("verify a signed sample", async () => {
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByLabel("Sent by").selectOption("stripe");
    await page.getByLabel("Signing secret").fill("whsec_live_check");
    await page.getByRole("button", { name: "Save settings" }).click();
    await page.getByText("Saved", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Send a sample" }).click();
    await page.locator(".list .tag.good").waitFor();
  });
  await step("mark a repeated event and compare it", async () => {
    for (const total of [1, 2]) await fetch(`${hook}/twice`, { method: "POST", body: `{"total":${total}}`, headers: { "webhook-id": "msg_live_check" } });
    await page.locator('.list li:has(.tag:text-is("Repeat")) a').click();
    await page.getByRole("button", { name: "Compare" }).click();
    await page.locator(".diff .added", { hasText: '"total": 2' }).waitFor();
  });
  await step("share a request and turn the link off", async () => {
    await page.getByRole("button", { name: "Share" }).click();
    const link = `${address}/api/v1/shared/${(await page.locator(".share .mono").textContent()).split("/").at(-1)}`;
    assert.equal((await fetch(link)).status, 200);
    await page.getByRole("button", { name: "Turn off" }).click();
    await page.locator(".share").waitFor({ state: "detached" });
    assert.equal((await fetch(link)).status, 404);
  });
  await step("replay to another server", async () => {
    await page.getByLabel("Replay to").fill("https://api.github.com/zen");
    await page.getByRole("button", { name: "Replay" }).click();
    await page.getByText(/Replay, \d{3} in/).waitFor();
  });
  await step("test an API", async () => {
    await page.getByRole("link", { name: "Tester" }).click();
    await page.getByLabel("URL", { exact: true }).fill("https://www.cloudflare.com/cdn-cgi/trace");
    await page.getByRole("button", { name: "Send request" }).click();
    await page.getByText("Pass").first().waitFor();
  });
  await step("start a monitor", async () => {
    await page.getByRole("button", { name: "Save as a monitor" }).click();
    await page.getByLabel("Name", { exact: true }).fill("Live check");
    await page.getByRole("button", { name: "Create monitor" }).click();
    await page.getByRole("button", { name: "Check now" }).waitFor();
    await page.getByText("Up.").waitFor();
  });
  assert.deepEqual(problems, [], "The browser reported errors");
} catch (error) {
  console.error(`Page: ${page.url()}\n${(await page.locator("body").innerText().catch(() => "")).slice(0, 1500)}\n${problems.join("\n")}`);
  throw error;
} finally {
  if (key) {
    const { status } = await fetch(`${address}/api/v1/workspace`, { method: "DELETE", headers: { authorization: `Bearer ${key}` } });
    console.log(status === 204 ? "ok  delete the workspace" : `The workspace was not deleted (${status})`);
  }
  await browser.close();
}
