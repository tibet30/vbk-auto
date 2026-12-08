// 回归：境外产品省份写成「国家联邦」这类别称时，境外 POI 地域门仍按国家放行同国候选、挡住他国候选（e9df7445 卡在 poiResolution）。
import assert from "node:assert/strict";
import test from "node:test";
import { overseasCandidateMatchesContext } from "../../src/main/planning/overseas-poi-scope.js";

const candidate = { poiId: 1, poiName: "奥尔洪岛", country: "俄罗斯", province: "伊尔库茨克州", city: "奥尔洪", selectable: true, index: 0, textFields: [] } as never;

test("省份写成「俄罗斯」或「俄罗斯联邦」，同国候选放行、他国候选被挡", () => {
  for (const province of ["俄罗斯", "俄罗斯联邦"]) {
    const product = { basicInfo: { destination: "贝加尔湖", destinationCity: "伊尔库茨克", meetingCity: "伊尔库茨克", province }, itinerary: [] };
    const context = { destinationCity: "伊尔库茨克", province };
    assert.equal(overseasCandidateMatchesContext({ candidate, context, product }), true, province);
    const other = { ...(candidate as object), country: "蒙古", province: "库苏古尔省" } as never;
    assert.equal(overseasCandidateMatchesContext({ candidate: other, context, product }), false, province);
  }
});
