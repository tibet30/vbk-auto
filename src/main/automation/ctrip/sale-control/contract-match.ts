/**
 * 销售控制（新建产品壳）里「合同 + 产品类型 + 产品形态」的唯一匹配。
 *
 * 背景：账号的合同类别由携程按地域切分——境内账号只有「境内短途/长途旅游」，
 * 出境账号只有「出境短途/长途旅游」。旧实现固定拿 `境内*` 去匹配，出境账号
 * （例如只签了境外代理合同的账号）在创建第一步就必然 0 候选，产品被卡在
 * saleControl 并标成 blocked。
 *
 * 规则：
 *   - 长短途沿用产品自身语义（domesticShort → 短途，domesticLong → 长途），
 *     与「无大交通的一地地接」模型一致；
 *   - 地域按产品目的地判定：省份明显不是中国省级行政区时优先「出境」，
 *     否则优先「境内」；首选类别在账号合同里不存在时回退到另一地域，
 *     仍然要求最终合同唯一，不放松唯一性门禁。
 */
import { PRODUCT_FORM_LABELS } from "../../constants.js";
import { toPlatformShortLocationName } from "../../../../shared/location-short-name.js";
import {
  isChinaMainlandProvinceName,
  isHongKongMacaoTaiwanName,
  isOverseasPlaceName,
} from "../../../../shared/destination-region.js";
import type { ProductForm } from "../../../../shared/product-form.js";

type Json = Record<string, any>;

export interface MatchedSaleControlContract {
  contract: Json;
  category: Json;
  pattern: Json;
  /** 实际参与匹配的类别名，便于调用方写日志与错误信息。 */
  categoryName: string;
  patternName: string;
}

const HAUL_SUFFIX: Record<"domesticShort" | "domesticLong", string> = {
  domesticShort: "短途旅游",
  domesticLong: "长途旅游",
};

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const list = (value: unknown): Json[] => Array.isArray(value)
  ? value.filter((item): item is Json => Boolean(item) && typeof item === "object" && !Array.isArray(item))
  : [];

function basicInfo(product: Json): Json {
  const basic = product?.basicInfo;
  return basic && typeof basic === "object" && !Array.isArray(basic) ? basic as Json : {};
}

export type DestinationRegion = "domestic" | "overseas" | "unknown";

/**
 * 目的地地域：
 *   - province 是「四川省 / 广西壮族自治区 / 成都市」这类中国行政地名 → domestic；
 *   - province 是「俄罗斯联邦」这类国家名 → overseas；港澳台按出境处理；
 *   - province 为空时看目的地点名，命中境外国家清单或国家后缀才判 overseas，
 *     其余按 unknown 处理（先试境内，再回退出境），避免把「成都」当成境外。
 */
export function destinationRegion(product: Json): DestinationRegion {
  const basic = basicInfo(product);
  const province = text(basic.province);
  if (province) {
    const short = toPlatformShortLocationName(province);
    if (isHongKongMacaoTaiwanName(short)) return "overseas";
    if (isChinaMainlandProvinceName(province)) return "domestic";
    return "overseas";
  }
  const destination = text(basic.destination) || text(basic.destinationCity) || text(basic.meetingCity);
  if (!destination) return "unknown";
  const short = toPlatformShortLocationName(destination);
  if (isHongKongMacaoTaiwanName(short)) return "overseas";
  if (isChinaMainlandProvinceName(short)) return "domestic";
  if (isOverseasPlaceName(short) || isOverseasPlaceName(destination)) return "overseas";
  return /(?:联邦|共和国|王国|国$|斯坦$)/u.test(destination) ? "overseas" : "unknown";
}

/** 目的地是否明确在境外（unknown 返回 false，交由候选标签回退决定）。 */
export function isOverseasDestination(product: Json): boolean {
  return destinationRegion(product) === "overseas";
}

/**
 * 候选类别名，按优先级排列。确定地域时只给该地域的类别，避免把境内产品
 * 静默建成出境产品；只有地域无法判定时才允许境内 → 出境回退。
 * 长短途取自产品自身的 productType。
 */
export function saleControlCategoryLabels(product: Json): string[] {
  const sales = product?.sales && typeof product.sales === "object" ? product.sales as Json : {};
  const haul = HAUL_SUFFIX[sales.productType === "domesticLong" ? "domesticLong" : "domesticShort"];
  const region = destinationRegion(product);
  if (region === "overseas") return [`出境${haul}`];
  if (region === "domestic") return [`境内${haul}`];
  return [`境内${haul}`, `出境${haul}`];
}

/** 账号合同里实际存在的产品类别，供错误信息与排查使用。 */
export function availableCategoryNames(contracts: Json[]): string[] {
  const names = contracts.flatMap((contract) => list(contract.categoryDtos)
    .map((item) => text(item.productCategoryName))
    .filter(Boolean));
  return [...new Set(names)];
}

function hasCategory(contract: Json, name: string): Json | undefined {
  return list(contract.categoryDtos).find((item) => text(item.productCategoryName) === name);
}

function hasPattern(contract: Json, name: string): Json | undefined {
  return list(contract.patternDtos).find((item) => text(item.productPatternName) === name);
}

/**
 * 解析新建产品壳要用的合同。合同或类别/形态不唯一时抛错，绝不任选其一。
 */
export function matchSaleControlContract(
  contracts: Json[],
  product: Json,
  form: ProductForm,
): MatchedSaleControlContract {
  const patternName = PRODUCT_FORM_LABELS[form];
  const labels = saleControlCategoryLabels(product);
  for (const categoryName of labels) {
    const candidates = contracts.filter((contract) =>
      Boolean(hasCategory(contract, categoryName)) && Boolean(hasPattern(contract, patternName)));
    if (candidates.length === 0) continue;
    if (candidates.length > 1) {
      throw new Error(`VBK 合同无法按产品类型和形态唯一匹配：${candidates.length} 个候选`
        + `（${categoryName} / ${patternName}）`);
    }
    const contract = candidates[0];
    const category = hasCategory(contract, categoryName);
    const pattern = hasPattern(contract, patternName);
    if (!category || !pattern) continue;
    return { contract, category, pattern, categoryName, patternName };
  }
  const available = availableCategoryNames(contracts);
  throw new Error("VBK 合同无法按产品类型和形态唯一匹配：0 个候选"
    + `（已尝试 ${labels.join("、")} / ${patternName}；当前账号合同类别：${available.join("、") || "无"}）`);
}
