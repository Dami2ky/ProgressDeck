/**
 * ProgressDeck 的纯派生层。
 * 不依赖 Obsidian，页面上所有数字都从这里算出来，没有手填统计。
 */
import type { GuardSession } from './goalGuardReader';
import type { FeishuSession } from './feishuReader';

export type StatusName = '计划' | '进行' | '在用' | '搁置' | '完成';
export type PriorityName = '高' | '中' | '低';

export interface StatusDef {
	name: StatusName;
	key: string;
}

export const STATUS: readonly StatusDef[] = [
	{ name: '计划', key: 'plan' },
	{ name: '进行', key: 'active' },
	{ name: '在用', key: 'inuse' },
	{ name: '搁置', key: 'hold' },
	{ name: '完成', key: 'done' },
];

export interface PriorityDef {
	name: PriorityName;
	key: string;
}

export const PRIORITIES: readonly PriorityDef[] = [
	{ name: '高', key: 'high' },
	{ name: '中', key: 'mid' },
	{ name: '低', key: 'low' },
];

const STATUS_SET = new Set<string>(STATUS.map(s => s.name));
const PRIORITY_SET = new Set<string>(PRIORITIES.map(p => p.name));

/** 只有这五档才算状态；取值不在这里的文档不会被当成工作。 */
export function isStatus(value: unknown): value is StatusName {
	return typeof value === 'string' && STATUS_SET.has(value.trim());
}

export function isPriority(value: unknown): value is PriorityName {
	return typeof value === 'string' && PRIORITY_SET.has(value.trim());
}

export function statusKey(name: string): string {
	return STATUS.find(s => s.name === name)?.key ?? 'topic';
}

export function priorityKey(name: string): string {
	return PRIORITIES.find(p => p.name === name)?.key ?? 'mid';
}

export const DEFAULT_PRIORITY: PriorityName = '中';

export interface CheckItem {
	text: string;
	done: boolean;
}

export interface ChildDoc {
	path: string;
	title: string;
	mtime: number;
}

/** 一项工作 = 一篇主选题文档。 */
export interface Work {
	path: string;
	title: string;
	status: StatusName;
	priority: PriorityName;
	/** priority 字段是否真的写在文档里（0.9.0：未写 = 未设，列表不显示「未设」徽标；派生仍按 DEFAULT_PRIORITY 中） */
	prioritySet?: boolean;
	/** domain 字段值（域路径，斜杠分级；不带 #）；未填为 null = 未归域 */
	domain: string | null;
	/** 是否已打 #Archive（已消化标记）；与 status 独立，见方案「术语与概念体系」 */
	archived: boolean;
	next: string;
	review: Date | null;
	mtime: number;
	checklist: CheckItem[];
	children: ChildDoc[];
	/** 本工作 parent 指向的父工作路径（仅当父是有 status 的工作时非空）；null = 无归属 */
	parentPath: string | null;
}

export interface Settings {
	/** 域根清单：只有根在这里的嵌套标签才算域标签 */
	rootTags: string[];
	/** 域根提醒线：超过就提示合并或调整方向 */
	remindAt: number;
	/** 域根上限 */
	hardCap: number;
	/** 静默阈值（天） */
	staleDays: number;
	/** 飞书台账（P3 会话增强）：四项都填了才启用；留空 = 不接 */
	larkCliPath: string;
	feishuBaseToken: string;
	feishuTableId: string;
	larkProfile: string;
	/** 共享多端助手（0.9.4）：名单内的助手在多台设备上是同一份数据，按「助手」合并为一个智能体；其余按「助手 × 设备」拆实例 */
	sharedAssistants: string[];
}

export const DEFAULT_SETTINGS: Settings = {
	rootTags: [],
	remindAt: 6,
	hardCap: 8,
	staleDays: 14,
	larkCliPath: '',
	feishuBaseToken: '',
	feishuTableId: '',
	larkProfile: '',
	sharedAssistants: ['豆包工作'],
};

/**
 * 飞书会话登记台账的读取状态（0.9.1）：让「未配置 / 读取失败 / 正常为空」三态在界面上可区分。
 * - unconfigured：设置里 lark-cli 路径 / Base Token / 表 ID 有缺项，从未发起读取
 * - loading：已配置，首次读取（或重试）进行中，尚无结果
 * - error：lark-cli 调用失败或返回 ok=false（user / bot 两档都失败）
 * - ready：读取成功（可能 0 行，那是正常的空）
 */
export type LedgerState = 'unconfigured' | 'loading' | 'error' | 'ready';

/** 插件从库里读出的一轮数据，交给视图去算、去画。 */
export interface Snapshot {
	works: Work[];
	/** 全部工作用到的域路径（域树的下级由此生长） */
	domainPaths: string[];
	/** goal-guard 会话（P3 增强，只读；移动端/读取失败为空数组） */
	sessions: GuardSession[];
	/** 飞书台账会话（P3 增强，只读；未配置/读取失败/缓存未热为空数组） */
	feishuSessions: FeishuSession[];
	/** 台账读取状态（0.9.1）；旧快照没有时按「读取成功」处理以保持兼容 */
	ledgerState?: LedgerState;
	builtAt: number;
}

/* ---------- 日期 ---------- */

export const DAY = 86400000;

export function startOfDay(t: number | Date): Date {
	const d = new Date(t);
	d.setHours(0, 0, 0, 0);
	return d;
}

/** from 到 to 相隔几个日历日，to 在后为正。按本地日历日算，不受夏令时影响。 */
export function calendarDays(from: Date, to: Date): number {
	return Math.round((startOfDay(to).getTime() - startOfDay(from).getTime()) / DAY);
}

export function formatDate(d: Date): string {
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const REVIEW_YEAR_MIN = 2000;
export const REVIEW_YEAR_MAX = 2100;

/**
 * 详情页「下次回顾」日期输入的校验（0.9.1）：
 * 空串 → 清空（合法）；否则必须是 YYYY-MM-DD 的真实日历日，且年份在 2000–2100 之间。
 * 分段输入中途的残值（如 0002-12-02）一律判为非法、不写回文档。
 */
export function parseReviewInput(raw: string): { ok: true; value: string | null } | { ok: false } {
	const v = (raw ?? '').trim();
	if (!v) return { ok: true, value: null };
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
	if (!m) return { ok: false };
	const y = Number(m[1]);
	const mo = Number(m[2]);
	const d = Number(m[3]);
	if (y < REVIEW_YEAR_MIN || y > REVIEW_YEAR_MAX) return { ok: false };
	const dt = new Date(y, mo - 1, d);
	if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return { ok: false };
	return { ok: true, value: v };
}

/* ---------- 单项工作的派生信号 ---------- */

export function rootOf(domain: string | null): string | null {
	return domain ? domain.split('/')[0] : null;
}

export function lastActivity(w: Work): number {
	return Math.max(w.mtime, ...w.children.map(c => c.mtime));
}

/** 静默天数：主选题和子文档里最近的一次修改，距今天数。 */
export function silentDays(w: Work, today: Date): number {
	return calendarDays(new Date(lastActivity(w)), today);
}

export function checklistRatio(w: Work): { done: number; total: number } | null {
	const total = w.checklist.length;
	return total ? { done: w.checklist.filter(c => c.done).length, total } : null;
}

/** 距回顾日还差几天：负数 = 已逾期，0 = 今天，null = 未设置。 */
export function dueIn(w: Work, today: Date): number | null {
	return w.review ? calendarDays(today, w.review) : null;
}

/** 待回顾：回顾日 ≤ 今天且未完成。 */
export function isDue(w: Work, today: Date): boolean {
	if (!w.review || w.status === '完成') return false;
	return dueIn(w, today)! <= 0;
}

/** 静默预警：进行且连续 N 天没有动静。 */
export function isStale(w: Work, today: Date, staleDays: number): boolean {
	return w.status === '进行' && silentDays(w, today) >= staleDays;
}

export function inDomain(w: Work, node: string): boolean {
	if (node === 'ALL') return true;
	if (node === 'NONE') return !w.domain;
	const domain = (w.domain ?? '').toLowerCase();
	const target = node.toLowerCase();
	return domain === target || domain.startsWith(target + '/');
}

/* ---------- 排序 ---------- */

const statusRank = (s: string) => STATUS.findIndex(x => x.name === s);
const priorityRank = (p: string) => PRIORITIES.findIndex(x => x.name === p);
const byTitle = (a: Work, b: Work) => a.title.localeCompare(b.title, 'zh');

/** 待回顾的顺序：优先级高的在前，同级按回顾日早的在前。 */
export function byDue(a: Work, b: Work, today: Date): number {
	const da = dueIn(a, today);
	const db = dueIn(b, today);
	return priorityRank(a.priority) - priorityRank(b.priority)
		|| (da ?? Infinity) - (db ?? Infinity)
		|| byTitle(a, b);
}

/** 工作列表的顺序：状态、优先级、回顾日、标题。 */
export function byList(a: Work, b: Work, today: Date): number {
	const da = dueIn(a, today);
	const db = dueIn(b, today);
	return statusRank(a.status) - statusRank(b.status)
		|| priorityRank(a.priority) - priorityRank(b.priority)
		|| (da ?? Infinity) - (db ?? Infinity)
		|| byTitle(a, b);
}

/* ---------- 域树 ---------- */

export interface TreeNode {
	name: string;
	path: string;
	/** 挂在该节点及其下级的工作数 */
	count: number;
	children: TreeNode[];
}

/**
 * 域树由各工作的 domain 值长出来：根来自设置里的域根清单，下级来自工作的域路径。
 * 比较不分大小写；节点显示第一次出现的写法。
 */
export function buildTree(allPaths: readonly string[], rootTags: readonly string[], works: readonly Work[]): TreeNode[] {
	const mk = (name: string, path: string): TreeNode => ({ name, path, count: 0, children: [] });
	const roots: TreeNode[] = [];
	for (const root of rootTags) {
		const name = root.trim().replace(/^#/, '');
		if (name && !roots.some(r => r.name.toLowerCase() === name.toLowerCase())) {
			// 显示写法优先用已有域路径里这个根的写法，没有就按设置里的写法
			const canonical = allPaths.map(t => t.replace(/^#/, '').split('/')[0]).find(t => t.toLowerCase() === name.toLowerCase());
			roots.push(mk(canonical ?? name, name));
		}
	}
	const childOf = (node: TreeNode, name: string, path: string): TreeNode => {
		let hit = node.children.find(c => c.path.toLowerCase() === path.toLowerCase());
		if (!hit) {
			hit = mk(name, path);
			node.children.push(hit);
		}
		return hit;
	};
	// 下级分支只从各工作用到的域路径生长
	for (const w of works) {
		if (!w.domain) continue;
		const parts = w.domain.replace(/^#/, '').split('/').filter(Boolean);
		let node = roots.find(r => r.name.toLowerCase() === parts[0]?.toLowerCase());
		if (!node) continue;
		for (let i = 1; i < parts.length; i++) {
			node = childOf(node, parts[i], parts.slice(0, i + 1).join('/'));
		}
	}
	const find = (nodes: TreeNode[], path: string): TreeNode | null => {
		for (const n of nodes) {
			if (n.path.toLowerCase() === path.toLowerCase()) return n;
			const hit = find(n.children, path);
			if (hit) return hit;
		}
		return null;
	};
	for (const w of works) {
		for (let p = w.domain; p; p = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : null) {
			const n = find(roots, p);
			if (n) n.count++;
		}
	}
	// 下级分支按名称序（0.7.4 Damien 定：域内排序按首字母，byNameZh）；域根顺序仍按设置里的清单，不动
	const sortKids = (node: TreeNode): void => {
		node.children.sort((a, b) => byNameZh(a.name, b.name));
		node.children.forEach(sortKids);
	};
	roots.forEach(sortKids);
	return roots;
}

/* ---------- 汇总 ---------- */

export interface ComputeOptions {
	today: Date;
	rootTags: readonly string[];
	/** 各工作用到的域路径；域树的下级由此生长 */
	domainPaths: readonly string[];
	/** goal-guard 会话（P3 增强，只读） */
	sessions?: GuardSession[];
	/** 飞书台账会话（P3 增强，只读） */
	feishuSessions?: FeishuSession[];
	/** 台账读取状态（0.9.1）：决定智能体页与详情页的空态文案 */
	ledgerState?: LedgerState;
	/** 共享多端助手（0.9.4）：缺省用 DEFAULT_SHARED_ASSISTANTS（豆包工作） */
	sharedAssistants?: readonly string[];
	remindAt: number;
	hardCap: number;
	staleDays: number;
}

export interface Computed {
	works: Work[];
	total: number;
	byStatus: Record<StatusName, Work[]>;
	due: Work[];
	stale: Work[];
	/** 异常态：完成却没打 #Archive，提示补打或补消化 */
	unarchived: Work[];
	/** goal-guard 会话（P3 增强，只读透传） */
	sessions?: GuardSession[];
	/** 飞书台账会话（P3 增强，只读透传） */
	feishuSessions?: FeishuSession[];
	/** 台账读取状态（0.9.1，只读透传） */
	ledgerState?: LedgerState;
	tree: TreeNode[];
	rootCount: number;
	rootLevel: 'ok' | 'warn' | 'over';
	unfiled: Work[];
	recent: Work[];
	/** 按助手分组（0.8.0）：台账「助手」→ 挂有该助手会话的工作。并集口径——一篇工作挂了多个助手的会话就出现在多个键下；键序 = 工作清单里首次出现的顺序 */
	byAssistant: Map<string, Work[]>;
	/** 没有任何可归助手会话的工作（「无会话」组，0.8.0） */
	noneAssistant: Work[];
	opts: ComputeOptions;
}

export function compute(works: readonly Work[], opts: ComputeOptions): Computed {
	const list = [...works];
	const byStatus = {} as Record<StatusName, Work[]>;
	for (const s of STATUS) byStatus[s.name] = list.filter(w => w.status === s.name);
	const tree = buildTree(opts.domainPaths, opts.rootTags, list);
	const rootCount = tree.length;
	// 智能体实例分组（0.9.4）：键 = 智能体实例键（共享型 = 助手名；独立型 = 助手@设备）；并集口径不变
	const shared = opts.sharedAssistants ?? DEFAULT_SHARED_ASSISTANTS;
	const byAssistant = new Map<string, Work[]>();
	const noneAssistant: Work[] = [];
	for (const w of list) {
		const instances = workInstances(w, opts.feishuSessions ?? [], shared);
		if (instances.length) {
			for (const a of instances) {
				const arr = byAssistant.get(a);
				if (arr) arr.push(w);
				else byAssistant.set(a, [w]);
			}
		} else noneAssistant.push(w);
	}
	return {
		works: list,
		total: list.length,
		byStatus,
		due: list.filter(w => isDue(w, opts.today)).sort((a, b) => byDue(a, b, opts.today)),
		stale: list.filter(w => isStale(w, opts.today, opts.staleDays)).sort((a, b) => silentDays(b, opts.today) - silentDays(a, opts.today)),
		// 异常态只看主选题本身；按修改时间倒序
		unarchived: list.filter(w => w.status === '完成' && !w.archived).sort((a, b) => b.mtime - a.mtime),
		sessions: opts.sessions,
		feishuSessions: opts.feishuSessions,
		ledgerState: opts.ledgerState,
		tree,
		rootCount,
		rootLevel: rootCount > opts.hardCap ? 'over' : rootCount > opts.remindAt ? 'warn' : 'ok',
		unfiled: list.filter(w => !w.domain),
		recent: [...list].sort((a, b) => lastActivity(b) - lastActivity(a)).slice(0, 5),
		byAssistant,
		noneAssistant,
		opts,
	};
}

/** 占比取整：用最大余数法，保证各行加起来正好 100%。 */
export function pctShares(counts: readonly number[]): number[] {
	const total = counts.reduce((a, b) => a + b, 0);
	if (!total) return counts.map(() => 0);
	const raw = counts.map(n => (n / total) * 100);
	const out = raw.map(Math.floor);
	const order = raw.map((r, i) => [r - out[i], i] as const).sort((a, b) => b[0] - a[0]);
	for (let k = 0, rest = 100 - out.reduce((a, b) => a + b, 0); k < rest; k++) {
		out[order[k % order.length][1]]++;
	}
	return out;
}

export interface Check {
	name: string;
	ok: boolean;
}

/** 口径自洽校验：任何一条不成立，说明派生逻辑有问题。 */
export function runChecks(c: Computed): Check[] {
	const byRoot = new Map<string, number>(c.opts.rootTags.map(r => [r.toLowerCase(), 0]));
	for (const w of c.works) {
		const root = rootOf(w.domain);
		if (root) byRoot.set(root.toLowerCase(), (byRoot.get(root.toLowerCase()) ?? 0) + 1);
	}
	let rootSum = 0;
	byRoot.forEach(n => (rootSum += n));
	return [
		{
			name: '各状态工作数之和 = 工作总数',
			ok: STATUS.reduce((a, s) => a + c.byStatus[s.name].length, 0) === c.total,
		},
		{
			name: '各域工作数之和 + 未归域 = 工作总数',
			ok: rootSum + c.unfiled.length === c.total,
		},
		{
			name: '域树各根的汇总数 = 该域工作数',
			ok: c.tree.every(r => r.count === (byRoot.get(r.name.toLowerCase()) ?? 0)),
		},
		{ name: '待回顾 ⊆ 未完成', ok: c.due.every(w => w.status !== '完成') },
		{ name: '静默预警 ⊆ 进行', ok: c.stale.every(w => w.status === '进行') },
	];
}

/* ---------- 会话合并：一行 = 一通会话（goal-guard × 飞书台账按 session ID 配对，0.6.4） ---------- */

/**
 * 会话 ID 归一化：goal-guard 目录名与台账 session ID 的写法不完全一致
 * （ZCode 是 sess_<uuid>、台账可能存裸 uuid），去前缀、去空白、不分大小写后比对。
 * doubao- / local- 前缀两边同形态，原样保留。
 */
export function normSessionId(id: string): string {
	return (id ?? '').trim().replace(/^sess_/i, '').toLowerCase();
}

/**
 * 锚定文档 → 工作路径匹配（0.6.8 起后缀宽容）：Obsidian 链接的 file 参数允许不带 .md
 * （合法变体，库里有手拼链接的存量），锚不带后缀时补上再比，都不分大小写。
 */
export function anchorMatchesWork(anchor: string | null | undefined, workPath: string): boolean {
	if (!anchor) return false;
	const a = anchor.trim().toLowerCase();
	const p = workPath.trim().toLowerCase();
	return a === p || a + '.md' === p;
}

/**
 * 树形深度优先排序（0.7.1/0.7.2，0.7.6 Damien 反转同层规则）：父工作在前、子工作紧随其后（递归整棵子树）；
 * 同层里**无子的孤项提前**、带子树的工作垫后（各自按 cmp 排序，默认标题序）——取代 0.7.2「带子树提前」
 * （study 场景：无子的知乎学习使用应排在带子的碎片学习前面）。
 * parentPath 指向不在本组内的工作（跨域父子或父被状态筛掉）时，该工作视为根。
 * folded：被收起的父工作路径集合——其整棵子树从序列中跳过（父行保留，供折叠按钮显示）。
 * cmp：同层比较键（0.7.4）。
 */
export function treeSort(items: Work[], folded?: ReadonlySet<string>, cmp?: (a: Work, b: Work) => number): Work[] {
	const byPath = new Map(items.map(w => [w.path.toLowerCase(), w]));
	const kidsOf = new Map<Work, Work[]>();
	const roots: Work[] = [];
	for (const w of items) {
		const p = w.parentPath ? byPath.get(w.parentPath.toLowerCase()) : null;
		if (p && p !== w) {
			const arr = kidsOf.get(p);
			if (arr) arr.push(w);
			else kidsOf.set(p, [w]);
		} else roots.push(w);
	}
	const byTitle = cmp ?? ((a: Work, b: Work) => a.title.localeCompare(b.title, 'zh'));
	const layerSort = (arr: Work[]) => arr.sort((a, b) => Number(!!kidsOf.get(a)) - Number(!!kidsOf.get(b)) || byTitle(a, b));
	layerSort(roots);
	for (const arr of kidsOf.values()) layerSort(arr);
	const out: Work[] = [];
	const walk = (w: Work): void => {
		out.push(w);
		if (folded?.has(w.path)) return; // 收起的父：子树整段跳过
		const k = kidsOf.get(w);
		if (k) k.forEach(walk);
	};
	roots.forEach(walk);
	// 折叠父的后代整组隐藏（不再补尾，0.7.2 修复：收起就该看不见）
	const skip = new Set<Work>();
	const collect = (w: Work): void => {
		skip.add(w);
		kidsOf.get(w)?.forEach(collect);
	};
	for (const fp of folded ?? []) {
		const f = byPath.get(fp.toLowerCase());
		if (f) collect(f);
	}
	const inOut = new Set(out);
	items.filter(w => !inOut.has(w) && !skip.has(w)).sort(byTitle).forEach(w => out.push(w));
	return out;
}

/**
 * 名称序（0.7.4 域内排序按首字母）：拉丁字母开头的在前（字母序），中文按拼音序随后——
 * ICU 的 zh collation 会把汉字块整体排在拉丁前（「理论」<「ECS」），与首字母直觉相反，两级比较纠正。
 */
export function byNameZh(a: string, b: string): number {
	const lat = (s: string) => (/^[A-Za-z]/.test(s) ? 0 : 1);
	return lat(a) - lat(b) || a.localeCompare(b, 'zh');
}

/** 按优先级（高→中→低）、同级标题序——「按优先级」排序的比较键（0.7.4 Damien 定）。 */
export function byPriorityThenTitle(a: Work, b: Work): number {
	const rank = (p: string) => (p === '高' ? 0 : p === '中' ? 1 : 2);
	return rank(a.priority) - rank(b.priority) || a.title.localeCompare(b.title, 'zh');
}

/**
 * 域分组组内的排序（0.7.4 Damien 定「裸域在前、子域组垫后」；0.8.0 改子域顺序）：
 * domain 精确等于组域名的工作排前面；属子域的工作按子域聚拢、垫在后面。
 * 子域之间的顺序（0.8.0 Damien 定）：按子域内工作的最高优先级（高→中→低）排，
 * 同档子域再按名称拼音序兜底——子域自身没有 priority 字段，键从子域内工作派生。
 * 各桶内部仍 treeSort（父带子树，folded 照常生效）。
 */
export function groupInnerSort(items: Work[], rootName: string, folded?: ReadonlySet<string>): Work[] {
	const key = rootName.toLowerCase();
	const bare = items.filter(w => (w.domain ?? '').toLowerCase() === key);
	const sub = items.filter((w): w is Work & { domain: string } => !!w.domain && w.domain.toLowerCase() !== key);
	const buckets = new Map<string, Work[]>();
	for (const w of sub) {
		const arr = buckets.get(w.domain.toLowerCase());
		if (arr) arr.push(w);
		else buckets.set(w.domain.toLowerCase(), [w]);
	}
	const priRank = (p: string) => (p === '高' ? 0 : p === '中' ? 1 : 2);
	const order = [...buckets.values()]
		.map(arr => ({ domain: arr[0].domain!, rank: Math.min(...arr.map(w => priRank(w.priority))) }))
		.sort((a, b) => a.rank - b.rank || byNameZh(a.domain, b.domain));
	return [...treeSort(bare, folded), ...order.flatMap(x => treeSort(buckets.get(x.domain.toLowerCase())!, folded))];
}

/**
 * 平铺排序模式下让折叠仍生效（0.7.5）：「按优先级」不再父带子树提前，但被收起父的后代整段隐藏——
 * 只看列表内的祖先链（与 treeSort 的口径一致）；收起的父本身保留（行上还有折叠按钮）。
 */
export function hideFolded(items: Work[], folded?: ReadonlySet<string>): Work[] {
	if (!folded || !folded.size) return items;
	const byPath = new Map(items.map(w => [w.path.toLowerCase(), w]));
	const skip = new Set<string>();
	for (const w of items) {
		let p = w.parentPath ? byPath.get(w.parentPath.toLowerCase()) : null;
		let hit = false;
		while (p) {
			if (folded.has(p.path)) {
				hit = true;
				break;
			}
			p = p.parentPath ? byPath.get(p.parentPath.toLowerCase()) : null;
		}
		if (hit) skip.add(w.path.toLowerCase());
	}
	return items.filter(w => !skip.has(w.path.toLowerCase()));
}

/**
 * 会话沿层继承（0.6.9）：锚定层级中的任何一层，整棵子树都显示这通会话——
 * 锚 = 本工作（直接挂）、= 本工作的父工作（子工作继承父的锚）、= 本工作的某篇子文档（父工作吸收子文档的锚）。
 * parentPath / children 只认有 status 的工作（vaultReader 组装保证）。
 */
export function sessionReach(anchor: string | null | undefined, w: Work): boolean {
	if (anchorMatchesWork(anchor, w.path)) return true;
	if (w.parentPath && anchorMatchesWork(anchor, w.parentPath)) return true;
	return w.children.some(c => anchorMatchesWork(anchor, c.path));
}

/** 「无会话」组的标识值（0.8.0）：UiState.assistant 用它表示选中无会话组。 */
export const NO_ASSISTANT = '__pdnone__';

/**
 * 一项工作关联的台账会话对话名（0.9.7）：与详情页「关联会话」卡同口径——sessionReach 沿层继承
 * （锚在本工作、父工作或子文档的会话都算），与智能体归属的严格自锚口径（assistantRowsFor）有意不同。
 * 行内会话徽标与「按会话名搜索」共用这个口径；同名多行去重。
 */
export const OVERVIEW_SUFFIX = ' · 会话分工';

/**
 * 一项工作关联的台账会话对话名（0.9.7）：与详情页「关联会话」卡同口径——sessionReach 沿层继承
 * （锚在本工作、父工作或子文档的会话都算），与智能体归属的严格自锚口径（assistantRowsFor）有意不同。
 * 行内会话徽标与「按会话名搜索」共用这个口径；同名多行去重。
 * 分工总览行（0.9.17：「 · 会话分工」后缀，Damien 定）不进徽标——徽标显示具体会话，说明只在关联会话卡。
 */
export function workSessionNames(w: Work, feishu: readonly FeishuSession[]): string[] {
	const out: string[] = [];
	for (const s of feishu) {
		if (s.name && !s.name.includes(OVERVIEW_SUFFIX) && sessionReach(s.anchorPath, w) && !out.includes(s.name)) out.push(s.name);
	}
	return out;
}

/**
 * 顶部搜索匹配（0.9.7，Damien 定）：标题或关联会话的对话名任一含 q（不分大小写）——
 * 打通「从会话找工作」：记得聊过什么，不必记得文档标题。
 */
export function matchesQuery(w: Work, q: string, feishu: readonly FeishuSession[]): boolean {
	const s = q.trim().toLowerCase();
	if (!s) return true;
	if (w.title.toLowerCase().includes(s)) return true;
	return feishu.some(x => x.name.toLowerCase().includes(s) && sessionReach(x.anchorPath, w));
}

/**
 * 智能体页的归属口径（0.9.4 收紧，Damien 定）：只认「OB锚定文档就是这篇工作本身」的台账行——
 * 不继承父工作的锚、不吸收子文档的锚（父子继承只保留在详情页「关联会话」的 sessionReach 宽口径里）。
 */
function assistantRowsFor(w: Work, feishu: readonly FeishuSession[]): FeishuSession[] {
	return feishu.filter(s => anchorMatchesWork(s.anchorPath, w.path));
}

/** 台账行出现过的设备列表（去空白）；设备列没填 → [DEFAULT_DEVICE]。 */
export function rowDevices(device: string | null | undefined): string[] {
	const list = (device ?? '')
		.split('/')
		.map(x => x.trim())
		.filter(Boolean);
	return list.length ? list : [DEFAULT_DEVICE];
}

/** 该助手是否「多端共享」（数据跨设备同一份）：名单在设置里（sharedAssistants），默认只有 豆包工作。 */
export function isSharedAssistant(assistant: string, shared: readonly string[] = DEFAULT_SHARED_ASSISTANTS): boolean {
	return shared.some(x => x.trim() === assistant);
}

/**
 * 台账行归属的智能体实例键（0.9.4）：
 * - 共享型助手（豆包工作）→ 助手名本身（多台设备同一份数据，合成一个智能体）；
 * - 其余助手 → `助手@设备`，一行多设备则每台设备各算一份（如 MBP14 与 ECS 的 Hermes 是两个独立实例）。
 */
export function sessionInstances(s: FeishuSession, shared: readonly string[] = DEFAULT_SHARED_ASSISTANTS): string[] {
	const a = (s.assistant ?? '').trim();
	if (!a) return [];
	if (isSharedAssistant(a, shared)) return [a];
	return rowDevices(s.device).map(d => `${a}@${d}`);
}

/**
 * 一篇工作挂到的智能体实例键集合（智能体页的派生键；0.9.4 起按严格自锚口径，见 assistantRowsFor）：
 * 台账「助手」字段按 助手×设备 展开后的并集；未填助手的台账行不参与；纯 goal-guard 会话没有助手数据。
 * 详情页「关联会话」仍用 sessionReach 的宽口径（锚在子文档的会话，父工作也算挂到）。
 */
export function workInstances(
	w: Work,
	feishu: readonly FeishuSession[],
	shared: readonly string[] = DEFAULT_SHARED_ASSISTANTS,
): string[] {
	const out: string[] = [];
	for (const s of assistantRowsFor(w, feishu)) {
		for (const k of sessionInstances(s, shared)) if (!out.includes(k)) out.push(k);
	}
	return out;
}

/** 会话卡里的一行：一通会话。goal / detail 为空字符串 = 不显示该行。 */
export interface SessionRow {
	/** 行头主文本：台账行 = 对话名称；纯 goal-guard 行 = 目标一句话 */
	title: string;
	/** 行头徽标：来源设备 · 助手（· 状态）；纯 goal-guard 行 = 本机设备 · goal-guard */
	badge: string;
	/** 目标一句话：配上的用 goal-guard headline，配不上的用台账「管的口」兜底 */
	goal: string;
	/** updated · 直接 n · 相关 n · 偏离 n（仅配到 goal-guard 数据的行） */
	detail: string;
}

/**
 * 把某项工作下的两路会话合并成一行一会话（0.6.6 起：会话 = 台账里登记过的对话）：
 * - 台账行为主行，按 session ID 配到的 goal-guard 会话提供目标与判定（goal-guard 是目标真相源）；
 * - 配不到的台账行用「管的口」列兜底当目标（如 goal-guard 在另一台机器上的会话）；
 * - 只登记了 goal-guard、没有台账条目的会话**不显示**（2026-12-20 Damien 定：没登记就没有会话行），
 *   goal-guard 数据仅用于给台账行配目标与判定。
 * 入参都是已按锚定文档过滤到这项工作的两路会话。
 */
/**
 * 会话行徽标的设备段（0.9.19，Damien 定）：共享多端助手按「运行环境」语义归一——
 * 豆包工作（自由切换云电脑/本地）设备无意义 → 整段去掉；
 * 其余共享助手（WorkBuddy）iPhone15P（手机只是云端入口）→「云端」，MBP14 → 本地；
 * 非共享助手原样（Hermes 等的设备即环境）。
 */
export function sessionBadgeDevice(device: string, assistant: string, shared: readonly string[]): string {
	if (!device) return '';
	if (!isSharedAssistant(assistant, shared)) return device;
	if (assistant === '豆包工作') return '';
	return rowDevices(device).map(d => (d === 'iPhone15P' ? '云端' : d)).join(' / ');
}

export function mergeSessions(guard: GuardSession[], feishu: FeishuSession[], shared?: readonly string[]): SessionRow[] {
	const bySid = new Map<string, GuardSession>();
	for (const g of guard) {
		const k = normSessionId(g.sid);
		if (k && !bySid.has(k)) bySid.set(k, g);
	}
	return feishu.map(fs => {
		const g = bySid.get(normSessionId(fs.sessionId));
		const badge = [shared ? sessionBadgeDevice(fs.device, fs.assistant, shared) : fs.device, fs.assistant, fs.status].filter(Boolean).join(' · ');
		return {
			title: fs.name,
			badge,
			goal: g ? g.headline : fs.goal,
			detail: g
				? `${g.updated} · 直接 ${g.verdicts.on} · 相关 ${g.verdicts.partial} · 偏离 ${g.verdicts.off}`
				: '',
		};
	});
}

/**
 * 台账行的消费规则（0.6.7）：
 * - 状态 =「删除」的行是判重/接管后留下的报废壳，不显示（与台账视图的状态筛选口径一致）；
 * - 同一个 session ID 多行只留读入顺序里的第一条——双行残留时同一通会话不重复占行。
 * 去重按归一化 session ID；没有 session ID 的行不参与去重（历史行原样保留）。
 */
export function pickActiveFeishu(sessions: FeishuSession[]): FeishuSession[] {
	const seen = new Set<string>();
	const out: FeishuSession[] = [];
	for (const s of sessions) {
		if (s.status.trim() === '删除') continue;
		const k = normSessionId(s.sessionId);
		if (k) {
			if (seen.has(k)) continue;
			seen.add(k);
		}
		out.push(s);
	}
	return out;
}

/* ---------- 0.9.0：聚焦工作 / 主题域 / 智能体口径 ---------- */

/** 台账「设备」缺省值（2026-12-23 用户定：没填设备按 MBP14 显示）。 */
export const DEFAULT_DEVICE = 'MBP14';

/** 共享多端助手默认名单（0.9.4 用户定）：豆包工作在多台设备上是同一份数据，按「助手」合并；名单可在设置里改。 */
export const DEFAULT_SHARED_ASSISTANTS = ['豆包工作'];

/** 未结项：状态不是完成、也不是搁置。 */
export function isOpenWork(w: Work): boolean {
	return w.status !== '完成' && w.status !== '搁置';
}

/** 全局「显示已完成 / 搁置」开关的统一口径：列表、计数、域树、智能体清单都过这一道。 */
export function filterVisible(list: readonly Work[], showClosed: boolean): Work[] {
	return showClosed ? [...list] : list.filter(isOpenWork);
}

export interface FocusScope {
	/** 高优先级工作（受「显示已完成 / 搁置」开关过滤） */
	highs: Work[];
	/** 高优先级 + 一路带上的祖先（小写路径集合）；祖先即使已完成 / 搁置也带入 */
	included: Set<string>;
	/** 树上要画的根（included 中父不在 included 的工作） */
	roots: Work[];
	/** 被带入的祖先（自身不是高优先级） */
	ancestors: Work[];
}

/**
 * 聚焦工作模型（0.9.0 Damien 定）：默认只看高优先级；
 * 任意后代是高优先级，就沿 parent 一路把祖先带进来（祖先完成/搁置也带），层级不超过三层。
 * 带循环保护，防止 parent 互指导致死循环。
 */
export function focusScope(works: readonly Work[], showClosed: boolean): FocusScope {
	const visible = filterVisible(works, showClosed);
	const highs = visible.filter(w => w.priority === '高');
	const byPath = new Map(works.map(w => [w.path.toLowerCase(), w]));
	const included = new Set<string>();
	for (const h of highs) {
		const seen = new Set<string>();
		let cur: Work | undefined = h;
		while (cur) {
			const key = cur.path.toLowerCase();
			if (seen.has(key)) break;
			seen.add(key);
			included.add(key);
			cur = cur.parentPath ? byPath.get(cur.parentPath.toLowerCase()) : undefined;
		}
	}
	const inc = works.filter(w => included.has(w.path.toLowerCase()));
	// 根 = 父不在 included；若 parent 互相指向成环，环上的节点自视为根（否则整组会从树上消失）
	const isRoot = (w: Work): boolean => {
		if (!w.parentPath || !included.has(w.parentPath.toLowerCase())) return true;
		const seen = new Set<string>();
		let cur: Work | undefined = w;
		while (cur) {
			const k = cur.path.toLowerCase();
			if (seen.has(k)) return k === w.path.toLowerCase();
			seen.add(k);
			cur = cur.parentPath ? byPath.get(cur.parentPath.toLowerCase()) : undefined;
		}
		return false;
	};
	return {
		highs,
		included,
		roots: inc.filter(isRoot),
		ancestors: inc.filter(w => w.priority !== '高'),
	};
}

/** 智能体页上，某智能体在台账里出现过的设备（多设备用 / 连接）；一台都没有 → 默认 MBP14。 */
export function assistantDevices(assistant: string, feishu: readonly FeishuSession[]): string {
	const devices: string[] = [];
	for (const s of feishu) {
		if ((s.assistant ?? '').trim() !== assistant) continue;
		for (const dv of (s.device ?? '').split('/').map(x => x.trim()).filter(Boolean)) {
			if (!devices.includes(dv)) devices.push(dv);
		}
	}
	return devices.length ? devices.join(' / ') : DEFAULT_DEVICE;
}

/** 工作 × 智能体实例对应的台账元数据：智能体项目（分组）与设备（缺省 MBP14）。 */
export interface WorkAssistantMeta {
	project: string | null;
	device: string;
}

export function workAssistantMeta(
	w: Work,
	instanceKey: string,
	feishu: readonly FeishuSession[],
	shared: readonly string[] = DEFAULT_SHARED_ASSISTANTS,
): WorkAssistantMeta {
	let project: string | null = null;
	const devices: string[] = [];
	// 与 workInstances 同一口径（0.9.4 严格自锚 + 实例键）：落选的行不能拿来当分组 / 设备来源
	for (const s of assistantRowsFor(w, feishu)) {
		if (!sessionInstances(s, shared).includes(instanceKey)) continue;
		const p = (s.project ?? '').trim();
		if (p && !project) project = p;
		for (const dv of rowDevices(s.device)) {
			if (!devices.includes(dv)) devices.push(dv);
		}
	}
	return { project, device: devices.length ? devices.join(' / ') : DEFAULT_DEVICE };
}

/**
 * 拖拽改「智能体项目」时可写回的台账行（0.9.23）：
 * 与该实例页同口径——严格自锚（assistantRowsFor）+ 实例键命中；
 * 再排除分工总览行（「 · 会话分工」，登记约定智能体项目列留空）与没有 recordId 的行（无处可写）。
 * 返回行带改前 project 值，供撤销按原值恢复。
 */
export function projectWritableRows(
	w: Work,
	instanceKey: string,
	feishu: readonly FeishuSession[],
	shared: readonly string[] = DEFAULT_SHARED_ASSISTANTS,
): FeishuSession[] {
	return assistantRowsFor(w, feishu).filter(
		s => sessionInstances(s, shared).includes(instanceKey) && !s.name.includes(OVERVIEW_SUFFIX) && !!s.recordId,
	);
}

/**
 * parentPath 直接或间接指向 parentPath 的全部后代工作（0.9.24 从 patchWork 迁出为纯函数，
 * 域联动写回与「手动改域未跟随」检测共用同一口径）：
 * works 元素都是有 status 的工作（collectWorks 口径），非工作子文档不在其中、不会被联动；
 * visited 防环（父子互挂异常时不死循环）。返回深度优先序。
 */
export function descendantWorks(works: readonly Work[], parentPath: string): Work[] {
	const byParent = new Map<string, Work[]>();
	for (const w of works) {
		if (!w.parentPath) continue;
		const k = w.parentPath.toLowerCase();
		const arr = byParent.get(k);
		if (arr) arr.push(w);
		else byParent.set(k, [w]);
	}
	const out: Work[] = [];
	const seen = new Set<string>([parentPath.toLowerCase()]);
	const stack = [parentPath.toLowerCase()];
	while (stack.length) {
		const cur = stack.pop()!;
		for (const w of byParent.get(cur) ?? []) {
			const k = w.path.toLowerCase();
			if (seen.has(k)) continue;
			seen.add(k);
			stack.push(k);
			out.push(w);
		}
	}
	return out;
}

/** 智能体实例（0.9.4）：页面上一个可选的「智能体」= 助手 × 设备；共享多端助手合并为一个实例。 */
export interface AgentInstance {
	/** 选择 / 比较用的键：共享型 = 助手名（如 `豆包工作`）；独立型 = `助手@设备`（如 `Hermes@ECS`） */
	key: string;
	/** 台账「助手」值 */
	assistant: string;
	/** 展示设备：共享型 = 台账里出现过的设备并集（`MBP14 / iPhone15P`）；独立型 = 该实例的设备 */
	device: string;
	/** 是否共享多端（按助手合并） */
	shared: boolean;
}

/**
 * 智能体实例清单（0.9.4 取代 assistantNames）：由台账行派生——
 * 共享型助手一个实例（设备取并集），其余助手按「助手 × 设备」各算一个实例（缺设备按 MBP14）。
 * 按可见工作数降序，再按助手名、设备名排序。
 */
export function agentInstances(
	works: readonly Work[],
	feishu: readonly FeishuSession[],
	showClosed: boolean,
	shared: readonly string[] = DEFAULT_SHARED_ASSISTANTS,
): AgentInstance[] {
	const visible = filterVisible(works, showClosed);
	const map = new Map<string, AgentInstance>();
	for (const s of feishu) {
		const a = (s.assistant ?? '').trim();
		if (!a) continue;
		if (isSharedAssistant(a, shared)) {
			if (!map.has(a)) map.set(a, { key: a, assistant: a, device: assistantDevices(a, feishu), shared: true });
		} else {
			for (const d of rowDevices(s.device)) {
				const key = `${a}@${d}`;
				if (!map.has(key)) map.set(key, { key, assistant: a, device: d, shared: false });
			}
		}
	}
	const countOf = (key: string) => visible.filter(w => workInstances(w, feishu, shared).includes(key)).length;
	return [...map.values()].sort(
		(x, y) => countOf(y.key) - countOf(x.key) || byNameZh(x.assistant, y.assistant) || byNameZh(x.device, y.device),
	);
}
