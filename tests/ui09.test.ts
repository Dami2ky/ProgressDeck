import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	assistantDevices,
	assistantNames,
	DEFAULT_DEVICE,
	filterVisible,
	focusScope,
	PriorityName,
	StatusName,
	Work,
	workAssistantMeta,
} from '../src/model';
import type { FeishuSession } from '../src/feishuReader';
import { parseRecordList } from '../src/feishuReader';
import { toggleChecklistInText } from '../src/vaultReader';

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
