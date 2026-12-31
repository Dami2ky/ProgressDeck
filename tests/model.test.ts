import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	buildTree,
	byDue,
	byList,
	calendarDays,
	checklistRatio,
	Computed,
	compute,
	inDomain,
	isPriority,
	isStatus,
	anchorMatchesWork,
	mergeSessions,
	normSessionId,
	sessionReach,
	treeSort,
	groupInnerSort,
	hideFolded,
	byPriorityThenTitle,
	pctShares,
	pickActiveFeishu,
	projectWritableRows,
	descendantWorks,
	runChecks,
	silentDays,
	sessionBadgeDevice,
	workAssistantMeta,
	workInstances,
	workSessionNames,
	matchesQuery,
	sessionInstances,
	agentInstances,
	Work,
} from '../src/model';
import type { FeishuSession } from '../src/feishuReader';
import type { GuardSession } from '../src/goalGuardReader';

const today = new Date(2026, 11, 16);
const at = (daysAgo: number) => new Date(2026, 11, 16 - daysAgo).getTime();
const inDays = (n: number) => new Date(2026, 11, 16 + n);
const checks = (done: number, total: number) =>
	Array.from({ length: total }, (_, i) => ({ text: `任务 ${i + 1}`, done: i < done }));
const kids = (...days: number[]) => days.map((d, i) => ({ path: `child-${i}`, title: `子文档 ${i}`, mtime: at(d) }));

function work(partial: Partial<Work> & { path: string }): Work {
	return {
		status: '进行',
		priority: '中',
		domain: null,
		archived: false,
		next: '',
		review: null,
		mtime: at(1),
		checklist: [],
		children: [],
		parentPath: null,
		...partial,
		title: partial.title ?? partial.path,
	};
}

const d = (domain: string) => ({ domain });

/** 与 P0 演示相同的 9 项合成工作，覆盖四个状态、有无清单、有无子文档、未归域。 */
const works: Work[] = [
	work({ path: 'w1', status: '进行', priority: '高', ...d('AIagent/多Agent协同'), review: inDays(0), mtime: at(1), checklist: checks(3, 5), children: kids(1, 4) }),
	work({ path: 'w2', status: '进行', priority: '中', ...d('Obsidian/插件'), review: inDays(-3), mtime: at(2) }),
	work({ path: 'w3', status: '进行', priority: '高', ...d('NAS与资料/去重'), review: inDays(5), mtime: at(21), checklist: checks(1, 4), children: kids(21, 22, 25) }),
	work({ path: 'w4', status: '进行', priority: '中', ...d('编程/Python'), review: inDays(2), mtime: at(4), checklist: checks(2, 8), children: kids(4) }),
	work({ path: 'w5', status: '进行', priority: '低', ...d('编程/TypeScript'), review: inDays(-1), mtime: at(9) }),
	work({ path: 'w6', status: '计划', priority: '中', ...d('知识管理/标签体系'), mtime: at(12) }),
	work({ path: 'w7', status: '完成', priority: '中', ...d('知识管理/笔记规范'), mtime: at(30), checklist: checks(4, 4), children: kids(32, 30) }),
	work({ path: 'w8', status: '搁置', priority: '低', ...d('自动化/脚本'), review: inDays(10), mtime: at(25), children: kids(25) }),
	work({ path: 'w9', status: '计划', priority: '低', mtime: at(2) }),
];

const ROOTS = ['AIagent', 'Obsidian', 'NAS与资料', '知识管理', '自动化', '编程', '家庭资料'];
const ALL_TAGS = [
	'AIagent', 'AIagent/多Agent协同', 'AIagent/技能系统', 'AIagent/记忆管理',
	'Obsidian', 'Obsidian/插件', 'Obsidian/信息架构',
	'NAS与资料', 'NAS与资料/去重',
	'知识管理', '知识管理/标签体系', '知识管理/笔记规范',
	'自动化', '自动化/脚本',
	'编程', '编程/Python', '编程/TypeScript',
	'家庭资料',
];
const opts = { today, rootTags: ROOTS, domainPaths: ALL_TAGS, remindAt: 6, hardCap: 8, staleDays: 14 };
const by = Object.fromEntries(works.map(w => [w.path, w]));

test('状态与优先级只认枚举里的值', () => {
	assert.equal(isStatus('进行'), true);
	assert.equal(isStatus(' 进行 '), true);
	assert.equal(isStatus('计划'), true);
	assert.equal(isStatus('在用'), true);
	assert.equal(isStatus('进行中'), false);
	assert.equal(isStatus('选题'), false);
	assert.equal(isStatus('已完成'), false);
	assert.equal(isStatus('in-progress'), false);
	assert.equal(isStatus(2), false);
	assert.equal(isPriority('高'), true);
	assert.equal(isPriority('紧急'), false);
});

test('日历日差不受时刻影响', () => {
	assert.equal(calendarDays(new Date(2026, 11, 15), new Date(2026, 11, 16)), 1);
	assert.equal(calendarDays(new Date(2026, 11, 15, 23, 30), new Date(2026, 11, 16, 0, 30)), 1);
	assert.equal(calendarDays(new Date(2026, 11, 16), new Date(2026, 11, 16)), 0);
	assert.equal(calendarDays(new Date(2026, 11, 16), new Date(2026, 11, 10)), -6);
});

test('静默天数取主选题和子文档里最近的一次修改', () => {
	const c = compute(works, opts);
	assert.equal(silentDays(by.w1, today), 1);
	assert.equal(silentDays(by.w3, today), 21); // 子文档 21、22、25 天前，都不比主选题新
	assert.equal(silentDays(by.w7, today), 30);
	assert.equal(c.works.length, 9);
});

test('各状态工作数之和等于总数', () => {
	const c = compute(works, opts);
	assert.equal(c.total, 9);
	assert.deepEqual(
		Object.fromEntries(Object.entries(c.byStatus).map(([k, v]) => [k, v.length])),
		{ 计划: 2, 进行: 5, 在用: 0, 搁置: 1, 完成: 1 },
	);
});

test('待回顾：回顾日 ≤ 今天且未完成，按优先级、回顾日排序', () => {
	const c = compute(works, opts);
	assert.deepEqual(c.due.map(w => w.path), ['w1', 'w2', 'w5']); // 高（今天）→ 中（逾期 3 天）→ 低（逾期 1 天）
	assert.deepEqual(c.due.map(w => w.priority), ['高', '中', '低']);
	assert.equal(c.due.some(w => w.status === '完成'), false);
	assert.equal(c.due.some(w => w.path === 'w8'), false); // 10 天后才回顾
	// 已完成的工作即使回顾日已过也不进待回顾
	const done = compute([work({ path: 'x', status: '完成', review: inDays(-5) })], opts);
	assert.equal(done.due.length, 0);
	// 搁置的工作到了回顾日仍然要提醒
	const held = compute([work({ path: 'y', status: '搁置', review: inDays(0) })], opts);
	assert.equal(held.due.length, 1);
});

test('byDue 同优先级时回顾日早的在前，没有回顾日的排在后面', () => {
	const list = [
		work({ path: 'none', priority: '高' }),
		work({ path: 'later', priority: '高', review: inDays(0) }),
		work({ path: 'earlier', priority: '高', review: inDays(-9) }),
	];
	assert.deepEqual([...list].sort((a, b) => byDue(a, b, today)).map(w => w.path), ['earlier', 'later', 'none']);
});

test('byList 按状态、优先级、标题排', () => {
	const list = [
		work({ path: 'b', status: '进行', priority: '低' }),
		work({ path: 'a', status: '完成' }),
		work({ path: 'd', status: '进行', priority: '高' }),
		work({ path: 'c', status: '计划', priority: '低' }),
	];
	assert.deepEqual([...list].sort((a, b) => byList(a, b, today)).map(w => w.path), ['c', 'd', 'b', 'a']);
});

test('静默预警只含进行且达到阈值的工作', () => {
	const c = compute(works, opts);
	assert.deepEqual(c.stale.map(w => w.path), ['w3']);
	assert.equal(c.stale.every(w => w.status === '进行'), true);
	// 搁置 25 天没有动静不算静默预警
	assert.equal(c.stale.some(w => w.path === 'w8'), false);
	// 阈值调低后，9 天没动静的 TypeScript 学习也进来
	const looser = compute(works, { ...opts, staleDays: 9 });
	assert.deepEqual(looser.stale.map(w => w.path), ['w3', 'w5']);
});

test('待补 #Archive：完成却没打标签才进，按修改时间倒序', () => {
	const list = [
		work({ path: 'a', status: '完成', mtime: at(2) }),
		work({ path: 'b', status: '完成', archived: true, mtime: at(1) }),
		work({ path: 'c', status: '进行', mtime: at(0) }),
		work({ path: 'd', status: '完成', mtime: at(9) }),
	];
	assert.deepEqual(compute(list, opts).unarchived.map(w => w.path), ['a', 'd']);
	assert.equal(compute(list, opts).unarchived.every(w => w.status === '完成' && !w.archived), true);
	// 进行未消化是正常过渡，不算异常
	assert.equal(compute([work({ path: 'x', status: '进行' })], opts).unarchived.length, 0);
	assert.equal(compute([work({ path: 'y', status: '完成', archived: true })], opts).unarchived.length, 0);
});

test('域根数量：6 个以内正常，7～8 个提醒，超过上限高亮', () => {
	assert.equal(compute(works, opts).rootCount, 7);
	assert.equal(compute(works, opts).rootLevel, 'warn');
	assert.equal(compute(works, { ...opts, rootTags: ROOTS.slice(0, 6) }).rootLevel, 'ok');
	assert.equal(compute(works, { ...opts, rootTags: [...ROOTS, '第八个'] }).rootLevel, 'warn'); // 正好 8 个还没超
	assert.equal(compute(works, { ...opts, rootTags: [...ROOTS, '第八个', '第九个'] }).rootLevel, 'over');
	assert.equal(compute(works, { ...opts, rootTags: [] }).rootLevel, 'ok');
});

test('域树由各工作的 domain 值长出来，数字汇总到各级', () => {
	const tree = buildTree(ALL_TAGS, ROOTS, works);
	const names = tree.map(r => r.name);
	assert.deepEqual(names, ROOTS);
	const countOf = (path: string, nodes = tree): number | null => {
		for (const n of nodes) {
			if (n.path.toLowerCase() === path.toLowerCase()) return n.count;
			const hit = countOf(path, n.children);
			if (hit !== null) return hit;
		}
		return null;
	};
	assert.equal(countOf('知识管理'), 2);
	assert.equal(countOf('知识管理/标签体系'), 1);
	assert.equal(countOf('编程'), 2);
	assert.equal(countOf('编程/Python'), 1);
	assert.equal(countOf('家庭资料'), 0);
	// 下级分支只从工作用到的路径生长：没人用的路径不再出现
	assert.equal(countOf('AIagent/技能系统'), null);
	assert.equal(countOf('AIagent/记忆管理'), null);
	// 不在根清单里的路径不算域
	assert.equal(countOf('software/feishu'), null);
});

test('域树不分大小写，根的写法跟随库里的标签', () => {
	const tree = buildTree(['aiagent/多agent协同', 'PKM'], ['AIagent', 'pkm'], [
		work({ path: 'w', ...d('AIAGENT/多Agent协同') }),
	]);
	// 设置里写 AIagent、pkm；库里写的是 aiagent… 和 PKM，显示时用库里的写法
	assert.deepEqual(tree.map(r => r.name), ['aiagent', 'PKM']);
	assert.deepEqual(tree.map(r => r.path), ['AIagent', 'pkm']); // 路径仍是设置里的写法
	assert.equal(tree[0].children[0].count, 1); // 工作上的大小写不同也能汇总进去
	// 清单里重复的根只算一个
	assert.equal(buildTree([], ['AIagent', 'aiagent', ' '], []).length, 1);
	// 库里没有的根也照样显示
	assert.deepEqual(buildTree([], ['全新的根'], []).map(r => r.name), ['全新的根']);
});

test('域筛选包含下级，且不分大小写', () => {
	assert.equal(inDomain(by.w4, 'ALL'), true);
	assert.equal(inDomain(by.w9, 'NONE'), true);
	assert.equal(inDomain(by.w4, 'NONE'), false);
	assert.equal(inDomain(by.w4, '编程'), true);
	assert.equal(inDomain(by.w4, 'python'), false);
	assert.equal(inDomain(by.w5, '编程/TypeScript'), true);
	assert.equal(inDomain(work({ path: 'w', ...d('AIAGENT/x') }), 'AIagent'), true);
	const scoped = compute(works.filter(w => inDomain(w, '编程')), opts);
	assert.equal(scoped.total, 2);
});

test('未归域的工作单独成桶', () => {
	const c = compute(works, opts);
	assert.deepEqual(c.unfiled.map(w => w.path), ['w9']);
});

test('勾选率由清单派生，没有清单时为空', () => {
	assert.deepEqual(checklistRatio(by.w4), { done: 2, total: 8 });
	assert.deepEqual(checklistRatio(by.w7), { done: 4, total: 4 });
	assert.equal(checklistRatio(by.w2), null);
});

test('占比取整后合计正好 100%', () => {
	assert.deepEqual(pctShares([2, 5, 1, 1]), [22, 56, 11, 11]); // 22.22 55.56 11.11 11.11，小数部分最大的那个进位
	assert.equal(pctShares([1, 1, 1]).reduce((a, b) => a + b, 0), 100);
	assert.deepEqual(pctShares([1, 1, 1]), [34, 33, 33]);
	assert.equal(pctShares([1, 1, 1, 1, 1, 1]).reduce((a, b) => a + b, 0), 100);
	assert.deepEqual(pctShares([0, 0]), [0, 0]);
});

test('口径自洽校验全部通过，数据对不上时能发现', () => {
	assert.equal(runChecks(compute(works, opts)).every(x => x.ok), true);
	assert.equal(runChecks(compute([], opts)).every(x => x.ok), true);
	const broken = { ...compute(works, opts), total: 99 } as Computed;
	assert.equal(runChecks(broken).some(x => !x.ok), true);
	const misplaced = { ...compute(works, opts), unfiled: [] } as Computed;
	assert.equal(runChecks(misplaced).some(x => !x.ok), true);
});

test('最近动静按修改时间倒序取前 5', () => {
	// 1 天前 w1；2 天前 w2、w9（并列时保持读入顺序）；4 天前 w4；9 天前 w5
	assert.deepEqual(compute(works, opts).recent.map(w => w.path), ['w1', 'w2', 'w9', 'w4', 'w5']);
});

/* ---------- 会话合并（0.6.4） ---------- */

const guardOf = (sid: string, headline: string, on = 3, partial = 1, off = 0): GuardSession => ({
	sid,
	headline,
	updated: '2026-12-20 00:56:19',
	anchors: [],
	verdicts: { on, partial, off },
	mtime: 0,
});
const feishuOf = (over: Partial<FeishuSession> & { name: string }): FeishuSession => ({
	assistant: 'ZCode',
	status: '活跃',
	anchorPath: null,
	sessionId: '',
	goal: '',
	device: '',
	...over,
});

test('normSessionId：去 sess_ 前缀与空白、不分大小写；doubao-/local- 原样', () => {
	assert.equal(normSessionId(' sess_ABC-1 '), 'abc-1');
	assert.equal(normSessionId('doubao-38459935522674178'), 'doubao-38459935522674178');
	assert.equal(normSessionId('local-abcd'), 'local-abcd');
	assert.equal(normSessionId(''), '');
});

test('mergeSessions：台账行按 session ID 配到 goal-guard，目标与判定合并成一行', () => {
	const rows = mergeSessions(
		[guardOf('sess_abc-1', '进行服务器 AliECS 管理（ECS 运维与资料落档）', 23, 0, 1)],
		[feishuOf({ name: 'AliECS', assistant: 'WorkBuddy', sessionId: 'ABC-1' })],
	);
	assert.deepEqual(rows, [
		{
			title: 'AliECS',
			badge: 'WorkBuddy · 活跃',
			goal: '进行服务器 AliECS 管理（ECS 运维与资料落档）',
			detail: '2026-12-20 00:56:19 · 直接 23 · 相关 0 · 偏离 1',
		},
	]);
});

test('mergeSessions：配不到 goal-guard 的台账行用「管的口」兜底，无判定', () => {
	const rows = mergeSessions(
		[guardOf('sess_other', '别的会话')],
		[feishuOf({ name: 'ECS飞书会话', assistant: 'Hermes', sessionId: '20261218_120549_x', goal: 'ECS 资料同步' })],
	);
	assert.deepEqual(rows, [{ title: 'ECS飞书会话', badge: 'Hermes · 活跃', goal: 'ECS 资料同步', detail: '' }]);
});

test('mergeSessions：只登记了 goal-guard、没台账条目的会话不显示（0.6.6 Damien 定）；配走的不重复出现', () => {
	const g1 = guardOf('sess_paired', '配上的会话');
	const g2 = guardOf('sess_alone', '只登记了 goal-guard 的会话');
	const rows = mergeSessions(
		[g1, g2],
		[feishuOf({ name: 'QuotaDeck', status: '', sessionId: 'sess_paired', goal: '台账快照目标（应被 headline 覆盖）' })],
	);
	assert.deepEqual(rows, [
		{ title: 'QuotaDeck', badge: 'ZCode', goal: '配上的会话', detail: '2026-12-20 00:56:19 · 直接 3 · 相关 1 · 偏离 0' },
	]);
	// 只有一路 goal-guard 时（如 ZCode技能机制）= 会话 0
	assert.deepEqual(mergeSessions([g2], []), []);
});

test('mergeSessions：徽标带来源设备——台账行用「设备」列（0.6.6 起不再有纯 goal-guard 行）', () => {
	const rows = mergeSessions(
		[],
		[
			feishuOf({ name: '甲', assistant: 'WorkBuddy', sessionId: 'x1', device: 'MBP14' }),
			feishuOf({ name: '乙', assistant: 'Hermes', status: '', sessionId: 'x2', device: 'ECS' }),
			feishuOf({ name: '丙', assistant: 'ZCode', sessionId: 'x3' }),
		],
	);
	assert.deepEqual(rows.map(r => r.badge), ['MBP14 · WorkBuddy · 活跃', 'ECS · Hermes', 'ZCode · 活跃']);
});

test('mergeSessions：两路都空 = 无会话行；台账行缺 session ID 也能兜底显示', () => {
	assert.deepEqual(mergeSessions([], []), []);
	const rows = mergeSessions([], [feishuOf({ name: '甲', assistant: '', status: '' })]);
	assert.deepEqual(rows, [{ title: '甲', badge: '', goal: '', detail: '' }]);
});

test('pickActiveFeishu：滤掉「删除」报废行；同一 session ID 只留第一条；无 ID 行不去重', () => {
	const rows: FeishuSession[] = [
		feishuOf({ name: '活跃行', sessionId: 'sess_d2e08977', status: '活跃' }),
		feishuOf({ name: '删除行（同 sid 的报废壳）', sessionId: 'sess_d2e08977', status: '删除' }),
		feishuOf({ name: '后到的重复行', sessionId: 'sess_d2e08977', status: '活跃' }),
		feishuOf({ name: '无 ID 历史行甲' }),
		feishuOf({ name: '无 ID 历史行乙' }),
	];
	assert.deepEqual(pickActiveFeishu(rows).map(s => s.name), ['活跃行', '无 ID 历史行甲', '无 ID 历史行乙']);
});

test('anchorMatchesWork：锚不带 .md 后缀也算匹配（0.6.8 宽容）；带后缀、大小写不敏感、空值不匹配', () => {
	assert.equal(anchorMatchesWork('4.4.人文/4.设备系统/控制箱', '4.4.人文/4.设备系统/控制箱.md'), true);
	assert.equal(anchorMatchesWork('4.4.人文/4.设备系统/控制箱.md', '4.4.人文/4.设备系统/控制箱.md'), true);
	assert.equal(anchorMatchesWork('4.4.人文/4.设备系统/控制箱.MD', '4.4.人文/4.设备系统/控制箱.md'), true);
	assert.equal(anchorMatchesWork('4.4.人文/4.设备系统/别的.md', '4.4.人文/4.设备系统/控制箱.md'), false);
	assert.equal(anchorMatchesWork('4.4.人文/4.设备系统/控制箱', '4.4.人文/4.设备系统/控制'), false);
	assert.equal(anchorMatchesWork(null, 'x.md'), false);
	assert.equal(anchorMatchesWork('', 'x.md'), false);
});

test('sessionReach：锚在本工作/父工作/子文档都算命中（0.6.9 层级继承）', () => {
	const parent = work({ path: '汇总.md', title: '汇总' });
	const self = work({ path: '活动流程.md', title: '活动流程', parentPath: '汇总.md' });
	const pwork = work({ path: '汇总.md', title: '汇总', children: [{ path: '活动流程.md', title: '活动流程', mtime: 0 }] });
	// 锚 = 自己（带/不带 .md）
	assert.equal(sessionReach('活动流程.md', self), true);
	assert.equal(sessionReach('活动流程', self), true);
	// 锚 = 父工作（子工作继承）
	assert.equal(sessionReach('汇总.md', self), true);
	// 锚 = 子文档（父工作吸收）
	assert.equal(sessionReach('活动流程.md', pwork), true);
	// 无关锚不命中
	assert.equal(sessionReach('别的.md', self), false);
	assert.equal(sessionReach(null, self), false);
	// 无归属、无子文档的工作只认自己
	const lone = work({ path: '独立.md', title: '独立' });
	assert.equal(sessionReach('汇总.md', lone), false);
	assert.equal(sessionReach('独立', lone), true);
});

test('treeSort：无子孤项提前、带子树垫后、父前子紧随、折叠跳过子树（0.7.6 反转 0.7.2）', () => {
	const mk = (path: string, parentPath: string | null): Work => ({ ...work({ path, title: path }), parentPath });
	const items = [mk('A.md', null), mk('B.md', null), mk('B-子.md', 'B.md'), mk('B-孙.md', 'B-子.md'), mk('C.md', '不在组内的父.md')];
	// 无子 A、C 在前（标题序），带子的 B 垫后；父前子紧随
	assert.deepEqual(treeSort(items).map(w => w.path), ['A.md', 'C.md', 'B.md', 'B-子.md', 'B-孙.md']);
	assert.deepEqual(treeSort(items, new Set(['B.md'])).map(w => w.path), ['A.md', 'C.md', 'B.md']);
	const self = mk('自指.md', '自指.md');
	assert.deepEqual(treeSort([self]).map(w => w.path), ['自指.md']);
});

test('treeSort：cmp 比较键排同层、带子树垫后（0.7.4 引入 / 0.7.6 反转）', () => {
	const mk = (path: string, parentPath: string | null, priority: '高' | '中' | '低'): Work => ({
		...work({ path, title: path, priority }),
		parentPath,
	});
	const items = [mk('低.md', null, '低'), mk('高2.md', null, '高'), mk('中.md', null, '中'), mk('高1.md', null, '高')];
	assert.deepEqual(treeSort(items, undefined, byPriorityThenTitle).map(w => w.path), ['高1.md', '高2.md', '中.md', '低.md']);
	// 无子的「高」提前，低优先级带子树垫后（0.7.6 反转）
	const tree = [mk('高.md', null, '高'), mk('低父.md', null, '低'), mk('低子.md', '低父.md', '低')];
	assert.deepEqual(treeSort(tree, undefined, byPriorityThenTitle).map(w => w.path), ['高.md', '低父.md', '低子.md']);
});

test('groupInnerSort：裸域在前、子域聚拢垫后、桶内树形（0.7.4）', () => {
	const mk = (path: string, domain: string | null, parentPath: string | null = null): Work => ({
		...work({ path, title: path, domain }),
		parentPath,
	});
	const items = [
		mk('足球.md', '家庭日常/足球'),
		mk('贺岁杯.md', '家庭日常/足球', '足球.md'),
		mk('华科父.md', '家庭日常/华科'),
		mk('华科子.md', '家庭日常/华科', '华科父.md'),
		mk('裸域甲.md', '家庭日常'),
		mk('裸域乙.md', '家庭日常'),
	];
	const out = groupInnerSort(items, '家庭日常');
	// 裸域在前；子域按名称序聚拢垫后（华科 H < 足球 Z）；桶内父带子树
	assert.deepEqual(out.map(w => w.path), ['裸域甲.md', '裸域乙.md', '华科父.md', '华科子.md', '足球.md', '贺岁杯.md']);
	// 折叠穿透到子域桶：收起「足球」后其子树整段隐藏
	const folded = groupInnerSort(items, '家庭日常', new Set(['足球.md']));
	assert.deepEqual(folded.map(w => w.path), ['裸域甲.md', '裸域乙.md', '华科父.md', '华科子.md', '足球.md']);
});

test('hideFolded：平铺模式下被收起父的后代整段隐藏、父本身保留（0.7.5 按优先级折叠）', () => {
	const mk = (path: string, parentPath: string | null): Work => ({ ...work({ path, title: path }), parentPath });
	const items = [mk('高1.md', null), mk('低父.md', null), mk('低子.md', '低父.md'), mk('低孙.md', '低子.md'), mk('高2.md', null)];
	// 不收起：原序返回
	assert.deepEqual(hideFolded(items).map(w => w.path), ['高1.md', '低父.md', '低子.md', '低孙.md', '高2.md']);
	// 收起「低父」：子与孙隐藏、父保留
	assert.deepEqual(hideFolded(items, new Set(['低父.md'])).map(w => w.path), ['高1.md', '低父.md', '高2.md']);
	// 收起中间层「低子」：仅孙隐藏
	assert.deepEqual(hideFolded(items, new Set(['低子.md'])).map(w => w.path), ['高1.md', '低父.md', '低子.md', '高2.md']);
});

test('buildTree：子域分支按名称序——拉丁在前字母序、中文随后拼音序（0.7.4 域内排序按首字母）', () => {
	const works2 = [work({ path: 'a.md', domain: 'PKM/理论' }), work({ path: 'b.md', domain: 'PKM/MBP' }), work({ path: 'c.md', domain: 'PKM/ECS' })];
	const tree = buildTree([], ['PKM'], works2);
	const root = tree.find(n => n.name === 'PKM')!;
	assert.deepEqual(root.children.map(n => n.name), ['ECS', 'MBP', '理论']);
	// 中文之间按拼音序；更深一层也排序
	const deep = [work({ path: 'x.md', domain: 'T/足球' }), work({ path: 'y.md', domain: 'T/华科' }), work({ path: 'z.md', domain: 'T/B/A' })];
	const t2 = buildTree([], ['T'], deep).find(n => n.name === 'T')!;
	assert.deepEqual(t2.children.map(n => n.name), ['B', '华科', '足球']);
});

test('groupInnerSort：子域之间按子域内最高优先级排，同档按名称拼音兜底（0.8.0）', () => {
	const mk = (path: string, domain: string | null, priority: '高' | '中' | '低' = '中'): Work => ({
		...work({ path, title: path, domain, priority }),
	});
	// 「足球」有高优先级工作、「华科」全是中：足球组提到前面（0.7.4 的拼音序 华科<足球 被优先级推翻）
	const items = [
		mk('华科甲.md', '家庭日常/华科'),
		mk('足球甲.md', '家庭日常/足球'),
		mk('足球高.md', '家庭日常/足球', '高'),
	];
	const out = groupInnerSort(items, '家庭日常');
	// 足球桶提到前面；桶内仍树形标题序（高 < 甲）
	assert.deepEqual(out.map(w => w.path), ['足球高.md', '足球甲.md', '华科甲.md']);
	// 同档（都含高）退回名称拼音序（华科 H < 足球 Z）
	const tied = [
		mk('足球高.md', '家庭日常/足球', '高'),
		mk('华科高.md', '家庭日常/华科', '高'),
	];
	assert.deepEqual(groupInnerSort(tied, '家庭日常').map(w => w.path), ['华科高.md', '足球高.md']);
});

test('workInstances（0.9.4 严格自锚）：智能体页只认锚定文档 = 工作本身，不继承父工作锚、不吸收子文档锚', () => {
	const w = work({ path: '父.md', children: [{ path: '子.md', title: '子.md', mtime: at(1) }] });
	const child = work({ path: '子.md', parentPath: '父.md' });
	const fs = (name: string, assistant: string, anchorPath: string | null, device = 'MBP14'): FeishuSession => ({
		name,
		assistant,
		status: '活跃',
		anchorPath,
		sessionId: `sid-${name}`,
		goal: '',
		device,
	});
	const rows = [
		fs('本锚', 'ZCode', '父.md'),
		fs('子锚', 'WorkBuddy', '子.md'), // 锚在子文档：不吸到父工作
		fs('重复', 'ZCode', '父.md'), // 同助手第二次出现：去重
		fs('没填助手', '', '父.md'), // 未填助手的台账行：不参与
		fs('没登记锚', 'Hermes', null), // 纯手工行无锚：不参与
	];
	assert.deepEqual(workInstances(w, rows), ['ZCode@MBP14']);
	// 子工作：只认自己的锚，父工作上的 ZCode 行不再沿层继承
	assert.deepEqual(workInstances(child, rows), ['WorkBuddy@MBP14']);
	// 父工作没有任何自身锚定行 → 也不再吸收子文档的锚
	const noOwnRows = [fs('子锚', 'Claudian', '子.md'), fs('没登记锚', 'Hermes', null)];
	assert.deepEqual(workInstances(w, noOwnRows), []);
});

test('workAssistantMeta（0.9.4 严格自锚）：分组/设备只取锚在本文档本身上的行；实例键按助手×设备过滤', () => {
	const w = work({ path: '父.md', children: [{ path: '子.md', title: '子.md', mtime: at(1) }] });
	const rows: FeishuSession[] = [
		{
			name: '本锚',
			assistant: 'WorkBuddy',
			status: '活跃',
			anchorPath: '父.md',
			sessionId: 'sid-1',
			goal: '',
			device: 'MBP14',
			project: '个人助理',
		},
		{
			name: '子锚',
			assistant: 'Claudian',
			status: '活跃',
			anchorPath: '子.md',
			sessionId: 'sid-2',
			goal: '',
			device: 'ECS',
			project: '资料整理',
		},
	];
	assert.deepEqual(workInstances(w, rows), ['WorkBuddy@MBP14']);
	assert.deepEqual(workAssistantMeta(w, 'WorkBuddy@MBP14', rows), { project: '个人助理', device: 'MBP14' });
	// 非共享助手的实例键含设备：键不对 → 取不到元数据
	assert.deepEqual(workAssistantMeta(w, 'Claudian', rows), { project: null, device: 'MBP14' });
});

test('projectWritableRows（0.9.23 拖拽改项目）：实例内自锚行全集，排除分工总览行与无记录 id 的行', () => {
	const w = work({ path: '父.md' });
	const base = { status: '活跃', goal: '', anchorPath: '父.md' as const };
	const rows: FeishuSession[] = [
		{ ...base, name: '会话甲', assistant: 'ZCode', sessionId: 's1', device: 'MBP14', project: '个人助理', recordId: 'rec1' },
		{ ...base, name: '会话乙', assistant: 'ZCode', sessionId: 's2', device: 'MBP14', project: '', recordId: 'rec2' },
		{ ...base, name: '父.md · 会话分工', assistant: 'ZCode', sessionId: '', device: '', recordId: 'rec3' }, // 分工行：项目列留空约定，不写
		{ ...base, name: '无记录id行', assistant: 'ZCode', sessionId: 's4', device: 'MBP14', recordId: undefined }, // 旧缓存 / 解析缺 id：无处可写
		{ ...base, name: '别实例的行', assistant: 'Hermes', sessionId: 's5', device: 'ECS', project: '资料整理', recordId: 'rec5' }, // 实例键不命中
		{ ...base, name: '子锚行', assistant: 'ZCode', sessionId: 's6', device: 'MBP14', recordId: 'rec6', anchorPath: '子.md' }, // 非自锚
	];
	const out = projectWritableRows(w, 'ZCode@MBP14', rows);
	// 只剩会话甲、会话乙（乙的 project 为空也参与——拖入项目组正是给它赋值）
	assert.deepEqual(out.map(s => s.recordId), ['rec1', 'rec2']);
	// 共享助手（豆包工作）：实例键 = 助手名
	const sharedRow: FeishuSession = { ...base, name: '豆包行', assistant: '豆包工作', sessionId: 's7', device: 'MBP14', recordId: 'rec7' };
	assert.deepEqual(projectWritableRows(w, '豆包工作', [sharedRow], ['豆包工作']).map(s => s.recordId), ['rec7']);
	// 无命中 → 空数组（调用方据此提示「没有登记台账行」）
	assert.deepEqual(projectWritableRows(w, 'Nobody@X', rows), []);
});

test('descendantWorks（0.9.24 域联动口径）：parentPath 直接与间接指向父的后代全集，防环、无 parent 不收', () => {
	const parent = work({ path: '父.md', title: '父' });
	const child = work({ path: '子.md', title: '子', parentPath: '父.md' });
	const grand = work({ path: '孙.md', title: '孙', parentPath: '子.md' }); // 间接后代也要收
	const cousin = work({ path: '旁支.md', title: '旁支', parentPath: '别的父.md' }); // 别家的不收
	const loose = work({ path: '散文档.md', title: '散文档', parentPath: null }); // 无 parent 不收
	const loop = work({ path: '环.md', title: '环', parentPath: '环.md' }); // 自指防环：不死循环
	const latin = work({ path: 'Docs/Fu.md', title: '拉丁父' });
	const latinChild = work({ path: 'Docs/子.md', title: '拉丁子', parentPath: 'docs/FU.md' }); // 大小写不同也要命中
	const works = [parent, child, grand, cousin, loose, loop, latin, latinChild];
	const got = descendantWorks(works, '父.md');
	assert.deepEqual(got.map(w => w.path).sort(), ['子.md', '孙.md']);
	// 大小写宽容（与 patchWork 原内联口径一致：parentPath 与父路径都归一化小写后比对）
	assert.deepEqual(descendantWorks(works, 'Docs/fu.md').map(w => w.path), ['Docs/子.md']);
	// 防环：自指不炸（返回不含自身）
	assert.deepEqual(descendantWorks(works, '环.md'), []);
	// 无 parentPath 的工作当父 → 空
	assert.deepEqual(descendantWorks(works, '散文档.md'), []);
});

test('agentInstances（0.9.4）：共享型助手按助手合并，其余助手按「助手 × 设备」拆实例', () => {
	const a = work({ path: 'a.md' });
	const rows: FeishuSession[] = [
		{ name: '1', assistant: 'Hermes', status: '活跃', anchorPath: 'a.md', sessionId: 's1', goal: '', device: 'MBP14' },
		{ name: '2', assistant: 'Hermes', status: '活跃', anchorPath: null, sessionId: 's2', goal: '', device: 'ECS' },
		{ name: '3', assistant: '豆包工作', status: '活跃', anchorPath: 'a.md', sessionId: 's3', goal: '', device: 'MBP14/iPhone15P' },
		{ name: '4', assistant: 'ZCode', status: '活跃', anchorPath: null, sessionId: 's4', goal: '', device: '' },
	];
	// 默认共享名单 = 豆包工作：豆包工作 合并（设备并集）；Hermes 拆成 MBP14 / ECS 两个实例（ECS 无工作也列出，排后面）；ZCode 缺设备按 MBP14
	const insts = agentInstances([a], rows, false);
	assert.deepEqual(insts.map(i => i.key), ['Hermes@MBP14', '豆包工作', 'Hermes@ECS', 'ZCode@MBP14']);
	assert.deepEqual(insts.map(i => i.device), ['MBP14', 'MBP14 / iPhone15P', 'ECS', 'MBP14']);
	assert.deepEqual(sessionInstances(rows[2]), ['豆包工作']);
	assert.deepEqual(sessionInstances(rows[0]), ['Hermes@MBP14']);
	// 名单可由参数覆盖（把 Hermes 也当共享 → 合成一个实例）
	const merged = agentInstances([a], rows, false, ['豆包工作', 'Hermes']);
	assert.deepEqual(merged.filter(i => i.assistant === 'Hermes').map(i => i.key), ['Hermes']);
});

test('compute：byAssistant 并集分组 + 无会话组（0.8.0）', () => {
	const fs = (assistant: string, anchorPath: string): FeishuSession => ({
		name: assistant,
		assistant,
		status: '活跃',
		anchorPath,
		sessionId: `sid-${assistant}`,
		goal: '',
		device: '',
	});
	const ws = [
		work({ path: 'a.md' }), // ZCode + WorkBuddy 都挂 → 两个组都有
		work({ path: 'b.md' }), // 只有 ZCode
		work({ path: 'c.md' }), // 没有会话 → 无会话组
	];
	const c = compute(ws, {
		today,
		rootTags: [],
		domainPaths: [],
		feishuSessions: [fs('ZCode', 'a.md'), fs('ZCode', 'b.md'), fs('WorkBuddy', 'a.md')],
		remindAt: 6,
		hardCap: 8,
		staleDays: 14,
	});
	assert.deepEqual([...c.byAssistant.get('ZCode@MBP14')!.map(w => w.path)], ['a.md', 'b.md']);
	assert.deepEqual([...c.byAssistant.get('WorkBuddy@MBP14')!.map(w => w.path)], ['a.md']);
	assert.deepEqual(c.noneAssistant.map(w => w.path), ['c.md']);
});

test('workSessionNames：与详情页同口径（sessionReach 沿层继承）、同名去重、无名行跳过（0.9.7）', () => {
	const w = work({ path: '父.md', children: [{ path: '子.md', title: '子.md', mtime: at(1) }] });
	const child = work({ path: '子.md', parentPath: '父.md' });
	const rows = [
		feishuOf({ name: 'NAS整理', anchorPath: '父.md', assistant: 'ZCode' }),
		feishuOf({ name: 'NAS整理', anchorPath: '父.md', assistant: 'WorkBuddy' }), // 同名不同助手：去重
		feishuOf({ name: '子会话', anchorPath: '子.md', assistant: 'Hermes' }), // 锚在子：父行也显示（沿层继承）
		feishuOf({ name: '', anchorPath: '父.md' }), // 无对话名的行：不进徽标
		feishuOf({ name: '别的事', anchorPath: '其它.md' }), // reach 不到
	];
	assert.deepEqual(workSessionNames(w, rows), ['NAS整理', '子会话']);
	assert.deepEqual(workSessionNames(child, rows), ['NAS整理', '子会话']);
});

test('matchesQuery：标题或会话名任一命中；空串不过滤（0.9.7）', () => {
	const w = work({ path: '控制箱.md' });
	const rows = [feishuOf({ name: 'NAS-DChome', anchorPath: '控制箱.md' })];
	// 标题命中（原有能力不变）
	assert.equal(matchesQuery(w, '控制', rows), true);
	// 会话名命中——文档标题里没有这个词（0.9.7 新能力：从会话找工作）
	assert.equal(matchesQuery(w, 'dchome', rows), true);
	assert.equal(matchesQuery(w, 'NAS-D', rows), true);
	// 两边都不含
	assert.equal(matchesQuery(w, '植物', rows), false);
	// 空串 = 不过滤
	assert.equal(matchesQuery(w, '  ', rows), true);
	// 会话 reach 不到的工作：会话名再像也不命中
	const other = work({ path: '别的.md' });
	assert.equal(matchesQuery(other, 'dchome', rows), false);
});

test('workSessionNames：分工总览行不进徽标（0.9.17），真会话照常', () => {
	const w = work({ path: '父.md' });
	const rows = [
		feishuOf({ name: '家庭资料', anchorPath: '父.md', assistant: 'WorkBuddy' }),
		feishuOf({ name: '家庭资料库搭建与结构 · 会话分工', anchorPath: '父.md', assistant: '' }), // 总览行:排除
	];
	assert.deepEqual(workSessionNames(w, rows), ['家庭资料']);
});

test('sessionBadgeDevice：豆包工作去设备、WorkBuddy 手机端归并为云端、非共享原样（0.9.19）', () => {
	assert.equal(sessionBadgeDevice('MBP14/iPhone15P', '豆包工作', ['豆包工作', 'WorkBuddy']), '');
	assert.equal(sessionBadgeDevice('iPhone15P', 'WorkBuddy', ['豆包工作', 'WorkBuddy']), '云端');
	assert.equal(sessionBadgeDevice('MBP14/iPhone15P', 'WorkBuddy', ['豆包工作', 'WorkBuddy']), 'MBP14 / 云端');
	assert.equal(sessionBadgeDevice('MBP14/iPhone15P', 'ZCode', ['豆包工作', 'WorkBuddy']), 'MBP14/iPhone15P'); // 非共享原样
});
