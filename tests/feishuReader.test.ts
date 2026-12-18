import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMdLink, parseRecordList, pathFromObsidianUrl } from '../src/feishuReader';

const ROW = [
	'植物养护技术',
	['ZCode'],
	['活跃'],
	'[docs/工作说明.md](obsidian://open?vault=TestVault&file=docs%2F%E5%B7%A5%E4%BD%9C%E8%AF%B4%E6%98%8E.md)',
	null,
	'sess_b5ff5018-bc6e-462d-a920-858d7dfb9582',
];

test('pathFromObsidianUrl：file 参数已解码；非 obsidian 链接返回 null', () => {
	assert.equal(pathFromObsidianUrl('obsidian://open?vault=TestVault&file=docs%2F%E5%AE%A1%E6%89%B9%E6%B5%81.md'), 'docs/审批流.md');
	assert.equal(pathFromObsidianUrl('https://lq3vrkcq13x.feishu.cn/wiki/xxx'), null);
	assert.equal(pathFromObsidianUrl('obsidian://open?vault=X'), null);
});

test('parseMdLink：markdown 链接拆出文字与 URL', () => {
	const m = parseMdLink('[docs/审批流台账.md](obsidian://open?vault=TestVault&file=docs%2F%E5%AE%A1%E6%89%B9%E6%B5%81%E5%8F%B0%E8%B4%A6.md)')!;
	assert.equal(m.text, 'docs/审批流台账.md');
	assert.ok(m.url.startsWith('obsidian://open?vault=TestVault'));
	assert.equal(parseMdLink(null), null);
	assert.equal(parseMdLink('纯文本'), null);
});

test('parseRecordList：矩阵按投影列序解析，单选取第一个，跨库链接不解出路径', () => {
	const json = JSON.stringify({
		ok: true,
		identity: 'bot',
		data: { data: [ROW, ['资料存放分类', null, null, null, null, 'sess_x'], { 不是行: true }] },
	});
	const r = parseRecordList(json);
	assert.equal(r.ok, true);
	assert.equal(r.identity, 'bot');
	assert.equal(r.sessions.length, 2);
	assert.deepEqual(r.sessions[0], {
		name: '植物养护技术',
		assistant: 'ZCode',
		status: '活跃',
		archivedPath: 'docs/工作说明.md',
		workPath: null,
	});
	assert.equal(r.sessions[1].archivedPath, null);
});

test('parseRecordList：ok=false / 坏 JSON / 空数据', () => {
	assert.equal(parseRecordList(JSON.stringify({ ok: false, identity: 'user', data: { data: [] } })).sessions.length, 0);
	assert.equal(parseRecordList('不是JSON').ok, false);
	assert.equal(parseRecordList(JSON.stringify({ ok: true, data: {} })).sessions.length, 0);
});
