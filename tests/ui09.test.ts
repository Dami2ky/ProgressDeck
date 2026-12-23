import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	assistantDevices,
	assistantNames,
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
import { toggleChecklistInText } from '../src/vaultReader';
import { ALL_ASSISTANTS, contentHtml, initialUi, sideHtml, UiState } from '../src/templates';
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
	assert.deepEqual(workAssistantMeta(w, 'ZCode', rows), { project: '公司管理', device: 'MBP14' });
	assert.deepEqual(workAssistantMeta(w, '其他', rows), { project: '个人助理', device: 'iPhone15P' });
	const noDev = [fs({ assistant: 'Hermes', anchorPath: 'docs/a.md' })];
	assert.equal(workAssistantMeta(w, 'Hermes', noDev).device, DEFAULT_DEVICE);
	assert.equal(assistantDevices('Hermes', noDev), 'MBP14');
	assert.equal(assistantDevices('Hermes', [fs({ assistant: 'Hermes', device: 'MBP14/iPhone15P' })]), 'MBP14 / iPhone15P');
});

test('assistantNames：只列台账里出现过的助手，按可见工作数降序', () => {
	const w1 = mk('docs/a.md');
	const w2 = mk('docs/b.md', { status: '完成' });
	const rows = [
		fs({ assistant: '豆包工作', anchorPath: 'docs/a.md' }),
		fs({ assistant: 'WorkBuddy', anchorPath: 'docs/a.md' }),
		fs({ assistant: 'WorkBuddy', anchorPath: 'docs/b.md' }),
		fs({ assistant: 'Hermes', anchorPath: null }),
	];
	assert.deepEqual(assistantNames([w1, w2], rows, false), ['WorkBuddy', '豆包工作', 'Hermes']);
	assert.deepEqual(assistantNames([w1, w2], rows, true), ['WorkBuddy', '豆包工作', 'Hermes']);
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
	assert.ok(html.includes('<div class="pd-dhead pd-dhead-lg"><span>独立域</span>'));
	// 有子域的顶级域、以及非顶级的子域组都保持常规字号
	assert.ok(html.includes('<div class="pd-dhead"><span>项目</span>'));
	assert.ok(html.includes('<div class="pd-dhead"><span>项目/子域</span>'));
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
	const side2 = sideHtml(c, { ...ui, assistant: 'WorkBuddy' });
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
	assert.ok(html.includes('<div class="pd-dhead"><span>MBP14 · WorkBuddy</span>'));
	assert.ok(html.includes('<div class="pd-dhead"><span>ECS · ZCode</span>'));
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
	const asHtml = contentHtml(c, { ...initialUi(), tab: 'assistant', assistant: 'WorkBuddy' });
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
	assert.equal(sideRailLabel({ ...base, tab: 'assistant', assistant: ALL_ASSISTANTS }), '全部智能体');
});
