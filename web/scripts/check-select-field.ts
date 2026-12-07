import { chromium, expect, webkit } from "@playwright/test";
import { fileURLToPath } from "node:url";

const port = 30_000 + Math.floor(Math.random() * 10_000);
const url = process.env.SELECT_TEST_URL ?? `http://127.0.0.1:${port}/ui`;
const server = process.env.SELECT_TEST_URL ? null : Bun.spawn(
  ["bun", "--bun", "vite", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
  // detached: vite's esbuild workers must die with the group, not just the child.
  { cwd: fileURLToPath(new URL("..", import.meta.url)), stdout: "ignore", stderr: "pipe", detached: true },
);

try {
  if (server) {
    let ready = false;
    for (let i = 0; i < 120; i++) {
      ready = await fetch(url).then((res) => res.ok).catch(() => false);
      if (ready) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!ready) throw new Error(`Dev server did not start at ${url}:\n${await new Response(server.stderr).text()}`);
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
      // Required must stay in force: before any choice the whole form must be
      // invalid, or the required-strip above would be a vacuous fix.
      if (await late.evaluate((el: HTMLFormElement) => el.checkValidity())) throw new Error("Required form was valid before any choice");
      await late.getByRole("button", { name: "Load choices" }).click();
      await expect(lateSelect).toHaveValue("Writing");
      if (!(await lateSelect.evaluate((el: HTMLSelectElement) => el.checkValidity()))) throw new Error("Loaded required choice was invalid");
      await lateTrigger.click();
      await page.locator('li[role="option"][data-key="Landing"]').click();
      await late.getByRole("button", { name: "Unload choices" }).click();
      await late.getByRole("button", { name: "Load choices" }).click();
      await expect(lateSelect).toHaveValue("Landing");
      // Kobalte's hidden autofill <input type=text required> must not leave the
      // whole form invalid after a choice (native "Please fill out this field.").
      if (!(await late.evaluate((el: HTMLFormElement) => el.checkValidity()))) throw new Error("Required form still invalid after choice");
      await late.evaluate((el: HTMLFormElement) => el.reset());
      await expect(lateSelect).toHaveValue("Writing");
      await late.getByRole("button", { name: "Unload choices" }).click();
      await late.getByRole("button", { name: "Load choices" }).click();
      await expect(lateSelect).toHaveValue("Writing");

      const controlled = page.getByRole("button", { name: "Controlled selection" });
      await controlled.click();
      await page.locator('li[role="option"][data-key="Writing"]').click();
      await expect(page.locator("#gallery-controlled-result")).toHaveText("Writing");

      // External value change without onChange (dialog save → header select).
      await page.getByRole("button", { name: "Save externally" }).click();
      await expect(page.locator("#gallery-external-value-form select[name=external_choice]")).toHaveValue("Careers");
      console.log(`SelectField ${name}: OK`);
    } finally {
      await browser.close();
    }
  }
} finally {
  if (server) {
    try { process.kill(-server.pid, "SIGTERM"); } catch { server.kill(); }
    await server.exited;
  }
}
