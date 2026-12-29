// 验证景点已提交标签与当前选择值的区别及精确添加行为。
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { fillScenicAreaSpots } from "../../src/main/automation/ctrip/basic-info/scenic.js";

test("已提交 choice 时跳过同名景点，且不受第四级当前值影响", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <style>.ant-select-dropdown-hidden { display: none; }</style>
      <div id="scenic_area">
        <span class="ant-select-selection__choice" title="西安城墙（西安/陕西/中国）"><span class="ant-select-selection__choice__content">西安城墙（西安/陕西/中国）</span><span class="ant-select-selection__choice__remove">×</span></span>
        <div id="country" role="combobox"><span class="ant-select-selection-item" title="中国">中国</span><input class="ant-select-search__field" placeholder="国家" /></div>
        <div id="province" role="combobox"><span class="ant-select-selection-item" title="陕西">陕西</span><input class="ant-select-search__field" placeholder="省份" /></div>
        <div id="city" role="combobox"><span class="ant-select-selection-item" title="西安">西安</span><input class="ant-select-search__field" placeholder="城市/景区" /></div>
        <div id="spot" role="combobox"><span class="ant-select-selection-item" title="西安明城墙">西安明城墙</span><input class="ant-select-search__field" placeholder="景点" /></div>
        <button id="add" type="button">添加</button>
      </div>
      <div class="ant-select-dropdown ant-select-dropdown-hidden"><div class="ant-select-item-option">西安城墙</div></div>
      <script>
        window.scenicEvents = [];
        document.querySelectorAll('#scenic_area [role="combobox"]').forEach((box) => {
          box.addEventListener('click', () => window.scenicEvents.push('click:' + box.id));
          box.querySelector('input').addEventListener('input', () => window.scenicEvents.push('input:' + box.id));
        });
        document.querySelector('#add').addEventListener('click', () => window.scenicEvents.push('add'));
      </script>
    `);
    const logs: string[] = [];
    await fillScenicAreaSpots(page, "陕西", ["西安城墙"], logs);
    const observed = await page.evaluate(() => (window as unknown as { scenicEvents: string[] }).scenicEvents);
    assert.equal(observed.filter((event) => event.startsWith("click:")).length, 0);
    assert.equal(observed.filter((event) => event.startsWith("input:")).length, 0);
    assert.equal(observed.filter((event) => event === "add").length, 0);
    assert.ok(logs.some((log) => log.includes("已存在")));
  } finally {
    await browser.close();
  }
});

test("无已提交 choice 时精确选择景点并添加完整标签", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <style>.ant-select-dropdown-hidden { display: none; }</style>
      <div id="scenic_area">
        <div id="country" role="combobox"><input class="ant-select-search__field" placeholder="国家" /></div>
        <div id="province" role="combobox"><input class="ant-select-search__field" placeholder="省份" /></div>
        <div id="city" role="combobox"><input class="ant-select-search__field" placeholder="城市/景区" /></div>
        <div id="spot" role="combobox" aria-controls="spot-options"><input class="ant-select-search__field" placeholder="景点" /></div>
        <button id="add" type="button">添加</button>
      </div>
      <div id="spot-options" class="ant-select-dropdown ant-select-dropdown-hidden"><div class="ant-select-item-option">西安城墙</div></div>
      <script>
        window.scenicEvents = [];
        const dropdown = document.querySelector('.ant-select-dropdown');
        const spot = document.querySelector('#spot');
        document.querySelectorAll('#scenic_area [role="combobox"]').forEach((box) => {
          box.addEventListener('click', () => { window.scenicEvents.push('click:' + box.id); if (box.id === 'spot') dropdown.classList.remove('ant-select-dropdown-hidden'); });
          box.querySelector('input').addEventListener('input', () => window.scenicEvents.push('input:' + box.id));
        });
        document.querySelector('.ant-select-item-option').addEventListener('click', () => {
          window.scenicEvents.push('choose');
          const item = document.createElement('span'); item.className = 'ant-select-selection-item'; item.title = '西安城墙'; item.textContent = '西安城墙'; spot.prepend(item);
          dropdown.classList.add('ant-select-dropdown-hidden');
        });
        document.querySelector('#add').addEventListener('click', () => {
          window.scenicEvents.push('add'); const tag = document.createElement('span'); tag.className = 'ant-tag'; tag.textContent = '西安城墙（西安/陕西/中国）'; document.querySelector('#scenic_area').append(tag); spot.querySelector('.ant-select-selection-item').remove();
        });
      </script>
    `);
    const logs: string[] = [];
    await fillScenicAreaSpots(page, "陕西", ["西安城墙"], logs);
    const observed = await page.evaluate(() => (window as unknown as { scenicEvents: string[] }).scenicEvents);
    assert.ok(observed.includes("click:spot"));
    assert.ok(observed.some((event) => event.startsWith("input:spot")));
    assert.ok(observed.includes("add"));
    assert.equal(await page.locator("#scenic_area .ant-tag").innerText(), "西安城墙（西安/陕西/中国）");
  } finally {
    await browser.close();
  }
});

test("第四级当前同名值不算已添加", async () => {
  // 真实 VBK 第四级 combobox 当前选择值渲染为 .ant-select-selection-item（未提交）。
  // 没有专门的「防御性排除」会把同名输入误判为已在国家景区标签中。
  // 本测试固定：即便第四级当前显示「西安城墙」，输入「西安城墙」也必须走
  // 正常新增流程（点击搜索 → 选 → 添加），最终 .ant-tag 写入完整标签文本。
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <style>.ant-select-dropdown-hidden { display: none; }</style>
      <div id="scenic_area">
        <div id="country" role="combobox"><span class="ant-select-selection-selected-value" title="中国">中国</span></div>
        <div id="province" role="combobox"><span class="ant-select-selection-selected-value" title="陕西">陕西</span></div>
        <div id="city" role="combobox"><span class="ant-select-selection-selected-value" title="西安">西安</span></div>
        <div id="spot" role="combobox" aria-controls="spot-options"><span class="ant-select-selection-item" title="西安城墙">西安城墙</span><input class="ant-select-search__field" placeholder="景点" /></div>
        <button id="add" type="button">添加</button>
      </div>
      <div id="spot-options" class="ant-select-dropdown ant-select-dropdown-hidden"><div class="ant-select-item-option">西安城墙</div></div>
      <script>
        window.scenicEvents = [];
        const dropdown = document.querySelector('.ant-select-dropdown');
        const spot = document.querySelector('#spot');
        document.querySelectorAll('#scenic_area [role="combobox"]').forEach((box) => {
          const input = box.querySelector('input');
          box.addEventListener('click', () => {
            window.scenicEvents.push('click:' + box.id);
            if (box.id === 'spot') dropdown.classList.remove('ant-select-dropdown-hidden');
          });
          if (input) input.addEventListener('input', () => window.scenicEvents.push('input:' + box.id));
        });
        document.querySelector('.ant-select-item-option').addEventListener('click', () => {
          window.scenicEvents.push('choose');
          const item = spot.querySelector('.ant-select-selection-item');
          if (item) {
            item.textContent = '西安城墙（西安/陕西/中国）';
            item.setAttribute('title', '西安城墙（西安/陕西/中国）');
          }
          dropdown.classList.add('ant-select-dropdown-hidden');
        });
        document.querySelector('#add').addEventListener('click', () => {
          window.scenicEvents.push('add');
          const tag = document.createElement('span');
          tag.className = 'ant-tag';
          tag.textContent = '西安城墙（西安/陕西/中国）';
          document.querySelector('#scenic_area').append(tag);
          const item = spot.querySelector('.ant-select-selection-item');
          if (item) item.remove();
        });
      </script>
    `);
    const logs: string[] = [];
    await fillScenicAreaSpots(page, "陕西", ["西安城墙"], logs);
    const observed = await page.evaluate(() => (window as unknown as { scenicEvents: string[] }).scenicEvents);
    assert.ok(observed.includes("click:spot"), "第四级当前同名值不算已添加，必须进入搜索流程，实际事件：" + JSON.stringify(observed));
    assert.ok(observed.includes("add"), "必须点击添加按钮完成新增，实际事件：" + JSON.stringify(observed));
    assert.ok(!logs.some((log) => log.includes("已存在")), "不得因为第四级当前显示同值而误判为已存在，实际 logs：" + JSON.stringify(logs));
    assert.equal(await page.locator("#scenic_area .ant-tag").innerText(), "西安城墙（西安/陕西/中国）", "新增完成后 .ant-tag 必须写入完整标签文本");
  } finally {
    await browser.close();
  }
});
