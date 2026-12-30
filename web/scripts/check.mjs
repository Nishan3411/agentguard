// Checks a running gateway in a real browser: errors on every page, overflow at
// every supported size, accessibility rules in both themes, and the main tasks.
//   BASE=http://127.0.0.1:7450 ADMIN_PASSWORD=... VIEWER_PASSWORD=... npm run check
// It decides two waiting requests and changes policies and permissions. Use a
// fresh demo (python -m demo.history), never a gateway that guards anything.
import { AxeBuilder } from "@axe-core/playwright";
import { chromium } from "@playwright/test";

const base = process.env.BASE ?? "http://127.0.0.1:7450", problems = [];
const sizes = [[1920, 1080], [1728, 1117], [1512, 982], [1440, 900], [1366, 768], [1280, 800], [1024, 768], [768, 1024], [430, 932], [390, 844], [375, 812]];
const browser = await chromium.launch();
const signIn = async (name, password) => {
  const c = await browser.newContext(), p = await c.newPage();
  await p.goto(`${base}/login/`);
  await p.getByLabel("Username").fill(name);
  await p.getByLabel("Password").fill(password ?? "");
  await p.getByRole("button", { name: "Sign in" }).click();
  await p.locator(".shell").waitFor({ timeout: 15000 });
  const state = await c.storageState();
  await c.close();
  return state;
};
const admin = await signIn("admin", process.env.ADMIN_PASSWORD);
const viewer = process.env.VIEWER_PASSWORD ? await signIn("viewer", process.env.VIEWER_PASSWORD) : null;

const settle = (page) => page.waitForFunction(() => document.querySelector("h1") && !document.querySelector(".skeleton, .gate"), null, { timeout: 15000 });
const open = async (path, options = {}) => {
  const c = await browser.newContext({ storageState: admin, viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", ...options }), page = await c.newPage();
  page.on("pageerror", (e) => problems.push(`${path}: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/ 4\d\d /.test(m.text())) problems.push(`${path}: ${m.text()}`); });
  await page.goto(base + path);
  await settle(page).catch(() => problems.push(`${path}: still loading after 15 seconds`));
  return page;
};
const axe = async (page, where) => {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  for (const v of violations) problems.push(`${where}: ${v.id}, ${v.help}: ${v.nodes.slice(0, 3).map((n) => `${n.target.join(" ")} ${n.any[0]?.message ?? ""}`).join(" | ")}`);
};

const pages = ["/", "/activity/", "/risk/", "/approvals/", "/policies/", "/permissions/", "/agents/", "/tools/", "/replay/", "/audit/", "/sensitive/", "/sdk/", "/integrations/", "/users/", "/tools/?tool=email.send", "/nowhere/"];
const queue = [...pages];
const looks = Array.from({ length: 5 }, async () => {
  for (let path = queue.shift(); path; path = queue.shift()) {
    if (path === "/nowhere/") continue; // answers 404 on purpose; its look is the shell's
    const page = await open(path);
    await axe(page, path);
    await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
    await axe(page, `${path} light`);
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(80);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (over > 0) problems.push(`${path} at ${width}: ${over}px too wide`);
    }
    await axe(page, `${path} phone`);
    await page.context().close();
  }
});
await Promise.all(looks);

let done = 0;
const step = async (name, f) => { try { await f(); done++; } catch (e) { problems.push(`${name}: ${e.message.split("\n").slice(0, 4).join(" ")}`); } };
const toast = (p, text) => p.locator(".toasts > div", { hasText: text }).last();
const undo = async (p, text) => { await toast(p, text).getByRole("button", { name: "Undo" }).click(); await toast(p, "Undone.").waitFor(); };

/* One page per group, so that the groups can run at the same time. Everything that writes a policy is in one group. */
const watch = async () => {
  const p = await open("/");
  await step("boundary by keyboard", async () => {
    await p.locator(".boundary svg path").first().waitFor();
    await p.locator(".boundary").focus();
    await p.keyboard.press("End");
    await p.keyboard.press("ArrowLeft");
    await p.locator(".tip").waitFor();
    await p.keyboard.press("Enter");
    await p.locator(".drawer .gates").waitFor();
    await axe(p, "action drawer");
    await p.keyboard.press("Escape");
    await p.locator(".drawer").waitFor({ state: "detached" });
  });
  await step("filter, saved view, export, row menu", async () => {
    await p.goto(`${base}/activity/`);
    await p.getByRole("group", { name: "Outcome" }).getByRole("button", { name: "Refused" }).click();
    await p.getByPlaceholder("Tool, reason or argument").fill("shell");
    await p.waitForFunction(() => location.search.includes("q=shell") && [...document.querySelectorAll(".actions tbody tr")].every((r) => r.textContent.includes("shell.exec")));
    await p.getByRole("button", { name: "Save this view" }).click();
    await p.getByLabel("Name of the view").fill("Shell attempts");
    await p.getByRole("button", { name: "Save", exact: true }).click();
    const [file] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Export CSV" }).click()]);
    if (!file.suggestedFilename().endsWith(".csv")) throw new Error("no CSV");
    await p.getByRole("button", { name: "Clear" }).click();
    await p.waitForFunction(() => !location.search && document.querySelectorAll(".actions tbody tr").length > 20);
    await p.getByRole("button", { name: "Shell attempts", exact: true }).click();
    await p.waitForFunction(() => location.search.includes("decision=deny"));
    await p.locator(".actions tbody tr").first().click({ button: "right" });
    await p.getByRole("menuitem", { name: "Replay the session" }).click();
    await p.getByRole("heading", { level: 1, name: "Action replay" }).waitFor();
  });
  await step("replay plays and another policy decides", async () => {
    await p.locator(".track button").first().waitFor();
    await p.locator(".track button").first().click();
    await p.getByRole("button", { name: "Play" }).click();
    await p.waitForFunction(() => document.querySelectorAll(".track li[data-past]").length > 1, null, { timeout: 6000 });
    await p.locator("label", { hasText: /^Policy/ }).locator("select").selectOption("1");
    await p.getByRole("button", { name: "Decide again" }).click();
    await p.locator(".now").first().waitFor();
  });
  await step("palette", async () => {
    await p.keyboard.press("ControlOrMeta+k");
    await p.getByRole("combobox", { name: /Search pages/ }).fill("audit");
    await p.keyboard.press("Enter");
    await p.getByRole("heading", { level: 1, name: "Audit trail" }).waitFor();
    await p.getByRole("button", { name: "Check the chain" }).click();
    await p.getByText(/entries are intact/).waitFor();
  });
  await step("a text is checked", async () => {
    await p.goto(`${base}/sensitive/`);
    await p.getByRole("button", { name: "Check", exact: true }).click();
    await p.locator(".json", { hasText: "****1111" }).waitFor();
    await p.locator("td .link").first().click();
    await undo(p, "no longer marked");
  });
};
const decide = async () => {
  const p = await open("/approvals/");
  await step("approve, nothing picked next, reject", async () => {
    const waiting = await p.locator(".queue button").count();
    if (waiting < 2) throw new Error("needs two waiting requests; write a fresh demo");
    await p.getByLabel(/Note for the record/).fill("Checked against the invoice");
    await p.getByRole("button", { name: "Approve once" }).click();
    await p.getByText("Choose the next request").waitFor();
    if (await p.getByRole("button", { name: "Approve once" }).count()) throw new Error("another request was picked by itself");
    await p.locator(".queue button").first().click();
    await p.getByRole("button", { name: "Reject" }).click();
    await p.getByText(/^Rejected:/).waitFor();
    await p.waitForFunction((n) => document.querySelectorAll(".queue button").length === n, waiting - 2);
  });
  await step("permission: change and undo", async () => {
    await p.goto(`${base}/permissions/`);
    await p.locator(".matrix td button").first().click();
    await p.getByLabel("At most per minute").fill("7");
    await axe(p, "permission form");
    await p.getByRole("button", { name: "Save permission" }).click();
    await p.locator(".matrix td", { hasText: "7 a minute" }).first().waitFor();
    await undo(p, "saved");
    await p.waitForFunction(() => ![...document.querySelectorAll(".matrix em")].some((e) => e.textContent === "policy, 7 a minute"));
  });
  await step("agent: register, permit, disable, enable", async () => {
    await p.goto(`${base}/agents/`);
    await p.getByRole("button", { name: "Register agent" }).click();
    const name = `check-${Date.now() % 1e6}`;
    await p.getByLabel(/^Name/).fill(name);
    await p.locator("dialog").getByRole("button", { name: "Register agent" }).click();
    await p.locator(".secret", { hasText: "ag_" }).waitFor();
    await p.getByRole("button", { name: "Done" }).click();
    await p.getByRole("heading", { level: 2, name }).waitFor();
    await p.getByRole("button", { name: "Add permission" }).click();
    await p.getByRole("button", { name: "Save permission" }).click();
    await p.locator(".grants code", { hasText: "email.send" }).waitFor();
    await p.getByRole("button", { name: "Disable" }).click();
    await p.getByRole("button", { name: "Disable agent" }).click();
    await undo(p, "is disabled");
    await p.getByRole("button", { name: "Disable" }).waitFor();
  });
  await step("lockdown", async () => {
    await p.goto(base);
    await p.getByRole("button", { name: "Start lockdown" }).click();
    await p.locator("dialog").getByRole("button", { name: "Start lockdown" }).click();
    await p.locator(".banner").getByRole("button", { name: "End lockdown" }).click();
    await p.locator(".banner").waitFor({ state: "detached" });
  });
};
const policy = async () => {
  const p = await open("/policies/"), rule = (id) => p.locator(".rule-head", { hasText: id }), ends = (e) => p.locator(`.plane > svg g.${e}`);
  await p.locator(".rule-head").first().waitFor();
  const denies = await ends("deny").count();
  await step("a rule changes by form, and undo", async () => {
    await rule("hold-injection-risk").click();
    await p.getByRole("radio", { name: "Refused" }).check();
    if (!(await p.evaluate(() => document.activeElement?.matches("input[type=radio]")))) throw new Error("the form lost the keyboard focus");
    await p.waitForFunction((n) => document.querySelectorAll(".plane > svg g.deny").length === n, denies + 1);
    await axe(p, "rule form");
    await p.locator("h1").click();
    await p.keyboard.press("ControlOrMeta+z");
    await p.waitForFunction((n) => document.querySelectorAll(".plane > svg g.deny").length === n, denies);
  });
  await step("a rule changes by dragging", async () => {
    await p.locator(".graph").evaluate((g) => g.scrollTo(0, 0));
    const from = await p.locator(".port.deny").first().boundingBox(), to = await p.locator(".end.require_approval").boundingBox();
    await p.mouse.move(from.x + 12, from.y + 12);
    await p.mouse.down();
    await p.mouse.move(to.x + 40, to.y + 30, { steps: 6 });
    await p.mouse.up();
    await p.waitForFunction((n) => document.querySelectorAll(".plane > svg g.deny").length === n, denies - 1);
    await p.getByRole("button", { name: "Undo" }).click();
    await p.waitForFunction((n) => document.querySelectorAll(".plane > svg g.deny").length === n, denies);
  });
  await step("a test lights the path", async () => {
    await p.getByRole("tab", { name: "Test an action" }).click();
    await p.getByRole("button", { name: "Test", exact: true }).click();
    await p.locator(".end.require_approval[data-hit]").waitFor();
    await p.locator('.plane > svg g[data-win] .last[data-s="yes"]').waitFor({ state: "attached" });
    await axe(p, "tested graph");
  });
  await step("a new rule is saved, activated and taken back", async () => {
    await p.getByRole("button", { name: "Add rule" }).click();
    await rule("new-rule").waitFor();
    await p.getByLabel("Rule name").fill("hold-web-fetch");
    await p.getByLabel("Rule name").press("Enter");
    await rule("hold-web-fetch").waitFor();
    await p.getByLabel(/^Tools/).fill("web.fetch");
    await p.getByLabel(/^Tools/).press("Enter");
    await p.locator(".rule-head", { hasText: "web.fetch" }).first().waitFor();
    await p.reload(); // an unsaved draft survives
    await rule("hold-web-fetch").waitFor();
    await p.getByRole("tab", { name: "Compare with the past" }).click();
    await p.getByRole("button", { name: "Decide past actions again" }).click();
    await p.getByText(/of the last \d+ actions would be decided differently/).waitFor();
    await p.getByRole("button", { name: "Save and activate" }).click();
    await p.locator(".changes", { hasText: "hold-web-fetch" }).waitFor();
    await p.getByLabel(/What changed/).fill("Ask before reading the web");
    await p.locator("dialog").getByRole("button", { name: "Save and activate" }).click();
    await undo(p, "saved and active");
    await p.getByRole("button", { name: /Activate version/ }).waitFor();
  });
  await step("text with a mistake is explained", async () => {
    await p.getByRole("button", { name: "Text", exact: true }).click();
    const text = p.getByLabel("Policy text"), was = await text.inputValue();
    await text.fill(was.replace("effect: deny", "effect: maybe"));
    await p.locator(".builder .error").waitFor();
    if (await p.getByRole("button", { name: "Save draft" }).isEnabled()) throw new Error("a broken policy can be saved");
    await p.getByRole("button", { name: "Discard" }).click();
    await p.locator(".builder .error").waitFor({ state: "detached" });
    await p.getByRole("button", { name: "List", exact: true }).click();
    await p.locator(".rules > li").first().waitFor();
    await axe(p, "rule list");
  });
};
const read = async () => {
  if (!viewer) return;
  const p = await open("/approvals/", { storageState: viewer });
  await step("a viewer can read and not decide", async () => {
    await p.locator(".reading, .empty").first().waitFor();
    if (await p.getByRole("button", { name: /Approve|Reject/ }).count()) throw new Error("a viewer sees the decision buttons");
    await p.goto(`${base}/policies/`);
    await p.locator(".rule-head").first().click();
    if (await p.getByLabel("Rule name").isEnabled()) throw new Error("a viewer can edit a rule");
    const status = await p.evaluate(async () => (await fetch("/api/lockdown", { method: "POST", headers: { "Content-Type": "application/json", "X-AgentGuard": "1" }, body: '{"on":true}' })).status);
    if (status !== 403) throw new Error(`the gateway answered ${status} to a viewer`);
    for (const path of ["/permissions/", "/users/", "/agents/"]) { await p.goto(base + path); await settle(p); await axe(p, `${path} viewer`); }
  });
};
await read(); // before the requests are decided
await Promise.all([watch(), decide(), policy()]);
await browser.close();
console.log(problems.length ? [...new Set(problems)].join("\n") : `${pages.length - 1} pages at ${sizes.length} sizes, both themes, accessibility rules and ${done} tasks: no problems.`);
process.exit(problems.length ? 1 : 0);
