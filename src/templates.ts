/**
 * ProgressDeck 0.9 页面区块 HTML：聚焦工作 / 主题域 / 智能体 三页 + 工作详情。
 * 所有来自文档的文字都经过 escapeHtml。
 */
import {
	AgentInstance,
	agentInstances,
	byNameZh,
	Computed,
	DEFAULT_SHARED_ASSISTANTS,
	filterVisible,
	focusScope,
	matchesQuery,
	mergeSessions,
	OVERVIEW_SUFFIX,
	PRIORITIES,
	REVIEW_YEAR_MAX,
	REVIEW_YEAR_MIN,
	sessionReach,
	STATUS,
	statusKey,
	treeSort,
	byPriorityThenTitle,
	workInstances,
	workAssistantMeta,
	workSessionNames,
	Work,
	checklistRatio,
	formatDate,
	silentDays,
} from './model';
import type { FeishuSession } from './feishuReader';
import type { LedgerState } from './model';

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, c => ESC[c]);

export const ALL = 'NONE';
/** 智能体页「全部智能体」的选中值：主区按智能体分组列出所有已归属工作（0.9.2）。 */
export const ALL_ASSISTANTS = '__all__';

export type Tab = 'focus' | 'domain' | 'assistant';

export interface UiState {
	tab: Tab;
	/** 聚焦工作：只看高优先级 / 全部未结项（均受 showClosed 过滤） */
	scope: 'high' | 'all';
	/** 全局：显示已完成 / 搁置（默认关） */
	showClosed: boolean;
	/** 主题域 / 智能体页排序：按名称 / 按优先级 */
	sort: 'name' | 'priority';
	/** 主题域页选中的域路径；ALL = 全部工作 */
	domain: string;
	/** 智能体页选中的智能体实例键（0.9.4：`助手名` 或 `助手@设备`）；null = 尚未选择；ALL_ASSISTANTS = 全部智能体 */
	assistant: string | null;
	/** 主题域页：左栏收起为窄提示条（0.9.3 由独立按钮控制，与选中哪个域无关） */
	domainCollapsed: boolean;
	/** 智能体页：左栏收起为窄提示条（0.9.3 由独立按钮控制，与选中哪个智能体无关） */
	assistantCollapsed: boolean;
	/** 正在看的工作路径（详情页） */
	work: string | null;
	/** 聚焦树里收起的工作路径 */
	collapsed: string[];
	/** 收起的列表分组（0.9.13）：键带页面前缀 `d:<域路径>` / `a:<组名>` 防跨页同名；会话内记忆 */
	foldedGroups: string[];
	/** 顶部搜索：按标题筛选（空 = 不筛选；跨页保留） */
	q: string;
}

export const initialUi = (): UiState => ({
	tab: 'focus',
	scope: 'high',
	showClosed: false,
	sort: 'name',
	domain: 'ALL',
	assistant: null,
	domainCollapsed: false,
	assistantCollapsed: false,
	work: null,
	collapsed: [],
	foldedGroups: [],
	q: '',
});

export interface RetireViewState {
	ui: UiState;
	history: UiState[];
}

/**
 * 0.9.12：清理后导航状态（纯函数，依赖删除前的快照）。
 * - 在列表页（主题域 / 智能体 / 聚焦）清理：视图与历史都不动，仅由刷新把该项从列表移除。
 * - 在详情页清理：优先跳到父工作详情页；无父工作则回到进入详情前最近一次的列表态
 *   （保留当时的页签与选中的域 / 智能体），同时丢弃被替换的详情历史，避免「← 返回」落回已删工作。
 */
export function retireViewState(
	ui: UiState,
	history: readonly UiState[],
	path: string,
	works: readonly Work[],
): RetireViewState {
	if (!ui.work || pathKey(ui.work) !== pathKey(path)) return { ui, history: [...history] };
	const w = works.find(x => pathKey(x.path) === pathKey(path));
	const parent =
		w?.parentPath && works.some(x => pathKey(x.path) === pathKey(w.parentPath!)) ? w.parentPath : null;
	const h = [...history];
	while (h.length && h[h.length - 1].work) h.pop();
	if (parent) return { ui: { ...ui, work: parent }, history: h };
	const list = h.pop() ?? { ...initialUi(), collapsed: [...ui.collapsed] };
	return { ui: { ...list, work: null, collapsed: [...list.collapsed] }, history: h };
}

/* ---------- 小工具 ---------- */

const count = (v: number | string) => `<span class="pd-n">${v}</span>`;
const ago = (days: number) => (days <= 0 ? '今天' : days === 1 ? '昨天' : `${days} 天前`);
const pathKey = (p: string) => p.toLowerCase();

const statusCls = (s: string) => ({ 计划: 's-plan', 进行: 's-active', 在用: 's-inuse', 搁置: 's-hold', 完成: 's-done' }[s] ?? 's-plan');
const statusChip = (w: Work) => `<span class="pd-schip ${statusCls(w.status)}">${escapeHtml(w.status)}</span>`;

/** 0.9.11：已完成 + 已打 #Archive + 无子文档的工作，可一键从 PD 清理（删 status / domain / parent / next）。 */
export const canRetireWork = (w: Work): boolean => w.status === '完成' && w.archived && w.children.length === 0;

/** 「完成」标签后的清理按钮；点击由 view.ts 的 data-action="retireWork" 接管并阻止冒泡。 */
const retireButton = (w: Work): string =>
	canRetireWork(w)
		? `<button class="pd-retire" data-action="retireWork" data-path="${escapeHtml(w.path)}" title="从 ProgressDeck 清理：删除文档 frontmatter 的 status / domain / parent / next / review / priority（可撤销）" aria-label="清理已完成工作">清理</button>`
		: '';
const prioRank = (p: string) => (p === '高' ? 0 : p === '中' ? 1 : p === '低' ? 2 : 3);

/** 0.9.0：未设优先级（prioritySet === false）不显示徽标。 */
const prioBadge = (w: Work) => {
	if (w.prioritySet === false) return '';
	const cls = w.priority === '高' ? 'high' : w.priority === '中' ? 'mid' : 'low';
	return `<span class="pd-badge pd-b-${cls}" title="优先级：${w.priority}">${w.priority}</span>`;
};

/**
 * 0.9.5/0.9.6：组内按父子关系排成树——沿用树形排序既有口径 `treeSort`（0.7.6）：
 * 同层**先按有没有子任务分档（无子任务的在前、带子任务的垫后），再在档内按 名称 / 优先级 排**，
 * 然后父工作在上、子文档用 `.pd-kids` 缩进挂在父下（多层递归）。
 * 父工作不在本组（被 showClosed 隐藏，或子文档 domain 与父不同）→ 子文档当根节点照常排。
 */
function treeHtml(items: Work[], mode: 'name' | 'priority', render: (w: Work) => string): string {
	const cmp = mode === 'priority' ? byPriorityThenTitle : (a: Work, b: Work) => byNameZh(a.title, b.title);
	const ordered = treeSort(items, undefined, cmp);
	const byPath = new Map(ordered.map(w => [pathKey(w.path), w]));
	const kidsOf = new Map<string, Work[]>();
	const roots: Work[] = [];
	for (const w of ordered) {
		const pk = w.parentPath ? pathKey(w.parentPath) : '';
		const p = pk && pk !== pathKey(w.path) ? byPath.get(pk) : undefined;
		if (p) {
			const arr = kidsOf.get(pk);
			if (arr) arr.push(w);
			else kidsOf.set(pk, [w]);
		} else roots.push(w);
	}
	const seen = new Set<string>();
	const build = (w: Work): string => {
		const k = pathKey(w.path);
		if (seen.has(k)) return '';
		seen.add(k);
		const kids = (kidsOf.get(k) ?? []).map(build).join('');
		return render(w) + (kids ? `<div class="pd-kids">${kids}</div>` : '');
	};
	const out = roots.map(build).join('');
	// 环兜底（A 的父是 B、B 的父是 A）：treeSort 垫尾的项按根节点补回
	return out + ordered.filter(w => !seen.has(pathKey(w.path))).map(w => build(w)).join('');
}

const empty = (title: string, hint = '', action = '') =>
	`<div class="pd-empty"><b>${title}</b>${hint ? `<div class="pd-hint">${hint}</div>` : ''}${action ? `<div class="pd-empty-acts">${action}</div>` : ''}</div>`;

/* ---------- 台账三态（0.9.1）：未配置 / 读取失败 / 正常空 ---------- */

/** 主区空态：同一份台账状态，智能体页主区与详情页空态共用文案。 */
function ledgerEmptyHtml(state: LedgerState): string {
	if (state === 'unconfigured') {
		return empty(
			'未配置飞书会话登记台账',
			'在设置里填写 lark-cli 路径、Base Token 与表 ID，保存后会自动读取。',
			'<button class="pd-empty-act" data-action="settings">打开设置 →</button>',
		);
	}
	if (state === 'loading') return empty('正在读取飞书会话登记台账…', '首次读取需要一两秒，读完后自动显示。');
	return empty(
		'飞书会话登记台账读取失败',
		'lark-cli 未返回数据或尚未登录；可点「刷新」重试，或检查设置。',
		'<button class="pd-empty-act" data-action="refresh">刷新重试</button><button class="pd-empty-act" data-action="settings">打开设置 →</button>',
	);
}

/** 左栏状态语（与主区空态同源）。 */
function ledgerSideNote(state: LedgerState): string {
	if (state === 'unconfigured') return '未配置飞书会话登记台账：到设置里填写 lark-cli 路径、Base Token、表 ID。';
	if (state === 'loading') return '正在读取飞书会话登记台账…';
	if (state === 'error') return '台账读取失败：lark-cli 未返回数据。点顶栏「刷新」重试。';
	return '台账里暂无带「助手」的登记行。';
}

/** 详情页「关联会话」空态（与主区空态同源）。 */
function ledgerSessionsNote(state: LedgerState): string {
	if (state === 'unconfigured') return '台账未配置，暂无关联会话可显示（到设置填写后可见）';
	if (state === 'loading') return '台账读取中…';
	if (state === 'error') return '台账读取失败，暂无关联会话可显示（点「刷新」重试）';
	return '尚无关联会话（按台账「OB锚定文档」匹配）';
}

/* ---------- 顶部 ---------- */

export function tabsHtml(ui: UiState): string {
	const tab = (id: Tab, label: string) =>
		`<button class="pd-tab${ui.tab === id && !ui.work ? ' pd-on' : ''}" data-action="tab" data-tab="${id}">${label}</button>`;
	return tab('focus', '聚焦') + tab('domain', '主题域') + tab('assistant', '智能体');
}

export function toggleHtml(ui: UiState): string {
	return (
		'<label class="pd-switch" title="全局口径：影响列表、左侧计数与空态">' +
		`<input type="checkbox" data-action="toggleClosed"${ui.showClosed ? ' checked' : ''}>` +
		'<span class="pd-track"><span class="pd-thumb"></span></span>' +
		'<span>显示已完成 / 搁置</span></label>'
	);
}

/** 0.9.3：左栏收起由独立按钮控制，只影响当前页签的收起字段。 */
export function sideCollapsed(ui: UiState): boolean {
	return ui.tab === 'domain' ? ui.domainCollapsed : ui.tab === 'assistant' ? ui.assistantCollapsed : false;
}

/** 0.9.3：主区右上「‹ 收起左栏 / › 展开左栏」按钮（主题域 / 智能体两页）。 */
export function sideToggleHtml(ui: UiState): string {
	if (ui.tab !== 'domain' && ui.tab !== 'assistant') return '';
	const c = sideCollapsed(ui);
	return (
		`<button class="pd-side-toggle" data-action="toggleSide" type="button" title="${c ? '展开左栏范围树' : '收起左栏，主区只看当前范围'}">` +
		`${c ? '› 展开左栏' : '‹ 收起左栏'}</button>`
	);
}

/** 0.9.3：左栏收起后的窄条文字 = 当前选中的范围（域全路径 / 智能体实例；全部时写 全部工作 / 全部智能体）。 */
export function sideRailLabel(ui: UiState): string {
	if (ui.tab === 'domain') {
		if (ui.domain === 'ALL') return '全部工作';
		if (ui.domain === '__unfiled__') return '未归域';
		return ui.domain.replace(/\//g, ' / ');
	}
	if (ui.tab === 'assistant') {
		if (ui.assistant === ALL_ASSISTANTS) return '全部智能体';
		const key = ui.assistant ?? '';
		// 实例键 `助手@设备` → 展示为 `设备 · 助手`（与页头 / 分组头同序）
		const at = key.lastIndexOf('@');
		return at > 0 ? `${key.slice(at + 1)} · ${key.slice(0, at)}` : key;
	}
	return '';
}

/** 0.9.4：当前计算用的共享多端助手名单（设置项经 ComputeOptions 透传）。 */
const sharedOf = (c: Computed): readonly string[] => c.opts.sharedAssistants ?? DEFAULT_SHARED_ASSISTANTS;

/**
 * 智能体实例的页头 / 分组头文字：非共享实例 = `设备 · 助手`（Hermes MBP14 / ECS 需要设备区分）；
 * 共享多端实例（0.9.18，Damien 定）= 纯助手名——豆包工作可自由切换环境、WorkBuddy 建立时定死，
 * 合并为一个实例后设备并集（iPhone15P / MBP14）混入了访问入口与运行环境两个概念，去掉；
 * 云端 / 本地差异由「智能体项目」分组承担（手机云端会话的项目值 = 手机云电脑）。
 */
const instanceHead = (i: AgentInstance): string => (i.shared ? i.assistant : `${i.device} · ${i.assistant}`);

/** 0.9.4：同一助手出现多个实例（如 MBP14 / ECS 的 Hermes）时，左栏才标设备以区分。 */
function multiInstanceAssistants(list: readonly AgentInstance[]): Set<string> {
	const count = new Map<string, number>();
	for (const i of list) count.set(i.assistant, (count.get(i.assistant) ?? 0) + 1);
	const out = new Set<string>();
	for (const [a, n] of count) if (n > 1) out.add(a);
	return out;
}

const sortHtml = (ui: UiState) =>
	`<select class="pd-sort" data-action="sort" title="排序方式">` +
	`<option value="name"${ui.sort === 'name' ? ' selected' : ''}>按名称</option>` +
	`<option value="priority"${ui.sort === 'priority' ? ' selected' : ''}>按优先级</option>` +
	'</select>';

/* ---------- 左栏 ---------- */

/** 域树（重写版，避免命名遮蔽）：只数可见工作。 */
export function domainTreeHtml(c: Computed, ui: UiState): string {
	const visible = filterVisible(c.works, ui.showClosed);
	const matches = (w: Work, path: string) => {
		const d = (w.domain ?? '').toLowerCase();
		const t = path.toLowerCase();
		return path === 'ALL' || d === t || d.startsWith(t + '/');
	};
	const row = (path: string, name: string, depth: number, n: number, kids: number, open: boolean) =>
		`<div class="pd-tnode${ui.domain === path ? ' active' : ''}${n || path === 'ALL' ? '' : ' zero'}" data-action="node" data-path="${escapeHtml(path)}" style="padding-left:${10 + depth * 14}px">` +
		`<button class="pd-tcaret${kids ? '' : ' none'}${open ? ' open' : ''}" data-action="caret" data-path="${escapeHtml(path)}"${kids ? '' : ' disabled'} aria-label="展开或收起">▸</button>` +
		`<span class="pd-tname" title="${escapeHtml(path)}">${escapeHtml(name)}</span><span class="pd-cnt">${n}</span></div>`;
	const walk = (treeNode: (typeof c.tree)[number], depth: number): string => {
		const open = !ui.collapsed.some(x => pathKey(x) === pathKey(treeNode.path));
		const n = visible.filter(w => matches(w, treeNode.path)).length;
		const kids = open ? treeNode.children.map(k => walk(k, depth + 1)).join('') : '';
		return row(treeNode.path, treeNode.name, depth, n, treeNode.children.length, open) + kids;
	};
	const unfiled = visible.filter(w => !w.domain).length;
	return (
		// 「全部工作」行不带可点 caret（0.9.21 去掉，Damien 报「实际不起作用」）——域树平铺渲染、
		// 不读 ALL 的折叠状态，点击 caret 写 collapsed 无任何视觉变化；kids 传 0 让 caret 走
		// 「隐藏但占位」形态（visibility:hidden），与叶子节点同款，缩进对齐不变
		row('ALL', '全部工作', 0, visible.length, 0, true) +
		c.tree.map(n => walk(n, 1)).join('') +
		(unfiled ? row('__unfiled__', '未归域', 1, unfiled, 0, true) : '')
	);
}

export function assistantSidebarHtml(c: Computed, ui: UiState, selected: string | null): string {
	const feishu = c.feishuSessions ?? [];
	const state = c.ledgerState ?? 'ready';
	const visible = filterVisible(c.works, ui.showClosed);
	const shared = sharedOf(c);
	const insts = agentInstances(c.works, feishu, ui.showClosed, shared);
	if (!insts.length) return `<div class="pd-sidenote">${escapeHtml(ledgerSideNote(state))}</div>`;
	const allCount = visible.filter(w => workInstances(w, feishu, shared).length > 0).length;
	const multi = multiInstanceAssistants(insts);
	const allRow =
		`<div class="pd-tnode${selected === ALL_ASSISTANTS ? ' active' : ''}" data-action="assistantAll">` +
		`<span class="pd-tname" title="全部智能体（点此收起左栏）">全部智能体</span><span class="pd-cnt">${allCount}</span></div>`;
	return (
		allRow +
		insts
			.map(i => {
				const n = visible.filter(w => workInstances(w, feishu, shared).includes(i.key)).length;
				// 同一助手多个实例（Hermes@MBP14 / Hermes@ECS 等）才标设备；单实例助手与以前一样只显示名字
				const dev = multi.has(i.assistant) ? `<span class="pd-tdev">${escapeHtml(i.device)}</span>` : '';
				return `<div class="pd-tnode${selected === i.key ? ' active' : ''}" data-action="assistant" data-assistant="${escapeHtml(i.key)}"><span class="pd-tname" title="${escapeHtml(instanceHead(i))}">${escapeHtml(i.assistant)}</span>${dev}<span class="pd-cnt">${n}</span></div>`;
			})
			.join('') +
		`<div class="pd-sidenote">口径：只认锚定文档本身（不继承父/子文档）；按「助手 + 设备」拆实例（${escapeHtml(shared.join('、') || '无')} 多端共享）；按「智能体项目」分组。缺设备按 MBP14 显示。</div>`
	);
}

/* ---------- 列表行 ---------- */

/**
 * 行内会话徽标（0.9.7，Damien 定）：「💬 对话名」——把会话名前移到工作行上，扫一眼就知道这项工作对应哪通对话。
 * 与详情页「关联会话」卡同口径（sessionReach 沿层继承，父锚的会话在子行也显示）；
 * 多通显示第一通 +n（悬浮列全部）；无关联会话的工作不显示——空位本身即「没登记过对话」的信号。
 */
function sessionBadge(w: Work, c: Computed): string {
	const names = workSessionNames(w, c.feishuSessions ?? []);
	if (!names.length) return '';
	const more = names.length > 1 ? ` +${names.length - 1}` : '';
	return `<span class="pd-row-sess" title="关联会话：${escapeHtml(names.join('\n'))}">💬 ${escapeHtml(names[0])}${more}</span>`;
}

function rowHtml(w: Work, c: Computed, opts: { showDomain?: boolean } = {}): string {
	const today = c.opts.today;
	const high = w.priority === '高' && w.prioritySet !== false;
	return (
		`<div class="pd-row${high ? ' pd-row-high' : ''}" draggable="true" data-action="open" data-path="${escapeHtml(w.path)}" title="点开详情；拖到左栏域节点可改归属">` +
		`<div class="pd-row-main"><span class="pd-row-title">${escapeHtml(w.title)}</span>${prioBadge(w)}${statusChip(w)}${retireButton(w)}</div>` +
		`<span class="pd-row-right">${opts.showDomain ? `<span class="pd-row-domain">${escapeHtml((w.domain ?? '未归域').replace(/\//g, ' / '))}</span>` : ''}${sessionBadge(w, c)}` +
		`<span class="pd-row-meta">${ago(silentDays(w, today))}</span>` +
		`<button class="pd-row-note" data-action="note" data-path="${escapeHtml(w.path)}" title="分屏打开文档（已在页签则跳转）">↗</button>` +
		'<span class="pd-chev">›</span></span></div>'
	);
}

/**
 * 分组块（0.9.13 加折叠）：opts.foldKey 非空时组头左侧渲染 ▸ 折叠钮（data-action=gfold），
 * folded = 该组收起——组体（树）整段不渲染，组头保留显示计数。
 * foldKey 带页面前缀（`d:` / `a:`）防跨页同名字组串记忆。
 * opts.projectKey 非 undefined 时组容器带 data-project（0.9.23 智能体页：整组是拖拽落点，
 * 拖入即写台账「智能体项目」；「未登记」组传空串 = 清空语义），仅智能体单实例页使用。
 * opts.domainMenu 非 undefined 时组头带 data-domain（0.9.24 主题域页：分组头可右键出
 * 重命名 / 新建子域菜单，入口不再只藏在左栏节点右键里；值用原大小写域路径，「未归域」传空串不出菜单）。
 */
function groupHtml(
	title: string,
	items: Work[],
	c: Computed,
	opts: { showDomain?: boolean; headClass?: string; sort?: 'name' | 'priority'; foldKey?: string; folded?: boolean; projectKey?: string; domainMenu?: string } = {},
): string {
	const caret = opts.foldKey
		? `<button class="pd-gcaret${opts.folded ? '' : ' open'}" data-action="gfold" data-fold="${escapeHtml(opts.foldKey)}" aria-label="展开或收起">▸</button>`
		: '';
	const drop = opts.projectKey !== undefined ? ` data-project="${escapeHtml(opts.projectKey)}"` : '';
	const dom = opts.domainMenu !== undefined ? ` data-domain="${escapeHtml(opts.domainMenu)}"` : '';
	return (
		`<div class="pd-group"${drop}><div class="pd-dhead${opts.headClass ?? ''}"${dom}>${caret}<span>${escapeHtml(title)}</span><span class="pd-cnt">${items.length}</span></div>` +
		(opts.folded ? '' : treeHtml(items, opts.sort ?? 'name', w => rowHtml(w, c, opts))) +
		'</div>'
	);
}

/* ---------- 聚焦工作 ---------- */

function focusNode(w: Work, c: Computed, sc: ReturnType<typeof focusScope>, ui: UiState, depth: number): string {
	const kids = c.works
		.filter(x => x.parentPath && pathKey(x.parentPath) === pathKey(w.path) && sc.included.has(pathKey(x.path)))
		.sort((a, b) => (a.priority === '高' ? 0 : 1) - (b.priority === '高' ? 0 : 1) || prioRank(a.priority) - prioRank(b.priority) || byNameZh(a.title, b.title));
	const collapsed = ui.collapsed.some(p => pathKey(p) === pathKey(w.path));
	const high = w.priority === '高';
	const caret = kids.length
		? `<button class="pd-tcaret${collapsed ? '' : ' open'}" data-action="caret" data-path="${escapeHtml(w.path)}" aria-label="展开或收起">▸</button>`
		: '<span class="pd-tcaret none"></span>';
	const isAncestor = w.priority !== '高';
	return (
		`<div class="pd-node${depth ? ' pd-kid' : ''}">` +
		`<div class="pd-row${high ? ' pd-row-high' : ' pd-row-anc'}" data-action="open" data-path="${escapeHtml(w.path)}">` +
		caret +
		`<div class="pd-row-main"><span class="pd-row-title">${escapeHtml(w.title)}</span>` +
		(isAncestor ? '<span class="pd-tag-anc">父工作</span>' : '') +
		`${prioBadge(w)}${statusChip(w)}${retireButton(w)}</div>` +
		`<span class="pd-row-right">${sessionBadge(w, c)}<span class="pd-row-meta">${ago(silentDays(w, c.opts.today))}</span>` +
		`<button class="pd-row-note" data-action="note" data-path="${escapeHtml(w.path)}" title="分屏打开文档（已在页签则跳转）">↗</button>` +
		'<span class="pd-chev">›</span></span></div>' +
		(kids.length && !collapsed ? `<div class="pd-kids">${kids.map(k => focusNode(k, c, sc, ui, depth + 1)).join('')}</div>` : '') +
		'</div>'
	);
}

function renderFocus(c: Computed, ui: UiState): string {
	const sc = focusScope(c.works, ui.showClosed);
	const feishu = c.feishuSessions ?? [];
	const hit = (w: Work) => matchesQuery(w, ui.q, feishu);
	const scopeSeg =
		'<div class="pd-seg">' +
		`<button class="${ui.scope === 'high' ? 'active' : ''}" data-action="scope" data-scope="high">高优先级</button>` +
		`<button class="${ui.scope === 'all' ? 'active' : ''}" data-action="scope" data-scope="all">全部未结项</button>` +
		'</div>';
	let body: string;
	if (ui.q.trim()) {
		// 搜索态：跨过树折叠，直接平铺当前范围内命中的工作（标题或会话名，0.9.7）
		const pool = ui.scope === 'high' ? c.works.filter(w => sc.included.has(pathKey(w.path))) : filterVisible(c.works, ui.showClosed);
		const list = pool.filter(hit).sort(
			(a, b) =>
				(a.priority === '高' ? 0 : 1) - (b.priority === '高' ? 0 : 1) ||
				prioRank(a.priority) - prioRank(b.priority) ||
				byNameZh(a.title, b.title),
		);
		body = list.length ? list.map(w => rowHtml(w, c)).join('') : empty(`没有标题或会话包含「${escapeHtml(ui.q.trim())}」的工作`);
	} else if (ui.scope === 'high') {
		const roots = [...sc.roots].sort(
			(a, b) =>
				(a.priority === '高' ? 0 : 1) - (b.priority === '高' ? 0 : 1) ||
				prioRank(a.priority) - prioRank(b.priority) ||
				byNameZh(a.title, b.title),
		);
		body = roots.length
			? roots.map(w => focusNode(w, c, sc, ui, 0)).join('')
			: empty('没有高优先级的工作', '建一篇工作或把子工作标为「高」，也可切到「全部未结项」。');
	} else {
		const list = filterVisible(c.works, ui.showClosed).sort(
			(a, b) =>
				(a.priority === '高' ? 0 : 1) - (b.priority === '高' ? 0 : 1) ||
				silentDays(a, c.opts.today) - silentDays(b, c.opts.today) ||
				byNameZh(a.title, b.title),
		);
		body = list.length ? list.map(w => rowHtml(w, c)).join('') : empty('没有工作', '打开「显示已完成 / 搁置」或去「主题域」看看。');
	}
	return (
		'<div class="pd-page">' +
		`<div class="pd-phead"><div><h1>聚焦工作</h1><div class="pd-sub">${
			ui.q.trim()
				? `搜索「${escapeHtml(ui.q.trim())}」`
				: ui.scope === 'high'
					? `高优先级 ${sc.highs.length} 项 · 带入父工作 ${sc.ancestors.length} 项`
					: `${ui.showClosed ? '全部工作' : '全部未结项'} ${filterVisible(c.works, ui.showClosed).length} 项`
		}</div></div><div class="pd-controls">${scopeSeg}${toggleHtml(ui)}</div></div>` +
		body +
		'</div>'
	);
}

/* ---------- 主题域 ---------- */

function renderDomain(c: Computed, ui: UiState): string {
	const visible = filterVisible(c.works, ui.showClosed);
	const inScope = (w: Work) => {
		const d = (w.domain ?? '').toLowerCase();
		if (ui.domain === 'ALL') return true;
		if (ui.domain === '__unfiled__') return !w.domain;
		const t = ui.domain.toLowerCase();
		return d === t || d.startsWith(t + '/');
	};
	const feishu = c.feishuSessions ?? [];
	const source = visible.filter(inScope).filter(w => matchesQuery(w, ui.q, feishu));
	const title = ui.domain === 'ALL' ? '全部工作' : ui.domain === '__unfiled__' ? '未归域' : ui.domain.replace(/\//g, ' / ');
	// 按准确域路径分组，组顺序跟域树先序（根清单序）一致
	const order: string[] = [];
	const seenRoot = new Map<string, string>();
	const visit = (nodes: typeof c.tree) => {
		for (const n of nodes) {
			seenRoot.set(pathKey(n.path), order.length ? order[order.length - 1] : '');
			order.push(pathKey(n.path));
			visit(n.children);
		}
	};
	visit(c.tree);
	const keys = [...new Set(source.map(w => (w.domain ?? '').toLowerCase()))].sort((a, b) => {
		const ia = order.indexOf(a);
		const ib = order.indexOf(b);
		if (a === '' && b !== '') return 1;
		if (b === '' && a !== '') return -1;
		return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || byNameZh(a, b);
	});
	// 无子域的顶级域组标题放大（0.9.1）：顶级（不含 /）且没有任何下级域；带子域的保持原字号
	const isPlainTop = (k: string) => !!k && !k.includes('/') && !keys.some(o => o !== k && o.startsWith(k + '/'));
	const groups = keys
		.map(k => ({ key: k, items: source.filter(w => (w.domain ?? '').toLowerCase() === k) }))
		// domainMenu：组内第一个工作的原 domain 值（大小写保真，供分组头右键菜单用）；未归域组为空串不出菜单
		.map(g => groupHtml(g.key || '未归域', g.items, c, { headClass: isPlainTop(g.key) ? ' pd-dhead-lg' : '', sort: ui.sort, foldKey: `d:${g.key || '未归域'}`, folded: ui.foldedGroups.includes(`d:${g.key || '未归域'}`), domainMenu: g.items[0]?.domain ?? '' }))
		.join('');
	return (
		'<div class="pd-page">' +
		`<div class="pd-phead"><div><h1>${escapeHtml(title)}</h1><div class="pd-sub">${ui.q.trim() ? `搜索「${escapeHtml(ui.q.trim())}」` : `${ui.showClosed ? '全部工作' : '未结项工作'} ${source.length} 项`} · 按域分组</div></div>` +
		`<div class="pd-controls">${sideToggleHtml(ui)}${sortHtml(ui)}${toggleHtml(ui)}</div></div>` +
		(groups || (ui.q.trim() ? empty(`没有标题或会话包含「${escapeHtml(ui.q.trim())}」的工作`) : empty('这个范围内没有工作', ui.showClosed ? '换一个域看看。' : '默认隐藏了已完成 / 搁置；打开开关或换一个域。'))) +
		'</div>'
	);
}

/* ---------- 智能体 ---------- */

const PROJECT_ORDER = ['个人助理', '个人学习研究', '公司管理', '资料整理', '技术/经验', '云电脑（项目）', '手机云电脑', '润辰项目协作', '管理', '无', 'None'];

/** 全部智能体（0.9.2）：所有已归属工作按智能体分组，组头 = 设备 · 智能体。 */
function renderAllAssistants(c: Computed, ui: UiState, feishu: FeishuSession[]): string {
	const visible = filterVisible(c.works, ui.showClosed);
	const shared = sharedOf(c);
	const list = visible.filter(w => workInstances(w, feishu, shared).length > 0).filter(w => matchesQuery(w, ui.q, feishu));
	const insts = agentInstances(c.works, feishu, ui.showClosed, shared);
	const groups = insts
		.map(i => ({ i, items: list.filter(w => workInstances(w, feishu, shared).includes(i.key)) }))
		.filter(g => g.items.length)
		.map(g => groupHtml(instanceHead(g.i), g.items, c, { showDomain: true, sort: ui.sort, foldKey: `a:${instanceHead(g.i)}`, folded: ui.foldedGroups.includes(`a:${instanceHead(g.i)}`) }))
		.join('');
	return (
		'<div class="pd-page">' +
		`<div class="pd-phead"><div><h1>全部智能体</h1>` +
		`<div class="pd-sub">${ui.q.trim() ? `搜索「${escapeHtml(ui.q.trim())}」` : `${ui.showClosed ? '全部关联工作' : '未结项关联工作'} ${list.length} 项`} · 按智能体分组</div></div>` +
		`<div class="pd-controls">${sideToggleHtml(ui)}${sortHtml(ui)}${toggleHtml(ui)}</div></div>` +
		(groups ||
			(ui.q.trim()
				? empty(`没有标题或会话包含「${escapeHtml(ui.q.trim())}」的工作`)
				: empty('还没有挂到任何智能体下的工作', '按台账锚定文档口径，当前没有工作归属任何智能体。'))) +
		'</div>'
	);
}

function renderAssistant(c: Computed, ui: UiState, selected: string | null): string {
	const feishu: FeishuSession[] = c.feishuSessions ?? [];
	const state: LedgerState = c.ledgerState ?? 'ready';
	// 台账非 ready（未配置 / 读取中 / 读取失败）且拿不到会话：主区按三态给出可操作提示
	if (state !== 'ready' && !feishu.length) return '<div class="pd-page">' + ledgerEmptyHtml(state) + '</div>';
	if (selected === ALL_ASSISTANTS) return renderAllAssistants(c, ui, feishu);
	const shared = sharedOf(c);
	const inst = selected ? agentInstances(c.works, feishu, ui.showClosed, shared).find(i => i.key === selected) : undefined;
	if (!inst) return '<div class="pd-page">' + empty('暂无智能体', '台账里还没有带「助手」的登记行。') + '</div>';
	const visible = filterVisible(c.works, ui.showClosed);
	const list = visible.filter(w => workInstances(w, feishu, shared).includes(inst.key)).filter(w => matchesQuery(w, ui.q, feishu));
	const byProj = new Map<string, Work[]>();
	for (const w of list) {
		const p = workAssistantMeta(w, inst.key, feishu, shared).project ?? '未登记';
		const arr = byProj.get(p);
		if (arr) arr.push(w);
		else byProj.set(p, [w]);
	}
	const projectKeys = [...byProj.keys()].sort((a, b) => {
		const ia = PROJECT_ORDER.indexOf(a);
		const ib = PROJECT_ORDER.indexOf(b);
		return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || byNameZh(a, b);
	});
	// 「未登记」组的 data-project 是空串 = 拖入即清空台账「智能体项目」（SKILL.md 口径：没有归属就留空）
	const groups = projectKeys
		.map(p => groupHtml(p, byProj.get(p)!, c, { showDomain: true, sort: ui.sort, foldKey: `a:${p}`, folded: ui.foldedGroups.includes(`a:${p}`), projectKey: p === '未登记' ? '' : p }))
		.join('');
	return (
		'<div class="pd-page">' +
		`<div class="pd-phead"><div><h1>${escapeHtml(instanceHead(inst))}</h1>` +
		`<div class="pd-sub">${ui.q.trim() ? `搜索「${escapeHtml(ui.q.trim())}」` : `${ui.showClosed ? '全部关联工作' : '未结项关联工作'} ${list.length} 项`} · 按「智能体项目」分组</div></div>` +
		`<div class="pd-controls">${sideToggleHtml(ui)}${sortHtml(ui)}${toggleHtml(ui)}</div></div>` +
		(groups ||
			(ui.q.trim()
				? empty(`没有标题或会话包含「${escapeHtml(ui.q.trim())}」的工作`)
				: empty('这个智能体名下暂无工作', '按台账「OB锚定文档」口径：没有登记行的锚定文档指向工作文档本身（不继承父/子文档）。'))) +
		'</div>'
	);
}

/* ---------- 详情 ---------- */

function detailHtml(w: Work, c: Computed): string {
	const today = c.opts.today;
	const feishu = c.feishuSessions ?? [];
	const parent = w.parentPath ? c.works.find(x => pathKey(x.path) === pathKey(w.parentPath!)) : null;
	const sd = silentDays(w, today);
	const ratio = checklistRatio(w);
	const p = escapeHtml(w.path);
	const archived = w.archived
		? '<span class="pd-badge pd-b-archive">已消化 #Archive</span>'
		: w.status === '完成'
			? '<span class="pd-badge pd-b-gap">待补 #Archive</span>'
			: '';
	const statusSel =
		`<select class="pd-sel-chip ${statusCls(w.status)}" data-edit="status" data-path="${p}" title="状态（改动写回文档）">` +
		STATUS.map(s => `<option value="${s.name}"${s.name === w.status ? ' selected' : ''}>${s.name}</option>`).join('') +
		'</select>';
	const prioSel =
		`<select class="pd-sel-chip pd-b-${w.prioritySet === false ? 'none' : w.priority === '高' ? 'high' : w.priority === '中' ? 'mid' : 'low'}" data-edit="priority" data-path="${p}" title="优先级（改动写回文档）">` +
		`<option value=""${w.prioritySet === false ? ' selected' : ''}>未设</option>` +
		PRIORITIES.map(x => `<option value="${x.name}"${w.prioritySet !== false && x.name === w.priority ? ' selected' : ''}>${x.name}</option>`).join('') +
		'</select>';
	const domainOptions = [
		{ value: '', label: '未归域' },
		...[...c.opts.rootTags, ...c.opts.domainPaths].reduce<{ value: string; label: string }[]>((acc, raw) => {
			const t = raw.trim().replace(/^#/, '');
			if (t && !acc.some(o => o.value.toLowerCase() === t.toLowerCase())) acc.push({ value: t, label: t.replace(/\//g, ' / ') });
			return acc;
		}, []),
	];
	if (w.domain && !domainOptions.some(o => o.value.toLowerCase() === w.domain!.toLowerCase())) {
		domainOptions.push({ value: w.domain, label: w.domain.replace(/\//g, ' / ') });
	}
	const domainSel =
		`<select class="pd-inline-sel" data-edit="domain" data-path="${p}" title="所属域（改动写回文档）">` +
		domainOptions.map(o => `<option value="${escapeHtml(o.value)}"${o.value.toLowerCase() === (w.domain ?? '').toLowerCase() ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join('') +
		'</select>';
	const parentSel =
		`<select class="pd-inline-sel" data-edit="parent" data-path="${p}" title="父工作（改动写回文档）"><option value=""${w.parentPath ? '' : ' selected'}>（无）</option>` +
		c.works
			.filter(x => x.path !== w.path)
			.map(x => `<option value="${escapeHtml(x.path)}"${w.parentPath && pathKey(x.path) === pathKey(w.parentPath) ? ' selected' : ''}>${escapeHtml(x.title)}</option>`)
			.join('') +
		'</select>';
	// 0.9.9：已完成的任务不再显示；data-task 保留 checklist 原始索引，勾选未完成时写回文档对应行不错位
	const openTasks = w.checklist.map((t, i) => ({ t, i })).filter(x => !x.t.done);
	const tasks = openTasks.length
		? openTasks
				.map(
					({ t, i }) =>
						`<label class="pd-task"><input type="checkbox" data-task="${i}" data-path="${p}"><span class="pd-t">${escapeHtml(t.text)}</span></label>`,
				)
				.join('')
		: w.checklist.length
			? '<div class="pd-small-empty">全部已完成</div>'
			: '<div class="pd-small-empty">暂无任务清单（正文用 - [ ] 添加）</div>';
	const guard = (c.sessions ?? []).filter(s => s.anchors.some(a => sessionReach(a, w)));
	const rows = (feishu ?? []).filter(s => sessionReach(s.anchorPath, w));
	const sessions = mergeSessions(guard, rows, sharedOf(c));
	// 分工总览行置顶（0.9.17，Damien 定）：名称带「 · 会话分工」的排最前，其余保持台账读入序
	sessions.sort((a, b) => Number(b.title.includes(OVERVIEW_SUFFIX)) - Number(a.title.includes(OVERVIEW_SUFFIX)));
	// 分工说明置顶块（0.9.20，路线 A）：总览行的说明（台账「管的口」列）从行下小字抽为卡顶独立块，
	// 总览行本身保留在首位作标识，行下不再重复同一段说明
	const overview = sessions.find(s => s.title.includes(OVERVIEW_SUFFIX));
	const overviewBlock = overview?.goal ? `<div class="pd-overview">${escapeHtml(overview.goal)}</div>` : '';
	const sessionsHtml =
		overviewBlock +
		(sessions.length
			? sessions
					.map(
						s =>
							'<div class="pd-sess">' +
							`<span class="pd-dot ${/活跃/.test(s.badge) ? 'live' : 'off'}"></span>` +
							`<span class="pd-sname">${escapeHtml(s.title)}</span>` +
							`<span class="pd-sess-meta">${s.badge ? `<span class="pd-asst">${escapeHtml(s.badge)}</span>` : ''}</span></div>` +
							(s.goal && s !== overview ? `<div class="pd-sess-goal">${escapeHtml(s.goal)}</div>` : ''),
					)
					.join('')
			: `<div class="pd-small-empty">${escapeHtml(ledgerSessionsNote(c.ledgerState ?? 'ready'))}</div>`);
	const kids = w.children.length
		? w.children
				.map(ch => {
					const cw = c.works.find(x => x.path === ch.path);
					return cw
						? `<div class="pd-rel" data-action="open" data-path="${escapeHtml(ch.path)}"><span class="pd-kind">子工作</span><span class="pd-rtitle">${escapeHtml(ch.title)}</span><span class="pd-row-meta">${escapeHtml(cw.status)}</span></div>`
						: `<div class="pd-rel" data-action="makework" data-path="${escapeHtml(ch.path)}" data-parent="${p}"><span class="pd-kind">子文档</span><span class="pd-rtitle">${escapeHtml(ch.title)}</span><span class="pd-row-meta">点此立为工作</span></div>`;
				})
				.join('')
		: '<div class="pd-small-empty">暂无子文档或相关资料</div>';
	return (
		'<div class="pd-page pd-detail">' +
		'<div class="pd-detail-top">' +
		`<button class="pd-back" data-action="back">← 返回</button>` +
		`<button class="pd-open-btn" data-action="note" data-path="${p}" title="分屏打开这篇文档（已在页签则跳转）">↗ 分屏打开文档</button>` +
		'</div>' +
		`<div class="pd-detail-head"><h1>${escapeHtml(w.title)}</h1>` +
		`<div class="pd-chips">${statusSel}${retireButton(w)}${prioSel}${archived}<span class="pd-row-meta">${ago(sd)}改动</span></div>` +
		'</div>' +
		'<div class="pd-next-card"><div class="pd-lbl">下一步</div>' +
		`<input type="text" class="pd-next-input" data-edit="next" data-path="${p}" value="${escapeHtml(w.next)}" placeholder="下一步做什么…"></div>` +
		'<div class="pd-stat-grid">' +
		`<div class="pd-stat"><div class="pd-lbl">下次回顾</div><input type="date" class="pd-date" data-edit="review" data-path="${p}" min="${REVIEW_YEAR_MIN}-01-01" max="${REVIEW_YEAR_MAX}-12-31" value="${w.review ? formatDate(w.review) : ''}" title="选好日期后移开焦点或按回车才写回；年份限 ${REVIEW_YEAR_MIN}–${REVIEW_YEAR_MAX}"></div>` +
		`<div class="pd-stat"><div class="pd-lbl">静默</div><div class="pd-val${sd >= c.opts.staleDays ? ' warn' : ''}">${sd === 0 ? '今天有改动' : `${sd} 天无改动`}</div></div>` +
		`<div class="pd-stat"><div class="pd-lbl">所属域</div>${domainSel}</div>` +
		`<div class="pd-stat"><div class="pd-lbl">父工作</div>${parentSel}${parent ? '' : ''}</div>` +
		'</div>' +
		'<div class="pd-detail-grid">' +
		`<div class="pd-card"><div class="pd-card-title"><span>任务清单</span><span class="pd-mini">${ratio ? `${ratio.done} / ${ratio.total}` : '0'}</span></div>${tasks}</div>` +
		`<div class="pd-card"><div class="pd-card-title"><span>关联会话</span><span class="pd-mini">${sessions.length} 条</span></div>${sessionsHtml}</div>` +
		`<div class="pd-card"><div class="pd-card-title"><span>相关资料</span></div>${kids}</div>` +
		'</div></div>'
	);
}

/* ---------- 主区 ---------- */

export function contentHtml(c: Computed, ui: UiState): string {
	if (ui.work) {
		const w = c.works.find(x => pathKey(x.path) === pathKey(ui.work!));
		return w ? detailHtml(w, c) : '<div class="pd-page">' + empty('找不到这项工作', '它可能已被改名或删除。') + '</div>';
	}
	if (ui.tab === 'domain') return renderDomain(c, ui);
	if (ui.tab === 'assistant') {
		const keys = agentInstances(c.works, c.feishuSessions ?? [], ui.showClosed, sharedOf(c)).map(i => i.key);
		return renderAssistant(c, ui, ui.assistant ?? keys[0] ?? null);
	}
	return renderFocus(c, ui);
}

/** 左侧栏内容：聚焦页不显示左栏。 */
export function sideHtml(c: Computed, ui: UiState): string {
	if (ui.tab === 'domain' && !ui.work) return domainTreeHtml(c, ui);
	if (ui.tab === 'assistant') {
		const keys = agentInstances(c.works, c.feishuSessions ?? [], ui.showClosed, sharedOf(c)).map(i => i.key);
		return assistantSidebarHtml(c, ui, ui.assistant ?? keys[0] ?? null);
	}
	return '';
}
