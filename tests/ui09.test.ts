import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
	agentInstances,
	assistantDevices,
	compute,
	DEFAULT_DEVICE,
	filterVisible,
	focusScope,
	LedgerState,
	parseReviewInput,
	PriorityName,
	StatusName,
	Work,
	workAssistantMeta,
} from '../src/model';
import type { FeishuSession } from '../src/feishuReader';
import { parseRecordList } from '../src/feishuReader';
import { domainTreeHtml } from '../src/templates';
import { toggleChecklistInText } from '../src/vaultReader';
import { ALL_ASSISTANTS, canRetireWork, contentHtml, initialUi, retireViewState, sideHtml, UiState } from '../src/templates';
import { sideCollapsed, sideRailLabel, sideToggleHtml } from '../src/templates';

const mk = (path: string, extra: Partial<Work> = {}): Work => ({
	path,
	title: path,
	status: '进行',
	priority: '中',
	domain: null,
	archived: false,
	next: '',
	review: null,
	mtime: 0,
	checklist: [],
	children: [],
	parentPath: null,
	...extra,
});

const fs = (s: Partial<FeishuSession> & { assistant: string }): FeishuSession => ({
	name: '会话',
	status: '活跃',
	anchorPath: null,
	sessionId: '',
	goal: '',
	device: '',
	...s,
});

test('filterVisible：默认隐藏完成 / 搁置，开关打开全部保留', () => {
	const list = [mk('a'), mk('b', { status: '完成' }), mk('c', { status: '搁置', priority: '高' })];
	assert.deepEqual(filterVisible(list, false).map(w => w.path), ['a']);
	assert.deepEqual(filterVisible(list, true).map(w => w.path), ['a', 'b', 'c']);
});

test('focusScope：高优先级 + 任意后代高优一路带祖先（祖先完成也带入）', () => {
	const parent = mk('p', { status: '完成', priority: '低' });
	const child = mk('c', { parentPath: 'p', priority: '高' });
	const other = mk('o', { priority: '中' });
	const sc = focusScope([parent, child, other], false);
	assert.deepEqual(sc.highs.map(w => w.path), ['c']);
	assert.deepEqual(sc.roots.map(w => w.path), ['p']);
	assert.deepEqual(sc.ancestors.map(w => w.path), ['p']);
	assert.ok(sc.included.has('c') && sc.included.has('p'));
	assert.ok(!sc.included.has('o'));
});

test('focusScope：父工作自身完成/搁置且无高优后代时不带入；父高优完成默认隐藏', () => {
	const closedHigh = mk('h', { status: '完成', priority: '高' });
	assert.equal(focusScope([closedHigh], false).highs.length, 0);
	assert.equal(focusScope([closedHigh], true).highs.length, 1);
});

test('focusScope：parent 互指不会死循环，且高优子项仍被带入', () => {
	const a = mk('a', { parentPath: 'b', priority: '低' });
	const b = mk('b', { parentPath: 'a', priority: '低' });
	const h = mk('h', { parentPath: 'a', priority: '高' });
	const sc = focusScope([a, b, h], false);
	assert.deepEqual(sc.highs.map(w => w.path), ['h']);
	assert.ok(sc.included.has('a') && sc.included.has('b') && sc.included.has('h'));
	assert.ok(sc.roots.length >= 1);
});

test('workAssistantMeta：按台账锚定行取智能体项目与设备；缺设备默认 MBP14', () => {
	const w = mk('docs/a.md');
	const rows = [
		fs({ assistant: 'ZCode', anchorPath: 'docs/a.md', device: 'MBP14', project: '公司管理' }),
		fs({ assistant: '其他', anchorPath: 'docs/a.md', device: 'iPhone15P', project: '个人助理' }),
	];
	assert.deepEqual(workAssistantMeta(w, 'ZCode@MBP14', rows), { project: '公司管理', device: 'MBP14' });
	assert.deepEqual(workAssistantMeta(w, '其他@iPhone15P', rows), { project: '个人助理', device: 'iPhone15P' });
	const noDev = [fs({ assistant: 'Hermes', anchorPath: 'docs/a.md' })];
	assert.equal(workAssistantMeta(w, 'Hermes@MBP14', noDev).device, DEFAULT_DEVICE);
	assert.equal(assistantDevices('Hermes', noDev), 'MBP14');
	assert.equal(assistantDevices('Hermes', [fs({ assistant: 'Hermes', device: 'MBP14/iPhone15P' })]), 'MBP14 / iPhone15P');
});

test('agentInstances：只列台账里出现过的助手，按可见工作数降序（0.9.4 起按实例键）', () => {
	const w1 = mk('docs/a.md');
	const w2 = mk('docs/b.md', { status: '完成' });
	const rows = [
		fs({ assistant: '豆包工作', anchorPath: 'docs/a.md' }),
		fs({ assistant: 'WorkBuddy', anchorPath: 'docs/a.md', device: 'MBP14' }),
		fs({ assistant: 'WorkBuddy', anchorPath: 'docs/b.md', device: 'MBP14' }),
		fs({ assistant: 'Hermes', anchorPath: null, device: 'MBP14' }),
	];
	assert.deepEqual(agentInstances([w1, w2], rows, false).map(i => i.key), ['WorkBuddy@MBP14', '豆包工作', 'Hermes@MBP14']);
	assert.deepEqual(agentInstances([w1, w2], rows, true).map(i => i.key), ['WorkBuddy@MBP14', '豆包工作', 'Hermes@MBP14']);
});

test('parseRecordList：智能体项目按列名解析，未填不赋值', () => {
	const pack = (fields: string[], rows: unknown[][]) =>
		JSON.stringify({ ok: true, identity: 'bot', data: { fields, data: rows } });
	const r = parseRecordList(pack(['对话名称', '助手', '智能体项目'], [['甲', ['ZCode'], ['个人学习研究']]]));
	assert.equal(r.sessions[0].project, '个人学习研究');
	const r2 = parseRecordList(pack(['对话名称', '助手'], [['乙', ['ZCode']]]));
	assert.equal('project' in r2.sessions[0], false);
});

test('toggleChecklistInText：跳过 frontmatter 与代码块，只翻转指定那条，保留 CRLF', () => {
	const src = [
		'---',
		'- [ ] 不是任务：frontmatter 里的',
		'status: 进行',
		'---',
		'',
		'- [ ] 第一条',
		'```',
		'- [ ] 代码块里的不算',
		'```',
		'- [x] 第二条',
		'- [ ] 第三条',
	].join('\r\n');
	const once = toggleChecklistInText(src, 1)!;
	assert.ok(once.includes('- [ ] 第二条'));
	assert.ok(once.includes('- [ ] 第一条'));
	assert.ok(once.includes('- [ ] 第三条'));
	assert.ok(once.includes('- [ ] 不是任务：frontmatter 里的'));
	assert.ok(once.includes('- [ ] 代码块里的不算'));
	assert.ok(once.includes('\r\n'));
	assert.equal(toggleChecklistInText(src, 9), null);
	const back = toggleChecklistInText(once, 0)!;
	assert.ok(back.includes('- [x] 第一条'));
});

test('status / priority 类型仍可用于测试构造', () => {
	const s: StatusName = '进行';
	const p: PriorityName = '高';
	assert.equal(mk('x', { status: s, priority: p }).priority, '高');
});

/* ---------- 0.9.1 ---------- */

const comp = (works: Work[], rows: FeishuSession[] = [], ledgerState?: LedgerState) =>
	compute(works, {
		today: new Date(),
		rootTags: [],
		domainPaths: [],
		feishuSessions: rows,
		ledgerState,
		remindAt: 6,
		hardCap: 8,
		staleDays: 14,
	});

test('parseReviewInput：年份限 2000–2100、必须是真实日历日；空串 = 清空（0.9.1）', () => {
	assert.deepEqual(parseReviewInput(''), { ok: true, value: null });
	assert.deepEqual(parseReviewInput('   '), { ok: true, value: null });
	assert.deepEqual(parseReviewInput('2026-12-02'), { ok: true, value: '2026-12-02' });
	assert.deepEqual(parseReviewInput('2000-01-01'), { ok: true, value: '2000-01-01' });
	assert.deepEqual(parseReviewInput('2100-12-31'), { ok: true, value: '2100-12-31' });
	// 分段输入中途的残值（如 0002-12-02）、越界年份、不存在的日期、斜杠格式：都不写回
	assert.equal(parseReviewInput('0002-12-02').ok, false);
	assert.equal(parseReviewInput('1999-12-31').ok, false);
	assert.equal(parseReviewInput('2101-01-01').ok, false);
	assert.equal(parseReviewInput('2026-02-30').ok, false);
	assert.equal(parseReviewInput('2026-13-01').ok, false);
	assert.equal(parseReviewInput('2026/12/02').ok, false);
});

test('台账三态：未配置 / 读取失败 / 正常空——主区空态、左栏状态语、详情页关联会话同源（0.9.1）', () => {
	const w = mk('docs/a.md');
	const assistantUi: UiState = { ...initialUi(), tab: 'assistant' };
	const detailUi: UiState = { ...initialUi(), tab: 'assistant', work: w.path };
	const row = fs({ assistant: 'WorkBuddy', anchorPath: 'docs/a.md', device: 'MBP14', project: '个人助理' });

	// 未配置：主区带「打开设置」按钮，左栏与详情页给出同一原因的提示
	const cOff = comp([w], [], 'unconfigured');
	const offHtml = contentHtml(cOff, assistantUi);
	assert.ok(offHtml.includes('未配置飞书会话登记台账'));
	assert.ok(offHtml.includes('data-action="settings"') && offHtml.includes('打开设置'));
	assert.ok(sideHtml(cOff, assistantUi).includes('未配置飞书会话登记台账'));
	assert.ok(contentHtml(cOff, detailUi).includes('台账未配置'));

	// 读取失败：主区带「刷新重试」+「打开设置」，不冒充正常空
	const cErr = comp([w], [], 'error');
	const errHtml = contentHtml(cErr, assistantUi);
	assert.ok(errHtml.includes('飞书会话登记台账读取失败'));
	assert.ok(errHtml.includes('data-action="refresh"') && errHtml.includes('data-action="settings"'));
	assert.ok(sideHtml(cErr, assistantUi).includes('台账读取失败'));
	assert.ok(contentHtml(cErr, detailUi).includes('台账读取失败'));

	// 正常空：台账读到了但没有带助手的登记行——不出现设置 / 失败字样
	const cEmpty = comp([w], [], 'ready');
	const emptyHtml = contentHtml(cEmpty, assistantUi);
	assert.ok(emptyHtml.includes('暂无智能体'));
	assert.ok(!emptyHtml.includes('打开设置') && !emptyHtml.includes('读取失败'));
	assert.ok(sideHtml(cEmpty, assistantUi).includes('台账里暂无带「助手」的登记行'));
	assert.ok(contentHtml(cEmpty, detailUi).includes('尚无关联会话'));

	// 读取成功且有会话：智能体页正常列出，详情页会话区有内容
	const cOk = comp([w], [row], 'ready');
	const okHtml = contentHtml(cOk, assistantUi);
	assert.ok(okHtml.includes('MBP14 · WorkBuddy'));
	assert.ok(okHtml.includes('docs/a.md'));
	assert.ok(contentHtml(cOk, detailUi).includes('WorkBuddy'));
});

test('主题域页：无子域的顶级域组标题放大，带子域或非顶级的保持常规字号（0.9.1）', () => {
	const w1 = mk('a.md', { domain: '独立域', title: '甲' });
	const w2 = mk('b.md', { domain: '项目', title: '乙' });
	const w3 = mk('c.md', { domain: '项目/子域', title: '丙' });
	const c = comp([w1, w2, w3], [], 'ready');
	const html = contentHtml(c, { ...initialUi(), tab: 'domain', domain: 'ALL' });
	assert.ok(html.includes('<button class="pd-gcaret open" data-action="gfold" data-fold="d:独立域" aria-label="展开或收起">▸</button><span>独立域</span>'));
	// 有子域的顶级域、以及非顶级的子域组都保持常规字号
	assert.ok(html.includes('<button class="pd-gcaret open" data-action="gfold" data-fold="d:项目" aria-label="展开或收起">▸</button><span>项目</span>'));
	assert.ok(html.includes('<button class="pd-gcaret open" data-action="gfold" data-fold="d:项目/子域" aria-label="展开或收起">▸</button><span>项目/子域</span>'));
});

test('主题域页分组头带 data-domain（0.9.24 右键菜单锚点）：原大小写、未归域为空串；智能体页分组头不带', () => {
	const w1 = mk('a.md', { domain: '独立域', title: '甲' });
	const w2 = mk('b.md', { domain: null, title: '乙' }); // 未归域组
	const w3 = mk('c.md', { domain: '项目/子域', title: '丙' });
	const c = comp([w1, w2, w3], [], 'ready');
	const html = contentHtml(c, { ...initialUi(), tab: 'domain', domain: 'ALL' });
	// 分组头渲染原大小写域路径（右键菜单重命名/新建子域的基准）
	assert.ok(html.includes('data-domain="独立域"'), '域组头应有原值 data-domain');
	assert.ok(html.includes('data-domain="项目/子域"'), '子域组头应有原值 data-domain');
	assert.ok(html.includes('data-domain=""'), '未归域组头 data-domain 为空串（不出菜单）');
	// 智能体单实例页的分组头（data-project）不带 data-domain
	const inst = mk('docs/x.md', { title: 'X' });
	const fsRow = fs({ assistant: 'ZCode', anchorPath: 'docs/x.md' });
	const c2 = comp([inst], [fsRow], 'ready');
	const html2 = contentHtml(c2, { ...initialUi(), tab: 'assistant', assistant: 'ZCode@MBP14' });
	assert.ok(html2.includes('data-project='), '智能体页分组容器带 data-project');
	assert.ok(!html2.includes('data-domain='), '智能体页分组头不带 data-domain');
});

test('详情页：撤掉「存档」卡，任务清单 / 关联会话 / 相关资料各为一张卡独占一行（0.9.1）', () => {
	const w = mk('docs/a.md', { checklist: [{ text: '做一件事', done: false }] });
	const c = comp([w], [], 'ready');
	const html = contentHtml(c, { ...initialUi(), tab: 'focus', work: w.path });
	assert.ok(!html.includes('<span>存档</span>'));
	assert.ok(!html.includes('pd-archive-line'));
	for (const title of ['任务清单', '关联会话', '相关资料']) {
		assert.ok(html.includes(`<div class="pd-card"><div class="pd-card-title"><span>${title}</span>`));
	}
	assert.ok(html.includes('min="2000-01-01"') && html.includes('max="2100-12-31"'));
});

test('域树「全部工作」行去掉可点收起 caret——点击本就无效（树平铺不读 ALL 折叠态），改为隐藏占位；子域 caret 正常（0.9.21）', () => {
	const w1 = mk('a.md', { domain: 'PKM/仓库' }); // PKM 带子域，其 caret 可点；仓库为叶子
	const c = compute([w1], { today: new Date(), rootTags: ['PKM'], domainPaths: [], feishuSessions: [], ledgerState: 'ready', remindAt: 6, hardCap: 8, staleDays: 14 });
	const html = domainTreeHtml(c, { ...initialUi(), tab: 'domain', domain: 'ALL' });
	// ALL 行（第一个 pd-tnode）的 caret 是隐藏占位形态：none class + disabled，视觉上无收起按键
	const allRowStart = html.indexOf('data-action="node"');
	const caretStart = html.indexOf('pd-tcaret', allRowStart);
	const allCaret = html.slice(caretStart - 20, html.indexOf('</button>', caretStart));
	assert.ok(allCaret.includes('pd-tcaret none'), 'ALL 行 caret 应带 none（隐藏占位）');
	assert.ok(allCaret.includes('disabled'), 'ALL 行 caret 应 disabled');
	// 带子域的行 caret 正常可点（无 none）
	assert.ok(/class="pd-tcaret open"/.test(html), '带子域行 caret 应为 open 且可点');
});

test('分工说明置顶块：总览行的说明渲染为卡顶独立块，行下不重复；无总览行 / 无说明时不出块（0.9.20）', () => {
	const w = mk('docs/a.md');
	const rows = [
		fs({ assistant: 'WorkBuddy', anchorPath: 'docs/a.md', goal: '主下载通道' }),
		fs({ assistant: '', anchorPath: 'docs/a.md', name: 'docs/a.md · 会话分工', goal: '三通会话：主下载 / 对账 / 收尾' }),
	];
	const c = comp([w], rows, 'ready');
	const html = contentHtml(c, { ...initialUi(), tab: 'focus', work: w.path });
	// 置顶块渲染说明原文，且位于会话行列表之前
	assert.ok(html.includes('<div class="pd-overview">三通会话：主下载 / 对账 / 收尾</div>'));
	const blockIdx = html.indexOf('class="pd-overview"');
	const rowIdx = html.indexOf('class="pd-sess"');
	assert.ok(blockIdx > -1 && rowIdx > -1 && blockIdx < rowIdx);
	// 总览行保留作标识（0.9.17 置顶排序不变），但行下不再重复同一段说明
	assert.ok(html.includes('docs/a.md · 会话分工'));
	assert.equal(html.split('三通会话：主下载 / 对账 / 收尾').length - 1, 1);
	// 普通会话行的 goal 照旧显示行下小字
	assert.ok(html.includes('<div class="pd-sess-goal">主下载通道</div>'));
	// 无总览行：不出置顶块，普通行不受影响
	const html2 = contentHtml(comp([w], [rows[0]], 'ready'), { ...initialUi(), tab: 'focus', work: w.path });
	assert.ok(!html2.includes('pd-overview'));
	assert.ok(html2.includes('<div class="pd-sess-goal">主下载通道</div>'));
	// 总览行无说明（管的口为空）：行保留、不出块
	const noGoal = fs({ assistant: '', anchorPath: 'docs/a.md', name: 'docs/a.md · 会话分工', goal: '' });
	const html3 = contentHtml(comp([w], [noGoal], 'ready'), { ...initialUi(), tab: 'focus', work: w.path });
	assert.ok(html3.includes('docs/a.md · 会话分工'));
	assert.ok(!html3.includes('pd-overview'));
});


/* ---------- 0.9.2 ---------- */

test('智能体页左栏：「全部智能体」行在首位，计数为已归属工作的去重数；选中时高亮（0.9.2）', () => {
	const w1 = mk('docs/a.md', { domain: 'X' });
	const w2 = mk('docs/b.md', { domain: 'X' }); // 同时挂两个助手，计数只算一次
	const w3 = mk('docs/c.md'); // 没挂助手，不计入
	const rows = [
		fs({ assistant: 'WorkBuddy', anchorPath: 'docs/a.md', device: 'MBP14', project: '个人助理' }),
		fs({ assistant: 'ZCode', anchorPath: 'docs/a.md', device: 'MBP14', project: '公司管理' }),
		fs({ assistant: 'ZCode', anchorPath: 'docs/b.md', device: 'MBP14', project: '公司管理' }),
	];
	const c = comp([w1, w2, w3], rows, 'ready');
	const ui: UiState = { ...initialUi(), tab: 'assistant', assistant: ALL_ASSISTANTS };
	const side = sideHtml(c, ui);
	const allIdx = side.indexOf('data-action="assistantAll"');
	assert.ok(allIdx >= 0 && allIdx < side.indexOf('data-action="assistant"'));
	assert.ok(side.includes('<span class="pd-tname" title="全部智能体（点此收起左栏）">全部智能体</span><span class="pd-cnt">2</span>'));
	assert.ok(side.includes('pd-tnode active" data-action="assistantAll"'));
	// 未选中时不高亮
	const side2 = sideHtml(c, { ...ui, assistant: 'WorkBuddy@MBP14' });
	assert.ok(!side2.includes('active" data-action="assistantAll"'));
});

test('全部智能体视图：按智能体分组（组头 设备 · 智能体），行内带所属域（0.9.2）', () => {
	const w1 = mk('docs/a.md', { title: '甲', domain: 'X' });
	const w2 = mk('docs/b.md', { title: '乙', domain: 'Y' });
	const rows = [
		fs({ assistant: 'WorkBuddy', anchorPath: 'docs/a.md', device: 'MBP14', project: '个人助理' }),
		fs({ assistant: 'ZCode', anchorPath: 'docs/b.md', device: 'ECS', project: '公司管理' }),
	];
	const c = comp([w1, w2], rows, 'ready');
	const html = contentHtml(c, { ...initialUi(), tab: 'assistant', assistant: ALL_ASSISTANTS });
	assert.ok(html.includes('<h1>全部智能体</h1>'));
	assert.ok(html.includes('<button class="pd-gcaret open" data-action="gfold" data-fold="a:MBP14 · WorkBuddy" aria-label="展开或收起">▸</button><span>MBP14 · WorkBuddy</span>'));
	assert.ok(html.includes('<button class="pd-gcaret open" data-action="gfold" data-fold="a:ECS · ZCode" aria-label="展开或收起">▸</button><span>ECS · ZCode</span>'));
	assert.ok(html.includes('pd-row-domain">X</span>'));
	assert.ok(html.includes('未结项关联工作 2 项'));
});

test('左栏收起状态默认展开；收起只影响对应页签的字段（0.9.2）', () => {
	const ui = initialUi();
	assert.equal(ui.domainCollapsed, false);
	assert.equal(ui.assistantCollapsed, false);
});


/* ---------- 0.9.3 独立收起按钮 ---------- */

test('收起按钮：主区右上按页签给出 收起/展开 文案，聚焦页不出按钮（0.9.3）', () => {
	const base: UiState = initialUi();
	const dom: UiState = { ...base, tab: 'domain', domain: 'Software/Agent' };
	const html = sideToggleHtml(dom);
	assert.ok(html.includes('data-action="toggleSide"'));
	assert.ok(html.includes('‹ 收起左栏'));
	const collapsed = sideToggleHtml({ ...dom, domainCollapsed: true });
	assert.ok(collapsed.includes('› 展开左栏'));
	// 两个页签各记各的收起状态
	assert.equal(sideCollapsed({ ...dom, domainCollapsed: true, assistantCollapsed: false }), true);
	assert.equal(sideCollapsed({ ...base, tab: 'assistant', assistant: 'WorkBuddy', domainCollapsed: true, assistantCollapsed: false }), false);
	assert.equal(sideToggleHtml({ ...base, tab: 'focus' }), '');
});

test('收起按钮出现在主题域 / 智能体（含全部智能体）页头，不在聚焦页（0.9.3）', () => {
	const w = mk('docs/a.md', { title: '甲', domain: 'Software/Agent' });
	const rows = [fs({ assistant: 'WorkBuddy', anchorPath: 'docs/a.md', device: 'MBP14', project: '个人助理' })];
	const c = comp([w], rows, 'ready');
	const domHtml = contentHtml(c, { ...initialUi(), tab: 'domain', domain: 'Software/Agent' });
	assert.ok(domHtml.includes('pd-controls"><button class="pd-side-toggle"'));
	const asHtml = contentHtml(c, { ...initialUi(), tab: 'assistant', assistant: 'WorkBuddy@MBP14' });
	assert.ok(asHtml.includes('pd-controls"><button class="pd-side-toggle"'));
	const focusHtml = contentHtml(c, initialUi());
	assert.ok(!focusHtml.includes('pd-side-toggle'));
});

test('窄条文字 = 当前选中范围：域全路径 / 智能体名 / 全部（0.9.3）', () => {
	const base: UiState = initialUi();
	assert.equal(sideRailLabel({ ...base, tab: 'domain', domain: 'Software/Agent' }), 'Software / Agent');
	assert.equal(sideRailLabel({ ...base, tab: 'domain', domain: '4.1.PKM/2.个人PKM' }), '4.1.PKM / 2.个人PKM');
	assert.equal(sideRailLabel({ ...base, tab: 'domain', domain: 'ALL' }), '全部工作');
	assert.equal(sideRailLabel({ ...base, tab: 'domain', domain: '__unfiled__' }), '未归域');
	assert.equal(sideRailLabel({ ...base, tab: 'assistant', assistant: 'WorkBuddy' }), 'WorkBuddy');
	assert.equal(sideRailLabel({ ...base, tab: 'assistant', assistant: 'Hermes@ECS' }), 'ECS · Hermes');
	assert.equal(sideRailLabel({ ...base, tab: 'assistant', assistant: ALL_ASSISTANTS }), '全部智能体');
});


/* ---------- 0.9.4 智能体实例（助手 × 设备）+ 严格自锚 ---------- */

test('0.9.4：同助手多设备拆成独立实例（Hermes@MBP14 / Hermes@ECS），左栏带设备、页头 设备 · 助手', () => {
	const w1 = mk('docs/a.md', { title: '甲', domain: 'X' });
	const w2 = mk('docs/b.md', { title: '乙', domain: 'X' });
	const child = mk('docs/c.md', { title: '丙（子文档）', parentPath: 'docs/a.md' });
	const rows = [
		fs({ assistant: 'Hermes', anchorPath: 'docs/a.md', device: 'MBP14', project: '个人助理' }),
		fs({ assistant: 'Hermes', anchorPath: 'docs/b.md', device: 'ECS', project: '资料整理' }),
		fs({ assistant: 'ZCode', anchorPath: 'docs/c.md', device: 'MBP14' }),
	];
	const c = comp([w1, w2, child], rows, 'ready');
	const ui: UiState = { ...initialUi(), tab: 'assistant', assistant: 'Hermes@MBP14' };
	const side = sideHtml(c, ui);
	// 同一助手有两个实例：左栏带设备小标
	assert.ok(side.includes('data-assistant="Hermes@MBP14"'));
	assert.ok(side.includes('data-assistant="Hermes@ECS"'));
	assert.ok(side.includes('<span class="pd-tdev">ECS</span>'));
	// 单实例助手（ZCode）不带设备标
	assert.ok(side.includes('data-assistant="ZCode@MBP14"') && side.includes('>ZCode</span><span class="pd-cnt">'));
	// 各自主区：页头 设备 · 助手；不混实例、不含仅在子文档锚定里的项
	const mbp = contentHtml(c, ui);
	assert.ok(mbp.includes('<h1>MBP14 · Hermes</h1>'));
	assert.ok(mbp.includes('甲') && !mbp.includes('乙') && !mbp.includes('丙'));
	const ecs = contentHtml(c, { ...ui, assistant: 'Hermes@ECS' });
	assert.ok(ecs.includes('<h1>ECS · Hermes</h1>'));
	assert.ok(ecs.includes('乙') && !ecs.includes('甲'));
	// ZCode 的页面也不继承父工作上的锚：只列自身锚定文档（丙）
	const zc = contentHtml(c, { ...ui, assistant: 'ZCode@MBP14' });
	assert.ok(zc.includes('丙') && !zc.includes('甲'));
	// 全部智能体：组头按实例拆开
	const all = contentHtml(c, { ...ui, assistant: ALL_ASSISTANTS });
	assert.ok(all.includes('<button class="pd-gcaret open" data-action="gfold" data-fold="a:MBP14 · Hermes" aria-label="展开或收起">▸</button><span>MBP14 · Hermes</span>'));
	assert.ok(all.includes('<button class="pd-gcaret open" data-action="gfold" data-fold="a:ECS · Hermes" aria-label="展开或收起">▸</button><span>ECS · Hermes</span>'));
});

test('0.9.4：豆包工作按共享多端合并（设备并集、单个实例），WorkBuddy 手机端按设备独立成实例', () => {
	const a = mk('docs/a.md', { title: '甲' });
	const b = mk('docs/b.md', { title: '乙' });
	const c2 = mk('docs/c.md', { title: '丙' });
	const rows = [
		fs({ assistant: '豆包工作', anchorPath: 'docs/a.md', device: 'MBP14', project: '个人助理' }),
		fs({ assistant: '豆包工作', anchorPath: 'docs/c.md', device: 'iPhone15P', project: '个人助理' }),
		fs({ assistant: 'WorkBuddy', anchorPath: 'docs/a.md', device: 'MBP14', project: '个人助理' }),
		fs({ assistant: 'WorkBuddy', anchorPath: 'docs/b.md', device: 'iPhone15P', project: '手机云电脑' }),
	];
	const c = comp([a, b, c2], rows, 'ready');
	const insts = agentInstances([a, b, c2], rows, false);
	assert.deepEqual(
		insts.filter(i => i.assistant === '豆包工作').map(i => [i.key, i.device]),
		[['豆包工作', 'MBP14 / iPhone15P']],
	);
	assert.deepEqual(
		insts.filter(i => i.assistant === 'WorkBuddy').map(i => i.key).sort(),
		['WorkBuddy@MBP14', 'WorkBuddy@iPhone15P'],
	);
	const ui: UiState = { ...initialUi(), tab: 'assistant', assistant: '豆包工作' };
	// 0.9.18：共享实例页头去设备串（豆包工作自由切换环境，设备并集不再显示）
	assert.ok(contentHtml(c, ui).includes('<h1>豆包工作</h1>'));
	assert.ok(!contentHtml(c, ui).includes('iPhone15P / MBP14'));
	// 豆包工作左栏不带设备标（单实例）；WorkBuddy 有两个实例 → 带设备标
	const side = sideHtml(c, ui);
	assert.ok(side.includes('data-assistant="豆包工作"') && side.includes('>豆包工作</span><span class="pd-cnt">'));
	assert.ok(side.includes('<span class="pd-tdev">iPhone15P</span>'));
	// WorkBuddy 手机端实例按「智能体项目」分组：手机云电脑
	const phone = contentHtml(c, { ...ui, assistant: 'WorkBuddy@iPhone15P' });
	assert.ok(phone.includes('<h1>iPhone15P · WorkBuddy</h1>'));
	assert.ok(phone.includes('<button class="pd-gcaret open" data-action="gfold" data-fold="a:手机云电脑" aria-label="展开或收起">▸</button><span>手机云电脑</span>'));
	assert.ok(phone.includes('乙') && !phone.includes('甲'));
});

test('0.9.5：主题域组内按父子排树——父在上、子缩进在下、多层递归；父不在本组时子文档当根', () => {
	const domUi = (over: Partial<UiState> = {}): UiState => ({ ...initialUi(), tab: 'domain', domain: 'D', ...over });
	const parent = mk('docs/zuqiu.md', { title: '足球', domain: 'D' });
	const child = mk('docs/he.md', { title: '2027年贺岁杯', domain: 'D', parentPath: 'docs/zuqiu.md' });
	const c1 = comp([child, parent]);
	const html = contentHtml(c1, domUi());
	// 按名称序子文档（2027…）本来在父（足球）之前；现在父在上、子缩进挂在 pd-kids 里
	const ip = html.indexOf('data-path="docs/zuqiu.md"');
	const ic = html.indexOf('data-path="docs/he.md"');
	assert.ok(ip >= 0 && ic > ip, '父工作应排在子文档前面');
	assert.ok(html.includes('<div class="pd-kids"><div class="pd-row" draggable="true" data-action="open" data-path="docs/he.md"'));

	// 三层：个人Agent管理 → 豆包学习记录 → 豆包工作·AI同事
	const p = mk('docs/agent.md', { title: '个人Agent管理', domain: 'S' });
	const m = mk('docs/doubao.md', { title: '豆包学习记录', domain: 'S', parentPath: 'docs/agent.md' });
	const g = mk('docs/doubao-work.md', { title: '豆包工作·AI同事', domain: 'S', parentPath: 'docs/doubao.md' });
	const html2 = contentHtml(comp([g, m, p]), domUi({ domain: 'S' }));
	const i1 = html2.indexOf('docs/agent.md'), i2 = html2.indexOf('docs/doubao.md'), i3 = html2.indexOf('docs/doubao-work.md');
	assert.ok(i1 >= 0 && i2 > i1 && i3 > i2, '三层应逐层缩进');
	assert.equal((html2.match(/class="pd-kids"/g) ?? []).length, 2, '两层子级各包一个 pd-kids');

	// 父工作被隐藏（完成态、未开显示已完成）或子文档 domain 与父不同 → 子文档当根节点照常列出
	const hiddenParent = mk('docs/old.md', { title: '旧父', domain: 'S', status: '完成' });
	const orphan = mk('docs/orphan.md', { title: '孤儿', domain: 'S', parentPath: 'docs/old.md' });
	const otherDom = mk('docs/fam.md', { title: '家庭资料库搭建与结构', domain: '家庭日常', parentPath: 'docs/doubao.md' });
	const html3 = contentHtml(comp([hiddenParent, orphan]), domUi({ domain: 'S' }));
	assert.ok(html3.includes('data-path="docs/orphan.md"'), '父被隐藏时子文档仍列出');
	assert.ok(!html3.includes('<div class="pd-kids">'), '父不在本组时不缩进，当根节点');
	const html4 = contentHtml(comp([hiddenParent, orphan, m, p, otherDom]), domUi({ domain: '家庭日常' }));
	assert.ok(html4.includes('家庭资料库搭建与结构') && !html4.includes('<div class="pd-kids">'), '子文档 domain 与父不同：在自域当根');

	// 按优先级排序：父（低）仍排在子（高）之上，子只在父下面按优先级排
	const lp = mk('docs/lp.md', { title: '甲父', domain: 'D', priority: '低' });
	const hk = mk('docs/hk.md', { title: '乙子', domain: 'D', priority: '高', parentPath: 'docs/lp.md' });
	const h2 = contentHtml(comp([hk, lp]), domUi({ sort: 'priority' }));
	assert.ok(h2.indexOf('docs/lp.md') < h2.indexOf('docs/hk.md'));

	// 0.9.6：沿用 0.7.6 既有口径——同层先分档（无子任务的在前、带子任务的垫后），档内再按名称 / 优先级
	const leaf = mk('docs/aa-leaf.md', { title: '甲叶子', domain: 'D' });
	const hub = mk('docs/zb-hub.md', { title: '乙主干', domain: 'D' });
	const kid = mk('docs/zb-kid.md', { title: '丙子项', domain: 'D', parentPath: 'docs/zb-hub.md' });
	const h3 = contentHtml(comp([hub, kid, leaf]), domUi());
	const jLeaf = h3.indexOf('docs/aa-leaf.md'), jHub = h3.indexOf('docs/zb-hub.md'), jKid = h3.indexOf('docs/zb-kid.md');
	assert.ok(jLeaf >= 0 && jHub > jLeaf && jKid > jHub, '无子任务的叶子在前；带子任务的父在后，子缩进挂其下');
	// 同一父下：无子任务的子在前，带子任务的子垫后（都是父工作的孩子：ZCode学习记录 带子、其余叶子）
	const pc = mk('docs/pc.md', { title: '父', domain: 'D' });
	const cLeaf = mk('docs/c-leaf.md', { title: '甲叶子子项', domain: 'D', parentPath: 'docs/pc.md' });
	const cMid = mk('docs/c-mid.md', { title: '乙带子子项', domain: 'D', parentPath: 'docs/pc.md' });
	const cGrand = mk('docs/c-grand.md', { title: '丙孙项', domain: 'D', parentPath: 'docs/c-mid.md' });
	const h4 = contentHtml(comp([pc, cMid, cGrand, cLeaf]), domUi());
	const k1 = h4.indexOf('docs/c-leaf.md'), k2 = h4.indexOf('docs/c-mid.md'), k3 = h4.indexOf('docs/c-grand.md');
	assert.ok(k1 >= 0 && k2 > k1 && k3 > k2, '子层同样：无子的子项在前，带子的子项垫后，孙项缩进其下');
});

test('0.9.9：详情页任务清单隐藏已完成项、保留原始索引（写回不错位）；全部完成时给独立空态', () => {
	const w = mk('docs/a.md', {
		checklist: [
			{ text: '已做甲', done: true },
			{ text: '待做乙', done: false },
			{ text: '已做丙', done: true },
			{ text: '待做丁', done: false },
		],
	});
	const c = comp([w], [], 'ready');
	const html = contentHtml(c, { ...initialUi(), tab: 'focus', work: w.path });
	assert.ok(!html.includes('已做甲') && !html.includes('已做丙'), '已完成项不再显示');
	assert.ok(html.includes('待做乙') && html.includes('待做丁'), '未完成项照常显示');
	assert.ok(html.includes('data-task="1"') && html.includes('data-task="3"'), 'data-task 保留原始索引');
	assert.ok(!html.includes('data-task="0"') && !html.includes('data-task="2"'));
	assert.ok(html.includes('2 / 4'), '卡片计数仍显示已完成 / 总数');
	const allDone = mk('docs/b.md', { checklist: [{ text: '已做', done: true }] });
	const html2 = contentHtml(comp([allDone], [], 'ready'), { ...initialUi(), tab: 'focus', work: allDone.path });
	assert.ok(html2.includes('全部已完成') && !html2.includes('暂无任务清单'));
});

test('0.9.10：窄屏（≤640px）收起左栏时布局转纵向，横向通栏窄条不挤掉主区清单', () => {
	const css = readFileSync(resolve(process.cwd(), 'styles.css'), 'utf8');
	const narrow = css.slice(css.indexOf('@container (max-width: 640px)'));
	assert.ok(narrow.includes('.pd.pd-side-collapsed .pd-layout { flex-direction: column; }'));
	assert.ok(narrow.includes('.pd.pd-side-collapsed .pd-content { width: 100%; min-height: 0; }'));
	assert.ok(narrow.includes('.pd-rail-label { writing-mode: horizontal-tb; max-width: 100%; min-width: 0; }'));
});

test('0.9.11：清理按钮仅出现在「完成 + #Archive + 无子文档」的工作上，列表行与详情页「完成」标签后都添加', () => {
	const ready = mk('docs/ready.md', { title: '可清理', status: '完成', archived: true, domain: 'Software/VC', priority: '高' });
	const noArchive = mk('docs/no-archive.md', { title: '未归档', status: '完成' });
	const hasKid = mk('docs/has-kid.md', {
		title: '有子文档',
		status: '完成',
		archived: true,
		children: [{ path: 'docs/kid.md', title: '子', mtime: 0 }],
	});
	const active = mk('docs/active.md', { title: '进行中', status: '进行', archived: true });
	const c = comp([ready, noArchive, hasKid, active], [], 'ready');
	assert.equal(canRetireWork(ready), true);
	assert.equal(canRetireWork(noArchive), false);
	assert.equal(canRetireWork(hasKid), false);
	assert.equal(canRetireWork(active), false);

	const btn = (w: Work) => `data-action="retireWork" data-path="${w.path}"`;
	// 主题域列表行（rowHtml）与聚焦页列表行（focusNode）两处渲染
	const domHtml = contentHtml(c, { ...initialUi(), tab: 'domain', domain: 'Software/VC', showClosed: true });
	assert.ok(domHtml.includes(btn(ready)));
	assert.ok(!domHtml.includes(btn(noArchive)) && !domHtml.includes(btn(hasKid)));
	const jChip = domHtml.indexOf('>完成</span>'), jBtn = domHtml.indexOf(btn(ready));
	assert.ok(jChip >= 0 && jBtn > jChip, '列表行里按钮紧跟在「完成」标签之后');
	const focusHigh = contentHtml(c, { ...initialUi(), tab: 'focus', showClosed: true, scope: 'high' });
	assert.ok(focusHigh.includes(btn(ready)), '聚焦页高优先级树（focusNode）同样渲染按钮');
	const focusAll = contentHtml(c, { ...initialUi(), tab: 'focus', showClosed: true, scope: 'all' });
	assert.ok(focusAll.includes(btn(ready)), '聚焦页全部未结项（rowHtml）同样渲染按钮');
	assert.ok(!focusHigh.includes(btn(noArchive)) && !focusHigh.includes(btn(hasKid)));
	// 详情页：状态下拉（完成）后紧跟清理按钮
	const detail = contentHtml(c, { ...initialUi(), tab: 'focus', work: ready.path });
	assert.ok(detail.includes(btn(ready)));
	assert.ok(detail.indexOf('data-edit="status"') < detail.indexOf(btn(ready)));
	const noBtnDetail = contentHtml(c, { ...initialUi(), tab: 'focus', work: noArchive.path });
	assert.ok(!noBtnDetail.includes('data-action="retireWork"'));
});

test('0.9.12：清理后导航——详情页跳父工作，无父回上次域/智能体列表，列表页里不动', () => {
	const parent = mk('docs/parent.md', { title: '父', status: '进行' });
	const child = mk('docs/child.md', { title: '子', status: '完成', archived: true, parentPath: parent.path });
	const lone = mk('docs/lone.md', { title: '孤', status: '完成', archived: true });
	const works = [parent, child, lone];
	const domainList: UiState = { ...initialUi(), tab: 'domain', domain: 'Software/VC' };
	const assistantList: UiState = { ...initialUi(), tab: 'assistant', assistant: 'WorkBuddy@MBP14', assistantCollapsed: true };
	const focusList: UiState = { ...initialUi(), tab: 'focus', scope: 'all' };

	// 列表页里清理：视图与历史都不动
	const onList = retireViewState(domainList, [], lone.path, works);
	assert.equal(onList.ui, domainList);
	assert.deepEqual(onList.history, []);

	// 详情页清理有父工作的工作：跳到父工作，返回键回到列表
	const childDetail: UiState = { ...domainList, work: child.path };
	const toParent = retireViewState(childDetail, [domainList], child.path, works);
	assert.equal(toParent.ui.work, parent.path);
	assert.equal(toParent.ui.tab, 'domain');
	assert.deepEqual(toParent.history, [domainList]);

	// 详情页清理无父工作的工作：回到进入详情前最近一次列表态（主题域 / 智能体 / 聚焦）
	const loneFromDomain = retireViewState({ ...domainList, work: lone.path }, [domainList], lone.path, works);
	assert.equal(loneFromDomain.ui.work, null);
	assert.equal(loneFromDomain.ui.tab, 'domain');
	assert.equal(loneFromDomain.ui.domain, 'Software/VC');
	assert.deepEqual(loneFromDomain.history, []);
	const loneFromAssistant = retireViewState({ ...assistantList, work: lone.path }, [assistantList], lone.path, works);
	assert.equal(loneFromAssistant.ui.work, null);
	assert.equal(loneFromAssistant.ui.tab, 'assistant');
	assert.equal(loneFromAssistant.ui.assistant, 'WorkBuddy@MBP14');
	assert.equal(loneFromAssistant.ui.assistantCollapsed, true);
	const loneFromFocus = retireViewState({ ...focusList, work: lone.path }, [focusList], lone.path, works);
	assert.equal(loneFromFocus.ui.tab, 'focus');
	assert.equal(loneFromFocus.ui.work, null);

	// 多级详情（列表 → 父详情 → 子详情）：清理无父的子后回到列表，不残留中间详情历史
	const nested = retireViewState({ ...domainList, work: lone.path }, [domainList, { ...domainList, work: parent.path }], lone.path, works);
	assert.equal(nested.ui.work, null);
	assert.equal(nested.ui.tab, 'domain');
	assert.deepEqual(nested.history, []);
});
