import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	collectWorks,
	extractMeta,
	normalizeRootTags,
	parentTargets,
	parseChecklist,
	parseReview,
	ReaderDeps,
	topLevelTags,
} from '../src/vaultReader';

const DAY = 86400000;

/** 一个假的库：文件、字段、正文、链接、标签都手工给定。 */
function fakeVault() {
	const files: { path: string; basename: string; mtime: number }[] = [];
	const metas = new Map<string, ReturnType<typeof extractMeta>>();
	const contents = new Map<string, string>();
	const links = new Map<string, string>();
	const add = (path: string, mtimeDaysAgo: number, frontmatter: unknown, inline: string[] = [], content = '') => {
		files.push({ path, basename: path.replace(/\.md$/, ''), mtime: Date.now() - mtimeDaysAgo * DAY });
		metas.set(path, extractMeta(frontmatter, inline));
		contents.set(path, content);
	};
	const deps: ReaderDeps = {
		files: () => files,
		meta: path => metas.get(path) ?? null,
		read: async path => contents.get(path) ?? '',
		// 先按「来源::链接」找，再按链接本身找；找不到就当解析失败
		resolveLink: (link, source) => links.get(`${source}::${link}`) ?? links.get(link) ?? null,
	};
	return { add, links, deps };
}

const days = (n: number) => new Date(2026, 11, 16 + n);
const reviewOk = (d: Date | null, y: number, m: number, day: number) => !!d && d.getFullYear() === y && d.getMonth() === m && d.getDate() === day;

test('只有 status 在四档里的文档才是工作，取值两端的空格会被去掉', async () => {
	const v = fakeVault();
	v.add('a.md', 1, { status: '进行中' });
	v.add('b.md', 1, { status: ' 进行中 ' });
	v.add('c.md', 1, { status: 'in-progress' });
	v.add('d.md', 1, { status: '已完成' });
	v.add('e.md', 1, { status: 2 });
	v.add('f.md', 1, {});
	v.add('g.md', 1, { status: '选题' });
	v.add('h.md', 1, { status: '搁置' });
	v.add('i.md', 1, { status: '完成' });
	const works = await collectWorks(v.deps);
	assert.deepEqual(works.map(w => `${w.title}:${w.status}`), ['a:进行中', 'b:进行中', 'g:选题', 'h:搁置', 'i:完成']);
});

test('优先级缺省为中，不在枚举里的也按中处理', async () => {
	const v = fakeVault();
	v.add('a.md', 1, { status: '选题' });
	v.add('b.md', 1, { status: '选题', priority: '高' });
	v.add('c.md', 1, { status: '选题', priority: '紧急' });
	const works = await collectWorks(v.deps);
	assert.deepEqual(works.map(w => w.priority), ['中', '高', '中']);
});

test('标签同时来自 frontmatter 和正文，去掉 #，不分大小写去重', () => {
	const info = extractMeta({ tags: 'AIagent, #pkm' }, ['#AIagent/多Agent协同', 'pkm', '#学习']);
	assert.deepEqual(info.tags, ['AIagent', 'pkm', 'AIagent/多Agent协同', '学习']);
	assert.deepEqual(extractMeta({ tags: ['#a', 'b'] }).tags, ['a', 'b']);
	assert.deepEqual(extractMeta(undefined).tags, []);
	assert.deepEqual(extractMeta({ tags: 3 }).tags, []);
});

test('domain 字段：字符串或数组的第一个字符串才算，去空白与 #，其他为未归域', async () => {
	const v = fakeVault();
	v.add('a.md', 1, { status: '选题', domain: 'PKM/信息流' });
	v.add('b.md', 1, { status: '选题', domain: ['Software/Obsidian', '别的'] });
	v.add('c.md', 1, { status: '选题', domain: '#PKM/回顾' });
	v.add('d.md', 1, { status: '选题', domain: '   ' });
	v.add('e.md', 1, { status: '选题', domain: 3 });
	v.add('f.md', 1, { status: '选题' });
	const works = await collectWorks(v.deps);
	assert.deepEqual(
		works.map(w => `${w.title}:${w.domain}`),
		['a:PKM/信息流', 'b:Software/Obsidian', 'c:PKM/回顾', 'd:null', 'e:null', 'f:null'],
	);
});

test('parent 写成链接、文件名、纯标题、数组都能挂到主选题下；解析不到的忽略', async () => {
	const v = fakeVault();
	v.add('主选题.md', 3, { status: '进行中' });
	v.add('另一主选题.md', 3, { status: '进行中' });
	v.add('链接式.md', 1, { parent: '[[主选题]]' });
	v.add('带显示名.md', 2, { parent: '[[主选题|随便写的]]' });
	v.add('文件名式.md', 4, { parent: '主选题.md' });
	v.add('纯标题.md', 5, { parent: '主选题' });
	v.add('多父.md', 6, { parent: ['[[主选题]]', '[[另一主选题]]'] });
	v.add('孤儿.md', 7, { parent: '[[不存在的文档]]' });
	v.links.set('主选题', '主选题.md');
	v.links.set('另一主选题', '另一主选题.md');
	// 这条只给「文件名式」用：它的 parent 写的是 "主选题.md"，要退掉 .md 再解析一次
	v.links.set('文件名式.md::主选题', '主选题.md');
	const works = await collectWorks(v.deps);
	const main = works.find(w => w.title === '主选题')!;
	const other = works.find(w => w.title === '另一主选题')!;
	// 按修改时间从新到旧
	assert.deepEqual(main.children.map(c => c.title), ['链接式', '带显示名', '文件名式', '纯标题', '多父']);
	assert.deepEqual(other.children.map(c => c.title), ['多父']);
	// 指向非工作文档的 parent 不产生子文档关系
	v.add('普通笔记.md', 1, {});
	v.add('挂普通笔记.md', 1, { parent: '[[普通笔记]]' });
	v.links.set('普通笔记', '普通笔记.md');
	assert.equal((await collectWorks(v.deps)).some(w => w.children.some(c => c.title === '挂普通笔记')), false);
});

test('parent 字段的几种写法都能取出目标', () => {
	assert.deepEqual(parentTargets('[[X]]'), ['X']);
	assert.deepEqual(parentTargets('[[X|显示]]'), ['X']);
	assert.deepEqual(parentTargets('[[X#某一节]]'), ['X']);
	assert.deepEqual(parentTargets('X.md'), ['X.md']);
	assert.deepEqual(parentTargets(['[[A]]', ' B ', '']), ['A', 'B']);
	assert.deepEqual(parentTargets(null), []);
	assert.deepEqual(parentTargets(3), []);
});

test('任务清单：不计 frontmatter 和代码块，认缩进和编号，去掉块编号', () => {
	const content = [
		'---',
		'title: 示例',
		'- [ ] 不该被算进来',
		'---',
		'',
		'- [ ] 真正的任务',
		'```md',
		'- [ ] 代码块里的，不算',
		'```',
		'    - [x] 缩进的已完成',
		'1. [ ] 编号列表里的',
		'- [X] 大写也算完成',
		'- [/] 进行中的自定义勾选，不算',
		'- [ ] 结尾带块编号 ^abc123',
		'~~~',
		'- [ ] 波浪线代码块里的，不算',
		'~~~',
		'- 普通列表项',
		'',
	].join('\n');
	assert.deepEqual(parseChecklist(content), [
		{ text: '真正的任务', done: false },
		{ text: '缩进的已完成', done: true },
		{ text: '编号列表里的', done: false },
		{ text: '大写也算完成', done: true },
		{ text: '结尾带块编号', done: false },
	]);
	assert.deepEqual(parseChecklist(''), []);
});

test('回顾日：Date 对象、字符串都能解析，非法值为空', () => {
	assert.equal(reviewOk(parseReview(new Date(2026, 11, 16)), 2026, 11, 16), true);
	assert.equal(reviewOk(parseReview('2026-12-16'), 2026, 11, 16), true);
	assert.equal(reviewOk(parseReview('2026/12/16'), 2026, 11, 16), true);
	assert.equal(reviewOk(parseReview('2026-12-16 10:00'), 2026, 11, 16), true);
	assert.equal(parseReview('明天'), null);
	assert.equal(parseReview(''), null);
	assert.equal(parseReview(20261216), null);
	assert.equal(parseReview(new Date('无效')), null);
	assert.equal(parseReview(null), null);
});

test('next 是字符串才采用，其他类型当作没写', async () => {
	const v = fakeVault();
	v.add('a.md', 1, { status: '选题', next: '  对比三种方案  ' });
	v.add('b.md', 1, { status: '选题', next: ['不是字符串'] });
	v.add('c.md', 1, { status: '选题' });
	const works = await collectWorks(v.deps);
	assert.deepEqual(works.map(w => w.next), ['对比三种方案', '', '']);
});

test('工作的修改时间取自文件', async () => {
	const v = fakeVault();
	v.add('a.md', 9, { status: '进行中' });
	v.add('a子.md', 2, { parent: '[[a]]' });
	v.links.set('a', 'a.md');
	const [w] = await collectWorks(v.deps);
	assert.equal(Math.round((Date.now() - w.mtime) / DAY), 9);
	assert.equal(Math.round((Date.now() - w.children[0].mtime) / DAY), 2);
});

test('域根清单：按逗号、中文逗号、换行切分，去 #，不分大小写去重', () => {
	assert.deepEqual(normalizeRootTags('AIagent, #pkm，软件\nAIAGENT、 '), ['AIagent', 'pkm', '软件']);
	assert.deepEqual(normalizeRootTags(''), []);
});

test('顶层标签按使用次数降序，合并层级、去掉 #、跳过数字开头的', () => {
	const tags = { '#plugins/excalidraw': 37, '#plugins': 16, '#archive': 277, '#AIagent': 20, '#aiagent/多Agent协同': 5, '#20xx': 676 };
	const top = topLevelTags(tags);
	assert.deepEqual(top, [
		{ name: 'archive', count: 277 },
		{ name: 'plugins', count: 53 },
		{ name: 'AIagent', count: 25 },
	]);
	assert.deepEqual(topLevelTags({ '#a': 0, '#b': 3 }), [{ name: 'b', count: 3 }]);
});
