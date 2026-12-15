// 在路线投影时区分未指定场地的体验和具名景点。
const VAGUE_PLACE = /(?:宝藏点|小众秘境|网红打卡地|特色体验)$/u;
const SERVICE_TEXT = /(?:门票|费用|司导服务|导游服务|管家服务|接送服务|服务费|服务包含|租借|装备|单列|说明|全程专车|另计|不含|包含建议)/u;
const ACTIVITY_SUFFIX = /(?:体验|旅拍|跟拍|航拍|蹦迪|徒步|穿越|骑行|滑雪|雪圈|冬捕|捕鱼|娱乐|探秘|越野|摩托)$/u;
const ACTIVITY_CONTAINS = /(?:马拉爬犁|雪地摩托|旅拍|跟拍|航拍|蹦迪|轻徒步|泡温泉)/u;

export function isItineraryActivityPhrase(value: string): boolean {
  const name = value.replace(/\s+/gu, "").trim();
  if (!name) return false;
  if (/^(?:沿途欣赏|观赏|欣赏)?(?:丝柏|田园|乡村|沿途|山野|梯田)景观$/u.test(name)) return true;
  if (VAGUE_PLACE.test(name) || SERVICE_TEXT.test(name) || ACTIVITY_CONTAINS.test(name)) return true;
  return ACTIVITY_SUFFIX.test(name);
}
