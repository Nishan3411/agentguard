import { expect } from "@playwright/test";

export const pages = ["/", "/docs/", "/threats/"];

/** Loosen the policy and watch a mail slip out, break an approval, walk the wall of attempts. */
export async function task(page) {
  const verdict = page.locator(".verdict");
  await page.locator(".wants label", { hasText: /confidential|forecast/i }).first().click();
  await expect(verdict).toHaveAttribute("data-d", "require_approval");
  for (let i = 0; i < 9 && (await verdict.getAttribute("data-d")) !== "allow"; i++) {
    const rule = await verdict.locator("code").first().textContent();
    await page.locator(".rules label", { hasText: rule }).click();
  }
  await expect(verdict).toHaveAttribute("data-d", "allow");
  await page.getByRole("button", { name: "Switch all rules on" }).click();
  await expect(verdict).toHaveAttribute("data-d", "require_approval");

  const seal = page.locator(".seal"), send = seal.getByRole("button", { name: "Send it as the agent" });
  const subject = seal.getByLabel("Subject"), was = await subject.inputValue();
  await expect(seal).toContainText("Matches the approval.");
  await subject.fill(`${was}!`);
  await expect(seal).toContainText("Does not match");
  await send.click();
  await expect(seal.locator(".outcome")).toContainText("not the mail that was approved");
  await seal.getByRole("button", { name: "Start over" }).click();
  await send.click();
  await expect(seal.locator(".outcome")).toContainText("Sent, in this simulation");
  await send.click();
  await expect(seal.locator(".outcome")).toContainText("already been used");

  const first = page.locator(".hexes button").first(), title = page.locator(".wall-detail h3"), before = await title.textContent();
  await first.focus();
  await page.keyboard.press("ArrowRight");
  await expect(title).not.toHaveText(before ?? "");
  await page.getByRole("tab", { name: "Python" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tabpanel")).toContainText("agentguard-sdk");
}
