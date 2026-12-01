// 译名近似判定：境外景点的中文译名常差一个字（圣以大教堂 / 圣以撒大教堂），只在整名只差一字时放行。
import { normalisePoiIdentityName } from "./poi-name-identity.js";

const MIN_NAME_LENGTH = 5;
const MIN_SHARED_SUFFIX = 2;
// 数字、方位、大小新旧这类字是区分不同景点的关键字（东门/西门、一号馆/二号馆），差的恰好是它们时不算同名。
const DISTINGUISHING = /[0-9０-９零一二三四五六七八九十两东西南北中上下左右前后内外大小新老旧古]/u;

const compact = (value: string) => [...normalisePoiIdentityName(value).replace(/\p{Cf}/gu, "")];

export function isNearMissPoiName(requested: string, candidate: string): boolean {
  const a = compact(requested);
  const b = compact(candidate);
  if (a.length < MIN_NAME_LENGTH || b.length < MIN_NAME_LENGTH || Math.abs(a.length - b.length) > 1) return false;
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;
  const restA = a.slice(prefix, a.length - suffix);
  const restB = b.slice(prefix, b.length - suffix);
  const oneEdit = a.length === b.length ? restA.length === 1 && restB.length === 1 : restA.length + restB.length === 1;
  if (!oneEdit || prefix < 1 || suffix < MIN_SHARED_SUFFIX) return false;
  return ![...restA, ...restB].some((char) => DISTINGUISHING.test(char));
}
