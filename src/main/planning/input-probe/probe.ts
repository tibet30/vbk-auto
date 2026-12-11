// 逐项向 VBK 核验产品输入里的城市：住宿城市先自动归一（去后缀、AI 在 VBK 候选内选择，且必须重新核验通过），修不了的带修改建议报告出来。
import { candidateCities, crossCountrySuggestion, inputProbeSuggestions, stripTransferSuffix } from "./suggest.js";
import { probeFingerprint, probeSubjects } from "./inputs.js";
import { applyInputProbePatch } from "./patch.js";
import { countryNameFromProvince, isChinaMainlandProvinceName, isOverseasPlaceName, provinceIncludesCountry, provinceIsCountryNames } from "../../../shared/destination-region.js";
import { isChinaCountryName, toPlatformShortLocationName } from "../../../shared/location-short-name.js";
import {
  InputProbeMismatch, type InputProbeAssist, type InputProbeAutoFix, type InputProbeCity, type InputProbeFinding,
  type InputProbePicker, type InputProbeRemote, type InputProbeReport, type InputProbeSubject,
} from "./types.js";

type Json = Record<string, unknown>;

const record = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});

/** 省份字段的处置建议：境内按省份改，境外只填国家名。 */
function provinceHint(province: string): string {
  return isChinaMainlandProvinceName(province)
    ? "请确认城市名是否写错，或把省份改成该城市实际所在的省份"
    : "境外产品的省份只填国家名，请确认这个城市是否属于该国家";
}

function friendlyReason(message: string, province: string): string {
  const matchCount = Number(message.match(/无法唯一匹配：(\d+) 个规范候选/u)?.[1] ?? Number.NaN);
  const candidates = (message.match(/候选：([^。]+)/u)?.[1]?.trim() ?? "").replace(/\(ID=\d+\)/gu, "");
  if (candidates && candidates !== "无同名候选") {
    if (matchCount > 1) return `VBK 里有多个同名城市（${candidates}），无法确定是哪一个`;
    // 境外产品的省份字段只存国家：候选的国家与字段值对不上时，说清是省份写法的问题。
    const candidateCountry = candidates.split("/")[0] ?? "";
    if (!isChinaMainlandProvinceName(province) && candidateCountry
      && !provinceIncludesCountry(candidateCountry, province)) {
      // 产品省份本身是国家、城市却在另一个公认国家 → 跨国行程，建议把该国加进省份；
      // 省份写成州名/别称（伊尔库茨克州）则仍按省份写法问题提示。
      if (provinceIsCountryNames(province) && isOverseasPlaceName(candidateCountry)) {
        return `VBK 里有这个城市（${candidates}），国家是${candidateCountry}，不在产品省份「${province}」内；若行程确实到了${candidateCountry}，把它加进产品省份`;
      }
      return `VBK 里有这个城市（${candidates}），但和产品省份「${province}」对不上；境外产品的省份请只填国家名`;
    }
    return `VBK 里有这个城市（${candidates}），但不在产品省份「${province}」内；${provinceHint(province)}`;
  }
  if (/城市列表没有|不在 VBK 城市列表|无同名候选/u.test(message)) return "VBK 城市库里没有这个城市";
  return "VBK 里没有唯一匹配的城市";
}

function problemText(subject: InputProbeSubject, reason: string, province: string): string {
  return `${subject.field}「${subject.value}」不能用：${friendlyReason(reason, province)}`;
}

async function verify(remote: InputProbeRemote, city: string, subject: InputProbeSubject): Promise<InputProbeCity | undefined> {
  return remote.lookup(city, subject).catch((error: unknown) => {
    if (error instanceof InputProbeMismatch) return undefined;
    throw error;
  });
}

async function autoFix(
  remote: InputProbeRemote, subject: InputProbeSubject, cities: readonly InputProbeCity[], userIdea: string, pick?: InputProbePicker,
): Promise<InputProbeAutoFix | undefined> {
  const day = subject.day;
  if (day === undefined) return undefined;
  const make = (city: InputProbeCity, via: InputProbeAutoFix["via"]): InputProbeAutoFix => ({
    id: subject.id, field: subject.field, from: subject.value, to: city.cityName, cityId: city.cityId, via,
    patch: { kind: "stayCity", day, city: city.cityName },
  });
  const stripped = stripTransferSuffix(subject.value);
  if (stripped !== subject.value && stripped.length >= 2) {
    const city = await verify(remote, stripped, subject);
    if (city) return make(city, "suffix");
  }
  if (!pick || !cities.length) return undefined;
  const pickedId = await pick({ subject, userIdea, candidates: [...cities] });
  const chosen = cities.find((city) => city.cityId === pickedId);
  const city = chosen && await verify(remote, chosen.cityName, subject);
  return city ? make(city, "ai") : undefined;
}

function sameShortName(left: string, right: string): boolean {
  return toPlatformShortLocationName(left) === toPlatformShortLocationName(right);
}

async function provinceFix(
  remote: InputProbeRemote, product: Json, anchor: string, split: NonNullable<InputProbeAssist["splitProvince"]>,
): Promise<InputProbeAutoFix | undefined> {
  const basic = record(product.basicInfo);
  const text = String(basic.province ?? "").trim();
  if (!text || isChinaMainlandProvinceName(text)) return undefined;
  const named = (await remote.search(anchor)).filter((city) => sameShortName(city.cityName, anchor) && !isChinaCountryName(city.countryName));
  const countries = new Set(named.map((city) => city.countryName.trim()).filter(Boolean));
  if (countries.size !== 1) return undefined;
  const country = [...countries][0]!;
  const represent = named.find((city) => city.cityName === anchor) ?? named[0]!;
  if (countryNameFromProvince(text) === country) return undefined;
  const picked = (await split({ text, country, region: represent.provinceName, destination: String(basic.destination ?? ""), userIdea: String(basic.userIdea ?? "") }))?.trim();
  if (picked !== country) return undefined;
  if (!text.includes(country) && !sameShortName(text, represent.provinceName)) return undefined;
  return { id: "province", field: "省份（境外填国家）", from: text, to: country, via: "ai", patch: { kind: "province", province: country } };
}

export async function probeProductInputs(
  remote: InputProbeRemote, product: Json, now = new Date(), assist: InputProbeAssist = {},
): Promise<InputProbeReport> {
  let province = String(record(product.basicInfo).province ?? "");
  const userIdea = String(record(product.basicInfo).userIdea ?? "");
  let working = product;
  const findings: InputProbeFinding[] = [];
  const autoFixes: InputProbeAutoFix[] = [];
  const lookup = (subject: InputProbeSubject) => remote.lookup(subject.value, subject, String(record(working.basicInfo).province ?? province)).then(
    (city) => ({ city }), (error: unknown) => {
      if (error instanceof InputProbeMismatch) return { failure: error.message };
      throw error;
    });
  let provinceBlocked = false;
  for (const subject of probeSubjects(product)) {
    let resolved = await lookup(subject);
    if ("failure" in resolved && subject.id === "anchor" && assist.splitProvince) {
      const change = await provinceFix(remote, working, subject.value, assist.splitProvince);
      if (change) {
        const repaired = await remote.lookup(subject.value, subject, change.to).catch((error: unknown) => {
          if (error instanceof InputProbeMismatch) return undefined;
          throw error;
        });
        if (repaired) {
          autoFixes.push(change);
          working = applyInputProbePatch(working, change.patch);
          province = change.to;
          resolved = { city: repaired };
        }
      }
    }
    if ("city" in resolved) continue;
    const countryMismatch = /候选：/u.test(resolved.failure);
    if (subject.id === "anchor") provinceBlocked = countryMismatch;
    else if (provinceBlocked && countryMismatch) continue;
    // 跨国自动归一：境外产品省份已是国家，但该城市在 VBK 唯一属于另一个公认国家，
    // 把该国家加进产品省份后重核验通过即自动采纳（加国家只放宽接受范围，不改任何城市或行程）。
    const cross = countryMismatch ? await crossCountrySuggestion(remote, subject, province) : undefined;
    if (cross && cross.patch.kind === "addProvinceCountry") {
      const nextProvince = String(record(applyInputProbePatch(working, cross.patch).basicInfo).province ?? "");
      const repaired = await remote.lookup(subject.value, subject, nextProvince).catch((error: unknown) => {
        if (error instanceof InputProbeMismatch) return undefined;
        throw error;
      });
      if (repaired) {
        autoFixes.push({ id: subject.id, field: subject.field, from: subject.value, to: cross.patch.country, via: "crossCountry", patch: cross.patch });
        working = applyInputProbePatch(working, cross.patch);
        province = nextProvince;
        // 接团城市跨国补齐后省份已是完整国家集合，后续城市的国家不符要照常报出来，
        // 不能继续按「省份写错」压掉。
        if (subject.id === "anchor") provinceBlocked = false;
        continue;
      }
    }
    const cities = await candidateCities(remote, product, province, subject.value);
    const fix = await autoFix(remote, subject, cities, userIdea, assist.pick);
    if (fix) {
      autoFixes.push(fix);
      working = applyInputProbePatch(working, fix.patch);
      continue;
    }
    findings.push({
      id: subject.id,
      field: subject.field,
      value: subject.value,
      problem: problemText(subject, resolved.failure, province),
      stage: subject.stage,
      suggestions: [...(cross ? [cross] : []), ...inputProbeSuggestions(subject, cities, province)],
    });
  }
  return { version: 1, fingerprint: probeFingerprint(working), probedAt: now.toISOString(), findings, autoFixes };
}
