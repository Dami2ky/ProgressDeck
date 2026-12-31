/**
 * ProgressDeck 主视图（0.9.0 信息架构）：
 * 聚焦工作 / 主题域 / 智能体 三页签 + 统一的口径开关 + 工作详情页。
 * 只负责界面状态和事件；所有数字由 model 派生，所有 HTML 由 templates 生成。
 */
import { App, ItemView, Menu, Modal, Notice, TFile, WorkspaceLeaf } from 'obsidian';
import { ProjectWriteResult } from './feishuReader';
import {
	agentInstances,
	Computed,
	compute,
	DEFAULT_SHARED_ASSISTANTS,
	formatDate,
	parseReviewInput,
	PriorityName,
	projectWritableRows,
	REVIEW_YEAR_MAX,
	REVIEW_YEAR_MIN,
	runChecks,
	Settings,
	Snapshot,
	StatusName,
	workAssistantMeta,
} from './model';
import { ALL_ASSISTANTS, initialUi, retireViewState, UiState } from './templates';
import * as T from './templates';

export interface ViewHost {
	settings: Settings;
	snapshot: Snapshot | null;
	scheduleRefresh(): void;
	openSettings(): void;
	patchWork(
		path: string,
		patch: Partial<{
			status: StatusName | null;
			priority: PriorityName | null;
			next: string;
			review: string | null;
			domain: string | null;
			parent: string | null;
		}>,
	): Promise<void>;
	retireWork(path: string): Promise<void>;
	renameDomain(oldPath: string, newLeaf: string): Promise<void>;
	createSubDomain(parentPath: string, name: string, workPaths: readonly string[]): Promise<void>;
	createChildWork(parentPath: string, title: string): Promise<void>;
	makeWorkFromChild(childPath: string, parentPath: string): Promise<void>;
	toggleChecklist(path: string, index: number): Promise<void>;
	/** 拖拽改「智能体项目」写回台账（0.9.23）：逐条 +record-upsert，成功条目同步进缓存；返回逐条成败供提示与撤销。 */
	writeLedgerProject(updates: readonly { recordId: string; value: string }[]): Promise<ProjectWriteResult[]>;
	refreshNow(): Promise<void>;
}

export class ProgressDeckView extends ItemView {
	static readonly VIEW_TYPE = 'progressdeck-console';
	static readonly ICON = 'layout-dashboard';

	private ui: UiState = initialUi();
	private history: UiState[] = [];
	private global: Computed | null = null;
	private globalBuiltAt = 0;
	private rootEl!: HTMLElement;
	private dropHover: HTMLElement | null = null;

	constructor(leaf: WorkspaceLeaf, private host: ViewHost) {
		super(leaf);
	}

	getViewType(): string {
		return ProgressDeckView.VIEW_TYPE;
	}

	getDisplayText(): string {
		return 'ProgressDeck';
	}

	getIcon(): string {
		return ProgressDeckView.ICON;
	}

	async onOpen(): Promise<void> {
		this.navigation = false;
		this.contentEl.empty();
		this.contentEl.addClass('pd-host');
		this.rootEl = this.contentEl.createEl('div', { cls: 'pd' });
		this.rootEl.innerHTML =
			'<header class="pd-topbar">' +
			'<div class="pd-brand"><span class="pd-mark"></span><span class="pd-bname">ProgressDeck</span></div>' +
			'<nav class="pd-tabs"></nav>' +
			'<div class="pd-actions">' +
			'<input type="search" class="pd-search" placeholder="按标题筛选…" aria-label="按标题筛选工作">' +
			'<button class="pd-ghost" data-action="refresh" title="立即重读库内文档与外部会话源（goal-guard / 飞书台账）">刷新</button>' +
			'<button class="pd-ghost" data-action="settings" title="打开 ProgressDeck 设置">设置</button>' +
			'</div>' +
			'</header>' +
			'<div class="pd-layout">' +
			'<aside class="pd-sidebar pd-side-slot"></aside>' +
			'<button class="pd-side-rail" data-action="expandSide" type="button"></button>' +
			'<main class="pd-content"></main>' +
			'</div>' +
			'<footer class="pd-checkline"></footer>';
		this.registerDomEvent(this.rootEl, 'click', this.onClick);
		this.registerDomEvent(this.rootEl, 'input', this.onInput);
		this.registerDomEvent(this.rootEl, 'compositionend', this.onCompositionEnd as EventListener);
		// type=search 的清空路径（点原生 ×、按 Esc）派发 search 事件——它不冒泡、也不保证附带 input，
		// 委托在 rootEl 上收不到，q 残留成「输入框已空、筛选退不出」（0.9.22 Damien 实测）；直接在框上注册
		const searchEl = this.rootEl.querySelector('.pd-search') as HTMLElement | null;
		// 'search' 不在标准 HTMLElementEventMap 里，cast 过类型检查（运行时真实存在）
		if (searchEl) this.registerDomEvent(searchEl, 'search' as keyof HTMLElementEventMap, this.onCompositionEnd as EventListener);
		this.registerDomEvent(this.rootEl, 'change', this.onChange);
		this.registerDomEvent(this.rootEl, 'focusout', this.onFocusOut);
		this.registerDomEvent(this.rootEl, 'keydown', this.onKeydown);
		this.registerDomEvent(this.rootEl, 'dragstart', this.onDragStart as EventListener);
		this.registerDomEvent(this.rootEl, 'dragover', this.onDragOver as EventListener);
		this.registerDomEvent(this.rootEl, 'dragleave', this.onDragLeave as EventListener);
		this.registerDomEvent(this.rootEl, 'drop', this.onDrop as EventListener);
		this.registerDomEvent(this.rootEl, 'contextmenu', this.onContextMenu as EventListener);
		this.apply(this.host.snapshot);
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}

	apply(snapshot: Snapshot | null): void {
		this.rebuildGlobal(snapshot);
		this.render();
	}

	private rebuildGlobal(snapshot: Snapshot | null): void {
		const s = this.host.settings;
		this.global = snapshot
			? compute(snapshot.works, {
					today: new Date(),
					rootTags: s.rootTags,
					domainPaths: snapshot.domainPaths,
					sessions: snapshot.sessions,
					feishuSessions: snapshot.feishuSessions,
					ledgerState: snapshot.ledgerState,
					sharedAssistants: s.sharedAssistants ?? DEFAULT_SHARED_ASSISTANTS,
					remindAt: s.remindAt,
					hardCap: s.hardCap,
					staleDays: s.staleDays,
				})
			: null;
		this.globalBuiltAt = snapshot?.builtAt ?? 0;
	}

	private render(keepScroll = false): void {
		const root = this.rootEl;
		const content = root.querySelector('.pd-content') as HTMLElement;
		const top = content.scrollTop;
		const snap = this.host.snapshot;
		if (snap && this.globalBuiltAt !== snap.builtAt) this.rebuildGlobal(snap);
		const g = this.global;
		if (!g) {
			content.innerHTML = '<div class="pd-empty"><b>正在读取…</b><div class="pd-hint">库比较大时会慢一两秒。</div></div>';
			return;
		}
		// 智能体页保证有选中项（0.9.4：按智能体实例键，助手@设备）；0.9.12：清理后若原实例消失也落到现存实例
		if (this.ui.tab === 'assistant') {
			const shared = this.host.settings.sharedAssistants ?? DEFAULT_SHARED_ASSISTANTS;
			const keys = agentInstances(g.works, g.feishuSessions ?? [], this.ui.showClosed, shared).map(i => i.key);
			if (!this.ui.assistant || (this.ui.assistant !== ALL_ASSISTANTS && !keys.includes(this.ui.assistant))) {
				this.ui.assistant = keys[0] ?? null;
			}
		}
		this.html('.pd-tabs', T.tabsHtml(this.ui));
		const side = T.sideHtml(g, this.ui);
		this.html('.pd-side-slot', side);
		root.classList.toggle('pd-noside', !side);
		// 智能体页左栏只有一层（无分级），收窄（0.9.2：164px，完整显示 DeepSeekHarness）；主题域左栏保持原宽
		const tab = this.ui.tab;
		// 0.9.3：收起由独立按钮控制（与选中哪个域 / 智能体无关）
		const collapsed = !!side && T.sideCollapsed(this.ui);
		root.classList.toggle('pd-side-narrow', tab === 'assistant' && !!side && !collapsed);
		root.classList.toggle('pd-side-collapsed', collapsed);
		// 左栏收起后的窄提示条：竖排显示当前选中的范围（域全路径 / 智能体名），整条可点恢复左栏
		const rail = root.querySelector('.pd-side-rail') as HTMLElement | null;
		if (rail) {
			const label = T.sideRailLabel(this.ui);
			rail.innerHTML = collapsed ? `<span class="pd-rail-ico">›</span><span class="pd-rail-label">${T.escapeHtml(label)}</span>` : '';
			rail.title = collapsed ? `展开左栏（当前：${label}）` : '';
		}
		// 重绘保护：重写 innerHTML 前记住聚焦的输入控件，重写后把焦点与光标位置还回去（0.9.1）
		const restore = this.captureFocus(content);
		content.innerHTML = T.contentHtml(g, this.ui);
		restore();
		this.html('.pd-checkline', this.checklineHtml(g));
		if (keepScroll) content.scrollTop = top;
	}

	/** 记下主区内当前聚焦的表单控件（选择器 + 光标区间）；返回一个在重绘后恢复它的函数。 */
	private captureFocus(content: HTMLElement): () => void {
		const active = document.activeElement;
		if (
			!(active instanceof HTMLInputElement) &&
			!(active instanceof HTMLSelectElement) &&
			!(active instanceof HTMLTextAreaElement)
		) {
			return () => {};
		}
		if (!content.contains(active)) return () => {};
		const d = active.dataset;
		const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
		let sel: string | null = null;
		if (d.edit !== undefined && d.path !== undefined) sel = `[data-edit="${esc(d.edit)}"][data-path="${esc(d.path)}"]`;
		else if (d.task !== undefined && d.path !== undefined) sel = `input[data-task="${esc(d.task)}"][data-path="${esc(d.path)}"]`;
		if (!sel) return () => {};
		const start = active instanceof HTMLInputElement && active.type !== 'checkbox' && active.type !== 'date' ? active.selectionStart : null;
		const end = active instanceof HTMLInputElement && active.type !== 'checkbox' && active.type !== 'date' ? active.selectionEnd : null;
		const type = active.type;
		const path = active.dataset.path;
		const edit = active.dataset.edit;
		return () => {
			const next = content.querySelector(sel!) as HTMLElement | null;
			if (!next) return;
			// 只在同一个控件还在时恢复（例：日期输入期间重绘，不把焦点跳到别的元素）
			if (next instanceof HTMLInputElement && path !== undefined && edit !== undefined && (next.dataset.path !== path || next.dataset.edit !== edit)) return;
			next.focus();
			if (next instanceof HTMLInputElement && start !== null && end !== null && type !== 'date' && type !== 'checkbox') {
				try {
					next.setSelectionRange(start, end);
				} catch {
					/* 某些 input 类型不支持选区，忽略 */
				}
			}
		};
	}

	private checklineHtml(g: Computed): string {
		return (
			runChecks(g)
				.map(x => `<span class="${x.ok ? 'pd-ok' : 'pd-bad'}">${x.name}</span>`)
				.join('') + '<span class="pd-note">所有数字由文档字段实时派生</span>'
		);
	}

	private html(selector: string, value: string): void {
		const el = this.rootEl.querySelector(selector) as HTMLElement | null;
		if (el) el.innerHTML = value;
	}

	private go(patch: Partial<UiState>): void {
		this.history.push({ ...this.ui, collapsed: [...this.ui.collapsed] });
		if (this.history.length > 50) this.history.shift();
		this.ui = { ...this.ui, ...patch };
		this.render();
	}

	private back(): void {
		this.ui = this.history.pop() ?? { ...initialUi(), collapsed: this.ui.collapsed };
		this.render();
	}

	/** 分屏打开文档：已在某页签打开 → 跳转；未打开 → 分屏。 */
	private openNote(path: string): void {
		const lower = path.toLowerCase();
		const existing = this.app.workspace.getLeavesOfType('markdown').find(l => {
			const f = (l.view as { getFile?: () => { path: string } | null }).getFile?.();
			return f?.path.toLowerCase() === lower;
		});
		if (existing) {
			this.app.workspace.revealLeaf(existing);
			return;
		}
		const file = this.app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) {
			void this.app.workspace.getLeaf('split').openFile(file);
			return;
		}
		this.app.workspace.openLinkText(path, '', 'tab');
	}

	private onClick = (ev: MouseEvent): void => {
		const hit = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]');
		if (!hit || !this.rootEl.contains(hit)) return;
		const path = hit.dataset.path;
		switch (hit.dataset.action) {
			case 'tab': {
				const tab = (hit.dataset.tab as UiState['tab']) ?? 'focus';
				const g = this.global;
				// 智能体页：保留仍有效的选中项（含「全部智能体」），否则落到第一个智能体实例（0.9.2 / 0.9.4）
				const shared = this.host.settings.sharedAssistants ?? DEFAULT_SHARED_ASSISTANTS;
				const names =
					tab === 'assistant' && g ? agentInstances(g.works, g.feishuSessions ?? [], this.ui.showClosed, shared).map(i => i.key) : [];
				const keep =
					tab === 'assistant'
						? this.ui.assistant && (this.ui.assistant === ALL_ASSISTANTS || names.includes(this.ui.assistant))
							? this.ui.assistant
							: names[0] ?? null
						: this.ui.assistant;
				this.go({ tab, work: null, assistant: keep });
				break;
			}
			case 'scope':
				this.ui.scope = hit.dataset.scope === 'all' ? 'all' : 'high';
				this.render(true);
				break;
			case 'open':
				if (!path) break;
				if (ev.ctrlKey || ev.metaKey || ev.shiftKey) this.openNote(path);
				else this.go({ work: path });
				break;
			case 'note':
				ev.stopPropagation();
				if (path) this.openNote(path);
				break;
			case 'retireWork':
				// 0.9.11：清理已完成且 #Archive 的叶子工作；阻止外层行的 open 动作
				// 0.9.12：详情页清理后先定好跳转目标（依赖删除前的 parentPath），再写文档
				ev.stopPropagation();
				if (path) {
					const next = retireViewState(this.ui, this.history, path, this.global?.works ?? []);
					this.ui = next.ui;
					this.history = next.history;
					void this.host.retireWork(path).then(() => this.render());
				}
				break;
			case 'back':
				this.back();
				break;
			case 'assistant':
				// 只切换范围，不动左栏收起状态（0.9.3）
				this.ui.assistant = hit.dataset.assistant ?? null;
				this.render(true);
				break;
			case 'assistantAll':
				// 点「全部智能体」→ 主区列全部（按智能体分组）；不再联动收起左栏（0.9.3）
				this.ui.assistant = ALL_ASSISTANTS;
				this.ui.work = null;
				this.render(true);
				break;
			case 'toggleSide': {
				// 0.9.3：独立收起 / 展开按钮（主区右上）
				if (this.ui.tab === 'domain') this.ui.domainCollapsed = !this.ui.domainCollapsed;
				if (this.ui.tab === 'assistant') this.ui.assistantCollapsed = !this.ui.assistantCollapsed;
				this.render(true);
				break;
			}
			case 'expandSide':
				if (this.ui.tab === 'domain') this.ui.domainCollapsed = false;
				if (this.ui.tab === 'assistant') this.ui.assistantCollapsed = false;
				this.render(true);
				break;
			case 'node': {
				if (!path) break;
				this.ui.domain = path; // 只切换范围，不动左栏收起状态（0.9.3）
				this.ui.work = null;
				this.render(true);
				break;
			}
			case 'caret': {
				ev.stopPropagation();
				if (!path) break;
				const key = path.toLowerCase();
				const has = this.ui.collapsed.some(x => x.toLowerCase() === key);
				this.ui.collapsed = has ? this.ui.collapsed.filter(x => x.toLowerCase() !== key) : [...this.ui.collapsed, path];
				this.render(true);
				break;
			}
			case 'gfold': {
				// 组折叠（0.9.13）：主题域 / 智能体页的分组头 ▸，折叠记忆带页面前缀防跨页串
				ev.stopPropagation();
				const f = hit.dataset.fold;
				if (!f) break;
				this.ui.foldedGroups = this.ui.foldedGroups.includes(f) ? this.ui.foldedGroups.filter(x => x !== f) : [...this.ui.foldedGroups, f];
				this.render(true);
				break;
			}
			case 'makework':
				if (path) void this.host.makeWorkFromChild(path, hit.dataset.parent ?? '');
				break;
			case 'refresh':
				ev.stopPropagation();
				void this.host.refreshNow();
				break;
			case 'settings':
				this.host.openSettings();
				break;
		}
	};

	private onInput = (ev: Event): void => {
		// 输入法组词中途不重画，避免打断拼音；上屏最终文本随 compositionend 送达（0.8.2 经验）
		if ((ev as InputEvent).isComposing) return;
		this.applySearch(ev);
	};

	private onCompositionEnd = (ev: Event): void => {
		this.applySearch(ev);
	};

	private applySearch(ev: Event): void {
		const input = ev.target as HTMLInputElement;
		if (!input.hasClass('pd-search')) return;
		this.ui.q = input.value.trim();
		this.render(true);
	}

	private onChange = (ev: Event): void => {
		const el = ev.target as HTMLInputElement | HTMLSelectElement;
		const ds = (el as HTMLElement).dataset;
		if (ds?.action === 'toggleClosed') {
			this.ui.showClosed = (el as HTMLInputElement).checked;
			this.render(true);
			return;
		}
		if (ds?.action === 'sort') {
			this.ui.sort = el.value === 'priority' ? 'priority' : 'name';
			this.render(true);
			return;
		}
		if (ds?.task !== undefined && ds.path) {
			void this.host.toggleChecklist(ds.path, Number(ds.task));
			return;
		}
		if (!ds?.edit || !ds.path) return;
		const p = ds.path;
		if (ds.edit === 'status') void this.host.patchWork(p, { status: el.value as StatusName });
		else if (ds.edit === 'priority') void this.host.patchWork(p, { priority: el.value ? (el.value as PriorityName) : null });
		else if (ds.edit === 'domain') void this.host.patchWork(p, { domain: el.value || null });
		else if (ds.edit === 'parent') void this.host.patchWork(p, { parent: el.value || null });
		else if (ds.edit === 'next') void this.host.patchWork(p, { next: el.value.trim() });
		// review（下次回顾）不在这里提交：日期分段输入中途会触发 change（残值如 0002-12-02），
		// 0.9.1 起改为编辑结束（失焦 / 回车）才校验并写回，见 commitReview。
	};

	/** 日期输入失焦（编辑结束）：校验年份 2000–2100，合法才写回；非法回退显示、不写文档。 */
	private onFocusOut = (ev: FocusEvent): void => {
		const el = ev.target;
		if (!(el instanceof HTMLInputElement)) return;
		if (el.dataset.edit !== 'review' || !el.dataset.path) return;
		this.commitReview(el, el.dataset.path);
	};

	private commitReview(el: HTMLInputElement, path: string): void {
		const w = this.host.snapshot?.works.find(x => x.path === path);
		const before = w?.review ? formatDate(w.review) : '';
		const raw = el.value;
		if (raw === before) return;
		const parsed = parseReviewInput(raw);
		if (!parsed.ok) {
			new Notice(`ProgressDeck：回顾日期年份需在 ${REVIEW_YEAR_MIN}–${REVIEW_YEAR_MAX} 之间，未保存`);
			el.value = before;
			return;
		}
		void this.host.patchWork(path, { review: parsed.value });
	}

	private onKeydown = (ev: KeyboardEvent): void => {
		const target = ev.target;
		if (ev.key === 'Enter' && target instanceof HTMLInputElement && target.dataset.edit === 'review') {
			ev.preventDefault();
			target.blur(); // 失焦即提交（见 onFocusOut）
			return;
		}
		if (ev.key === 'Escape' && !(target instanceof HTMLInputElement) && !(target instanceof HTMLSelectElement)) {
			if (this.ui.work) this.back();
		}
	};

	/* ---------- 拖放：域树归域（0.7）+ 智能体页拖入项目组写台账（0.9.23） ---------- */

	private onDragStart = (ev: DragEvent): void => {
		const hit = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[draggable][data-path]');
		if (!hit || !ev.dataTransfer) return;
		ev.dataTransfer.setData('text/pd-path', hit.dataset.path!);
		ev.dataTransfer.effectAllowed = 'move';
	};

	private setDropHover(el: HTMLElement): void {
		if (this.dropHover !== el) {
			this.dropHover?.removeClass('pd-drop-hover');
			el.addClass('pd-drop-hover');
			this.dropHover = el;
		}
	}

	private onDragOver = (ev: DragEvent): void => {
		if (!ev.dataTransfer?.types.includes('text/pd-path')) return;
		const node = (ev.target as HTMLElement | null)?.closest<HTMLElement>('.pd-tnode[data-action="node"]');
		if (node && node.dataset.path !== 'ALL') {
			ev.preventDefault();
			ev.dataTransfer.dropEffect = 'move';
			this.setDropHover(node);
			return;
		}
		// 智能体页「智能体项目」组容器（0.9.23）：整组是落点（含组内行），拖入即写台账
		const grp = (ev.target as HTMLElement | null)?.closest<HTMLElement>('.pd-group[data-project]');
		if (grp) {
			ev.preventDefault();
			ev.dataTransfer.dropEffect = 'move';
			this.setDropHover(grp);
		}
	};

	private onDragLeave = (ev: DragEvent): void => {
		const el = (ev.target as HTMLElement | null)?.closest<HTMLElement>('.pd-tnode[data-action="node"], .pd-group[data-project]');
		if (el?.hasClass('pd-drop-hover') && !el.contains(ev.relatedTarget as Node)) {
			el.removeClass('pd-drop-hover');
			if (this.dropHover === el) this.dropHover = null;
		}
	};

	private onDrop = (ev: DragEvent): void => {
		const el = (ev.target as HTMLElement | null)?.closest<HTMLElement>('.pd-tnode[data-action="node"], .pd-group[data-project]');
		if (!el) return;
		ev.preventDefault();
		el.removeClass('pd-drop-hover');
		this.dropHover = null;
		const path = ev.dataTransfer?.getData('text/pd-path');
		if (!path) return;
		if (el.dataset.project !== undefined) {
			void this.dropToProject(path, el.dataset.project);
			return;
		}
		const target = el.dataset.path ?? '';
		if (target === 'ALL') return;
		void this.host.patchWork(path, { domain: target === '__unfiled__' ? null : target });
	};

	/**
	 * 拖入「智能体项目」组（0.9.23，PD 首个台账写通道）：收集该工作在当前实例下的自锚台账行
	 * （跳过分工总览行与无记录 id 的行），逐行 +record-upsert 写「智能体项目」；空串 = 清空（「未登记」组）。
	 * 同组拖放无事发生；成功行 host 已就地写进缓存，这里只管重画与可撤销 Notice。
	 */
	private async dropToProject(path: string, target: string): Promise<void> {
		const g = this.global;
		const w = g?.works.find(x => x.path === path);
		if (!w) return;
		const snap = this.host.snapshot;
		const feishu = snap?.feishuSessions ?? [];
		if (!feishu.length) {
			new Notice('ProgressDeck：台账没有会话数据（未配置或读取失败），无法改智能体项目', 6000);
			return;
		}
		// 项目组只在单实例页渲染（「全部智能体」页没有 data-project），inst 理论上必在
		const inst = this.ui.assistant;
		if (!inst || inst === ALL_ASSISTANTS) return;
		const shared = this.host.settings.sharedAssistants ?? DEFAULT_SHARED_ASSISTANTS;
		const rows = projectWritableRows(w, inst, feishu, shared);
		if (!rows.length) {
			// 区分两种无处可写：压根没登记台账行 / 行还没带回记录 id（旧缓存）
			const anchored = feishu.some(s => (s.anchorPath ?? '').toLowerCase() === w.path.toLowerCase());
			new Notice(anchored ? `ProgressDeck：「${w.title}」的台账行缺少记录 id，点顶栏「刷新」后重试` : `ProgressDeck：「${w.title}」没有登记台账行，无处可写`, 6000);
			return;
		}
		const current = workAssistantMeta(w, inst, feishu, shared).project ?? '';
		if (target === current) return;
		const label = target || '未登记';
		const results = await this.host.writeLedgerProject(rows.map(r => ({ recordId: r.recordId!, value: target })));
		this.render(); // 成功行已就地进缓存，重画即反映新分组（不改 builtAt 也不影响：引用同一批对象）
		const okN = results.filter(r => r.ok).length;
		const failN = results.length - okN;
		if (!okN) {
			new Notice(`ProgressDeck：写台账失败（${failN} 行）——${results.find(r => !r.ok)?.error ?? '未知错误'}`.slice(0, 200), 10000);
			return;
		}
		// 撤销快照 = 各行改前值（原本无项目则写空），8 秒内有效——沿用 domainUndoNotice 的整组恢复口径
		const undoUpdates = rows.map(r => ({ recordId: r.recordId!, value: r.project ?? '' }));
		const frag = document.createDocumentFragment();
		frag.appendChild(
			document.createTextNode(
				failN ? `${okN} 行已写入、${failN} 行失败：「${w.title}」→ ${label}　` : `已把「${w.title}」移到「${label}」（${okN} 行台账）　`,
			),
		);
		const btn = frag.appendChild(document.createElement('button'));
		btn.textContent = '撤销';
		btn.addEventListener('click', () => {
			notice.hide();
			void this.host.writeLedgerProject(undoUpdates).then(rs => {
				this.render();
				const bad = rs.filter(r => !r.ok).length;
				new Notice(bad ? `ProgressDeck：撤销「${w.title}」时 ${bad} 行失败，可在飞书核对` : `ProgressDeck：已撤销「${w.title}」的项目改动`, 3000);
			});
		});
		const notice = new Notice(frag, 8000);
	}

	/** 域节点右键：重命名 / 新建子域（左栏域树节点 + 主题域页主区分组头，0.9.24 起两处入口共用）。 */
	private onContextMenu = (ev: MouseEvent): void => {
		const hit = (ev.target as HTMLElement | null)?.closest<HTMLElement>('.pd-tnode[data-action="node"], .pd-dhead[data-domain]');
		if (!hit) return;
		// 域树节点用 data-path（原大小写）；分组头用 data-domain（组内工作的原 domain 值）；空串 = 未归域，不出菜单
		const path = hit.dataset.path ?? hit.dataset.domain ?? '';
		if (!path || path === 'ALL' || path === '__unfiled__') return;
		ev.preventDefault();
		const label = hit.querySelector('.pd-tname')?.textContent ?? hit.querySelector('span')?.textContent ?? path;
		const menu = new Menu();
		menu.addItem(item =>
			item
				.setTitle(`重命名「${label}」`)
				.setIcon('pencil')
				.onClick(() => new RenameModal(this.app, path, leaf => void this.host.renameDomain(path, leaf)).open()),
		);
		menu.addItem(item =>
			item
				.setTitle(`新建子域（在「${label}」下）`)
				.setIcon('plus')
				.onClick(() => {
					const pathLower = path.toLowerCase();
					const candidates = (this.global?.works ?? [])
						.filter(w => {
							const d = (w.domain ?? '').toLowerCase();
							return d === '' || d === pathLower || d.startsWith(pathLower + '/');
						})
						.map(w => ({ path: w.path, title: w.title, domain: w.domain }));
					new NewSubDomainModal(this.app, path, candidates, (name, paths) => void this.host.createSubDomain(path, name, paths)).open();
				}),
		);
		menu.showAtMouseEvent(ev);
	};
}

/* ---------- 弹窗（沿用 0.7 / 0.8） ---------- */

class NewChildWorkModal extends Modal {
	private inputEl!: HTMLInputElement;
	constructor(app: App, private parentTitle: string, private onSubmit: (title: string) => void) {
		super(app);
	}
	onOpen(): void {
		this.contentEl.addClass('pd-rename-modal');
		this.contentEl.createEl('h3', { text: `在「${this.parentTitle}」下新建子工作` });
		this.inputEl = this.contentEl.createEl('input', { type: 'text', placeholder: '子工作名（即新文档的标题）' });
		this.contentEl.createEl('p', {
			cls: 'pd-rename-hint',
			text: '将在父工作同目录创建文档，自动立为工作：status 进行、domain 继承父、parent 指向父。',
		});
		const buttons = this.contentEl.createDiv({ cls: 'pd-modal-buttons' });
		buttons.createEl('button', { text: '创建', cls: 'mod-cta' }).addEventListener('click', () => this.submit());
		buttons.createEl('button', { text: '取消' }).addEventListener('click', () => this.close());
	}
	private submit(): void {
		const name = this.inputEl.value.trim();
		if (!name) return;
		this.close();
		this.onSubmit(name);
	}
}

class NewSubDomainModal extends Modal {
	private inputEl!: HTMLInputElement;
	private checked: string[] = [];
	constructor(
		app: App,
		private parentPath: string,
		private candidates: { path: string; title: string; domain: string | null }[] | null,
		private onSubmit: (name: string, workPaths: string[]) => void,
	) {
		super(app);
	}
	onOpen(): void {
		this.contentEl.addClass('pd-rename-modal');
		this.contentEl.createEl('h3', { text: `在「${this.parentPath}」下新建子域` });
		this.inputEl = this.contentEl.createEl('input', { type: 'text', placeholder: '子域名（可含 / 再往下分层）' });
		this.contentEl.createEl('p', { cls: 'pd-rename-hint', text: `完整路径将变为：${this.parentPath} / 〔你输入的名字〕` });
		if (this.candidates && this.candidates.length) {
			this.contentEl.createEl('p', { cls: 'pd-rename-hint', text: '勾选要移入这个子域的工作；不选也能建，分支会在有工作挂入后显示：' });
			const list = this.contentEl.createDiv({ cls: 'pd-newsub-list' });
			for (const w of this.candidates) {
				const label = list.createEl('label', { cls: 'pd-newsub-item' });
				const cb = label.createEl('input', { type: 'checkbox' });
				cb.addEventListener('change', () => {
					if (cb.checked) this.checked.push(w.path);
					else this.checked = this.checked.filter(x => x !== w.path);
				});
				label.createSpan({
					text: w.domain && w.domain.toLowerCase() !== this.parentPath.toLowerCase() ? `${w.title}（现 ${w.domain}）` : w.title,
				});
			}
		} else if (this.candidates) {
			this.contentEl.createEl('p', { cls: 'pd-rename-hint', text: '当前没有可移入的工作。' });
		} else {
			this.contentEl.createEl('p', { cls: 'pd-rename-hint', text: '确认后会把这篇工作的 domain 写为该路径，树上立即长出分支。' });
		}
		const buttons = this.contentEl.createDiv({ cls: 'pd-rename-buttons' });
		buttons.createEl('button', { text: '新建', cls: 'mod-cta' }).addEventListener('click', () => this.submit());
		buttons.createEl('button', { text: '取消' }).addEventListener('click', () => this.close());
		this.inputEl.addEventListener('keydown', ev => {
			if (ev.key === 'Enter') this.submit();
		});
		this.inputEl.focus();
	}
	private submit(): void {
		const name = this.inputEl.value.trim().replace(/^#/, '');
		if (!name) return;
		this.close();
		this.onSubmit(name, this.checked);
	}
	onClose(): void {
		this.contentEl.empty();
	}
}

class RenameModal extends Modal {
	private inputEl!: HTMLInputElement;
	constructor(app: App, private nodePath: string, private onSubmit: (leaf: string) => void) {
		super(app);
	}
	onOpen(): void {
		const leaf = this.nodePath.split('/').pop() ?? this.nodePath;
		const parent = this.nodePath.includes('/') ? this.nodePath.slice(0, this.nodePath.lastIndexOf('/')) : null;
		this.contentEl.addClass('pd-rename-modal');
		this.contentEl.createEl('h3', { text: `重命名域「${this.nodePath}」` });
		this.inputEl = this.contentEl.createEl('input', {
			type: 'text',
			value: leaf,
			placeholder: '新名字（可含 /，表示同时挂到更深一层）',
		});
		this.contentEl.createEl('p', {
			cls: 'pd-rename-hint',
			text: `完整路径将变为：${parent ? parent + ' / ' : ''}〔你输入的名字〕；该分支下所有文档的 domain 会批量改写，可撤销。`,
		});
		const buttons = this.contentEl.createDiv({ cls: 'pd-rename-buttons' });
		buttons.createEl('button', { text: '重命名', cls: 'mod-cta' }).addEventListener('click', () => this.submit());
		buttons.createEl('button', { text: '取消' }).addEventListener('click', () => this.close());
		this.inputEl.addEventListener('keydown', ev => {
			if (ev.key === 'Enter') this.submit();
		});
		this.inputEl.select();
	}
	private submit(): void {
		const name = this.inputEl.value.trim();
		if (!name) return;
		this.close();
		this.onSubmit(name);
	}
	onClose(): void {
		this.contentEl.empty();
	}
}
