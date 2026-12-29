/**
 * 飞书「会话登记」表读取（lark-cli 只读）——P3 会话增强第二步。
 * 按返回的列名解析，不依赖列序；锚定文档一列新旧两个名字都认（「锚定文档」/ 旧名「落档文档」），
 * 表里字段改名不断档。身份 user 优先、失败退 bot；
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
	/** 锚定文档：obsidian:// 链接解出的 vault 相对路径；非 obsidian 链接 / 空 → null */
	anchorPath: string | null;
	/** session ID（与 goal-guard 会话目录名配对用） */
	sessionId: string;
	/** 管的口（主题归属）：登记时的目标快照，无 goal-guard 数据时当目标兜底 */
	goal: string;
	/** 设备（多选，多值用 / 连接）：会话卡行头标注来源设备 */
	device: string;
	/** 智能体项目（0.9.0 智能体页分组键；未填不赋值，保持旧对象形状兼容） */
	project?: string;
	/** 飞书记录 id（0.9.23 拖拽改项目写回用；来自 +record-list 的 data.record_id_list，与行按索引对位） */
	recordId?: string;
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

/**
 * obsidian://open?vault=…&file=… → file 参数（URLSearchParams 已解码）；其它 URL 返回 null。
 * 0.9.8：飞书链接单元格粘贴时可能把 obsidian:// 自动补成 http://obsidian://（实测台账 2 行）——
 * 先剥掉 http(s):// 前缀再认，否则整行锚解析为 null、会话挂不到工作。
 */
export function pathFromObsidianUrl(url: string, currentVault?: string): string | null {
	const u = url.trim().replace(/^https?:\/\/(?=obsidian:\/\/)/i, '');
	if (!u.startsWith('obsidian://open?')) return null;
	try {
		const params = new URL(u).searchParams;
		// 跨库不挂（0.9.14，宁缺勿错）：链接显式标了别的库（vault=VaultRain 等）→ 不取路径，
		// 防跨库路径同名误挂到本库工作上；不带 vault 参数的旧链接放行（当作当前库）。
		const v = params.get('vault');
		if (currentVault && v && v.trim().toLowerCase() !== currentVault.trim().toLowerCase()) return null;
		return params.get('file');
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
 * 各列按返回的 data.fields（列名）定位——lark-cli 对不存在的字段名不报错、只是跳过（进 ignored_fields），
 * 按列序解析会在表里字段改名时静默错位。锚定文档一列的列名历史：「落档文档」→「锚定文档」→「OB锚定文档」
 * （2026-12-23 表内现名）——按精确名三级匹配，都不中再按「含锚定文档/落档文档」兜底，
 * 避免每次改名都让全部锚解析为空、所有会话挂接消失（0.8.2 期间实测）。
 * 单选/多选字段返回的是数组，取第一个；链接单元格取 obsidian:// 的 file 参数。
 * 输出里没有 fields 时退回固定的投影列序：对话名称 / 助手 / 状态 / 锚定文档 / session ID / 管的口（主题归属）。
 */
export function parseRecordList(jsonText: string, currentVault?: string): RecordListResult {
	let j: {
		ok?: unknown;
		identity?: unknown;
		data?: { data?: unknown; fields?: unknown; record_id_list?: unknown };
	};
	try {
		j = JSON.parse(jsonText);
	} catch {
		return { ok: false, identity: '', sessions: [] };
	}
	const identity = typeof j.identity === 'string' ? j.identity : '';
	const rows = Array.isArray(j.data?.data) ? (j.data?.data as unknown[]) : [];
	const rids = Array.isArray(j.data?.record_id_list) ? (j.data?.record_id_list as unknown[]) : [];
	const names = Array.isArray(j.data?.fields) ? (j.data.fields as unknown[]).map(x => (typeof x === 'string' ? x : '')) : [];
	const col = (...cands: string[]): number => names.findIndex(n => cands.includes(n));
	const iName = names.length ? col('对话名称') : 0;
	const iAssistant = names.length ? col('助手') : 1;
	const iStatus = names.length ? col('状态') : 2;
	const iAnchor = names.length
		? (() => {
				const exact = col('锚定文档', 'OB锚定文档');
				if (exact >= 0) return exact;
				const old = col('落档文档');
				if (old >= 0) return old;
				return names.findIndex(n => n.includes('锚定文档') || n.includes('落档文档'));
			})()
		: 3;
	const iSid = names.length ? col('session ID') : 4;
	const iGoal = names.length ? col('管的口（主题归属）', '管的口') : 5;
	const iDevice = names.length ? col('设备') : -1;
	const iProject = names.length ? col('智能体项目', '项目') : -1;
	const sessions: FeishuSession[] = [];
	// record_id_list 与 data.data 行矩阵按索引对位（SKILL.md 口径）——用索引循环，跳行不破坏对位
	for (let ri = 0; ri < rows.length; ri++) {
		const row = rows[ri];
		if (!Array.isArray(row)) continue;
		const pick = (i: number): string => {
			if (i < 0) return '';
			const v = row[i];
			if (Array.isArray(v)) return typeof v[0] === 'string' ? v[0] : '';
			return typeof v === 'string' ? v : '';
		};
		// 设备是多选，可能多值（如 MBP14/iPhone15P），全部保留
		const pickAll = (i: number): string => {
			if (i < 0) return '';
			const v = row[i];
			if (Array.isArray(v)) return v.filter(x => typeof x === 'string').join('/');
			return typeof v === 'string' ? v : '';
		};
		const anchor = iAnchor >= 0 && typeof row[iAnchor] === 'string' ? parseMdLink(row[iAnchor]) : null;
		const name = pick(iName);
		if (!name) continue;
		const project = pick(iProject).trim();
		const session: FeishuSession = {
			name,
			assistant: pick(iAssistant),
			status: pick(iStatus),
			anchorPath: anchor ? pathFromObsidianUrl(anchor.url, currentVault) : null,
			sessionId: pick(iSid).trim(),
			goal: pick(iGoal).trim(),
			device: pickAll(iDevice).trim(),
		};
		if (project) session.project = project;
		const rid = rids[ri];
		if (typeof rid === 'string' && rid) session.recordId = rid;
		sessions.push(session);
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
			// 锚定文档一列历次改名的名字都请求：表里只会存在一个，lark-cli 会忽略不存在的那些
			'--field-id',
			'锚定文档',
			'--field-id',
			'OB锚定文档',
			'--field-id',
			'落档文档',
			'--field-id',
			'session ID',
			// 管的口（主题归属）：登记时的目标快照，goal-guard 数据不在本机时当目标兜底
			'--field-id',
			'管的口（主题归属）',
			// 设备：会话卡行头标注来源设备
			'--field-id',
			'设备',
			// 智能体项目：0.9.0 智能体页按它分组
			'--field-id',
			'智能体项目',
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

export interface LedgerReadResult {
	/** 读取是否成功（user 或 bot 任一身份拿到 ok=true 的返回） */
	ok: boolean;
	sessions: FeishuSession[];
}

/**
 * 读台账并带回成功 / 失败标记（0.9.1）：调用方据此区分「读取失败」与「台账正常为空」。
 * user 优先，失败或 ok=false 退 bot；两档都失败 → ok=false + 空数组。
 * 设置缺项 / 非桌面端（没有 child_process）也按失败返回（未配置由调用方先判掉）。
 */
export async function readFeishuLedger(cfg: FeishuConfig, currentVault?: string): Promise<LedgerReadResult> {
	const cp = childProcess();
	if (!cp || !cfg.cliPath || !cfg.baseToken || !cfg.tableId) return { ok: false, sessions: [] };
	for (const identity of ['user' as const, 'bot' as const]) {
		try {
			const text = await runOnce(cp, cfg, identity);
			const parsed = parseRecordList(text, currentVault);
			if (parsed.ok) return { ok: true, sessions: parsed.sessions };
		} catch {
			// 这一档身份失败 → 下一档
		}
	}
	return { ok: false, sessions: [] };
}

/** 读台账：只取会话列表（降级为空数组）。需要区分失败与空的调用方用 readFeishuLedger。 */
export async function readFeishuSessions(cfg: FeishuConfig): Promise<FeishuSession[]> {
	return (await readFeishuLedger(cfg)).sessions;
}

/** 单条待写回：「智能体项目」字段新值（空串 = 清空，SKILL.md 口径「没有归属就留空」）。 */
export interface ProjectFieldUpdate {
	recordId: string;
	value: string;
}

/** 单条写回结果。 */
export interface ProjectWriteResult extends ProjectFieldUpdate {
	ok: boolean;
	/** 失败原因摘要（err.message 或 lark-cli 返回非 ok 的原文截断） */
	error?: string;
}

/**
 * 写回「智能体项目」字段（0.9.23，PD 首个台账写通道）：逐条顺序 +record-upsert --record-id，
 * 只带这一个字段——lark-cli upsert 只刷新传入字段，其余列不受影响。
 * 写身份固定 bot（session-register 约定：写入一律 --as bot，失败报用户、不退 user），带 cfg.profile（如 ZCode）。
 * 逐条独立成败（部分失败不回滚已成功条目），调用方按返回数组提示与撤销。
 */
export async function updateFeishuProjectField(cfg: FeishuConfig, updates: readonly ProjectFieldUpdate[]): Promise<ProjectWriteResult[]> {
	const cp = childProcess();
	const results: ProjectWriteResult[] = [];
	if (!cp || !cfg.cliPath || !cfg.baseToken || !cfg.tableId) {
		return updates.map(u => ({ ...u, ok: false, error: 'lark-cli 未配置' }));
	}
	const path = pathMod();
	const env = path
		? { ...process.env, PATH: `${path.dirname(cfg.cliPath)}:${process.env.PATH ?? ''}` }
		: { ...process.env };
	for (const u of updates) {
		const args = [
			'base',
			'+record-upsert',
			'--base-token',
			cfg.baseToken,
			'--table-id',
			cfg.tableId,
			'--record-id',
			u.recordId,
			'--json',
			JSON.stringify({ 智能体项目: u.value }),
			'--format',
			'json',
			'--as',
			'bot',
		];
		if (cfg.profile) args.push('--profile', cfg.profile);
		try {
			const stdout = await new Promise<string>((resolve, reject) => {
				cp.execFile(cfg.cliPath, args, { timeout: 20000, maxBuffer: 8 * 1024 * 1024, env }, (err, out) => {
					if (err) reject(err);
					else resolve(String(out));
				});
			});
			let okFlag = true;
			try {
				const j = JSON.parse(stdout) as { ok?: unknown };
				if (j.ok === false) okFlag = false;
			} catch {
				// 无 JSON 返回：以退出码为准（execFile err 已排除），视为成功
			}
			results.push(okFlag ? { ...u, ok: true } : { ...u, ok: false, error: stdout.slice(0, 200) });
		} catch (e) {
			results.push({ ...u, ok: false, error: e instanceof Error ? e.message : String(e) });
		}
	}
	return results;
}
