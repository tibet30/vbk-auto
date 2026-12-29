// 验证从噪音、流式日志及截断的工具调用中恢复结构化草稿。
import { assert, MiniMaxService, test } from "./minimax.core.shared.js";
import { createServer } from "node:http";

test("非标准片段文本可恢复可回写字段与问题列表", async (t) => {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      choices: [{
        message: {
          content: `reply:"已返回片段化结构。",patch:[{"op":"replace","path":"/basicInfo/subtitle","value":"晋阳古韵·半日游"}],researchTasks:{"label":"核查门店开业时间","type":"web","detail":"确认门店营业时段"},questions:"本次方案是否继续补充高端玩法？"`,
        },
      }],
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const service = new MiniMaxService({ apiKey: "test-key", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "test-model" });
  const result = await service.reply({
    message: "生成第一版",
    product: { basicInfo: { meetingCity: "太原" }, itinerary: [] },
    history: [],
  });

  assert.equal(result.reply, "已返回片段化结构。");
  assert.deepEqual(result.patch?.[0], {
    op: "replace",
    path: "/basicInfo/subtitle",
    value: "晋阳古韵·半日游",
  });
  assert.equal(result.questions?.[0], "本次方案是否继续补充高端玩法？");
  assert.equal(result.researchTasks?.[0].label, "核查门店开业时间");
  assert.equal(result.researchTasks?.[0].type, "web");
});

test("抓包片段风格响应可跳过 think 与噪音恢复结构化", async (t) => {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      choices: [{
        message: {
          content: `<think>先校验可写字段边界</think>\n\n{"reply":"抓包片段测试通过，已构建完整草稿。","patch":[{"op":"replace","path":"/presentation","value":{"productName":"太原慢享2天","subtitle":"慢一点更有感觉","description":"以文化体验为主","highlights":["太原古城","晋祠"],"recommendation":"慢节奏体验。"}}],"questions":["是否继续补齐酒店信息？"],"researchTasks":[{"label":"确认景点当日排队时长","type":"web","detail":"查看当日预约是否开启"}]}` + "\n\nEND_OF_TURN",
        },
      }],
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const service = new MiniMaxService({ apiKey: "test-key", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "test-model" });
  const result = await service.reply({
    message: "补充首版",
    product: { basicInfo: { meetingCity: "太原" }, itinerary: [] },
    history: [],
  });

  assert.equal(result.reply, "抓包片段测试通过，已构建完整草稿。");
  assert.equal(result.patch?.[0].path, "/presentation");
  assert.equal(result.questions?.[0], "是否继续补齐酒店信息？");
  assert.equal(result.researchTasks?.[0].label, "确认景点当日排队时长");
});

test("抓包参数片段（单引号）可恢复为结构化结果", async (t) => {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      choices: [{
        message: {
          content: `reply:'抓包参数片段已恢复。',patch:[{'op':'replace','path':'/operations/transport','value':'charter'}],questions:['运输方案是否改为共享？'],researchTasks:{label:'确认高峰时段派车能力',type:'vbk',detail:'核对供应端可接待车辆'}`,
        },
      }],
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const service = new MiniMaxService({ apiKey: "test-key", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "test-model" });
  const result = await service.reply({
    message: "补充运输信息",
    product: { operations: { transport: "shared" }, itinerary: [] },
    history: [],
  });

  assert.equal(result.reply, "抓包参数片段已恢复。");
  assert.equal(result.patch?.[0].value, "charter");
  assert.equal(result.questions?.[0], "运输方案是否改为共享？");
  assert.equal(result.researchTasks?.[0].type, "vbk");
});

test("工具调用片段可恢复基础结构", async (t) => {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      choices: [{
        message: {
          content: null,
          tool_calls: [{
            id: "tool_1",
            type: "function",
            function: {
              name: "submit_product_update",
              arguments: `reply:"工具调用片段",patch:[{"op":"add","path":"/basicInfo/subtitle","value":"太原慢线"},],` ,
            },
          }],
        },
      }],
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const service = new MiniMaxService({ apiKey: "test-key", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "test-model" });
  const result = await service.reply({
    message: "补充基础字段",
    product: { basicInfo: { meetingCity: "太原" }, itinerary: [] },
    history: [],
  });

  assert.equal(result.reply, "工具调用片段");
  assert.equal(result.patch?.[0].path, "/basicInfo/subtitle");
  assert.equal(result.patch?.[0].value, "太原慢线");
});

test("抓包 data 前缀响应可跳过噪音还原结构化内容", async (t) => {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      choices: [{
        message: {
          content: `data: {"reply":"抓包流式片段可恢复。","patch":[{"op":"replace","path":"/basicInfo/subtitle","value":"太原慢线包包"}],"questions":["是否继续补齐酒店信息？"],"researchTasks":{"label":"确认门票通道","type":"web","detail":"核对大巴专线当天可用性"}}\n: keep-alive`,
        },
      }],
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const service = new MiniMaxService({ apiKey: "test-key", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "test-model" });
  const result = await service.reply({
    message: "补充字段",
    product: { basicInfo: { meetingCity: "太原" }, itinerary: [] },
    history: [],
  });

  assert.equal(result.reply, "抓包流式片段可恢复。");
  assert.equal(result.patch?.[0].value, "太原慢线包包");
  assert.equal(result.questions?.[0], "是否继续补齐酒店信息？");
  assert.equal(result.researchTasks?.[0].label, "确认门票通道");
});

test("工具调用参数片段带噪音单引号可完整恢复", async (t) => {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      choices: [{
        message: {
          content: null,
          tool_calls: [{
            id: "tool_1",
            type: "function",
            function: {
              name: "submit_product_update",
              arguments: `/*trace*/ reply:'工具参数片段带注释可恢复',patch:[{'op':'replace','path':'/basicInfo/subtitle','value':'太原慢线可恢复'}],questions:'请确认是否继续压缩景点密度？',researchTasks:{'label':'核查供应是否可接驳','type':'vbk','detail':'与 VBK 对接确认可安排接送时段'}`,
            },
          }],
        },
      }],
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const service = new MiniMaxService({ apiKey: "test-key", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "test-model" });
  const result = await service.reply({
    message: "继续补齐",
    product: { basicInfo: { meetingCity: "太原" }, itinerary: [] },
    history: [],
  });

  assert.equal(result.reply, "工具参数片段带注释可恢复");
  assert.equal(result.patch?.[0].value, "太原慢线可恢复");
  assert.equal(result.questions?.[0], "请确认是否继续压缩景点密度？");
  assert.equal(result.researchTasks?.[0].type, "vbk");
});

test("工具调用参数尾逗号片段在正文噪音下仍优先解析", async (t) => {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      choices: [{
        message: {
          content: `<think>token 已落库，开始返回工具片段。</think>\n先给你一条提示`,
          tool_calls: [{
            id: "tool_1",
            type: "function",
            function: {
              name: "submit_product_update",
              arguments: `reply:'工具调用尾逗号片段仍可恢复', patch:[{"op":"add","path":"/basicInfo/subtitle","value":"太原慢线尾逗号"},], questions:["是否需要补充高端玩法？"], researchTasks:[{"label":"确认用车加价规则","type":"web","detail":"核对工作日与周末差异",}],`,
            },
          }],
        },
      }],
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const service = new MiniMaxService({ apiKey: "test-key", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "test-model" });
  const result = await service.reply({
    message: "继续调整",
    product: { basicInfo: { meetingCity: "太原" }, itinerary: [] },
    history: [],
  });

  assert.equal(result.reply, "工具调用尾逗号片段仍可恢复");
  assert.equal(result.patch?.[0].path, "/basicInfo/subtitle");
  assert.equal(result.patch?.[0].value, "太原慢线尾逗号");
  assert.equal(result.questions?.[0], "是否需要补充高端玩法？");
});

test("多条工具调用中后续有效片段可覆盖前置无效片段", async (t) => {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      choices: [{
        message: {
          content: "先给你一个说明。",
          tool_calls: [{
            id: "tool_1",
            type: "function",
            function: {
              name: "submit_product_update",
              arguments: `reply:'前置片段暂不可写', patch:[`,
            },
          }, {
            id: "tool_2",
            type: "function",
            function: {
              name: "submit_product_update",
              arguments: `reply:'后置工具片段可覆盖', patch:[{"op":"add","path":"/basicInfo/subtitle","value":"太原续发备选"}],questions:['是否继续补充天数？']`,
            },
          }],
        },
      }],
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const service = new MiniMaxService({ apiKey: "test-key", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "test-model" });
  const result = await service.reply({
    message: "补充基础字段",
    product: { basicInfo: { meetingCity: "太原" }, itinerary: [] },
    history: [],
  });

  assert.equal(result.reply, "后置工具片段可覆盖");
  assert.equal(result.patch?.[0].value, "太原续发备选");
  assert.equal(result.questions?.[0], "是否继续补充天数？");
});

test("event/data 流式日志中会选择完整 JSON 片段恢复", async (t) => {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      choices: [{
        message: {
          content: [
            "event: message",
            'data: {"reply":"第一段截断","patch":[',
            "data: {\"reply\":\"事件流完整恢复。\",\"patch\":[{\"op\":\"add\",\"path\":\"/basicInfo/subtitle\",\"value\":\"太原事件流\"}]}",
          ].join("\n"),
        },
      }],
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const service = new MiniMaxService({ apiKey: "test-key", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "test-model" });
  const result = await service.reply({
    message: "继续补齐",
    product: { basicInfo: { meetingCity: "太原" }, itinerary: [] },
    history: [],
  });

  assert.equal(result.reply, "事件流完整恢复。");
  assert.equal(result.patch?.[0].value, "太原事件流");
});

test("Unexpected end of JSON input 可恢复：后截断工具片段仍回填结构化草稿", async (t) => {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      choices: [{
        message: {
          content: null,
          tool_calls: [{
            id: "tool_1",
            type: "function",
            function: {
              name: "submit_product_update",
              arguments: `reply:'长度截断可恢复', patch:[{"op":"add","path":"/basicInfo/subtitle","value":"太原截断恢复"`,
            },
          }],
        },
      }],
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const service = new MiniMaxService({ apiKey: "test-key", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "test-model" });
  const result = await service.reply({
    message: "继续补齐",
    product: { basicInfo: { meetingCity: "太原" }, itinerary: [] },
    history: [],
  });

  assert.equal(result.reply, "长度截断可恢复");
  assert.equal(result.patch?.[0].value, "太原截断恢复");
});
