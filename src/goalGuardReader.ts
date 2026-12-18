/**
 * goal-guard 会话目录读取（~/.goal-guard/sessions/<SID>/）——只读。
 * goal.md：人读区 + 尾部最后一个 <!-- ... --> 注释里的内嵌 JSON（headline / criteria / docs 落档锚点 / updated）。
 * log.mdl：JSONL 判定流（ts / item / verdict on|partial|off / reason / ignored）。
 * 挂接规则：会话的落档锚点与工作文档路径精确对应（不分大小写）。
 * fs 用动态 import，移动端拿不到时返回空数组（降级：工作台照常，只是没有会话信息）。
 */

export interface GuardVerdicts {
	on: number;
	partial: number;
	off: number;
}

export interface GuardSession {
	/** 会话目录名（uuid / sess_uuid / doubao-数字） */
	sid: string;
	headline: string;
	/** goal.md 的 updated 时间（字符串原样） */
	updated: string;
	/** 落档锚点：vault 相对路径 */
	anchors: string[];
	verdicts: GuardVerdicts;
	/** 判定流最后修改时间，用于排序 */
	mtime: number;
}

type FsLike = typeof import('fs');
/** 桌面端渲染进程有 require；移动端没有 → 降级 null。 */
function fs(): FsLike | null {
	try {
		return require('fs') as FsLike;
	} catch {
		return null;
	}
}

/** 解析 goal.md：取最后一个完整的 <!-- ... --> 注释里的 JSON；解析不了返回 null。 */
export function parseGoalMd(text: string): { headline: string; updated: string; docs: string[] } | null {
	const re = /<!--([\s\S]*?)-->/g;
	let last: string | null = null;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text))) last = m[1];
	if (last === null) return null;
	try {
		const json = JSON.parse(last) as {
			headline?: unknown;
			updated?: unknown;
			docs?: unknown;
		};
		const docs = Array.isArray(json.docs)
			? (json.docs as unknown[]).filter((d): d is string => typeof d === 'string' && !!d.trim() && !d.includes('未登记'))
			: [];
		return {
			headline: typeof json.headline === 'string' ? json.headline : '',
			updated: typeof json.updated === 'string' ? json.updated : '',
			docs,
		};
	} catch {
		return null;
	}
}

/** 解析 log.mdl：统计未忽略的判定（坏行跳过）。 */
export function parseLogMdl(text: string): GuardVerdicts {
	const v: GuardVerdicts = { on: 0, partial: 0, off: 0 };
	for (const line of text.split(/\r?\n/)) {
		if (!line.trim()) continue;
		try {
			const j = JSON.parse(line) as { ignored?: unknown; verdict?: unknown };
			if (j.ignored) continue;
			if (j.verdict === 'on') v.on++;
			else if (j.verdict === 'partial') v.partial++;
			else if (j.verdict === 'off') v.off++;
		} catch {
			// 坏行跳过
		}
	}
	return v;
}

/** 读取全部会话；root 不存在、无 fs 或单个会话损坏都降级为跳过/空数组。 */
export function readGuardSessions(root: string): GuardSession[] {
	const f = fs();
	if (!f) return [];
	let dirs: string[];
	try {
		dirs = f.readdirSync(root);
	} catch {
		return [];
	}
	const out: GuardSession[] = [];
	for (const sid of dirs) {
		try {
			const dir = `${root}/${sid}`;
			if (!f.statSync(dir).isDirectory()) continue;
			let goalText: string;
			try {
				goalText = f.readFileSync(`${dir}/goal.md`, 'utf8');
			} catch {
				continue; // 没有 goal.md 的目录不是会话
			}
			let logText = '';
			let mtime = 0;
			try {
				logText = f.readFileSync(`${dir}/log.mdl`, 'utf8');
				mtime = f.statSync(`${dir}/log.mdl`).mtimeMs;
			} catch {
				try {
					mtime = f.statSync(`${dir}/goal.md`).mtimeMs;
				} catch {
					mtime = f.statSync(dir).mtimeMs;
				}
			}
			const goal = parseGoalMd(goalText);
			if (!goal || !goal.headline) continue;
			out.push({ sid, headline: goal.headline, updated: goal.updated, anchors: goal.docs, verdicts: parseLogMdl(logText), mtime });
		} catch {
			// 单个会话坏了不影响其它
		}
	}
	return out.sort((a, b) => b.mtime - a.mtime);
}

/** 读取本机默认位置（~/.goal-guard/sessions）的全部会话。 */
export function readGuardSessionsHome(): GuardSession[] {
	try {
		const os = require('os') as typeof import('os');
		return readGuardSessions(`${os.homedir()}/.goal-guard/sessions`);
	} catch {
		return [];
	}
}
