/**
 * 页面各区块的 HTML。结构沿用 P0 演示：顶部、左栏域树、主区、右栏语境、底部口径校验。
 * 所有来自文档的文字都经过 escapeHtml。
 */
import {
	anchorMatchesWork,
	sessionReach,
	treeSort,
	groupInnerSort,
	hideFolded,
	byPriorityThenTitle,
	Computed,
	NO_ASSISTANT,
	PRIORITIES,
	STATUS,
	TreeNode,
	Work,
	byList,
	checklistRatio,
	dueIn,
	formatDate,
	isDue,
	isStale,
	mergeSessions,
	pctShares,
	priorityKey,
	rootOf,
	runChecks,
	silentDays,
	statusKey,
} from './model';

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, c => ESC[c]);

export const ALL = 'ALL';
export const NONE = 'NONE';

export interface UiState {
	view: 'dashboard' | 'status' | 'work';
	status: string | null;
	/** 工作详情：主选题的路径 */
	work: string | null;
	/** 域筛选：ALL、NONE（未归域）或域节点路径 */
	domain: string;
	/** 收起的域节点；不在里面的默认展开 */
	collapsed: string[];
	q: string;
	/** 左侧分类方式（0.8.0）：按域（现状）/ 按助手（最左助手标签列 + 该助手下的域树） */
	classify: 'domain' | 'assistant';
	/** 按助手分类时选中的助手（台账「助手」值或 NO_ASSISTANT）；domain 模式下保留记忆 */
	assistant: string | null;
	/** 仪表盘关注子列表（0.8.0 B 案）：due / stale / gap；null = 正常工作列表 */
	focus: 'due' | 'stale' | 'gap' | null;
}

export const initialUi = (): UiState => ({
	view: 'dashboard',
	status: null,
	work: null,
	domain: ALL,
	collapsed: [],
	q: '',
	classify: 'domain',
	assistant: null,
	focus: null,
});

/* ---------- 小工具 ---------- */

const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const ago = (days: number) => (days <= 0 ? '今天' : days === 1 ? '昨天' : `${days} 天前`);
const count = (v: number | string) => `<span class="pd-n">${v}</span>`;

function reviewText(w: Work, today: Date): string {
	if (!w.review) return '未设置';
	const d = dueIn(w, today)!;
	return d < 0 ? `逾期 ${-d} 天` : d === 0 ? '今天' : `${d} 天后`;
}

const scopeName = (ui: UiState) =>
	ui.domain === ALL ? '范围：全部工作' : ui.domain === NONE ? '范围：未归域' : `范围：域「${ui.domain}」及下级`;

const card = (title: string, sub: string | null, body: string) =>
	`<section class="pd-card"><div class="pd-card-title">${title}</div>${sub ? `<div class="pd-card-sub">${sub}</div>` : ''}${body}</section>`;

const empty = (title: string, text = '', action = '') =>
	`<div class="pd-empty"><b>${title}</b>${text}${action ? `<div class="pd-empty-action">${action}</div>` : ''}</div>`;

const noteButton = (w: Work) =>
	`<button class="pd-row-note" data-action="note" data-path="${escapeHtml(w.path)}" title="打开笔记（已在页签则跳转；未打开则分屏）">↗</button>`;

/* ---------- 顶部 ---------- */

export function brandStatsHtml(c: Computed): string {
	const warn = c.rootLevel !== 'ok' ? ' ⚠' : '';
	return `工作 ${c.total} · 域 ${c.rootCount}${warn} · 待回顾 ${c.due.length} · 静默 ${c.stale.length}`;
}

export function tabsHtml(c: Computed, ui: UiState): string {
	const on = (active: boolean) => (active ? ' pd-on' : '');
	return (
		`<button class="pd-tab${on(ui.view === 'dashboard')}" data-action="tab">仪表盘</button>` +
		STATUS.map(s =>
			`<button class="pd-tab${on(ui.view === 'status' && ui.status === s.name)}" data-action="status" data-status="${s.name}">${s.name}${count(c.byStatus[s.name].length)}</button>`,
		).join('')
	);
}

/* ---------- 左栏：域树 ---------- */

function treeNodeHtml(node: TreeNode, ui: UiState): string {
	const hasKids = node.children.length > 0;
	const open = !ui.collapsed.includes(node.path);
	const kids = hasKids
		? `<div class="pd-tree-kids${open ? '' : ' pd-off'}">${node.children.map(k => treeNodeHtml(k, ui)).join('')}</div>`
		: '';
	return (
		`<div class="pd-tnode${ui.domain === node.path ? ' pd-sel' : ''}${node.count ? '' : ' pd-zero'}" role="button" tabindex="0" data-action="node" data-path="${escapeHtml(node.path)}">` +
		`<button class="pd-caret${open ? ' pd-open' : ''}" data-action="caret" data-path="${escapeHtml(node.path)}"${hasKids ? '' : ' disabled'} aria-label="展开或收起">▸</button>` +
		`<span class="pd-tname" title="${escapeHtml(node.path)}">${escapeHtml(node.name)}</span>${count(node.count)}</div>${kids}`
	);
}

export function domainCountHtml(c: Computed): string {
	return String(c.rootCount);
}

export function domainHintHtml(c: Computed): string {
	const o = c.opts;
	const level = c.rootLevel === 'warn' ? ' pd-warn' : c.rootLevel === 'over' ? ' pd-over' : '';
	const text =
		c.rootLevel === 'warn' ? `已超 ${o.remindAt}：考虑合并，或调整方向`
		: c.rootLevel === 'over' ? `超过上限 ${o.hardCap}：先合并再加`
		: `提醒线 ${o.remindAt} / 上限 ${o.hardCap}`;
	return `<div class="pd-hint${level}">${text}</div>`;
}

export function treeHtml(c: Computed, ui: UiState): string {
	const t = (active: boolean) => (active ? ' pd-sel' : '');
	const base = (path: string, name: string, v: number) =>
		`<div class="pd-tnode${t(ui.domain === path)}" role="button" tabindex="0" data-action="node" data-path="${path}"><button class="pd-caret" disabled>▸</button><span class="pd-tname">${name}</span>${count(v)}</div>`;
	return (
		base(ALL, '全部工作', c.total) +
		`<div class="pd-tree">${c.tree.map(r => treeNodeHtml(r, ui)).join('')}</div>` +
		`<div class="pd-tnode pd-unfiled${t(ui.domain === NONE)}${c.unfiled.length ? '' : ' pd-zero'}" role="button" tabindex="0" data-action="node" data-path="${NONE}"><button class="pd-caret" disabled>▸</button><span class="pd-tname">未归域</span>${count(c.unfiled.length)}</div>`
	);
}

/* ---------- 左栏：分类切换与助手标签列（0.8.0） ---------- */

/** 左栏顶部的分类方式切换：「按域」（现状）/「按助手」（0.8.0）。 */
export function classifySwitchHtml(ui: UiState): string {
	const on = (active: boolean) => (active ? ' pd-on' : '');
	return (
		'<div class="pd-classify">' +
		`<button class="pd-clbtn${on(ui.classify === 'domain')}" data-action="classify" data-classify="domain" title="按域树分类（现状）">按域</button>` +
		`<button class="pd-clbtn${on(ui.classify === 'assistant')}" data-action="classify" data-classify="assistant" title="按助手分类：最左助手标签列 → 该助手下的域树">按助手</button>` +
		'</div>'
	);
}

/**
 * 最左助手标签列（0.8.0 Damien 定）：只在「按助手」分类下显示。
 * 助手 = 台账「助手」单选值（并集口径，一篇工作可出现在多个助手）；末尾固定「无会话」组。
 * 选中助手后，旁边的域树被过滤为该助手涉足的域（树形展开复用现有渲染）。
 */
export function assistantBarHtml(c: Computed, ui: UiState): string {
	const item = (key: string, label: string, n: number) =>
		`<button class="pd-aitem${ui.assistant === key ? ' pd-on' : ''}" data-action="assistant" data-assistant="${escapeHtml(key)}" title="看${label === '无会话' ? '没挂任何台账会话的' : `${label} 有会话的`}工作"><span class="pd-aname">${escapeHtml(label)}</span>${count(n)}</button>`;
	const entries = [...c.byAssistant.entries()].map(([a, ws]) => item(a, a, ws.length));
	return entries.join('') + item(NO_ASSISTANT, '无会话', c.noneAssistant.length);
}

/* ---------- 右栏：语境（恒为全库口径） ---------- */

export function contextHtml(c: Computed): string {
	const today = c.opts.today;
	const item = (w: Work, sub: string, over = false) =>
		`<button class="pd-ctx-i" data-action="open" data-path="${escapeHtml(w.path)}">${escapeHtml(w.title)}<span${over ? ' class="pd-over"' : ''}>${sub}</span></button>`;
	const none = (text: string) => `<div class="pd-ctx-empty">${text}</div>`;
	return (
		`<div class="pd-side-title">今天</div>` +
		`<div class="pd-today">${formatDate(today)} 周${WEEK[today.getDay()]}</div>` +
		`<div class="pd-ctx-sum">待回顾 <b${c.due.length ? ' class="pd-over"' : ''}>${c.due.length}</b> · 静默预警 <b${c.stale.length ? ' class="pd-over"' : ''}>${c.stale.length}</b></div>` +
		`<div class="pd-ctx-sec"><div class="pd-ctx-t">待回顾</div>${
			c.due.length ? c.due.slice(0, 4).map(w => item(w, reviewText(w, today), dueIn(w, today)! < 0)).join('') : none('没有到期的回顾')
		}</div>` +
		`<div class="pd-ctx-sec"><div class="pd-ctx-t">静默预警</div>${
			c.stale.length ? c.stale.slice(0, 4).map(w => item(w, `静默 ${silentDays(w, today)} 天`)).join('') : none('没有静默的进行中工作')
		}</div>` +
		`<div class="pd-ctx-sec"><div class="pd-ctx-t">最近动静</div>${
			c.recent.length ? c.recent.map(w => item(w, `${ago(silentDays(w, today))} · ${w.status}`)).join('') : none('暂无')
		}</div>` +
		`<div class="pd-ctx-note">右栏恒为全库口径，不随左侧域筛选变化。</div>`
	);
}

/* ---------- 横幅与底部 ---------- */

export function bannerHtml(c: Computed): string {
	if (c.rootCount === 0) {
		return (
			'<div class="pd-banner">还没设置域根，所有工作暂时都在「未归域」里。' +
			'<button class="pd-btn" data-action="settings">去设置里从已有标签选 6～8 个</button></div>'
		);
	}
	return '';
}

export function checklineHtml(c: Computed): string {
	const checks = runChecks(c).filter(x => c.rootCount > 0 || x.name !== '域树各根的汇总数 = 该域工作数');
	return (
		checks.map(x => `<span class="${x.ok ? 'pd-ok' : 'pd-bad'}">${x.name}</span>`).join('') +
		'<span class="pd-note">所有数字由文档字段实时派生</span>'
	);
}

/* ---------- 工作列表 ---------- */

function rowHtml(w: Work, c: Computed, tfolded?: ReadonlySet<string>): string {
	const today = c.opts.today;
	const ratio = checklistRatio(w);
	const sd = silentDays(w, today);
	const d = dueIn(w, today);
	const flags: string[] = [];
	if (isDue(w, today)) flags.push(`<span class="pd-flag${d! < 0 ? ' pd-over' : ' pd-today'}">${d! < 0 ? `逾期 ${-d!} 天` : '今天回顾'}</span>`);
	if (isStale(w, today, c.opts.staleDays)) flags.push(`<span class="pd-flag pd-stale">静默 ${sd} 天</span>`);
	if (!w.domain) flags.push('<span class="pd-flag">未归域</span>');
	const progress = ratio
		? `<span>${ratio.done}/${ratio.total}</span>`
		: w.children.length
			? `<span>${w.children.length} 篇子文档</span>`
			: '';
	return (
		`<div class="pd-row" role="button" tabindex="0" draggable="true" data-action="open" data-path="${escapeHtml(w.path)}" title="点标题看详情，拖到左栏域树可改归属">` +
		`<span class="pd-dot pd-d-${statusKey(w.status)}"></span>` +
		(w.children.length
			? `<button class="pd-fold-caret pd-tfold${tfolded?.has(w.path) ? '' : ' pd-open'}" data-action="tfold" data-fold="${escapeHtml(w.path)}" title="收起或展开子工作"></button>`
			: '<span class="pd-caret-spacer"></span>') +
		`<span class="pd-row-main"><span class="pd-row-title">${escapeHtml(w.title)}</span>${
			w.parentPath
				? `<span class="pd-row-parent" title="所属的父工作">↑ ${escapeHtml(w.parentPath.split('/').pop()!.replace(/\.md$/i, '' ))}</span>`
				: ''
			}${
			w.next
				? `<span class="pd-row-sub"><span class="pd-row-next">下一步：${escapeHtml(w.next)}</span></span>`
				: ''
		}</span>` +
		`<span class="pd-row-side">${flags.join('')}${progress}<span class="pd-pri pd-p-${priorityKey(w.priority)}">${w.priority}</span><span class="pd-ago">${ago(sd)}</span>` +
		`<button class="pd-row-note" data-action="note" data-path="${escapeHtml(w.path)}" title="打开笔记">↗</button></span></div>`
	);
}

/** 工作列表的排序方式（0.7.5：「默认排序」更名「按域」；按优先级 = 所有高→中→低纯平铺）。 */
export type SortMode = 'default' | 'name' | 'priority';
const SORT_OPTIONS: [SortMode, string][] = [
	['default', '按域'],
	['name', '按名称'],
	['priority', '按优先级'],
];

const groupHtml = (name: string, items: Work[], c: Computed, folded: boolean, tfolded?: ReadonlySet<string>) =>
	`<div class="pd-group${folded ? ' pd-folded' : ''}">` +
	`<button class="pd-group-title pd-fold-toggle" data-action="gfold" data-fold="${escapeHtml(name)}" title="收起或展开"><span class="pd-fold-caret${folded ? '' : ' pd-open'}">▸</span>${escapeHtml(name)}${count(items.length)}</button>` +
	`<div class="pd-rows">${items
		.map(w => rowHtml(w, c, tfolded))
		.join('')}</div></div>`;

function emptyFilterHtml(ui: UiState): string {
	if (ui.q) return empty(`没有标题包含「${escapeHtml(ui.q)}」的工作`, '', '<button class="pd-link" data-action="clear-search">清除搜索</button>');
	if (ui.domain !== ALL) return empty('这个范围内没有工作', '换个域或状态看看。', '<button class="pd-link" data-action="clear-filter">清除域筛选</button>');
	return empty(ui.view === 'dashboard' ? '库里还没有工作' : '这个状态下没有工作');
}

function listHtml(list: Work[], grouped: boolean, ui: UiState, c: Computed, folded: ReadonlySet<string> = new Set<string>(), tfolded?: ReadonlySet<string>): string {
	if (!list.length) return emptyFilterHtml(ui);
	if (!grouped) return `<div class="pd-rows">${list.map(w => rowHtml(w, c, tfolded)).join('')}</div>`;
	const groups: [string, Work[]][] = [];
	for (const root of c.tree) {
		const items = groupInnerSort(list.filter(w => rootOf(w.domain)?.toLowerCase() === root.name.toLowerCase()), root.name, tfolded);
		if (items.length) groups.push([root.name, items]);
	}
	const unfiled = treeSort(list.filter(w => !w.domain), tfolded);
	if (unfiled.length) groups.push(['未归域', unfiled]);
	return groups.map(([name, items]) => groupHtml(name, items, c, folded.has(name), tfolded)).join('');
}

function listSectionHtml(
	list: Work[],
	grouped: boolean,
	ui: UiState,
	c: Computed,
	folded: ReadonlySet<string>,
	sortMode: SortMode,
	tfolded?: ReadonlySet<string>,
): string {
	return card(
		`${ui.q ? `搜索「${escapeHtml(ui.q)}」` : '工作列表'}${count(list.length)}`,
		`${scopeName(ui)}；点标题看详情，点 ↗ 直接打开笔记`,
		`<div class="pd-list-tools"><input type="search" class="pd-search" placeholder="按标题筛选…" value="${escapeHtml(ui.q)}"><select class="pd-sort" title="排序方式">${SORT_OPTIONS.map(
			o => `<option value="${o[0]}"${sortMode === o[0] ? ' selected' : ''}>${o[1]}</option>`,
		).join('')}</select></div><div class="pd-list">${listHtml(list, grouped, ui, c, folded, tfolded)}</div>`,
	);
}

/** 当前页要列出的工作：按域筛选、按所选方式排序。 */
function listFor(sc: Computed, ui: UiState, sortMode: SortMode, tfolded?: ReadonlySet<string>): Work[] {
	const match = (w: Work) => !ui.q || w.title.toLowerCase().includes(ui.q.toLowerCase());
	const source = ui.view === 'status' ? sc.works.filter(w => w.status === ui.status) : sc.works;
	const list = source.filter(match);
	if (sortMode === 'name') return treeSort([...list].sort((a, b) => a.title.localeCompare(b.title, 'zh')), tfolded);
	// 按优先级：所有高→中→低纯平铺（同优先级标题序），折叠仍隐藏被收起父的后代（0.7.5 Damien 定）
	if (sortMode === 'priority') return hideFolded([...list].sort(byPriorityThenTitle), tfolded);
	// 按域：分组树（组顺序 = 域根清单，组内裸域在前/子域垫后/桶内树形）；选域时同组内规则（0.7.5）；
	// 未归域视图（NONE）退回树形标题序——无域集合没有裸域/子域两段可分（0.7.9 Damien 定）
	if (ui.domain !== ALL && ui.domain !== NONE) return groupInnerSort([...list].sort((a, b) => byList(a, b, sc.opts.today)), ui.domain, tfolded);
	return treeSort([...list].sort((a, b) => byList(a, b, sc.opts.today)), tfolded);
}

/** 当前页的工作列表区块；搜索框输入时只重画这一块。 */
export function listSectionFor(sc: Computed, ui: UiState, folded: ReadonlySet<string> = new Set<string>(), sortMode: SortMode = 'default', tfolded?: ReadonlySet<string>): string {
	return listSectionHtml(listFor(sc, ui, sortMode, tfolded), ui.view !== 'status' && ui.domain === ALL && sortMode === 'default', ui, sc, folded, sortMode, tfolded);
}

/* ---------- 仪表盘 ---------- */

/**
 * 极简提醒线（0.8.0 Damien 定 B 案）：顶部仪表盘整块去掉（详情页已有状态汇总，重复），
 * 到期 / 静默 / 待补 #Archive 三个信号收进一行，点击切入主区对应子列表（ui.focus）。
 * 全为 0 时不显示。
 */
export function noticeHtml(sc: Computed, ui: UiState): string {
	const items: [string, number, 'due' | 'stale' | 'gap'][] = [
		['待回顾', sc.due.length, 'due'],
		['静默预警', sc.stale.length, 'stale'],
		['待补 #Archive', sc.unarchived.length, 'gap'],
	];
	const shown = items.filter(x => x[1] > 0);
	if (!shown.length) return '';
	return (
		'<div class="pd-notice">' +
		shown
			.map(([label, n, id]) => `<button class="pd-notice-item${ui.focus === id ? ' pd-on' : ''}" data-action="focus" data-focus="${id}" title="查看${label}的工作">⚠ ${label}${count(n)}</button>`)
			.join('') +
		'</div>'
	);
}

/** 关注子列表（0.8.0）：提醒线点击后主区显示对应子集，带搜索与返回。 */
function focusHtml(sc: Computed, ui: UiState): string {
	const defs = {
		due: { title: '待回顾', sub: '回顾日 ≤ 今天且未完成，按优先级排' },
		stale: { title: '静默预警', sub: `进行中且连续 ${sc.opts.staleDays} 天没有动静` },
		gap: { title: '待补 #Archive', sub: 'status 为完成，但还没打 #Archive（已消化标记）' },
	} as const;
	const d = defs[ui.focus!];
	const match = (w: Work) => !ui.q || w.title.toLowerCase().includes(ui.q.toLowerCase());
	const list = d.title === '待回顾' ? sc.due.filter(match) : d.title === '静默预警' ? sc.stale.filter(match) : sc.unarchived.filter(match);
	return (
		card(
			`${d.title}${count(list.length)}`,
			`${d.sub}；点标题看详情`,
			`<div class="pd-list-tools"><input type="search" class="pd-search" placeholder="按标题筛选…" value="${escapeHtml(ui.q)}"></div>` +
				(list.length ? `<div class="pd-list"><div class="pd-rows">${list.map(w => rowHtml(w, sc)).join('')}</div></div>` : empty('没有匹配的工作', '', '<button class="pd-link" data-action="clear-search">清除搜索</button>')),
		) + '<div class="pd-focus-foot"><button class="pd-link" data-action="clear-focus">← 返回工作列表</button></div>'
	);
}

function dashboardHtml(
	sc: Computed,
	ui: UiState,
	foldedGroups: ReadonlySet<string>,
	sortMode: SortMode,
	tfolded?: ReadonlySet<string>,
): string {
	// 顶部仪表盘卡已去掉（0.8.0）：只剩提醒线 + 工作列表；关注子列表由提醒线切入
	if (ui.focus) return focusHtml(sc, ui);
	return noticeHtml(sc, ui) + `<div class="pd-list-slot">${listSectionFor(sc, ui, foldedGroups, sortMode, tfolded)}</div>`;
}

/* ---------- 状态页 ---------- */

const mini = (label: string, value: number | string, cls = '') =>
	`<div class="pd-mini"><div class="pd-mini-n ${cls}">${value}</div><div class="pd-mini-l">${label}</div></div>`;

function dist(title: string, items: [string, number][]): string {
	const pct = pctShares(items.map(x => x[1]));
	return card(
		title,
		'名称（数量）+ 比例条 + 百分比，占比合计 100%',
		items.length
			? items
					.map(
						([name, v], i) =>
							`<div class="pd-bar-row"><span>${escapeHtml(name)} <b>(${v})</b></span><span class="pd-bar"><i style="width:${pct[i]}%"></i></span><span class="pd-bar-pct">${pct[i]}%</span></div>`,
					)
					.join('')
			: empty('暂无数据'),
	);
}

function statusHtml(name: string, sc: Computed, ui: UiState, foldedGroups: ReadonlySet<string>, sortMode: SortMode, tfolded?: ReadonlySet<string>): string {
	const today = sc.opts.today;
	const all = sc.works.filter(w => w.status === name);
	const roots = new Set(all.map(w => rootOf(w.domain)).filter(Boolean)).size;
	const staleN = all.filter(w => isStale(w, today, sc.opts.staleDays)).length;
	const minis =
		mini('工作总数', all.length, 'pd-g') +
		mini('高优先', all.filter(w => w.priority === '高').length, 'pd-r') +
		mini('待回顾', all.filter(w => isDue(w, today)).length, 'pd-o') +
		(name === '进行中' ? mini('静默预警', staleN, 'pd-y') : mini('涉及域', roots, ''));
	const byDomain: [string, number][] = sc.tree
		.map(r => [r.name, all.filter(w => rootOf(w.domain)?.toLowerCase() === r.name.toLowerCase()).length] as [string, number])
		.filter(x => x[1]);
	const unfiled = all.filter(w => !w.domain).length;
	if (unfiled) byDomain.push(['未归域', unfiled]);
	return (
		`<div class="pd-page-head"><h2><span class="pd-dot pd-d-${statusKey(name)}"></span>${name}</h2><span class="pd-muted">${scopeName(ui)} · 共 ${all.length} 项</span>${
			ui.domain !== ALL ? '<button class="pd-link" data-action="clear-filter">清除域筛选</button>' : ''
		}</div>` +
		`<div class="pd-minis">${minis}</div>` +
		`<div class="pd-two">${dist('按优先级分布', PRIORITIES.map(p => [p.name, all.filter(w => w.priority === p.name).length]))}${dist('按域分布', byDomain)}</div>` +
		`<div class="pd-list-slot">${listSectionFor(sc, ui, foldedGroups, sortMode, tfolded)}</div>`
	);
}

/* ---------- 工作详情 ---------- */

/** 域选择器的选项：未归域 + 设置里的域根 + 已有域路径（去重不分大小写，先到先得）。 */
export function domainOptions(c: Computed, current: string | null): { value: string; label: string }[] {
	const out: { value: string; label: string }[] = [{ value: '', label: '未归域' }];
	const add = (v: string) => {
		const t = v.trim().replace(/^#/, '');
		if (t && !out.some(o => o.value.toLowerCase() === t.toLowerCase())) out.push({ value: t, label: t });
	};
	for (const r of c.opts.rootTags) add(r);
	for (const p of c.opts.domainPaths) add(p);
	if (current) add(current);
	return out;
}

const sig = (label: string, value: string, cls = '', pct: number | null = null) =>
	`<div class="pd-sig"><div class="pd-sig-l">${label}</div><div class="pd-sig-v ${cls}">${value}</div>${
		pct == null ? '' : `<span class="pd-minibar"><i style="width:${pct}%"></i></span>`
	}</div>`;

/** 插件实际识别到的字段，用来和文档原文对照。 */
export function fieldsText(w: Work): string {
	const done = w.checklist.filter(c => c.done).length;
	return [
		`文档：${w.path}`,
		`status: ${w.status}`,
		`priority: ${w.priority}`,
		`#Archive: ${w.archived ? '已打' : '未打'}`,
		`domain: ${w.domain ?? '（未填 = 未归域）'}`,
		`next: ${w.next || '（未写）'}`,
		`review: ${w.review ? formatDate(w.review) : '（未设）'}`,
		`任务清单：${w.checklist.length ? `${done}/${w.checklist.length} 已勾` : '（无）'}`,
	].join('\n');
}

function workHtml(w: Work, c: Computed): string {
	const today = c.opts.today;
	const ratio = checklistRatio(w);
	const pct = ratio ? Math.round((ratio.done / ratio.total) * 100) : null;
	const sd = silentDays(w, today);
	const p = escapeHtml(w.path);
	const signals =
		`<div class="pd-sig"><div class="pd-sig-l">下次回顾</div><div class="pd-sig-edit"><input type="date" class="pd-review-input" data-path="${p}" value="${w.review ? formatDate(w.review) : ''}">${
			w.review ? `<button class="pd-link" data-action="clear-review" data-path="${p}" title="清除下次回顾">清除</button>` : ''
		}</div></div>`;
	// 会话沿层继承：锚在本工作、父工作或子文档都显示（0.6.9）
	const mySessions = (c.sessions ?? []).filter(s => s.anchors.some(a => sessionReach(a, w)));
	const feishuRows = (c.feishuSessions ?? []).filter(s => sessionReach(s.anchorPath, w));
	// 一行 = 一通会话：台账行 × goal-guard 按 session ID 配对（0.6.4；0.6.6 起只显示台账登记过的会话）
	const sessionRows = mergeSessions(mySessions, feishuRows);
	const sessionCard = sessionRows.length
		? card(
				`会话${count(sessionRows.length)}`,
				'',
				`<div class="pd-sessions">${sessionRows
					.map(
						r =>
							`<div class="pd-session"><div class="pd-session-h">${escapeHtml(r.title)}${r.badge ? `<span class="pd-session-badge">${escapeHtml(r.badge)}</span>` : ''}</div>` +
							(r.goal ? `<div class="pd-session-goal">${escapeHtml(r.goal)}</div>` : '') +
							(r.detail ? `<div class="pd-session-meta">${escapeHtml(r.detail)}</div>` : '') +
							`</div>`,
					)
					.join('')}</div>`,
		  )
		: '';
	const domainSel =
		`<select class="pd-edit pd-edit-domain" data-path="${p}" data-prev="${escapeHtml(w.domain ?? '')}" title="归属的域（改动直接写回文档）">` +
		domainOptions(c, w.domain)
			.map(
				o =>
					`<option value="${escapeHtml(o.value)}"${o.value.toLowerCase() === (w.domain ?? '').toLowerCase() ? ' selected' : ''}>${escapeHtml(o.label)}</option>`,
			)
			.join('') +
		(w.domain ? `<option value="__pdnew__">＋ 新建子域…</option>` : '') +
		'</select>';
	const parentSel =
		`<select class="pd-edit pd-edit-parent" data-path="${p}" title="所属的父工作（写回 parent 字段，双链形式）"><option value=""${w.parentPath ? '' : ' selected'}>（无归属）</option>` +
		c.works
			.filter(x => x.path !== w.path)
			.map(
				x =>
					`<option value="${escapeHtml(x.path)}"${w.parentPath && x.path.toLowerCase() === w.parentPath.toLowerCase() ? ' selected' : ''}>${escapeHtml(x.title)}</option>`,
			)
			.join('') +
		'</select>';
	return (
		'<div class="pd-crumb"><button class="pd-link" data-action="back">← 返回</button></div>' +
		`<div class="pd-card"><div class="pd-detail-head"><h2>${escapeHtml(w.title)}</h2>` +
		`<select class="pd-edit pd-edit-status pd-d-${statusKey(w.status)}" data-path="${p}" title="状态（改动直接写回文档）">${STATUS.map(
			s => `<option value="${s.name}"${s.name === w.status ? ' selected' : ''}>${s.name}</option>`,
		).join('')}</select>` +
		(w.archived
			? '<span class="pd-chip pd-digested" title="已打 #Archive：已消化入库，可被关联">已消化</span>'
			: w.status === '完成'
				? '<span class="pd-chip pd-gap" title="status 为完成但没打 #Archive：补打标签，或先补消化">待补 #Archive</span>'
				: '') +
		`<select class="pd-edit pd-edit-pri pd-p-${priorityKey(w.priority)}" data-path="${p}" title="优先级（改动直接写回文档）">${PRIORITIES.map(
			pr => `<option value="${pr.name}"${pr.name === w.priority ? ' selected' : ''}>${pr.name}</option>`,
		).join('')}</select>` +
		`<span class="pd-edit-l">最新动静</span><span class="pd-moment">${ago(sd)}${isStale(w, today, c.opts.staleDays) ? ' · 静默预警' : ''}</span>` +
		`${noteButton(w)}</div>` +
		`<label class="pd-edit-f"><span class="pd-edit-l">域</span>${domainSel}</label>` +
		`<div class="pd-edit-f"><span class="pd-edit-l">所属</span>${parentSel}${
			w.parentPath
				? `<button class="pd-link" data-action="open" data-path="${escapeHtml(w.parentPath)}" title="查看父工作详情">↗ ${escapeHtml(parentPathLabel(w))}</button>`
				: ''
		}</div>` +
		`<div class="pd-editrow">` +
		`<label class="pd-edit-f"><span class="pd-edit-l">下一步</span><input type="text" class="pd-next-input" data-path="${p}" value="${escapeHtml(w.next)}" placeholder="一句话…"></label>` +
		`</div>` +
		`<div class="pd-signals">${signals}</div>` +
		'<div class="pd-readonly">改动直接写回文档属性。</div></div>' +
		card(
			'任务清单',
			'正文里的 <code>- [ ]</code>，勾选率由它派生；这里只列未完成的',
			!w.checklist.length
				? empty('没有任务清单')
				: `<div class="pd-ratio"><span>${ratio!.done}/${ratio!.total}</span><span class="pd-bar"><i style="width:${pct}%"></i></span></div>` +
				  (() => {
						const pending = w.checklist.filter(c => !c.done);
						return pending.length
							? `<ul class="pd-checks">${pending
									.map(c => `<li><span class="pd-box"></span><span>${escapeHtml(c.text)}</span></li>`)
									.join('')}</ul>`
							: '';
				  })(),
		) +
		(() => {
			if (!w.children.length) return '';
			const rows = w.children
				.map(ch => {
					const cw = c.works.find(x => x.path === ch.path);
					const dot = cw ? `<span class="pd-dot pd-d-${statusKey(cw.status)}"></span>` : '<span class="pd-dot pd-dot-doc"></span>';
					const meta = cw ? `${escapeHtml(cw.status)} · ${ago(silentDays(cw, today))}` : '子文档 · 点击立为工作';
					const action = cw ? 'open' : 'makework';
					const title2 = cw ? `查看「${escapeHtml(ch.title)}」详情` : `把「${escapeHtml(ch.title)}」立为工作（status 进行、domain 继承父）`;
					return `<div class="pd-kid-row${cw ? '' : ' pd-kid-make'}" role="button" tabindex="0" data-action="${action}" data-path="${escapeHtml(ch.path)}" data-parent="${p}" title="${title2}">${dot}<span class="pd-kid-title">${escapeHtml(ch.title)}</span><span class="pd-kid-meta">${meta}</span></div>`;
				})
				.join('');
			return card(
				`子工作${count(w.children.length)}`,
				'parent 指向本篇的文档；锚在本层级任一篇，会话整树显示；已有文档可在其详情页「所属」下拉选本篇',
				`<button class="pd-btn pd-kid-add" data-action="newkid" data-path="${p}" title="在父工作同目录新建文档并立为工作">＋ 新建子工作</button><div class="pd-kids">${rows}</div>`,
			);
		})() +
		sessionCard +
		`<details class="pd-card pd-fields"><summary>插件识别到的文档字段</summary><pre class="pd-fm">${escapeHtml(fieldsText(w))}</pre></details>`
	);
}

/** 父工作文档名（parentPath 去目录与 .md）；无归属返回 null。 */
function parentPathLabel(w: Work): string | null {
	return w.parentPath ? w.parentPath.split('/').pop()!.replace(/\.md$/i, '') : null;
}

/* ---------- 主区 ---------- */

export function contentHtml(
	g: Computed,
	sc: Computed,
	ui: UiState,
	foldedGroups: ReadonlySet<string> = new Set<string>(),
	sortMode: SortMode = 'default',
	tfolded?: ReadonlySet<string>,
): string {
	if (ui.view === 'work') {
		const w = g.works.find(x => x.path === ui.work);
		return w
			? workHtml(w, g)
			: empty('找不到这项工作', '它可能已被改名或删除。', '<button class="pd-link" data-action="back">返回</button>');
	}
	if (ui.view === 'status') {
		const s = STATUS.find(x => x.name === ui.status);
		return s
			? statusHtml(s.name, sc, ui, foldedGroups, sortMode, tfolded)
			: empty('没有这个状态', '', '<button class="pd-link" data-action="tab">回仪表盘</button>');
	}
	return dashboardHtml(sc, ui, foldedGroups, sortMode, tfolded);
}
