// 用生产构建的静态依赖验证登录页与工作台首页的按需加载边界。
import assert from "node:assert/strict";
import test from "node:test";
import { build, normalizePath } from "vite";

test("登录前不加载工作台，智能体首页不预载其他页面、产品表单或 Markdown", async () => {
  const result = await build({ logLevel: "silent", build: { write: false } });
  assert.ok(!Array.isArray(result) && "output" in result, "需要读取桌面前端的单次构建产物");
  const chunks = result.output.filter(chunk => chunk.type === "chunk");
  const entry = chunks.find(chunk => chunk.isEntry);
  assert.ok(entry, "未找到桌面前端入口");

  function owner(path: string) {
    const chunk = chunks.find(item => item.moduleIds.some(id => normalizePath(id).endsWith("/src/renderer/app/" + path)));
    assert.ok(chunk, `构建产物缺少 ${path}，请核对页面入口`);
    return chunk.fileName;
  }

  function eagerFiles(fileName: string) {
    const files = new Set([fileName]);
    for (const file of files) {
      const chunk = chunks.find(item => item.fileName === file);
      assert.ok(chunk, `构建产物缺少静态依赖 ${file}`);
      for (const dependency of chunk.imports) files.add(dependency);
    }
    return files;
  }

  const login = eagerFiles(entry.fileName);
  const workspace = owner("views/AppView.tsx");
  assert.ok(!login.has(workspace), "工作台应在登录成功后加载，请检查认证入口的静态导入");

  const home = new Set([...login, ...eagerFiles(workspace), ...eagerFiles(owner("views/agent/AgentHome.tsx"))]);
  for (const path of [
    "views/products/index.tsx",
    "helpers/product-brief-form.tsx",
    "views/settings/index.tsx",
    "views/tasks/index.tsx",
    "views/operation-log/index.tsx",
    "views/workspace/review.tsx",
    "views/agent/AgentThreadView.tsx",
    "views/shared/message-markdown.tsx",
  ]) {
    assert.ok(!home.has(owner(path)), `${path} 在首页提前加载，请检查静态导入和公共模块的重导出`);
  }
});
