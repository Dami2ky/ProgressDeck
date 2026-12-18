#!/usr/bin/env node
// ProgressDeck 演示页的回归检查：node demo/verify.js
// 第一步跑页面内置的口径自检，第二步用真实 Chrome 把主要交互点一遍，核对每次操作后的状态。
// 需要 Node 22+（自带 WebSocket）和本机 Chrome；Chrome 路径可用环境变量 CHROME 指定。
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PAGE = 'file://' + path.join(__dirname, 'index.html');
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'progressdeck-verify-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const errors = [];

const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=0', `--user-data-dir=${PROFILE}`, '--window-size=1440,950', PAGE], { stdio: 'ignore' });

async function devtoolsPort() {
  const f = path.join(PROFILE, 'DevToolsActivePort');
  for (let i = 0; i < 75; i++) {
    if (fs.existsSync(f)) { const n = parseInt(fs.readFileSync(f, 'utf8').split('\n')[0], 10); if (n) return n; }
    await sleep(200);
  }
  throw new Error('Chrome 没有启动，检查 CHROME 路径是否正确');
}

function cleanup() {
  try { chrome.kill(); } catch (e) { /* 已退出 */ }
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (e) { /* 临时目录，留给系统清理 */ }
}

(async () => {
  const port = await devtoolsPort();
  const targets = await new Promise((res, rej) => http.get(`http://127.0.0.1:${port}/json`, r => {
    let s = ''; r.on('data', d => { s += d; }); r.on('end', () => res(JSON.parse(s)));
  }).on('error', rej));
  const target = targets.find(x => x.type === 'page' && x.url.startsWith('file://'));
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });
  let id = 0; const pending = new Map();
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push('页面异常 ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push('控制台报错 ' + m.params.entry.text);
  };
  const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Runtime.enable'); await send('Log.enable');
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error('页面脚本出错 ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
    return r.result.result.value;
  };
  const click = sel => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`);
  const kpi = () => js(`[...document.querySelectorAll('.kpi-n')].map(e => e.textContent).join('')`);
  const kpiSum = () => js(`[...document.querySelectorAll('.kpi-n')].reduce((a, e) => a + +e.textContent, 0)`);
  const tabN = s => js(`document.querySelector('.tab[data-status="${s}"] .n').textContent`);
  const noBadChecks = () => js(`document.querySelectorAll('#checkline .bad').length === 0`);
  const ok = (name, cond) => results.push(`${cond === true ? 'PASS' : 'FAIL'}  ${name}`);

  try {
    await sleep(700);

    // 一、页面内置的口径自检
    const st = await js(`selfTest(); document.getElementById('selftest').textContent`);
    ok('页面内置口径自检全部通过（' + st.split('\n')[0].replace('SELFTEST ', '') + '）', st.startsWith('SELFTEST PASS'));

    // 二、仪表盘
    ok('仪表盘渲染出 KPI 四卡', await js(`document.querySelectorAll('.kpi-n').length === 4`));
    ok('KPI = 选题 2 / 进行中 5 / 搁置 1 / 完成 1', await kpi() === '2511');
    ok('底部口径校验 5 项全过', await js(`document.querySelectorAll('#checkline .ok').length === 5`) && await noBadChecks());
    ok('域树提示「已超 6」', await js(`document.getElementById('domainHint').textContent.includes('已超 6')`));
    ok('待回顾表 3 行', await js(`document.querySelectorAll('.tbl tbody tr').length === 3`));
    ok('工作列表按域分组（6 组 + 未归域）', await js(`document.querySelectorAll('#listBox .group').length === 7`));

    // 三、状态页
    await click('.tab[data-status="进行中"]'); await sleep(300);
    ok('点页签进入「进行中」状态页', await js(`document.querySelector('.page-head h2').textContent.trim() === '进行中'`));
    ok('状态页列表 5 行', await js(`document.querySelectorAll('#listBox .row').length === 5`));
    ok('状态页两张分布图的占比各自合计 100%', await js(`[...document.querySelectorAll('.two .card')].every(c => [...c.querySelectorAll('.bar-pct')].map(e => +e.textContent.replace('%', '')).reduce((a, b) => a + b, 0) === 100)`));

    // 四、工作详情：勾任务、改状态
    await click('#listBox .row'); await sleep(300);
    ok('点行进入工作详情', await js(`!!document.querySelector('.detail-head h1')`));
    ok('详情有五个进展信号', await js(`document.querySelectorAll('.signals .sig').length === 5`));
    const before = await js(`document.querySelector('.signals .sig-v').textContent`);
    await js(`(() => { document.querySelector('.checks input:not(:checked)').click(); return true; })()`); await sleep(300);
    const after = await js(`document.querySelector('.signals .sig-v').textContent`);
    ok(`勾一个任务后勾选率变化（${before} → ${after}）`, before !== after);
    ok('勾选后「最近动静」= 今天', await js(`document.querySelectorAll('.signals .sig-v')[1].textContent === '今天'`));
    await click('.seg-b[data-field="status"][data-value="搁置"]'); await sleep(300);
    ok('改状态：详情徽标变「搁置」', await js(`document.querySelector('.chip.st').textContent === '搁置'`));
    ok('改状态后页签计数重算（搁置 = 2）', await tabN('搁置') === '2');
    await click('[data-action="back"]'); await sleep(350);
    ok('返回后状态页列表变 4 行', await js(`document.querySelector('.page-head h2').textContent.trim() === '进行中' && document.querySelectorAll('#listBox .row').length === 4`));
    await click('.tab[data-action="tab"]'); await sleep(300);
    ok('仪表盘 KPI 重算为 2/4/2/1', await kpi() === '2421');

    // 五、域筛选
    await click('.tnode[data-path="编程"]'); await sleep(300);
    ok('域筛选：范围提示更新', await js(`document.querySelector('.scope').textContent.includes('域「编程」')`));
    ok('域筛选：KPI 合计 = 2', await kpiSum() === 2);
    ok('右栏仍是全库口径', await js(`document.querySelector('.ctx-sum').textContent.replace(/\\s/g, '').includes('待回顾3')`));
    await click('.tnode[data-path="编程/TypeScript"]'); await sleep(300);
    ok('选叶子节点：KPI 合计 = 1', await kpiSum() === 1);
    ok('仪表盘上有「清除域筛选」', await click('[data-action="clearFilter"]'));
    await sleep(300);

    // 六、空态
    await click('#btnEmpty'); await sleep(350);
    ok('空态示例：KPI 全 0', await js(`[...document.querySelectorAll('.kpi-n')].every(e => e.textContent === '0')`));
    ok('空态示例：出现空态文案', await js(`document.querySelectorAll('.empty').length >= 3`));
    ok('空态示例：口径校验仍全过', await noBadChecks());
    await click('#btnEmpty'); await sleep(350);
    ok('退出空态：数据恢复', await kpi() === '2421');

    // 七、新建议题
    await click('[data-action="new"]'); await sleep(250);
    await js(`(() => { document.getElementById('inTitle').value = '测试新选题'; return true; })()`);
    await click('[data-action="create"]'); await sleep(350);
    ok('新建议题：进入详情', await js(`document.querySelector('.detail-head h1')?.textContent === '测试新选题'`));
    ok('新建议题：状态为「选题」', await js(`document.querySelector('.chip.st')?.textContent === '选题'`));
    ok('新建议题：未归域变 2', await js(`document.querySelector('.tnode.unfiled .n').textContent === '2'`));
    ok('新建议题：选题计数变 3', await tabN('选题') === '3');
    ok('新建议题：口径校验仍全过', await noBadChecks());

    // 八、下次回顾
    await js(`location.hash = '#/w/w6'`); await sleep(350);
    const yesterday = await js(`(() => { const d = new Date(Date.now() - 864e5); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })()`);
    await js(`(() => { document.getElementById('inReview').value = ${JSON.stringify(yesterday)}; return true; })()`);
    await click('[data-action="saveReview"]'); await sleep(350);
    ok('把「下次回顾」设为昨天后进入待回顾（4）', await js(`document.querySelector('.ctx-sum').textContent.replace(/\\s/g, '').includes('待回顾4')`));
    ok('详情显示「逾期 1 天」', await js(`document.querySelectorAll('.signals .sig-v')[2].textContent === '逾期 1 天'`));

    // 九、主题、重置、搜索
    await click('#btnTheme'); await sleep(200);
    ok('主题切换为浅色', await js(`document.documentElement.className === 'theme-light'`));
    await click('#btnTheme'); await sleep(200);
    await click('[data-action="reset"]'); await sleep(350);
    ok('重置后回到 2/5/1/1', await kpi() === '2511');
    await js(`(() => { const i = document.getElementById('inSearch'); i.value = 'Python'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); await sleep(250);
    ok('标题筛选「Python」只剩 1 行', await js(`document.querySelectorAll('#listBox .row').length === 1`));
  } catch (e) {
    errors.push('检查中断 ' + e.message);
  }

  const fail = results.filter(x => x.startsWith('FAIL')).length;
  console.log(results.join('\n'));
  console.log(`\nVERIFY ${fail || errors.length ? 'FAIL' : 'PASS'} ${results.length - fail}/${results.length}`);
  if (errors.length) console.log('异常：\n  ' + errors.join('\n  '));
  ws.close(); cleanup();
  process.exit(fail || errors.length ? 1 : 0);
})().catch(e => { console.error(e.message); cleanup(); process.exit(1); });
