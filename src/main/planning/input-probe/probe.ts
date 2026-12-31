// 核验接团和逐晚住宿城市，复查自动修正并报告待决项。
import { regionSuggestions, selectedCity } from "./city-selection.js";
import { resolveAmbiguousAnchor } from "./anchor-region.js";
import { candidateCities, crossCountrySuggestion, inputProbeSuggestions, stripTransferSuffix } from "./suggest.js";
import { crossCountryCityEvidence, probeFingerprint, probeSubjects } from "./inputs.js";
import { applyInputProbePatch } from "./patch.js";
import { countryNameFromProvince, isChinaMainlandProvinceName, isOverseasPlaceName, provinceIncludesCountry, provinceIsCountryNames } from "../../../shared/destination-region.js";
import { isChinaCountryName, toPlatformShortLocationName } from "../../../shared/location-short-name.js";
import {
  InputProbeMismatch, type InputProbeAssist, type InputProbeAutoFix, type InputProbeCity, type InputProbeFinding,
  type InputProbePicker, type InputProbeRemote, type InputProbeReport, type InputProbeSubject,
} from "./types.js";

type Json = Record<string, unknown>;

const record = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});

function provinceHint(province: string): string {
  return isChinaMainlandProvinceName(province)
    ? "请确认城市名是否写错，或把省份改成该城市实际所在的省份"
    : "境外产品的省份只填国家名，请确认这个城市是否属于该国家";
}

function friendlyReason(message: string, province: string, allowCrossCountry: boolean): string {
  const matchCount = Number(message.match(/无法唯一匹配：(\d+) 个规范候选/u)?.[1] ?? Number.NaN);
  const candidates = (message.match(/候选：([^。]+)/u)?.[1]?.trim() ?? "").replace(/\(ID=\d+\)/gu, "");
  if (candidates && candidates !== "无同名候选") {
    if (matchCount > 1) return `VBK 里有多个同名城市（${candidates}），无法确定是哪一个`;
    const candidateCountry = candidates.split("/")[0] ?? "";
    if (!isChinaMainlandProvinceName(province) && candidateCountry
      && !provinceIncludesCountry(candidateCountry, province)) {
      if (allowCrossCountry && provinceIsCountryNames(province) && isOverseasPlaceName(candidateCountry)) {
        return `VBK 里有这个城市（${candidates}），国家是${candidateCountry}，不在产品省份「${province}」内；若行程确实到了${candidateCountry}，把它加进产品省份`;
      }
      return `VBK 里有这个城市（${candidates}），但和产品省份「${province}」对不上；境外产品的省份请只填国家名`;
    }
    return `VBK 里有这个城市（${candidates}），但不在产品省份「${province}」内；${provinceHint(province)}`;
  }
  if (/城市列表没有|不在 VBK 城市列表|无同名候选/u.test(message)) return "VBK 城市库里没有这个城市";
  return "VBK 里没有唯一匹配的城市";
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
    if ("city" in resolved) {
      const city = resolved.city;
      if (city?.requiresParentConfirmation && isChinaCountryName(city.countryName) && subject.value !== city.cityName
        && !sameShortName(subject.value, city.cityName) && city.provinceName && city.cityId > 0) {
        const name = toPlatformShortLocationName(city.cityName);
        const patch = subject.day === undefined ? { kind: "anchorCity" as const, city: name }
          : { kind: "stayCity" as const, day: subject.day, city: name };
        findings.push({ ...subject, problem: `${subject.field}「${subject.value}」的平台可写城市为「${name}」，请确认行政归属`,
          suggestions: [{ label: `使用${city.provinceName}/${name}，保留原路线落点`, patch }] });
      }
      continue;
    }
    const ambiguous = Number(resolved.failure.match(/无法唯一匹配：(\d+) 个规范候选/u)?.[1]) > 1;
    const priorChoice = selectedCity(working, subject.value);
    if ((ambiguous || priorChoice) && (!province || provinceIsCountryNames(province))) {
      const suggestions = await regionSuggestions(remote, subject.value, province, Boolean(priorChoice));
      if (suggestions.length || priorChoice) {
        if (!findings.some(item => item.value === subject.value)) findings.push({ ...subject,
          problem: priorChoice ? `${subject.field}「${subject.value}」已选城市与平台当前归属不符，请重新核验`
            : `${subject.field}「${subject.value}」存在多个同名城市，请选择所在州`, suggestions });
        continue;
      }
    }
    if (subject.id === "anchor" && ambiguous) {
      const result = province ? { suggestions: [], province: undefined } : await resolveAmbiguousAnchor(remote, working, subject);
      if (result.province) {
        const patch = { kind: "province" as const, province: result.province };
        autoFixes.push({ id: "province", field: "产品国家", from: province, to: result.province, via: "route", patch });
        working = applyInputProbePatch(working, patch);
        province = result.province;
        continue;
      }
      provinceBlocked = true;
      findings.push({ ...subject, problem: `${subject.field}「${subject.value}」${friendlyReason(resolved.failure, province, false)}`,
        suggestions: result.suggestions });
      continue;
    }
    const countryMismatch = /候选：\s*(?!无同名候选)\S/u.test(resolved.failure);
    if (subject.id === "anchor") provinceBlocked = countryMismatch;
    else if (provinceBlocked && countryMismatch) continue;
    const evidence = countryMismatch && provinceIsCountryNames(province) ? crossCountryCityEvidence(working, subject) : "";
    const matchesEvidence = Boolean(evidence) && sameShortName(evidence, subject.value);
    const contradictsEvidence = Boolean(evidence) && !matchesEvidence;
    const cross = countryMismatch && !contradictsEvidence ? await crossCountrySuggestion(remote, subject, province) : undefined;
    if (matchesEvidence && cross?.patch.kind === "addProvinceCountry") {
      const nextProvince = String(record(applyInputProbePatch(working, cross.patch).basicInfo).province ?? "");
      const repaired = await remote.lookup(subject.value, subject, nextProvince).catch((error: unknown) => {
        if (error instanceof InputProbeMismatch) return undefined;
        throw error;
      });
      if (repaired) {
        autoFixes.push({ id: subject.id, field: subject.field, from: subject.value, to: cross.patch.country, via: "crossCountry", patch: cross.patch });
        working = applyInputProbePatch(working, cross.patch);
        province = nextProvince;
        if (subject.id === "anchor") provinceBlocked = false;
        continue;
      }
    }
    const explicitStay = subject.day !== undefined && sameShortName(crossCountryCityEvidence(working, subject), subject.value);
    const candidates = await candidateCities(remote, product, province, subject.value);
    const anchor = String(record(product.basicInfo).meetingCity ?? "");
    const cities = explicitStay ? candidates.filter(item => !sameShortName(item.cityName, anchor)) : candidates;
    const fix = await autoFix(remote, subject, cities, userIdea, explicitStay ? undefined : assist.pick);
    if (fix) {
      autoFixes.push(fix);
      working = applyInputProbePatch(working, fix.patch);
      continue;
    }
    findings.push({
      id: subject.id,
      field: subject.field,
      value: subject.value,
      problem: contradictsEvidence
        ? `${subject.field}「${subject.value}」与原文中的「${evidence}」不一致，请核对行程。`
        : `${subject.field}「${subject.value}」不能用：${friendlyReason(resolved.failure, province, Boolean(cross))}`,
      stage: subject.stage,
      suggestions: [...(cross ? [cross] : []), ...inputProbeSuggestions(subject, cities, province)],
    });
  }
  return { version: 1, fingerprint: probeFingerprint(working), probedAt: now.toISOString(), findings, autoFixes };
}
