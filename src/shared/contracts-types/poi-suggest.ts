/**
 * 携程 / VBK suggestPoi 抓取与结果契约：
 *   - 日志上下文把「这一段对话」和「这个 spot」打通；
 *   - 结果结构逐层收敛：PoiSuggestTextField（仅文本）→ PoiSuggestCandidate
 *     （含 selectability）→ PoiSuggestDetailResult（含 httpStatus）。
 *
 * 单独成模块是因为 main 端 PoiSuggestContextHelper 抓取逻辑和
 * renderer 端的「候选可点 / 不可点」判断都依赖它。
 */

export interface PoiSuggestLogContext {
  localProductId: string;
  dayIndex: number;
  spotIndex: number;
  title: string;
  destinationCity?: string;
  province?: string;
}

export interface PoiSuggestion {
  poiName: string;
  poiId: number;
}

export interface PoiSuggestTextField {
  path: string;
  value: string;
}

export interface PoiSuggestCandidate {
  index: number;
  /** 展示名：优先取含汉字的字段（国内/境外同名规则见 poiDisplayName）。 */
  poiName: string | null;
  /** 平台原始本地名；境外景点常是当地语言，与 poiName 不同时供人工比对着选。 */
  localName?: string | null;
  poiId: number | null;
  province?: string | null;
  city?: string | null;
  district?: string | null;
  /** 平台行政父链里的国家节点；境外景点没有 Province 层，只能靠它限定地域。 */
  country?: string | null;
  address?: string | null;
  /** 平台返回的 WGS 坐标；用于跨城景点的路线走廊核验。 */
  latitude?: number | null;
  longitude?: number | null;
  selectable: boolean;
  textFields: PoiSuggestTextField[];
}

export interface PoiSuggestDetailResult {
  httpStatus: number;
  businessStatus: string | number | boolean | null;
  poiListCount: number;
  best: PoiSuggestion | null;
  candidates: PoiSuggestCandidate[];
}