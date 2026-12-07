import { chromium, expect, webkit } from "@playwright/test";
import { fileURLToPath } from "node:url";

const port = 30_000 + Math.floor(Math.random() * 10_000);
const url = process.env.SELECT_TEST_URL ?? `http://127.0.0.1:${port}/ui`;
const server = process.env.SELECT_TEST_URL ? null : Bun.spawn(
  ["bun", "--bun", "vite", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
  { cwd: fileURLToPath(new URL("..", import.meta.url)), stdout: "ignore", stderr: "ignore" },
);

try {
  if (server) {
    let ready = false;
    for (let i = 0; i < 120; i++) {
      ready = await fetch(url).then((res) => res.ok).catch(() => false);
      if (ready) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!ready) throw new Error(`Dev server did not start at ${url}`);
  }

  for (const [name, engine] of [["Chromium", chromium], ["WebKit", webkit]] as const) {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage();
      await page.goto(url);
      await expect(page.locator("#gallery-hydrated")).toHaveText("ready");
      const form = page.locator("#gallery-select-field-form");
      const select = form.locator("select[name=choice]");
      const trigger = form.locator("button#gallery_choice");
      await expect(trigger).toHaveCount(1);
      if (await form.locator("label").evaluate((el: HTMLLabelElement) => el.control?.tagName) !== "BUTTON") throw new Error("Label does not target the visible trigger");
      await trigger.click();
      await page.locator('li[role="option"][data-key="Writing"]').click();
      await expect(trigger).toContainText("Writing");
      await expect(select).toHaveValue("Writing");
      await form.getByRole("button", { name: "Submit selection" }).click();
      await expect(page.locator("#gallery-select-field-result")).toHaveText("Writing");
      await form.evaluate((el: HTMLFormElement) => el.reset());
      await expect(select).toHaveValue("Landing");

      const late = page.locator("#gallery-late-select-form");
      const lateSelect = late.locator("select[name=late_choice]");
      const lateTrigger = late.locator('button[aria-haspopup="listbox"]');
      await expect(lateSelect).toHaveValue("");
      if (await lateSelect.evaluate((el: HTMLSelectElement) => el.checkValidity())) throw new Error("Empty required choice was valid");
      await late.getByRole("button", { name: "Load choices" }).click();
      await expect(lateSelect).toHaveValue("Writing");
      if (!(await lateSelect.evaluate((el: HTMLSelectElement) => el.checkValidity()))) throw new Error("Loaded required choice was invalid");
      await lateTrigger.click();
      await page.locator('li[role="option"][data-key="Landing"]').click();
      await late.getByRole("button", { name: "Unload choices" }).click();
      await late.getByRole("button", { name: "Load choices" }).click();
      await expect(lateSelect).toHaveValue("Landing");
      await late.evaluate((el: HTMLFormElement) => el.reset());
      await expect(lateSelect).toHaveValue("Writing");
      await late.getByRole("button", { name: "Unload choices" }).click();
      await late.getByRole("button", { name: "Load choices" }).click();
      await expect(lateSelect).toHaveValue("Writing");

      const controlled = page.getByRole("button", { name: "Controlled selection" });
      await controlled.click();
      await page.locator('li[role="option"][data-key="Writing"]').click();
      await expect(page.locator("#gallery-controlled-result")).toHaveText("Writing");
      console.log(`SelectField ${name}: OK`);
    } finally {
      await browser.close();
    }
  }
} finally {
  server?.kill();
}
