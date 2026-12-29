// 验证行程文案修复在写入、推进批准和重提前拒绝改变方案事实的模型返回。
import test from "node:test";
import assert from "node:assert/strict";
import { runItineraryReviewWithCopyRepair } from "../../src/main/automation/automation.main/itinerary-review-copy-repair.js";
import { applySensitiveItineraryRewrite, fillItineraryWithSensitiveRewrite } from "../../src/main/automation/automation.main/itinerary-sensitive-rewrite.js";
import { runTrafficItineraryCopyRepair } from "../../src/main/automation/ctrip/traffic-line/itinerary-copy-repair.js";
import { ItineraryCopyReplanningError } from "../../src/main/automation/automation.main/itinerary-copy-safety.js";
import type { AutomationRunContext } from "../../src/main/automation/automation.main/automation.main.context.js";

const replanning = (error: unknown) => error instanceof ItineraryCopyReplanningError && error.writeDispatched === false;
const title = "成都-游览杜甫草堂(极致风光)【含门票】";
const path = "/itinerary/0/title";
const patch = (path: string, value: string) => ({ op: "replace" as const, path, value });
const response = (...changes: ReturnType<typeof patch>[]) => ({ patch: changes, reply: "", questions: [], researchTasks: [] });

for (const preemptive of [true, false]) {
  test(`${preemptive ? "已学习的词" : "只读审查驳回"}不能授权模型在天标题添加午餐`, async () => {
    const product = { itinerary: [{ title, spots: [{ name: "杜甫草堂", poiId: 123 }] }] };
    const trace: string[] = [];
    const ctx = {
      db: {
        listRejectedItineraryWords: () => preemptive ? ["极致"] : [],
        recordCopyFeedback: () => trace.push("learn"),
      },
      itineraryCopyRewriter: async () => response(patch(path, "成都-游览杜甫草堂【含门票及午餐】")),
    } as unknown as AutomationRunContext;
    await assert.rejects(runItineraryReviewWithCopyRepair({
      ctx, localProductId: "local", product, log() {},
      submitReview: async () => {
        trace.push("review");
        if (!preemptive && trace.length === 1) {
          throw Object.assign(new Error("非法关键词：极致"), { itineraryReviewValidationOnly: true });
        }
      },
      saveDraft: async () => trace.push("save"),
      persist: () => trace.push("advanceApproval"),
    }), replanning);
    assert.deepEqual(trace, preemptive ? [] : ["review"]);
    assert.equal(product.itinerary[0].title, title);
  });
}

test("同批合法清理和夜骑改为漫步必须整批拒绝", () => {
  const product = { itinerary: [{ spots: [
    { name: "镇邦美食街", description: "晚餐打卡镇邦美食街，体验夜骑楼风情。" },
    { name: "自由活动", description: "夜骑街区体验" },
  ] }] };
  const before = structuredClone(product);
  assert.throws(() => applySensitiveItineraryRewrite(product, response(
    patch("/itinerary/0/spots/0/description", "晚餐打卡镇邦美食街，体验骑楼街区风情。"),
    patch("/itinerary/0/spots/1/description", "晚间街区漫步体验"),
  ), ["夜骑"]), replanning);
  assert.deepEqual(product, before);
});

test("含项、否定、官方地点、服务、时间及未点名的字词均不能顺带清理", () => {
  for (const [before, after, word] of [
    ["含门票", "门票", "含"],
    ["【含极致风光】", "【含风光】", "极致"],
    ["安排夜骑楼梯。", "安排骑楼街区梯。", "夜骑"],
    ["不含餐", "含餐", "不"],
    ["游览极致风光公园", "游览风光公园", "极致"],
    ["观赏极致风光", "观赏风光，赠送旅拍", "极致"],
    ["19时观赏极致风光", "20时观赏风光", "极致"],
    ["极致风光和绝美景色", "风光和景色", "极致"],
    ["含旅游意外险和晚餐", "含晚餐", "旅游意外险"],
  ] as const) {
    const product = { itinerary: [{ mealDescriptions: [before], spots: [{ poiName: "极致风光公园" }] }] };
    const changes = response(patch("/itinerary/0/mealDescriptions/0", after));
    assert.throws(() => applySensitiveItineraryRewrite(product, changes, [word]), replanning);
    assert.equal(product.itinerary[0].mealDescriptions[0], before);
  }
});

test("天标题只能清理括号拓展中命中的宣传词，保留前缀、节点和含项", () => {
  const product = { itinerary: [{ title: "【出发地-成都】" + title }] };
  const cleaned = product.itinerary[0].title.replace("极致", "");
  applySensitiveItineraryRewrite(product, response(patch(path, cleaned)), ["极致"]);
  assert.equal(product.itinerary[0].title, cleaned);
  for (const title of ["成都-极致风光【含门票】", "成都-游览草堂【含极致风光门票】", "成都-游览草堂【含(极致风光)门票】"]) {
    assert.throws(() => applySensitiveItineraryRewrite({ itinerary: [{ title }] },
      response(patch(path, title.replace("极致", ""))), ["极致"]), replanning);
  }
});

test("草稿驳回时删掉药浴含项必须退回规划，写入不明或非校验失败不得触发修复", async () => {
  const rejection = "VBK 行程草稿校验(saveType=2)失败（Ack=Failure）：非法关键词：药浴";
  for (const error of [
    new Error(rejection), Object.assign(new Error(rejection), { uncertainWrite: true }),
    new Error("VBK 行程关联保存失败（Ack=Failure）：非法关键词：药浴"),
  ]) {
    const product = { itinerary: [{ activities: [{ detail: "体验太白山唐镇南山温泉，含室外汤池与药浴。" }] }] };
    const before = structuredClone(product);
    const trace: string[] = [];
    const rejected = error.message === rejection && !("uncertainWrite" in error);
    await assert.rejects(fillItineraryWithSensitiveRewrite({
      ctx: { itineraryCopyRewriter: async () => {
        trace.push("rewrite");
        return response(patch("/itinerary/0/activities/0/detail", "体验太白山唐镇南山温泉室外汤池。"));
      } },
      product, localProductId: "local", log() {},
      executeItinerary: async () => { trace.push("execute"); throw error; },
      dbUpdate: () => trace.push("update"),
    }), rejected ? replanning : (received: unknown) => received === error);
    assert.deepEqual(trace, rejected ? ["execute", "rewrite"] : ["execute"]);
    assert.deepEqual(product, before);
  }
});

test("子产品不能改接待标准、增加赠品或在标题增补含项后重试", async () => {
  for (const [key, before, after, word] of [
    ["subDesc", "含国宾接待标准说明", "含高规格接待说明", "国宾"],
    ["dailyDescription", title, "成都-游览杜甫草堂(风光)【含门票及午餐】", "极致"],
    ["specialGift", "赠送极致风光明信片", "赠送风光明信片和接机服务", "极致"],
    ["specialGift", "极致风光", "风光", "极致"],
  ] as const) {
    const day = key === "specialGift" ? { tourDailyInfos: [{ specialGift: before }] } : { [key]: before };
    const detail = { tourDailyDescriptions: [day] };
    const original = structuredClone(detail);
    const trace: string[] = [];
    await assert.rejects(runTrafficItineraryCopyRepair({
      detail,
      repair: {
        rewrite: async ({ targets }) => response(patch(targets[0]!.path, after)),
        onRepaired: () => trace.push("repaired"),
      },
      execute: async () => {
        trace.push("review");
        if (trace.length === 1) throw new Error(`校验子产品行程交通失败（Ack=Failure）：非法关键词：${word}`);
      },
    }), replanning);
    assert.deepEqual(trace, ["review"]);
    assert.deepEqual(detail, original);
  }
});
