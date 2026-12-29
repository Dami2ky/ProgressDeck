import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMdLink, parseRecordList, pathFromObsidianUrl } from '../src/feishuReader';

const LINK = '[docs/工作说明.md](obsidian://open?vault=TestVault&file=docs%2F%E5%B7%A5%E4%BD%9C%E8%AF%B4%E6%98%8E.md)';

/** 按 lark-cli 的真实输出拼一份：fields 是列名，data 是行矩阵（列序与 fields 一致）；行可为 null（模拟坏行）。 */
const pack = (fields: string[], rows: (unknown[] | null)[], extra: Record<string, unknown> = {}) =>
	JSON.stringify({ ok: true, identity: 'bot', data: { fields, data: rows, ...extra } });

test('pathFromObsidianUrl：file 参数已解码；非 obsidian 链接返回 null', () => {
	assert.equal(pathFromObsidianUrl('obsidian://open?vault=TestVault&file=docs%2F%E5%AE%A1%E6%89%B9%E6%B5%81.md'), 'docs/审批流.md');
	assert.equal(pathFromObsidianUrl('https://lq3vrkcq13x.feishu.cn/wiki/xxx'), null);
	assert.equal(pathFromObsidianUrl('obsidian://open?vault=X'), null);
});

test('0.9.8：pathFromObsidianUrl 兼容 http(s)://obsidian:// 前缀（飞书链接单元格自动补的）', () => {
	assert.equal(
		pathFromObsidianUrl('http://obsidian://open?vault=VaultDamien&file=3.0.%E9%80%9A%E8%AF%86%2F%E8%B1%86%E5%8C%85%E5%B7%A5%E4%BD%9C%E4%BC%9A%E8%AF%9D.md'),
		'3.0.通识/豆包工作会话.md',
	);
	assert.equal(pathFromObsidianUrl('https://obsidian://open?vault=X&file=docs%2Fa.md'), 'docs/a.md');
	assert.equal(pathFromObsidianUrl('  http://obsidian://open?vault=X&file=docs%2Fa.md  '), 'docs/a.md');
	assert.equal(pathFromObsidianUrl('http://example.com/x'), null);
	assert.equal(pathFromObsidianUrl('http://obsidian://close?vault=X'), null);
});

test('parseMdLink：markdown 链接拆出文字与 URL', () => {
	const m = parseMdLink('[docs/审批流台账.md](obsidian://open?vault=TestVault&file=docs%2F%E5%AE%A1%E6%89%B9%E6%B5%81%E5%8F%B0%E8%B4%A6.md)')!;
	assert.equal(m.text, 'docs/审批流台账.md');
	assert.ok(m.url.startsWith('obsidian://open?vault=TestVault'));
	assert.equal(parseMdLink(null), null);
	assert.equal(parseMdLink('纯文本'), null);
});

test('parseRecordList：按列名解析，列序打乱也不错位；单选取第一个', () => {
	const r = parseRecordList(
		pack(['助手', 'session ID', '锚定文档', '对话名称', '状态'], [
			[['ZCode'], 'sess_b5ff5018', LINK, '植物养护技术', ['活跃']],
			['WorkBuddy', 'sess_x', null, '资料存放分类', null],
		]),
	);
	assert.equal(r.ok, true);
	assert.equal(r.identity, 'bot');
	assert.deepEqual(r.sessions, [
		{ name: '植物养护技术', assistant: 'ZCode', status: '活跃', anchorPath: 'docs/工作说明.md', sessionId: 'sess_b5ff5018', goal: '', device: '' },
		{ name: '资料存放分类', assistant: 'WorkBuddy', status: '', anchorPath: null, sessionId: 'sess_x', goal: '', device: '' },
	]);
});

test('parseRecordList：session ID 与管的口（主题归属）按列名解析，简写「管的口」也认', () => {
	const r = parseRecordList(
		pack(
			['管的口（主题归属）', '对话名称', 'session ID'],
			[['迭代优化 QuotaDeck 软件', 'QuotaDeck', 'sess_c8db6d5e']],
		),
	);
	assert.equal(r.sessions[0].sessionId, 'sess_c8db6d5e');
	assert.equal(r.sessions[0].goal, '迭代优化 QuotaDeck 软件');
	const short = parseRecordList(pack(['管的口', '对话名称'], [['目标甲', '甲']]));
	assert.equal(short.sessions[0].goal, '目标甲');
});

test('parseRecordList：锚定文档一列认旧名「落档文档」——表里字段改名前后都读得到', () => {
	const r = parseRecordList(pack(['对话名称', '助手', '状态', '落档文档', 'session ID'], [['植物养护技术', ['ZCode'], ['活跃'], LINK, 'sess_1']]));
	assert.equal(r.sessions[0].anchorPath, 'docs/工作说明.md');
});

test('parseRecordList：认现名「OB锚定文档」（2026-12-23 表内改名）', () => {
	const r = parseRecordList(pack(['对话名称', '助手', 'OB锚定文档', 'session ID'], [['植物养护技术', ['ZCode'], LINK, 'sess_1']]));
	assert.equal(r.sessions[0].anchorPath, 'docs/工作说明.md');
});

test('parseRecordList：历次改名的列都不在时，含「锚定文档」的变体名也认（防下次改名断锚）', () => {
	const r = parseRecordList(pack(['对话名称', '会话锚定文档'], [['甲', LINK]]));
	assert.equal(r.sessions[0].anchorPath, 'docs/工作说明.md');
});

test('parseRecordList：新旧两列都在时取「锚定文档」', () => {
	const other = '[docs/另一篇.md](obsidian://open?vault=TestVault&file=docs%2F%E5%8F%A6%E4%B8%80%E7%AF%87.md)';
	const r = parseRecordList(pack(['对话名称', '落档文档', '锚定文档'], [['甲', other, LINK]]));
	assert.equal(r.sessions[0].anchorPath, 'docs/工作说明.md');
});

test('parseRecordList：表里没有锚定文档一列时，不会把别的列错读成它（字段改名静默错位的回归）', () => {
	const r = parseRecordList(
		pack(['对话名称', '助手', '状态', 'session ID'], [['植物养护技术', ['ZCode'], ['活跃'], 'sess_b5ff5018']], {
			ignored_fields: [
				{ id: '锚定文档', name: '锚定文档' },
				{ id: '落档文档', name: '落档文档' },
			],
		}),
	);
	assert.deepEqual(r.sessions, [
		{ name: '植物养护技术', assistant: 'ZCode', status: '活跃', anchorPath: null, sessionId: 'sess_b5ff5018', goal: '', device: '' },
	]);
});

test('parseRecordList：输出里没有列名时退回固定列序；纯文本与空单元格不解出路径', () => {
	const r = parseRecordList(
		JSON.stringify({
			ok: true,
			identity: 'bot',
			data: {
				data: [
					['植物养护技术', ['ZCode'], ['活跃'], LINK, 'sess_b5ff5018', '养护台账主线'],
					['资料存放分类', null, null, null, 'sess_x', ''],
					['纯文本锚点', ['Hermes'], ['活跃'], '不是链接', 'sess_y'],
					{ 不是行: true },
				],
			},
		}),
	);
	assert.equal(r.sessions.length, 3);
	assert.deepEqual(r.sessions[0], {
		name: '植物养护技术',
		assistant: 'ZCode',
		status: '活跃',
		anchorPath: 'docs/工作说明.md',
		sessionId: 'sess_b5ff5018',
		goal: '养护台账主线',
		device: '',
	});
	assert.equal(r.sessions[1].anchorPath, null);
	assert.equal(r.sessions[2].anchorPath, null);
	// 旧投影只有 5 列（没有管的口）时不报错，goal 为空
	const five = parseRecordList(
		JSON.stringify({ ok: true, identity: 'bot', data: { data: [['甲', ['ZCode'], ['活跃'], null, 'sess_1']] } }),
	);
	assert.deepEqual(five.sessions[0], { name: '甲', assistant: 'ZCode', status: '活跃', anchorPath: null, sessionId: 'sess_1', goal: '', device: '' });
});

test('parseRecordList：设备列按列名解析，多选多值用 / 连接；缺列时为空', () => {
	const r = parseRecordList(
		pack(['对话名称', '设备', 'session ID'], [
			['甲', ['MBP14', 'iPhone15P'], 'sess_1'],
			['乙', ['ECS'], 'sess_2'],
			['丙', null, 'sess_3'],
		]),
	);
	assert.deepEqual(r.sessions.map(s => s.device), ['MBP14/iPhone15P', 'ECS', '']);
	const noCol = parseRecordList(pack(['对话名称', 'session ID'], [['丁', 'sess_4']]));
	assert.equal(noCol.sessions[0].device, '');
});

test('parseRecordList：ok=false / 坏 JSON / 空数据', () => {
	assert.equal(parseRecordList(JSON.stringify({ ok: false, identity: 'user', data: { data: [] } })).sessions.length, 0);
	assert.equal(parseRecordList('不是JSON').ok, false);
	assert.equal(parseRecordList(JSON.stringify({ ok: true, data: {} })).sessions.length, 0);
});

test('pathFromObsidianUrl/parseRecordList：跨库锚不挂（0.9.14 宁缺勿错）', () => {
	const rain = '[跨库笔记](obsidian://open?vault=VaultRain&file=%E6%8A%80%E6%9C%AF%E8%B5%84%E6%96%99%2Fx.md)';
	const damien = '[库内笔记](obsidian://open?vault=VaultDamien&file=docs%2Fa.md)';
	const noVault = '[未标库](obsidian://open?file=docs%2Fb.md)';
	// 本函数接收纯 URL（parseMdLink 的输出）；链接标了别的库 → null
	assert.equal(pathFromObsidianUrl('obsidian://open?vault=VaultRain&file=%E6%8A%80%E6%9C%AF%E8%B5%84%E6%96%99%2Fx.md', 'VaultDamien'), null);
	// 同库 / 未标库（旧数据兼容）→ 正常取 file（get() 返回解码值）
	assert.equal(pathFromObsidianUrl('obsidian://open?vault=VaultDamien&file=docs%2Fa.md', 'VaultDamien'), 'docs/a.md');
	assert.equal(pathFromObsidianUrl('obsidian://open?file=docs%2Fb.md', 'VaultDamien'), 'docs/b.md');
	// 不传当前库名 → 行为不变（既有测试兼容）；跨库链接的 file 照取（无过滤信息）
	assert.equal(pathFromObsidianUrl('obsidian://open?vault=VaultRain&file=%E6%8A%80%E6%9C%AF%E8%B5%84%E6%96%99%2Fx.md'), '技术资料/x.md');
	// parseRecordList 整链：跨库行锚为 null，同库行正常
	const r = parseRecordList(
		pack(['对话名称', 'OB锚定文档'], [['跨库行', rain], ['同库行', damien], ['旧格式行', noVault]]),
		'VaultDamien',
	);
	assert.deepEqual(r.sessions.map(x => x.anchorPath), [null, 'docs/a.md', 'docs/b.md']);
});

test('parseRecordList：record_id_list 与行按索引对位（0.9.23 拖拽写回的定位键）', () => {
	const r = parseRecordList(
		pack(['对话名称', 'session ID'], [['甲', 'sess_1'], ['乙', 'sess_2']], {
			record_id_list: ['recAAA', 'recBBB'],
		}),
	);
	assert.equal(r.sessions[0].recordId, 'recAAA');
	assert.equal(r.sessions[1].recordId, 'recBBB');
});

test('parseRecordList：跳行（非数组 / 无名行）后 recordId 仍按原始行索引对位', () => {
	const r = parseRecordList(
		pack(['对话名称'], [['甲'], null, [''], ['丙']], {
			record_id_list: ['recA', 'recSkip1', 'recSkip2', 'recC'],
		}),
	);
	// 「甲」= 第 0 行 → recA；非数组行、无名行被跳过；「丙」= 第 3 行 → recC（不是第 1 个）
	assert.deepEqual(r.sessions.map(s => s.recordId), ['recA', 'recC']);
});

test('parseRecordList：record_id_list 缺失 / 元素非字符串 → 不带 recordId（旧行为兼容）', () => {
	const missing = parseRecordList(pack(['对话名称'], [['甲']]));
	assert.equal(missing.sessions[0].recordId, undefined);
	const bad = parseRecordList(pack(['对话名称'], [['甲'], ['乙']], { record_id_list: [42, null] }));
	assert.deepEqual(bad.sessions.map(s => s.recordId), [undefined, undefined]);
});
