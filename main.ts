/**
 * ProgressDeck：学习、研究工作的进展驾驶舱。
 * 以 vault 里的文档为唯一真相源：status 在四档里的文档是「工作」，进展全部由文档字段派生。
 */
import { getAllTags, MetadataCache, Notice, Plugin, TFile } from 'obsidian';
import { Work, DEFAULT_SETTINGS, descendantWorks, LedgerState, PriorityName, Settings, Snapshot, StatusName, pickActiveFeishu } from './src/model';
import { readGuardSessionsHome } from './src/goalGuardReader';
import { FeishuConfig, FeishuSession, ProjectWriteResult, readFeishuLedger, updateFeishuProjectField } from './src/feishuReader';
import { ProgressDeckSettingTab } from './src/settings';
import { collectWorks, extractMeta, ReaderDeps, toggleChecklistInText } from './src/vaultReader';
import { ProgressDeckView } from './src/view';

/** 域显示名：null = 未归域（0.9.24 联动提示用）。 */
function domainLabel(d: string | null): string {
	return d ?? '未归域';
}

export default class ProgressDeckPlugin extends Plugin {
	settings: Settings = { ...DEFAULT_SETTINGS, rootTags: [...DEFAULT_SETTINGS.rootTags] };
	snapshot: Snapshot | null = null;

	private timer: number | null = null;
	private buildId = 0;
	// 飞书台账缓存：成功结果 10 分钟内复用；失败结果 60 秒后允许重试（避免每次重画都刷 lark-cli）
	private feishuCache: { key: string; at: number; sessions: FeishuSession[]; ok: boolean } | null = null;
	private feishuInFlight = false;
	// 台账读取状态（0.9.1）：未配置 / 读取中 / 读取失败 / 读取成功——界面三态提示的依据
	private ledgerState: LedgerState = 'unconfigured';
	// 已提示过的「父工作域变化」组合（path|新domain，0.9.24）：一键联动或忽略后本会话不再弹，
	// 父域再变产生新 key 会重新提示
	private domainDriftHinted = new Set<string>();

	async onload(): Promise<void> {
		await this.loadSettings();
		this.registerView(ProgressDeckView.VIEW_TYPE, leaf => new ProgressDeckView(leaf, this));
		this.addRibbonIcon(ProgressDeckView.ICON, '打开 ProgressDeck', () => void this.activateView());
		this.addCommand({ id: 'open', name: '打开 ProgressDeck', callback: () => void this.activateView() });
		this.addSettingTab(new ProgressDeckSettingTab(this.app, this));

		// 文档有任何变化都重读一遍（防抖后执行）
		const schedule = () => this.scheduleRefresh();
		this.registerEvent(this.app.metadataCache.on('resolved', schedule));
		this.registerEvent(this.app.metadataCache.on('changed', schedule));
		this.registerEvent(this.app.vault.on('create', schedule));
		this.registerEvent(this.app.vault.on('modify', schedule));
		this.registerEvent(this.app.vault.on('delete', schedule));
		this.registerEvent(this.app.vault.on('rename', schedule));
		// 跨天之后「静默天数」「待回顾」要跟着变
		this.registerInterval(window.setInterval(schedule, 30 * 60 * 1000));
		this.app.workspace.onLayoutReady(() => this.scheduleRefresh(0));
	}

	onunload(): void {
		if (this.timer !== null) window.clearTimeout(this.timer);
		(this.app.workspace as unknown as { detachLeavesOfType(type: string): void }).detachLeavesOfType(
			ProgressDeckView.VIEW_TYPE,
		);
	}

	async loadSettings(): Promise<void> {
		const data = (await this.loadData()) as Partial<Settings> | null;
		const merged = { ...this.settings, ...(data ?? {}) };
		merged.rootTags = Array.isArray(merged.rootTags) ? merged.rootTags.filter(t => typeof t === 'string') : [];
		merged.sharedAssistants = Array.isArray(merged.sharedAssistants)
			? merged.sharedAssistants.filter(t => typeof t === 'string')
			: [...DEFAULT_SETTINGS.sharedAssistants];
		this.settings = merged;
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	/** 防抖：短时间内连续改动只重读一次。 */
	scheduleRefresh(delay = 400): void {
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = null;
			void this.rebuild();
		}, delay);
	}

	/** 重读整库，再让所有打开着的视图重画。 */
	async rebuild(): Promise<void> {
		const id = ++this.buildId;
		const prev = this.snapshot;
		try {
		const works = await collectWorks(this.deps());
		const domainPaths = [...new Set(works.map(w => w.domain).filter((d): d is string => !!d))];
		const sessions = readGuardSessionsHome();
		// 台账消费规则：滤掉「删除」报废行、同 session ID 只留一条（0.6.7）；缓存保持原始数据
		const rawFeishu = this.feishuSessions();
		const ledgerState = this.ledgerState;
		const feishuSessions = pickActiveFeishu(rawFeishu);
		if (id !== this.buildId) return; // 期间又来了更新的一轮，这轮作废
		this.snapshot = { works, domainPaths, sessions, feishuSessions, ledgerState, builtAt: Date.now() };
		} catch (error) {
			console.error('[ProgressDeck] 读取失败', error);
			return;
		}
		this.detectDomainDrift(prev?.works ?? null, this.snapshot.works);
		this.rerender();
	}

	/**
	 * 手动改域的联动提示（0.9.24）：0.9.16 的「子工作域随父」只在 PD 内操作（patchWork）时触发，
	 * 在 Obsidian 里手动改父工作 domain PD 感知不到——重读时对比前后快照，父域变了且其子工作
	 * 未跟随（descendantWorks 口径）→ 提示一键联动。同一「父 + 新域」组合只提示一次。
	 */
	private detectDomainDrift(prevWorks: readonly Work[] | null, works: readonly Work[]): void {
		if (!prevWorks?.length) return;
		const prevDomain = new Map(prevWorks.map(w => [w.path, w.domain ?? null]));
		for (const w of works) {
			const before = prevDomain.get(w.path);
			if (before === undefined || (before ?? null) === (w.domain ?? null)) continue;
			const followers = descendantWorks(works, w.path).filter(c => (c.domain ?? null) !== (w.domain ?? null));
			if (!followers.length) continue;
			const key = `${w.path.toLowerCase()}|${w.domain ?? ''}`;
			if (this.domainDriftHinted.has(key)) continue;
			this.domainDriftHinted.add(key);
			this.domainDriftNotice(w, followers);
		}
	}

	/** 域未跟随提示：一键联动（写回并带撤销）或忽略（本会话不再提示该组合）。 */
	private domainDriftNotice(parent: Work, followers: readonly Work[]): void {
		const frag = document.createDocumentFragment();
		frag.appendChild(document.createTextNode(`「${parent.title}」的域已改为「${domainLabel(parent.domain)}」，${followers.length} 篇子工作未跟随　`));
		const sync = frag.appendChild(document.createElement('button'));
		sync.textContent = '一键联动';
		sync.addEventListener('click', () => {
			notice.hide();
			void this.followChildrenDomain(parent, followers);
		});
		const ignore = frag.appendChild(document.createElement('button'));
		ignore.textContent = '忽略';
		ignore.addEventListener('click', () => notice.hide());
		const notice = new Notice(frag, 10000);
	}

	/** 一键联动：把未跟随的子工作（含更深后代）写为父的新域，带撤销（按各篇改前值恢复，0.9.16 口径）。 */
	private async followChildrenDomain(parent: Work, followers: readonly Work[]): Promise<void> {
		const newDomain = parent.domain ?? null;
		const moved = followers.map(w => ({ path: w.path, oldDomain: w.domain ?? null }));
		await this.applyDomain(moved, newDomain);
		const frag = document.createDocumentFragment();
		frag.appendChild(document.createTextNode(`已把 ${moved.length} 篇子工作跟随到「${domainLabel(newDomain)}」　`));
		const btn = frag.appendChild(document.createElement('button'));
		btn.textContent = '撤销';
		btn.addEventListener('click', () => {
			notice.hide();
			void this.undoDomainMove(moved);
		});
		const notice = new Notice(frag, 8000);
	}

	/** 把一批工作的 domain 写为同一值（父域联动共用写入循环；统计由文件变动的自动重读跟上）。 */
	private async applyDomain(moved: { path: string; oldDomain: string | null }[], newDomain: string | null): Promise<void> {
		for (const m of moved) {
			const f = this.app.vault.getAbstractFileByPath(m.path);
			if (!(f instanceof TFile)) continue;
			await this.app.fileManager.processFrontMatter(f, fm => {
				if (newDomain) fm.domain = newDomain;
				else delete fm.domain;
			});
		}
	}

	/** 不重读，只按当前数据和设置重画（设置变了的时候用）。 */
	rerender(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(ProgressDeckView.VIEW_TYPE)) {
			const view = leaf.view;
			if (view instanceof ProgressDeckView) view.apply(this.snapshot);
		}
	}

	/** 顶栏「刷新」：立即重读库内文档与外部会话源（绕过飞书 10 分钟缓存），完成轻提示。 */
	async refreshNow(): Promise<void> {
		await this.rebuild();
		const cfg = this.feishuConfig();
		if (cfg) {
			const key = JSON.stringify(cfg);
			try {
				const res = await readFeishuLedger(cfg);
				this.feishuCache = { key, at: Date.now(), sessions: res.sessions, ok: res.ok };
				this.ledgerState = res.ok ? 'ready' : 'error';
			} catch {
				// 飞书读取失败不阻塞刷新，但状态要如实记下（界面按「读取失败」提示）
				this.feishuCache = { key, at: Date.now(), sessions: [], ok: false };
				this.ledgerState = 'error';
			}
			await this.rebuild();
		}
		new Notice('ProgressDeck 已刷新', 1500);
	}

	/** 飞书台账：三项设置（lark-cli 路径 / Base Token / 表 ID）都填了才启用，缺一项视为未配置。 */
	private feishuConfig(): FeishuConfig | null {
		const { larkCliPath, feishuBaseToken, feishuTableId, larkProfile } = this.settings;
		if (!larkCliPath || !feishuBaseToken || !feishuTableId) return null;
		return { cliPath: larkCliPath, baseToken: feishuBaseToken, tableId: feishuTableId, profile: larkProfile };
	}

	/**
	 * 拖拽改「智能体项目」写回台账（0.9.23，PD 首个台账写通道）：逐条 +record-upsert（写 bot 身份，
	 * 见 updateFeishuProjectField），成功条目就地写进 feishuCache——pickActiveFeishu 与 compute 都透传
	 * 同一批对象引用，视图下次 render 即反映新分组，不必全量重读。
	 * 缓存 TTL 到期后台重读时会用飞书权威值覆盖，与刚写入的值一致。
	 */
	async writeLedgerProject(updates: readonly { recordId: string; value: string }[]): Promise<ProjectWriteResult[]> {
		const cfg = this.feishuConfig();
		if (!cfg) return updates.map(u => ({ ...u, ok: false, error: '未配置飞书台账（lark-cli 路径 / Base Token / 表 ID）' }));
		const results = await updateFeishuProjectField(cfg, updates);
		const changed = new Map(results.filter(r => r.ok).map(r => [r.recordId, r.value]));
		if (changed.size && this.feishuCache) {
			for (const s of this.feishuCache.sessions) {
				if (!s.recordId || !changed.has(s.recordId)) continue;
				const v = changed.get(s.recordId)!;
				if (v) s.project = v;
				else delete s.project;
			}
		}
		return results;
	}

	/**
	 * 飞书台账：三项设置（lark-cli 路径 / Base Token / 表 ID）都填了才启用；
	 * 成功结果 10 分钟缓存，失败结果 60 秒后可重试，过期后台重读、读完重画。
	 * 同步维护 ledgerState：unconfigured / loading / error / ready。
	 */
	private feishuSessions(): FeishuSession[] {
		const cfg = this.feishuConfig();
		if (!cfg) {
			this.ledgerState = 'unconfigured';
			return [];
		}
		const key = JSON.stringify(cfg);
		const now = Date.now();
		const cached = this.feishuCache;
		if (cached && cached.key === key) {
			const ttl = cached.ok ? 10 * 60 * 1000 : 60 * 1000;
			if (now - cached.at < ttl) {
				this.ledgerState = cached.ok ? 'ready' : 'error';
				return cached.sessions;
			}
		}
		if (!this.feishuInFlight) {
			this.feishuInFlight = true;
			const store = (res: { sessions: FeishuSession[]; ok: boolean }) => {
				this.feishuCache = { key, at: Date.now(), sessions: res.sessions, ok: res.ok };
				this.ledgerState = res.ok ? 'ready' : 'error';
				this.scheduleRefresh(0); // 拿到台账后重画一次
			};
			void readFeishuLedger(cfg, this.app.vault.getName())
				.then(store)
				.catch(() => store({ sessions: [], ok: false }))
				.then(() => {
					this.feishuInFlight = false;
				});
		}
		if (cached && cached.key === key) {
			// 过期重读期间先用旧结果顶着（不闪空）
			this.ledgerState = cached.ok ? 'ready' : 'error';
			return cached.sessions;
		}
		this.ledgerState = 'loading';
		return [];
	}

	/**
	 * 工作台内的字段级修改：直接写回文档属性，统计随后由常规自动刷新跟上。
	 * status/next/review/domain/parent 传空值 = 删除该属性（0.9.11 起 status 也支持删除，供清理已完成工作用）。
	 */
	async patchWork(
		path: string,
		patch: Partial<{ status: StatusName | null; priority: PriorityName | null; next: string; review: string | null; domain: string | null; parent: string | null }>,
	): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) {
			new Notice('ProgressDeck：找不到这篇文档，可能已被改名或删除');
			return;
		}
		const before = this.snapshot?.works.find(w => w.path === path) ?? null;
		await this.app.fileManager.processFrontMatter(file, fm => {
			if (patch.status !== undefined) {
				if (patch.status) fm.status = patch.status;
				else delete fm.status;
			}
			if (patch.priority !== undefined) {
				if (patch.priority) fm.priority = patch.priority;
				else delete fm.priority;
			}
			if (patch.next !== undefined) {
				if (patch.next) fm.next = patch.next;
				else delete fm.next;
			}
			if (patch.review !== undefined) {
				if (patch.review) fm.review = patch.review;
				else delete fm.review;
			}
			if (patch.domain !== undefined) {
				if (patch.domain) fm.domain = patch.domain;
				else delete fm.domain;
			}
			if (patch.parent !== undefined) {
				if (patch.parent) fm.parent = patch.parent;
				else delete fm.parent;
			}
		});
		if (patch.domain !== undefined && before && (before.domain ?? null) !== (patch.domain ?? null)) {
			// 0.9.16:子工作域随父（0.7.3「子工作域与父一致」口径的落地）——递归收集子工作
			// （只认有 status 的子工作，非工作子文档不动；visited 防环），逐篇写同一值。
			// 0.9.24：收集迁出为 model.descendantWorks（与「手动改域未跟随」检测同口径），写入抽 applyDomain。
			const newDomain = patch.domain ?? null;
			const descendants = descendantWorks(this.snapshot?.works ?? [], path)
				.filter(w => (w.domain ?? null) !== newDomain)
				.map(w => ({ path: w.path, oldDomain: w.domain ?? null }));
			await this.applyDomain(descendants, newDomain);
			this.domainUndoNotice(path, before.domain ?? null, newDomain, descendants);
		}
	}

	/**
	 * 0.9.11 清理已完成且已 #Archive 的叶子工作：一次删除 status / domain / parent / next 四个属性，
	 * 文档本体保留，因此立即退出 PD 的工作集合与父子关系（不再参与筛选与计数）。
	 * 用 Notice 提供撤销，原值按 frontmatter 原样保存（含 parent 的 [[链接]] 写法），避免误操作不可恢复。
	 */
	async retireWork(path: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) {
			new Notice('ProgressDeck：找不到这篇文档，可能已被改名或删除');
			return;
		}
		const keys = ['status', 'domain', 'parent', 'next', 'review', 'priority'] as const;
		type Retired = Record<(typeof keys)[number], unknown>;
		const old: Retired = { status: undefined, domain: undefined, parent: undefined, next: undefined, review: undefined, priority: undefined };
		await this.app.fileManager.processFrontMatter(file, fm => {
			for (const k of keys) {
				old[k] = fm[k];
				delete fm[k];
			}
		});
		this.scheduleRefresh(0);
		const frag = document.createDocumentFragment();
		frag.appendChild(document.createTextNode(`已从 ProgressDeck 清理「${file.basename}」（status / domain / parent / next / review / priority）　`));
		const btn = frag.appendChild(document.createElement('button'));
		btn.textContent = '撤销';
		btn.addEventListener('click', () => {
			notice.hide();
			void (async () => {
				const f = this.app.vault.getAbstractFileByPath(path);
				if (!(f instanceof TFile)) return;
				await this.app.fileManager.processFrontMatter(f, fm => {
					for (const k of keys) if (old[k] !== undefined) fm[k] = old[k];
				});
				this.scheduleRefresh(0);
			})();
		});
		const notice = new Notice(frag, 10000);
	}

	/** 任务清单勾选写回（0.9.0）：把正文第 index 条 `- [ ]` / `- [x]` 翻转；越界提示，不改文件。 */
	async toggleChecklist(path: string, index: number): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) {
			new Notice('ProgressDeck：找不到这篇文档，可能已被改名或删除');
			return;
		}
		const raw = await this.app.vault.read(file);
		const next = toggleChecklistInText(raw, index);
		if (next == null) {
			new Notice('ProgressDeck：任务清单已变化，稍后会自动刷新');
			this.scheduleRefresh(0);
			return;
		}
		await this.app.vault.modify(file, next);
	}

	/** 新建子工作：在父工作同目录创建文档并立为工作（status/domain 继承父 + parent 双链），0.7.0。 */
	async createChildWork(parentPath: string, title: string): Promise<void> {
		const parent = this.snapshot?.works.find(w => w.path === parentPath) ?? null;
		if (!parent) {
			new Notice('ProgressDeck：找不到父工作，可能已被改名或删除');
			return;
		}
		const dir = parentPath.includes('/') ? parentPath.slice(0, parentPath.lastIndexOf('/')) : '';
		const path = (dir ? dir + '/' : '') + title + '.md';
		if (this.app.vault.getAbstractFileByPath(path)) {
			new Notice('ProgressDeck：同名文档已存在（' + path + '）');
			return;
		}
		const front = ['---', 'status: 进行'];
		if (parent.domain) front.push('domain: ' + parent.domain);
		front.push('parent: "[[' + parent.title + ']]"', '---', '', '# ' + title, '');
		try {
			await this.app.vault.create(path, front.join('\n'));
			new Notice('ProgressDeck：已创建子工作「' + title + '」');
		} catch (e) {
			console.error('[ProgressDeck] 创建子工作失败', e);
			new Notice('ProgressDeck：创建失败（' + (e as Error).message + '）');
		}
	}

	/** 把子工作卡里的纯子文档立为工作：补 status/domain（继承父）；parent 文档已自带（0.7.1）。 */
	async makeWorkFromChild(childPath: string, parentPath: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(childPath);
		if (!(file instanceof TFile)) {
			new Notice('ProgressDeck：找不到这篇文档');
			return;
		}
		const parent = this.snapshot?.works.find(w => w.path === parentPath) ?? null;
		await this.app.fileManager.processFrontMatter(file, fm => {
			fm.status = '进行';
			if (parent?.domain) fm.domain = parent.domain;
		});
		new Notice('ProgressDeck：已立为工作「' + file.basename + '」');
	}

	/** 拖拽归域后的提示，几秒内可撤销（Obsidian 的 Ctrl+Z 不覆盖插件写文件）。 */
	private domainUndoNotice(
		path: string,
		oldDomain: string | null,
		newDomain: string | null,
		descendants: { path: string; oldDomain: string | null }[] = [],
	): void {
		const label = (d: string | null) => d ?? '未归域';
		const frag = document.createDocumentFragment();
		const scope = descendants.length ? `及 ${descendants.length} 篇子工作` : '';
		frag.appendChild(document.createTextNode(`已把「${label(oldDomain)}」移到「${label(newDomain)}」${scope}　`));
		const btn = frag.appendChild(document.createElement('button'));
		btn.textContent = '撤销';
		btn.addEventListener('click', () => {
			notice.hide();
			// 整组恢复：直接按各篇旧值写回，不走 patchWork——否则撤父又会触发子联动把子改错
			void (async () => {
				const undoList = [{ path, oldDomain }, ...descendants];
				for (const m of undoList) {
					const f = this.app.vault.getAbstractFileByPath(m.path);
					if (!(f instanceof TFile)) continue;
					await this.app.fileManager.processFrontMatter(f, fm => {
						if (m.oldDomain) fm.domain = m.oldDomain;
						else delete fm.domain;
					});
				}
				this.scheduleRefresh(0);
			})();
		});
		const notice = new Notice(frag, 8000);
	}

	/** 右键「新建子域」：登记新子域路径，并把勾选的工作批量移进去（带撤销）。 */
	async createSubDomain(parentPath: string, name: string, workPaths: readonly string[]): Promise<void> {
		const leaf = name.trim().replace(/^#/, '');
		if (!leaf) return;
		const newPath = `${parentPath}/${leaf}`;
		const moved = workPaths
			.map(p => ({ path: p, oldDomain: this.snapshot?.works.find(w => w.path === p)?.domain ?? null }))
			.filter(m => (m.oldDomain ?? '') !== newPath);
		for (const m of moved) {
			const file = this.app.vault.getAbstractFileByPath(m.path);
			if (!(file instanceof TFile)) continue;
			await this.app.fileManager.processFrontMatter(file, fm => {
				fm.domain = newPath;
			});
		}
		if (moved.length) {
			const frag = document.createDocumentFragment();
			frag.appendChild(document.createTextNode(`已把 ${moved.length} 篇工作归到「${newPath}」　`));
			const btn = frag.appendChild(document.createElement('button'));
			btn.textContent = '撤销';
			btn.addEventListener('click', () => {
				notice.hide();
				void this.undoDomainMove(moved);
			});
			const notice = new Notice(frag, 10000);
		} else {
			new Notice(`子域「${newPath}」已登记；把某篇工作的 domain 设为它后，树上就会长出这个分支`);
		}
		this.scheduleRefresh(0);
	}

	private async undoDomainMove(moved: { path: string; oldDomain: string | null }[]): Promise<void> {
		for (const m of moved) {
			const file = this.app.vault.getAbstractFileByPath(m.path);
			if (!(file instanceof TFile)) continue;
			await this.app.fileManager.processFrontMatter(file, fm => {
				if (m.oldDomain) fm.domain = m.oldDomain;
				else delete fm.domain;
			});
		}
		this.scheduleRefresh(0);
	}

	/**
	 * 重命名域（域树节点右键）：把该分支下所有工作的 domain 前缀批量改写。
	 * 新名字可含 /（同时挂到更深一层）；根节点会同步改设置里的域根清单。带撤销。
	 */
	async renameDomain(oldPath: string, newLeaf: string): Promise<void> {
		const leaf = newLeaf.trim().replace(/^#/, '');
		if (!leaf || leaf.toLowerCase() === oldPath.toLowerCase()) return;
		const oldLower = oldPath.toLowerCase();
		const parent = oldPath.includes('/') ? oldPath.slice(0, oldPath.lastIndexOf('/')) : null;
		const newPath = parent ? `${parent}/${leaf}` : leaf;
		// 根：同步设置里的域根清单
		if (!parent) {
			const i = this.settings.rootTags.findIndex(r => r.trim().replace(/^#/, '').toLowerCase() === oldLower);
			if (i >= 0) {
				this.settings.rootTags[i] = newPath;
				await this.saveSettings();
			}
		}
		const mapping = (this.snapshot?.works ?? [])
			.filter(w => {
				const d = w.domain?.toLowerCase();
				return !!d && (d === oldLower || d.startsWith(oldLower + '/'));
			})
			.map(w => ({ path: w.path, oldDomain: w.domain! }));
		for (const m of mapping) {
			const file = this.app.vault.getAbstractFileByPath(m.path);
			if (!(file instanceof TFile)) continue;
			const next = newPath + m.oldDomain.slice(oldPath.length);
			await this.app.fileManager.processFrontMatter(file, fm => {
				fm.domain = next;
			});
		}
		const undo = async () => {
			if (!parent) {
				const i = this.settings.rootTags.findIndex(r => r.toLowerCase() === newPath.toLowerCase());
				if (i >= 0) {
					this.settings.rootTags[i] = oldPath;
					await this.saveSettings();
				}
			}
			for (const m of mapping) {
				const file = this.app.vault.getAbstractFileByPath(m.path);
				if (!(file instanceof TFile)) continue;
				await this.app.fileManager.processFrontMatter(file, fm => {
					fm.domain = m.oldDomain;
				});
			}
			this.scheduleRefresh(0);
		};
		const frag = document.createDocumentFragment();
		frag.appendChild(document.createTextNode(`已把「${oldPath}」重命名为「${newPath}」（改了 ${mapping.length} 篇文档）　`));
		const btn = frag.appendChild(document.createElement('button'));
		btn.textContent = '撤销';
		btn.addEventListener('click', () => {
			notice.hide();
			void undo();
		});
		const notice = new Notice(frag, 10000);
		this.scheduleRefresh(0);
	}

	/**
	 * 全库标签及出现次数。
	 * getTags() 又快又现成，但不在 Obsidian 的公开类型声明里，所以有就用、没有就自己扫一遍。
	 */
	tagCounts(): Record<string, number> {
		const cache = this.app.metadataCache as MetadataCache & { getTags?: () => Record<string, number> };
		if (typeof cache.getTags === 'function') return cache.getTags();
		const counts: Record<string, number> = {};
		for (const file of this.app.vault.getMarkdownFiles()) {
			const info = cache.getFileCache(file);
			if (!info) continue;
			for (const tag of getAllTags(info) ?? []) {
				const key = tag.startsWith('#') ? tag : `#${tag}`;
				counts[key] = (counts[key] ?? 0) + 1;
			}
		}
		return counts;
	}

	openSettings(): void {
		const setting = (this.app as unknown as { setting: { open(): void; openTabById(id: string): void } }).setting;
		setting.open();
		setting.openTabById(this.manifest.id);
	}

	async activateView(): Promise<void> {
		const { workspace } = this.app;
		const existing = workspace.getLeavesOfType(ProgressDeckView.VIEW_TYPE);
		const leaf = existing[0] ?? workspace.getLeaf('tab');
		await leaf.setViewState({ type: ProgressDeckView.VIEW_TYPE, active: true });
		await workspace.revealLeaf(leaf);
	}

	/** 把 Obsidian 的接口收窄成读库层需要的几个方法。 */
	private deps(): ReaderDeps {
		const { vault, metadataCache } = this.app;
		const fileOf = (path: string) => vault.getAbstractFileByPath(path);
		return {
			files: () =>
				vault.getMarkdownFiles().map(f => ({ path: f.path, basename: f.basename, mtime: f.stat.mtime })),
			meta: path => {
				const file = fileOf(path);
				if (!(file instanceof TFile)) return null;
				const cache = metadataCache.getFileCache(file);
				if (!cache) return null;
				return extractMeta(cache.frontmatter, (cache.tags ?? []).map(t => t.tag));
			},
			read: path => {
				const file = fileOf(path);
				return file instanceof TFile ? vault.cachedRead(file) : Promise.resolve('');
			},
			resolveLink: (link, sourcePath) => metadataCache.getFirstLinkpathDest(link, sourcePath)?.path ?? null,
		};
	}
}
