/**
 * 飞书「会话登记」表读取（lark-cli 只读）——P3 会话增强第二步。
 * 行矩阵按调用方 --field-id 的投影顺序返回；身份 user 优先、失败退 bot；
 * 缓存由调用方负责（这里只管一次读取与解析）。
 * 移动端无 child_process → 降级空数组。
 */

export interface FeishuConfig {
	/** lark-cli 绝对路径 */
	cliPath: string;
	baseToken: string;
	tableId: string;
	/** lark-cli 的 --profile 身份参数；空 = 不带 */
	profile: string;
}

export interface FeishuSession {
	/** 对话名称 */
	name: string;
	assistant: string;
	status: string;
	/** 落档文档：obsidian:// 链接解出的 vault 相对路径；跨库 / 飞书链接 / 空 → null */
	archivedPath: string | null;
	/** 所属工作：同上解析 */
	workPath: string | null;
}

type ChildProcess = typeof import('child_process');
type PathMod = typeof import('path');

function childProcess(): ChildProcess | null {
	try {
		return require('child_process') as ChildProcess;
	} catch {
		return null;
	}
}

function pathMod(): PathMod | null {
	try {
		return require('path') as PathMod;
	} catch {
		return null;
	}
}

/** obsidian://open?vault=…&file=… → file 参数（URLSearchParams 已解码）；其它 URL 返回 null。 */
export function pathFromObsidianUrl(url: string): string | null {
	if (!url.startsWith('obsidian://open?')) return null;
	try {
		return new URL(url).searchParams.get('file');
	} catch {
		return null;
	}
}

/** 单元格里是 markdown 链接 `[文字](URL)`。 */
export function parseMdLink(cell: string | null): { text: string; url: string } | null {
	const m = (cell ?? '').match(/^\[([^\]]*)\]\(([^)]+)\)\s*$/);
	return m ? { text: m[1], url: m[2] } : null;
}

export interface RecordListResult {
	ok: boolean;
	identity: string;
	sessions: FeishuSession[];
}

/**
 * 解析 +record-list --format json 的输出。
 * 列序 = 调用方投影顺序：对话名称 / 助手 / 状态 / 落档文档 / 所属工作 / session ID。
 * 单选/多选字段返回的是数组，取第一个；链接单元格取 obsidian:// 的 file 参数。
 */
export function parseRecordList(jsonText: string): RecordListResult {
	let j: {
		ok?: unknown;
		identity?: unknown;
		data?: { data?: unknown };
	};
	try {
		j = JSON.parse(jsonText);
	} catch {
		return { ok: false, identity: '', sessions: [] };
	}
	const identity = typeof j.identity === 'string' ? j.identity : '';
	const rows = Array.isArray(j.data?.data) ? (j.data?.data as unknown[]) : [];
	const sessions: FeishuSession[] = [];
	for (const row of rows) {
		if (!Array.isArray(row)) continue;
		const pick = (i: number): string => {
			const v = row[i];
			if (Array.isArray(v)) return typeof v[0] === 'string' ? v[0] : '';
			return typeof v === 'string' ? v : '';
		};
		const archived = parseMdLink(typeof row[3] === 'string' ? row[3] : null);
		const work = parseMdLink(typeof row[4] === 'string' ? row[4] : null);
		const name = pick(0);
		if (!name) continue;
		sessions.push({
			name,
			assistant: pick(1),
			status: pick(2),
			archivedPath: archived ? pathFromObsidianUrl(archived.url) : null,
			workPath: work ? pathFromObsidianUrl(work.url) : null,
		});
	}
	return { ok: j.ok === true, identity, sessions };
}

function runOnce(cp: ChildProcess, cfg: FeishuConfig, identity: 'user' | 'bot'): Promise<string> {
	return new Promise((resolve, reject) => {
		const args = [
			'base',
			'+record-list',
			'--base-token',
			cfg.baseToken,
			'--table-id',
			cfg.tableId,
			'--field-id',
			'对话名称',
			'--field-id',
			'助手',
			'--field-id',
			'状态',
			'--field-id',
			'落档文档',
			'--field-id',
			'所属工作',
			'--field-id',
			'session ID',
			'--format',
			'json',
			'--limit',
			'200',
			'--as',
			identity,
		];
		if (cfg.profile) args.push('--profile', cfg.profile);
		// GUI 应用（Obsidian）继承的 PATH 很精简，cli 与其依赖的 node 常装在用户目录——
		// 把 cli 所在目录前插到 PATH，否则 `env node` 之类解析不到
		const path = pathMod();
		const env = path
			? { ...process.env, PATH: `${path.dirname(cfg.cliPath)}:${process.env.PATH ?? ''}` }
			: { ...process.env };
		cp.execFile(cfg.cliPath, args, { timeout: 20000, maxBuffer: 8 * 1024 * 1024, env }, (err, stdout) => {
			if (err) reject(err);
			else resolve(String(stdout));
		});
	});
}

/** 读台账：user 优先，失败或 ok=false 退 bot；两档都失败 → 空数组（降级）。 */
export async function readFeishuSessions(cfg: FeishuConfig): Promise<FeishuSession[]> {
	const cp = childProcess();
	if (!cp || !cfg.cliPath || !cfg.baseToken || !cfg.tableId) return [];
	for (const identity of ['user', 'bot'] as const) {
		try {
			const text = await runOnce(cp, cfg, identity);
			const parsed = parseRecordList(text);
			if (parsed.ok) return parsed.sessions;
		} catch {
			// 这一档身份失败 → 下一档
		}
	}
	return [];
}
