import test from "node:test";
import assert from "node:assert/strict";
import { selectAdministrativeCity } from "../../src/main/automation/ctrip/basic-info/administrative-city.ts";
import { countryNameFromProvince } from "../../src/shared/destination-region.ts";

const spbCities = [
  { cityId: 798, cityName: "圣彼得堡", provinceName: null, countryName: "俄罗斯" },
  { cityId: 3140, cityName: "圣彼得堡", provinceName: "佛罗里达州", countryName: "美国" },
];

test("境外城市按省份推导的国家名筛选，不默认「中国」", () => {
  assert.equal(countryNameFromProvince("俄罗斯联邦"), "俄罗斯");
  const city = selectAdministrativeCity(spbCities, "圣彼得堡", { province: "俄罗斯联邦" });
  assert.equal(city.cityId, 798);
});

test("境外城市不按 provinceName 过滤（平台境外没有省级节点）", () => {
  const cities = [{ cityId: 798, cityName: "圣彼得堡", provinceName: "莫斯科州", countryName: "俄罗斯" }];
  const city = selectAdministrativeCity(cities, "圣彼得堡", { province: "俄罗斯联邦" });
  assert.equal(city.cityId, 798);
});

test("显式 countryName 优先于省份推导", () => {
  const city = selectAdministrativeCity(spbCities, "圣彼得堡", { countryName: "美国" });
  assert.equal(city.cityId, 3140);
});

test("中国省份仍按省份过滤同名城市", () => {
  const cities = [
    { cityId: 1, cityName: "长沙", provinceName: "湖南省", countryName: "中国" },
    { cityId: 2, cityName: "长沙", provinceName: "广东省", countryName: "中国" },
  ];
  assert.equal(selectAdministrativeCity(cities, "长沙", { province: "湖南" }).cityId, 1);
});

test("境外同名城市缺少可用国家信息时仍报拒绝，不猜测", () => {
  assert.throws(
    () => selectAdministrativeCity(spbCities, "圣彼得堡", {}),
    /2 个规范候选/,
  );
});

test("城市填成国家名时报错要求改成具体城市", () => {
  const usTowns = [{ cityId: 355962, cityName: "俄罗斯", provinceName: "纽约州", countryName: "美国" }];
  assert.throws(
    () => selectAdministrativeCity(usTowns, "俄罗斯", { province: "俄罗斯联邦" }),
    /是国家名，请改成具体城市/,
  );
});
