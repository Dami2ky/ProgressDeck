/**
 * 读库层：把 vault 里的文档变成 model 里的「工作」。
 * 数据都从 ReaderDeps 拿，不直接依赖 Obsidian，便于用假数据测试各种真实的 frontmatter 写法。
 */
import {
	DEFAULT_PRIORITY,
	isPriority,
	isStatus,
	PriorityName,
	CheckItem,
	ChildDoc,
	StatusName,
	Work,
} from './model';

export interface FileMeta {
	path: string;
	basename: string;
	mtime: number;
}

export interface FileInfo {
	status: unknown;
	priority: unknown;
	next: unknown;
	review: unknown;
	parent: unknown;
	/** domain 字段：域路径（斜杠分级）；未填为 undefined */
	domain: unknown;
	/** 这篇文档的全部标签（不带 #）：frontmatter 的 tags 加正文里的行内标签 */
	tags: string[];
}

export interface ReaderDeps {
	/** 全部 Markdown 文档 */
	files(): FileMeta[];
	/** 一篇文档的字段与标签；读不到返回 null */
	meta(path: string): FileInfo | null;
	/** 一篇文档的全文（含 frontmatter） */
	read(path: string): Promise<string>;
	/** 把链接解析成目标文档路径；解析不到返回 null */
	resolveLink(link: string, sourcePath: string): string | null;
}

const stripHash = (tag: string) => tag.trim().replace(/^#/, '');

function addTag(out: string[], raw: unknown) {
	if (Array.isArray(raw)) {
		raw.forEach(item => addTag(out, item));
		return;
	}
	if (typeof raw !== 'string') return;
	// frontmatter 里的 tags 可能写成一行 "a, b"
	for (const part of raw.split(/[,\s]+/)) {
		const tag = stripHash(part);
		if (tag && !out.some(t => t.toLowerCase() === tag.toLowerCase())) out.push(tag);
	}
}

/** 从 frontmatter 和行内标签里取出本插件关心的字段。 */
export function extractMeta(frontmatter: unknown, inlineTags: readonly string[] = []): FileInfo {
	const fm = (frontmatter && typeof frontmatter === 'object' ? frontmatter : {}) as Record<string, unknown>;
	const tags: string[] = [];
	if (fm.tags !== undefined) addTag(tags, fm.tags);
	for (const t of inlineTags) addTag(tags, t);
	return { status: fm.status, priority: fm.priority, next: fm.next, review: fm.review, parent: fm.parent, domain: fm.domain, tags };
}

export function normalizeRootTags(text: string): string[] {
	const out: string[] = [];
	for (const part of text.split(/[\n,，、]+/)) {
		const tag = stripHash(part);
		if (tag && !out.some(t => t.toLowerCase() === tag.toLowerCase())) out.push(tag);
	}
	return out;
}

/** domain 字段：字符串（或数组里第一个非空字符串）才算；去掉首尾空白与开头的 #，空为 null = 未归域。 */
export function parseDomain(value: unknown): string | null {
	const first = Array.isArray(value) ? value.find(v => typeof v === 'string' && v.trim()) : value;
	if (typeof first !== 'string') return null;
	const v = first.trim().replace(/^#/, '').trim();
	return v || null;
}

/** 顶层标签及使用次数，按次数降序；给设置页选域根用。 */
export function topLevelTags(tagCounts: Record<string, number>): { name: string; count: number }[] {
	const totals = new Map<string, { name: string; count: number }>();
	for (const [tag, count] of Object.entries(tagCounts)) {
		const root = stripHash(tag).split('/')[0];
		if (!root || !/^[^\d]/.test(root) || count <= 0) continue;
		const key = root.toLowerCase();
		const hit = totals.get(key);
		if (hit) hit.count += count;
		else totals.set(key, { name: root, count });
	}
	return [...totals.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** parent 字段可能写成 "X"、"[[X]]"、"X.md"，也可能是数组。 */
export function parentTargets(value: unknown): string[] {
	const out: string[] = [];
	for (const item of Array.isArray(value) ? value : [value]) {
		if (typeof item !== 'string') continue;
		let target = item.trim();
		const link = target.match(/^\[\[(.*?)\]\]$/);
		if (link) target = link[1];
		target = target.split('|')[0].split('#')[0].trim();
		if (target) out.push(target);
	}
	return [...new Set(out)];
}

/** 回顾日：Obsidian 可能已解析成 Date，也可能还是字符串。 */
export function parseReview(value: unknown): Date | null {
	if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
	if (typeof value === 'string') {
		const m = value.trim().match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
		if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
	}
	return null;
}

const FRONTMATTER = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/;
const FENCED = /^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm;
const TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[( |x|X)\]\s*(.*)$/;

/**
 * 任务清单：正文里的 `- [ ]` 与 `- [x]`。不计 frontmatter 和代码块里的内容。
 * 只认未完成和已完成两种勾选状态。
 */
export function parseChecklist(content: string): CheckItem[] {
	const text = content.replace(FRONTMATTER, '').replace(FENCED, '');
	const items: CheckItem[] = [];
	for (const line of text.split(/\r?\n/)) {
		const m = line.match(TASK);
		if (!m) continue;
		items.push({ text: m[2].replace(/\s*\^[^\s]+$/, '').trim().slice(0, 200), done: m[1] !== ' ' });
	}
	return items;
}

/**
 * 把正文里第 index 条任务清单（与 parseChecklist 同序、同口径：不计 frontmatter 与代码块）勾选状态翻转，
 * 返回改写后的全文；index 越界返回 null。只动那一行的 `[ ]` / `[x]`，其余字符原样保留（含 CRLF）。
 */
export function toggleChecklistInText(content: string, index: number): string | null {
	if (index < 0) return null;
	let fence: string | null = null;
	let inFront = false;
	let count = 0;
	const lines = content.split('\n');
	for (let i = 0; i < lines.length; i++) {
		const raw = lines[i];
		const line = raw.replace(/\r$/, '');
		if (i === 0 && line.replace(/^\uFEFF/, '') === '---') {
			inFront = true;
			continue;
		}
		if (inFront) {
			if (line === '---') inFront = false;
			continue;
		}
		const fm = line.match(/^(```|~~~)/);
		if (fm) {
			if (!fence) fence = fm[1];
			else if (line.startsWith(fence)) fence = null;
			continue;
		}
		if (fence) continue;
		const m = line.match(TASK);
		if (!m) continue;
		if (count === index) {
			const at = line.indexOf(m[1] === ' ' ? '[ ]' : m[1] === 'x' ? '[x]' : '[X]');
			const to = m[1] === ' ' ? '[x]' : '[ ]';
			const newLine = line.slice(0, at) + to + line.slice(at + 3);
			lines[i] = newLine + (raw.endsWith('\r') ? '\r' : '');
			return lines.join('\n');
		}
		count++;
	}
	return null;
}

/**
 * 读出全部工作：status 取值在五档里的文档是主选题；
 * 任何文档只要 parent 指向一篇主选题，就是它的子文档。
 */
export async function collectWorks(deps: ReaderDeps): Promise<Work[]> {
	const files = deps.files();
	const infos = new Map<string, FileInfo>();
	for (const f of files) {
		const info = deps.meta(f.path);
		if (info) infos.set(f.path, info);
	}

	const works = new Map<string, Work>();
	for (const f of files) {
		const info = infos.get(f.path);
		if (!info || !isStatus(info.status)) continue;
		const status = info.status.trim() as StatusName;
		const priority = isPriority(info.priority) ? (info.priority.trim() as PriorityName) : DEFAULT_PRIORITY;
		const prioritySet = isPriority(info.priority);
		works.set(f.path, {
			path: f.path,
			title: f.basename,
			status,
			priority,
			prioritySet,
			domain: parseDomain(info.domain),
			// #Archive 是消化维度：frontmatter 与正文行内都算，不分大小写
			archived: info.tags.some(t => t.toLowerCase() === 'archive'),
			next: typeof info.next === 'string' ? info.next.trim() : '',
			review: parseReview(info.review),
			mtime: f.mtime,
			checklist: [],
			children: [],
			parentPath: null,
		});
	}

	for (const f of files) {
		const info = infos.get(f.path);
		if (!info || info.parent == null) continue;
		for (const target of parentTargets(info.parent)) {
			const resolved =
				deps.resolveLink(target, f.path)
				?? (target.toLowerCase().endsWith('.md') ? deps.resolveLink(target.slice(0, -3), f.path) : null);
			const parent = resolved ? works.get(resolved) : undefined;
			if (parent && parent.path !== f.path && !parent.children.some(c => c.path === f.path)) {
				const child: ChildDoc = { path: f.path, title: f.basename, mtime: f.mtime };
				parent.children.push(child);
				// 双身份：子文档自己也是工作（有 status）时，记录它归属的父工作路径（0.6.9）
				const childWork = works.get(f.path);
				if (childWork && !childWork.parentPath) childWork.parentPath = parent.path;
			}
		}
	}

	for (const w of works.values()) {
		w.children.sort((a, b) => b.mtime - a.mtime);
		w.checklist = parseChecklist(await deps.read(w.path));
	}
	return [...works.values()].sort((a, b) => a.title.localeCompare(b.title, 'zh'));
}
