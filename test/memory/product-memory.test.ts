// 验证产品的记忆管理、真实问答和规划提示不会混入其他账号、自动选项或旧授权。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { protocolHarness } from "../agent/core-protocol-fixture.js";
import { installElectronFixture, invoke } from "../ipc/electron-main-fixture.js";
import type { MainIpcContext } from "../../src/main/ipc/context.js";
import { VbkDatabase } from "../../src/main/infrastructure/database/database.js";
import { MemoryService } from "../../src/main/memory/memory-service.js";
import { agentPlannerContextForRun, agentTaskContext } from "../../src/main/agent/integration-context.js";
import { composePlanningUserMessage } from "../../src/main/planning/adapters/planning-prompt.js";
import type { UserMemory } from "../../src/shared/contracts.js";
import { dailyRouteSources } from "../../src/main/agent/daily-route-source.js";
import { resolveRouteLocations } from "../../src/main/planning/route-location-resolution.js";
import { numberedRouteConstraintError } from "../../src/main/planning/numbered-route-constraints.js";
import { hotelStayRequirement } from "../../src/shared/hotel-stay-requirement.js";
import { extractLockedConstraints } from "../../src/main/agent/prompt-helpers.js";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "vbk-memory-product-"));
  const db = new VbkDatabase(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const user = { id: 7 };
  const service = new MemoryService({ db, getOwnerUserId: () => user.id });
  const product = db.saveLocalProductState(db.buildProductSnapshot({
    destination: "成都", days: 2, productForm: "freeTravel", userIdea: "慢游成都",
  }), user.id, 1);
  return { service, db, user, id: product.id };
}

test("账号管理 IPC 跨产品查看、停用、恢复和删除，脱敏旧记录，换号后不能读写原账号偏好", async t => {
  installElectronFixture(t);
  const { registerMemoryIpc } = await import("../../src/main/ipc/memory-ipc.js");
  const { db, service, user, id } = fixture(t);
  registerMemoryIpc({ db, memoryService: service } as MainIpcContext);
  const list = () => invoke("memory:list", null, { includeInactive: true }) as Promise<UserMemory[]>;
  await invoke("memory:saveExplicit", id, { topic: "general", content: "本产品轻松" });
  await invoke("memory:saveExplicit", id, { scopeType: "global", topic: "copywriting", content: "保持精简" });
  db.saveUserMemory({ ownerUserId: user.id, kind: "explicit", topic: "general", content: "密码是示例" });
  const visible = await list();
  assert.equal(visible.length, 3);
  assert.equal(visible.filter(m => m.redacted).length, 1);
  assert.doesNotMatch(JSON.stringify(visible), /密码是示例/);
  assert.equal(service.promptContext()?.lines.length, 1);
  assert.equal(service.promptContext({ localProductId: id })?.lines.length, 2);
  const productMemory = visible.find(m => m.scopeType === "product")!;
  await invoke("memory:disable", null, productMemory.id);
  assert.equal(service.promptContext({ localProductId: id })?.lines.length, 1);
  await invoke("memory:update", null, productMemory.id, { status: "active" });
  assert.equal(service.promptContext({ localProductId: id })?.lines.length, 2);
  user.id++;
  assert.deepEqual(await list(), []);
  assert.equal(service.promptContext({ localProductId: id }), undefined);
  assert.equal(service.captureExplicitFromUserMessage("记住文案克制", { localProductId: id }), undefined);
  await assert.rejects(invoke("memory:disable", null, productMemory.id), /不存在/);
  await invoke("memory:delete", null, productMemory.id);
  user.id--;
  assert.equal(service.get(productMemory.id)?.status, "active");
  await invoke("memory:delete", null, productMemory.id);
  assert.equal((await list()).length, 2);
});

test("只有校验通过并持久化的自由输入能生成偏好，失效回复、选项和助手文案不进入记忆", async t => {
  const { service, id } = fixture(t);
  const { core, deps, saved, inputs } = protocolHarness([
    { toolCalls: [{ id: "ask", name: "ask_user", arguments: { questions: [
      { id: "name", label: "名称", kind: "text" },
      { id: "voice", label: "风格", kind: "single", options: [{ id: "记住选项编号", label: "记住选项标题" }] },
    ] } }] },
    { content: "记住助手的输出" },
  ]);
  deps.onUserTextSaved = (localProductId, text, sourceEventId) => {
    assert.ok(saved.get(localProductId)?.events.some(event => event.type === "user" && event.content.includes(text)));
    service.captureExplicitFromUserMessage(text, { localProductId, sourceEventId });
  };
  deps.contextFor = async (localProductId, query) => service.promptContext({ localProductId, query })!.lines.join("\n");
  await core.send(id, "记住以后文案要简明");
  await core.idle(id);
  const requestId = saved.get(id)!.pendingInput!.id;
  const answers = { name: "记住这个产品叫蜀道", voice: "记住选项编号" };
  await core.respond(id, { requestId: "stale", answers });
  await core.respond(id, { requestId, answers: { ...answers, voice: "unknown" } });
  assert.equal(service.list().length, 1);
  await core.respond(id, { requestId, answers });
  await core.idle(id);
  assert.match(inputs[0]![0]!.content, /全局偏好：以后文案要简明/);
  assert.match(inputs[1]![0]!.content, /产品偏好：这个产品叫蜀道/);
  assert.equal(service.list().length, 2);
  assert.equal(saved.get(id)?.pendingApproval, undefined);
  const productMemory = service.list({ scopeType: "product" })[0]!;
  assert.equal(service.evidence(productMemory.id)[0]?.sourceEventId, requestId);
});

test("逐日路线末尾的记忆请求不能拼进地名、住宿或编号路线，原文和明确要求仍保留", async t => {
  const { db, service, id } = fixture(t);
  const detail = db.getProduct(id)!;
  const basic = detail.product.basicInfo as { userIdea: string };
  const route = "1-成都---住都江堰\n2-都江堰---成都";
  const itinerary = [{ day: 1, title: "成都-住都江堰" }, { day: 2, title: "都江堰-成都" }];
  const queries = async (userIdea: string) => {
    const names: string[] = [];
    await resolveRouteLocations({ basicInfo: { userIdea }, itinerary }, async name => { names.push(name); return undefined; });
    return names;
  };
  for (const prefix of ["。记住", "，请记下", "\n请帮我记住"]) {
    const text = route + prefix + "这个产品文案要清楚。";
    basic.userIdea = text;
    assert.deepEqual(await queries(text), await queries(route));
    assert.deepEqual(dailyRouteSources(text), dailyRouteSources(route));
    assert.equal(hotelStayRequirement(detail.product, itinerary[1]!), undefined);
    assert.equal(numberedRouteConstraintError(detail, itinerary), undefined);
    assert.match(numberedRouteConstraintError(detail, [itinerary[0]!, { day: 2, title: "都江堰" }])!, /成都/);
    assert.equal(service.captureExplicitFromUserMessage(text, { localProductId: id })?.memory.content, "这个产品文案要清楚");
    assert.equal(basic.userIdea, text);
  }
  basic.userIdea = route + "。记住这个产品必须去武侯祠。";
  assert.ok(extractLockedConstraints(detail).pois.includes("武侯祠"));
  assert.deepEqual(await queries("D1：汉中送飞机/送高铁。记住这个产品语气平实。"), await queries("D1：汉中送飞机/送高铁"));
});

test("规划五模块与产品助手能看见偏好，不修改原始需求、锁定地点、就绪状态或审批", t => {
  const { db, service, id } = fixture(t);
  const before = db.getProduct(id)!;
  service.captureExplicitFromUserMessage("记住以后文案采用短句");
  service.captureExplicitFromUserMessage("记住这个产品的行程要轻松一些", { localProductId: id });
  const memory = service.promptContext({ localProductId: id });
  const context = agentPlannerContextForRun(db, id, "offline", "fixed", memory);
  const task = JSON.parse(agentTaskContext(db, id, memory));
  assert.equal(task.ready, false);
  assert.match(task.memoryPolicy, /不能代替核验/);
  assert.deepEqual(task.memoryContext.lines, memory?.lines);
  assert.equal(context.lockedConstraints?.meetingCity, "成都");
  assert.equal((context.currentProduct.basicInfo as Record<string, unknown>).userIdea, "慢游成都");
  for (const stage of ["skeleton", "basicInfo", "itinerary", "presentation", "commercial"] as const) {
    const prompt = composePlanningUserMessage({ stage, context });
    assert.match(prompt, /产品偏好：这个产品的行程要轻松一些/);
    assert.match(prompt, /全局偏好：以后文案采用短句/);
    assert.match(prompt, /不能代替核验、确认或授权/);
  }
  assert.deepEqual(db.getProduct(id)?.product, before.product);
  assert.equal(db.getAgentSnapshot(id)?.pendingApproval, undefined);
});
