// 输入探测的数据结构：探测对象、报告、问题项与可一键采纳的修改建议。

export interface InputProbeCity {
  requiresParentConfirmation?: boolean;
  cityId: number;
  cityName: string;
  provinceName: string;
  countryName: string;
}

export type InputProbePatch =
  | { kind: "selectCity"; city: InputProbeCity }
  | { kind: "anchorCity"; city: string }
  | { kind: "stayCity"; day: number; city: string }
  | { kind: "province"; province: string }
  | { kind: "addProvinceCountry"; country: string };

export interface InputProbeSuggestion {
  label: string;
  patch: InputProbePatch;
}

export interface InputProbeFinding {
  id: string;
  field: string;
  value: string;
  problem: string;
  stage: "foundation" | "completion";
  suggestions: InputProbeSuggestion[];
}

export interface InputProbeAutoFix {
  id: string;
  field: string;
  from: string;
  to: string;
  cityId?: number;
  via: "suffix" | "ai" | "crossCountry" | "route";
  patch: InputProbePatch;
}

export interface InputProbeReport {
  version: 1;
  fingerprint: string;
  probedAt: string;
  findings: InputProbeFinding[];
  autoFixes: InputProbeAutoFix[];
}

export interface InputProbeSubject {
  id: string;
  field: string;
  value: string;
  stage: "foundation" | "completion";
  day?: number;
}

export interface InputProbeRemote {
  lookup(city: string, subject: InputProbeSubject, province?: string): Promise<InputProbeCity>;
  search(keyword: string): Promise<InputProbeCity[]>;
}

export interface InputProbePickRequest {
  subject: InputProbeSubject;
  userIdea: string;
  candidates: InputProbeCity[];
}

export type InputProbePicker = (request: InputProbePickRequest) => Promise<number | undefined>;

export interface InputProbeSplitRequest {
  text: string;
  country: string;
  region: string;
  destination: string;
  userIdea: string;
}

export type InputProbeSplitter = (request: InputProbeSplitRequest) => Promise<string | undefined>;

export interface InputProbeAssist {
  pick?: InputProbePicker;
  splitProvince?: InputProbeSplitter;
}

export class InputProbeMismatch extends Error {}
