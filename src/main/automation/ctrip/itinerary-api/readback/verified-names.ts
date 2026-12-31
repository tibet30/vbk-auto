// 只在平台同一条 POI 记录明确列出两种名称时，为明细与时间线生成统一的比较副本。
import { buildPoiSuggestRequest, SUGGEST_POI_ENDPOINT } from "../../../../infrastructure/poi-suggest.js";
import { vbkSessionRequest } from "../../../../infrastructure/vbk-session-request.js";
import { assertVbkAckSuccess } from "../../../../infrastructure/vbk-response-error.js";
import { canonicalPoiName } from "../poi-name.js";
import type { ApiPage } from "../transport.js";
import { isAttraction, poiIdOf, poiNameOf, type InfoRecord, type PoiRecord } from "./types.js";

type Identity = { poiId: number; poiName: string };
type Candidate = { poiId?: unknown; poiName?: unknown; localName?: unknown };

async function isVerifiedAlias(page: ApiPage, identity: Identity, actual: string): Promise<boolean> {
  const response = await vbkSessionRequest(page, {
    endpoint: SUGGEST_POI_ENDPOINT, body: buildPoiSuggestRequest(actual), includeCidQuery: false,
    browserRequestTimeoutMs: 12_000, evaluateTimeoutMs: 15_000, errorLabel: "VBK 行程回读 POI 别名核验",
  });
  const data = assertVbkAckSuccess(response.payload, "VBK 行程回读 POI 别名核验") as {
    poiList?: Candidate[]; data?: { poiList?: Candidate[] };
  };
  const list = data.poiList ?? data.data?.poiList;
  if (!Array.isArray(list)) return false;
  const matches = list.filter(item => String(item?.poiId) === String(identity.poiId));
  if (matches.length !== 1) return false;
  const match = matches[0]!;
  const names = [match.poiName, match.localName].filter(name => typeof name === "string").map(canonicalPoiName);
  return names.includes(actual) && names.includes(canonicalPoiName(identity.poiName));
}

export async function verifiedReadbackNames(page: ApiPage, expected: Identity[], infos: InfoRecord[]) {
  const copy = structuredClone(infos);
  const rows = copy.filter(isAttraction).flatMap(info => Array.isArray(info.tourDailyPois) ? info.tourDailyPois as PoiRecord[] : []);
  if (rows.length !== expected.length || rows.some((row, i) => poiIdOf(row) !== expected[i]!.poiId)) return infos;
  for (const [index, row] of rows.entries()) {
    const target = expected[index]!;
    const actual = canonicalPoiName(poiNameOf(row));
    const name = canonicalPoiName(target.poiName);
    if (!row.poi || !actual || !name || !Number.isSafeInteger(target.poiId) || target.poiId <= 0) continue;
    if (actual === name || await isVerifiedAlias(page, target, actual)) row.poi.poiName = target.poiName;
  }
  return copy;
}
