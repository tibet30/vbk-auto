// 隔离验证设置保存时旧密文清理的参数、时机与失败行为。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { MainIpcContext } from "../../src/main/ipc/context.js";
import { installElectronFixture, invoke } from "./electron-main-fixture.js";

test("主进程直接挂载双参数清理函数，禁止类型强转掩盖参数错位", () => {
  const main = readFileSync("src/main/main.ts", "utf8");
  const wiring = main.slice(main.indexOf("const context: MainIpcContext = {"));
  assert.match(wiring, /^\s*safeRemoveLegacyCiphertext,\s*$/m, "应直接提供 safeRemoveLegacyCiphertext(db, key)");
});

test("设置保存只在凭据替换成功后清理对应的历史记录", async t => {
  installElectronFixture(t);
  const { registerSettingsIpc } = await import("../../src/main/ipc/settings-ipc.js");
  const { safeRemoveLegacyCiphertext } = await import("../../src/main/main-runtime.js");
  const values = new Map([["minimaxApiKey", "old"], ["deepseekApiKey", "old"], ["aiProvider", "minimax"]]);
  const writes: string[] = [];
  let failStorage = true;
  registerSettingsIpc({
    safeRemoveLegacyCiphertext,
    db: {
      getSetting(key: string) { return values.get(key); },
      setSetting(key: string, value: string) {
        writes.push("set:" + key);
        values.set(key, value);
      },
      deleteSetting(key: string) {
        writes.push("delete:" + key);
        values.delete(key);
      },
    },
    aiKeyStore: {
      setKey(provider: string) {
        writes.push("store:" + provider);
        if (failStorage) throw new Error("模拟写入失败");
        return true;
      },
    },
    getSettings: () => ({ aiProvider: values.get("aiProvider") }),
  } as unknown as MainIpcContext);

  const input = { aiProvider: "deepseek", deepseekApiKey: "test-only" };
  await assert.rejects(invoke("settings:save", input), /模拟写入失败/);
  assert.deepEqual(writes, ["store:deepseek"]);
  assert.equal(values.get("aiProvider"), "minimax");
  assert.equal(values.get("deepseekApiKey"), "old");

  writes.length = 0;
  failStorage = false;
  assert.deepEqual(await invoke("settings:save", input), { aiProvider: "deepseek" });
  assert.deepEqual(writes, ["store:deepseek", "delete:deepseekApiKey", "set:aiProvider"]);
  assert.equal(values.has("deepseekApiKey"), false);
  assert.equal(values.get("minimaxApiKey"), "old");

  writes.length = 0;
  await invoke("settings:save", { aiProvider: "minimax" });
  await invoke("settings:save", { aiProvider: "minimax" });
  assert.deepEqual(writes, ["delete:minimaxApiKey", "set:aiProvider", "set:aiProvider"]);
  assert.equal(values.has("minimaxApiKey"), false);
});
