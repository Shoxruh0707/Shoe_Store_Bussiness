const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createApp } = require("../../server");
const { withApp } = require("../support/http");

test("LAN mode serves only the configured APK as an attachment", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ombor-lan-"));
  try {
    const apk = path.join(dir, "release.apk");
    fs.writeFileSync(apk, "apk fixture");
    const make = config => createApp({ pool: {}, config, uploads: { rootDir: dir, tempDir: dir } });
    await withApp(make({ NODE_ENV: "development", OMBOR_LAN_APK: apk }), async origin => {
      const page = await fetch(origin);
      assert.equal(page.status, 200);
      assert.match(await page.text(), /href="\/download\/ombor-wifi.apk"/);
      const response = await fetch(origin + "/download/ombor-wifi.apk");
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-disposition"), /attachment.*Ombor-WiFi.apk/i);
      assert.equal(await response.text(), "apk fixture");
      assert.equal((await fetch(origin + "/download/other.apk")).status, 404);
      assert.equal((await fetch(origin + "/api/auth/me")).status, 401);
    });
    await withApp(make({ NODE_ENV: "production", OMBOR_LAN_APK: apk }), async origin => {
      assert.equal((await fetch(origin + "/download/ombor-wifi.apk")).status, 404);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
