/** Drives the real app against a temporary library and a fake Studio folder. */
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { _electron } from "playwright-core";
import electronPath from "electron";
import { MOTION, sample } from "./sample.ts";

const launch = (data: string, studio: string) => _electron.launch({
  executablePath: electronPath as unknown as string, args: ["."], timeout: 15_000,
  env: { ...process.env, XTPROXY_DATA: data, XTPROXY_STUDIO: studio } as Record<string, string>,
});

test("capture, search, edit, drop, restart", { timeout: 55_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "xtproxy-app-"));
  const data = join(root, "data"), serial = join(root, "studio", "GS006", "serial");
  await mkdir(serial, { recursive: true });
  // Optionally use a real job, for screenshots.
  const real = process.env.XTPROXY_SAMPLE;
  const shots = process.env.XTPROXY_SHOTS;

  let app = await launch(data, join(root, "studio"));
  try {
    let page = await app.firstWindow();
    page.setDefaultTimeout(8000);
    const problems: string[] = [];
    page.on("pageerror", (e) => problems.push(e.message));
    page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
    await page.getByText("No jobs yet").waitFor();
    if (shots) await page.screenshot({ path: join(shots, "empty.png") });

    // Studio sends a job.
    if (real) await cp(real, join(serial, "xtool.xf"));
    else await writeFile(join(serial, "xtool.xf"), sample());
    const card = page.locator(".card");
    await card.first().waitFor();
    assert.match(await card.first().innerText(), /Untitled 2026-/);

    // A second job is dropped on the window, along with a bad file.
    const drop = (name: string, bytes: number[]) => page.evaluate(([n, b]) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(b as number[])], n as string));
      window.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, cancelable: true }));
    }, [name, bytes] as const);
    await drop("Other job.xf", [...sample(MOTION.replace("S350", "S500"))]);
    await page.locator(".card", { hasText: "Other job" }).waitFor();
    await drop("notes.txt", [104, 105]);
    await page.getByText("Couldn't import notes.txt").waitFor();
    assert.equal(await card.count(), 2);

    // Rename and annotate, switching away immediately so the save must not be lost.
    await page.locator(".card", { hasText: "Untitled" }).click();
    await page.locator("#name").fill("Slate coaster");
    await page.getByLabel("Material").fill("Slate");
    await page.getByLabel("Tags, separated by commas").fill("gift, coaster");
    await page.locator(".card", { hasText: "Other job" }).click();
    await page.locator(".card", { hasText: "Slate coaster" }).click();
    assert.equal(await page.getByLabel("Tags, separated by commas").inputValue(), "gift, coaster");

    // The laser path is really drawn.
    await page.waitForFunction(() => {
      const c = document.querySelector("canvas")!;
      return c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 0);
    });
    if (shots) {
      await page.screenshot({ path: join(shots, "light.png") });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.screenshot({ path: join(shots, "dark.png") });
    }

    await page.getByLabel("Search jobs").fill("GIFT slate");
    assert.equal(await card.count(), 1);
    await page.getByLabel("Search jobs").fill("zebra");
    await page.getByText("No matches").waitFor();
    assert.deepEqual(problems, []);

    // An edit made just before quitting is kept.
    await page.getByLabel("Placement or jig").fill("Corner jig");
    // Edits survive a restart, and the same Studio file isn't captured twice.
    await app.close();
    app = await launch(data, join(root, "studio"));
    page = await app.firstWindow();
    await page.locator(".card", { hasText: "Slate coaster" }).waitFor();
    await page.locator(".card", { hasText: "Slate coaster" }).click();
    assert.equal(await page.getByLabel("Placement or jig").inputValue(), "Corner jig");
    await page.waitForTimeout(3500);
    assert.equal(await page.locator(".card").count(), 2);
    assert.equal((await readdir(join(data, "library"))).length, 2);
  } finally {
    await app.close().catch(() => {});
  }
});
