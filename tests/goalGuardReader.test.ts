import { mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGoalMd, parseLogMdl, readGuardSessions } from '../src/goalGuardReader';

const GOAL = (docs: string[]) =>
	[
		'# 当前对话主要目标',
		'',
		'## 落档锚点',
		...(docs.length ? docs.map(d => `- ${d}`) : ['- （未登记）']),
		'',
		'<!-- ' +
			JSON.stringify({
				headline: '推进 P3 会话增强',
				criteria: ['c1', 'c2'],
				scope_out: [],
				docs,
				created: '2026-12-16 21:12:58',
				updated: '2026-12-18 23:06:48',
				history: [],
			}) +
		' -->',
		'',
	].join('\n');

test('parseGoalMd：取最后一个完整注释块里的 JSON，过滤未登记占位', () => {
	// 尾部挂一个未闭合的注释——不影响「最后一个完整块」的解析
	const text = GOAL(['TP.计算机/ProgressDeck方案.md']) + '\n<!-- 不完整的 JSON 没有结束';
	const g = parseGoalMd(text)!;
	assert.equal(g.headline, '推进 P3 会话增强');
	assert.deepEqual(g.docs, ['TP.计算机/ProgressDeck方案.md']);
	assert.equal(g.updated, '2026-12-18 23:06:48');
	// 最后一个完整块胜出
	const g3 = parseGoalMd(GOAL(['a.md']) + '\n<!-- ' + JSON.stringify({ headline: '更新的目标', docs: ['b.md'] }) + ' -->')!;
	assert.equal(g3.headline, '更新的目标');
	assert.deepEqual(g3.docs, ['b.md']);
	// 无注释 / 坏 JSON
	assert.equal(parseGoalMd('# 没有注释'), null);
	assert.equal(parseGoalMd('<!-- 不是JSON -->'), null);
	// 未登记占位被过滤
	const g2 = parseGoalMd(GOAL([]))!;
	assert.deepEqual(g2.docs, []);
});

test('parseLogMdl：统计未忽略的判定，坏行跳过', () => {
	const lines = [
		'{"ts":"t1","item":"a","verdict":"on","ignored":false}',
		'{"ts":"t2","item":"b","verdict":"off","ignored":false}',
		'{"ts":"t3","item":"c","verdict":"on","ignored":true}',
		'不是JSON',
		'',
		'{"ts":"t4","item":"d","verdict":"partial","ignored":false}',
	].join('\n');
	assert.deepEqual(parseLogMdl(lines), { on: 1, partial: 1, off: 1 });
	assert.deepEqual(parseLogMdl(''), { on: 0, partial: 0, off: 0 });
});

test('readGuardSessions：坏目录跳过、无判定也照常、按判定流时间倒序', () => {
	const base = mkdtempSync(join(tmpdir(), 'pd-guard-'));
	try {
		mkdirSync(join(base, 'sess_aaa'), { recursive: true });
		mkdirSync(join(base, 'doubao-123'), { recursive: true });
		mkdirSync(join(base, 'sess_bad'), { recursive: true });
		// 会话一：完整
		writeFileSync(join(base, 'sess_aaa', 'goal.md'), GOAL(['TP.计算机/ProgressDeck方案.md']));
		writeFileSync(join(base, 'sess_aaa', 'log.mdl'), '{"verdict":"on","ignored":false}\n{"verdict":"off","ignored":false}');
		// 会话二：无 log.mdl
		writeFileSync(join(base, 'doubao-123', 'goal.md'), GOAL(['4.1.PKM/另一个工作.md']));
		// 会话三：没有 goal.md → 跳过
		writeFileSync(join(base, 'sess_bad', 'log.mdl'), '{}');
		// 普通文件 → 跳过
		writeFileSync(join(base, 'not-a-dir'), 'x');
		utimesSync(join(base, 'doubao-123', 'goal.md'), new Date(2026, 11, 18), new Date(2026, 11, 18));
		utimesSync(join(base, 'sess_aaa', 'log.mdl'), new Date(2026, 11, 19), new Date(2026, 11, 19));

		const sessions = readGuardSessions(base);
		assert.deepEqual(sessions.map(s => s.sid), ['sess_aaa', 'doubao-123']);
		assert.equal(sessions[0].verdicts.on, 1);
		assert.equal(sessions[0].verdicts.off, 1);
		assert.deepEqual(sessions[0].anchors, ['TP.计算机/ProgressDeck方案.md']);
		assert.equal(sessions[1].verdicts.on, 0);
		// 不存在的根 → 空数组降级
		assert.deepEqual(readGuardSessions(join(base, '不存在')), []);
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});
