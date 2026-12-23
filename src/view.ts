/**
 * ProgressDeck 的主视图：一个可以停靠在主区或侧栏的页签。
 * 只负责界面状态和点击；所有数字由 model 算，所有 HTML 由 templates 生成。
 */
import { App, ItemView, Menu, Modal, TFile, WorkspaceLeaf } from 'obsidian';
import { Computed, compute, inDomain, NO_ASSISTANT, PriorityName, Settings, Snapshot, StatusName, Work } from './model';
import { initialUi, UiState } from './templates';
import * as T from './templates';

/** 视图需要插件提供的东西 */
export interface ViewHost {
	settings: Settings;
	snapshot: Snapshot | null;
	scheduleRefresh(): void;
	openSettings(): void;
	/** 字段级修改：写回工作文档的属性；域变更带撤销提示 */
	patchWork(
		path: string,
		patch: Partial<{ status: StatusName; priority: PriorityName; next: string; review: string | null; domain: string | null; parent: string | null }>,
	): Promise<void>;
	/** 重命名域：批量改写该分支下所有文档的 domain 前缀；根节点同步设置；带撤销提示 */
	renameDomain(oldPath: string, newLeaf: string): Promise<void>;
	/** 新建子域：登记 parentPath/name 路径，并把勾选的工作批量移进去；带撤销提示 */
	createSubDomain(parentPath: string, name: string, workPaths: readonly string[]): Promise<void>;
	/** 新建子工作：在父工作同目录创建文档并立为工作（status/domain 继承父 + parent 双链） */
	createChildWork(parentPath: string, title: string): Promise<void>;
	/** 把父工作卡里的纯子文档立为工作：补 status/domain（继承父），parent 已由文档自带 */
	makeWorkFromChild(childPath: string, parentPath: string): Promise<void>;
	/** 手动刷新：立即重读库内文档与外部会话源（绕过飞书缓存） */
	refreshNow(): Promise<void>;
}

export class ProgressDeckView extends ItemView {
	static readonly VIEW_TYPE = 'progressdeck-console';
	static readonly ICON = 'layout-dashboard';

	private ui: UiState = initialUi();
	private history: UiState[] = [];
	private global: Computed | null = null;
	/** global 对应的插件快照 builtAt；render 时落后即自愈重建（0.7.9：修复错过 apply 广播的视图停在旧数据/空数据） */
	private globalBuiltAt = 0;
	private rootEl!: HTMLElement;
	// 窄屏时右栏/左栏藏起，用这两个开关把对应栏变成浮层（不属于历史栈）
	private ctxOpen = false;
	private domOpen = false;
	// 拖放归域时当前高亮的落点节点
	private dropHover: HTMLElement | null = null;
	// 工作列表里被折叠的域分组（组名），会话内记忆
	private foldedGroups = new Set<string>();
	// 树形列表里被收起的父工作（路径），会话内记忆
	private tfolded = new Set<string>();
	// 工作列表排序方式，会话内记忆
	private sortMode: 'default' | 'name' | 'priority' = 'default';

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
			'<div class="pd-brand">ProgressDeck<small class="pd-brand-stats"></small></div>' +
			'<nav class="pd-tabs"></nav>' +
			'<div class="pd-actions">' +
			'<button class="pd-btn pd-toggle-dom" data-action="toggle-dom" title="域树（窄屏时点这里）">域</button>' +
			'<button class="pd-btn pd-toggle-ctx" data-action="toggle-ctx" title="语境：今天 / 待回顾 / 静默 / 最近动静（窄屏时点这里）">语境</button>' +
			'<button class="pd-btn" data-action="refresh" title="立即重读库内文档与外部会话源（goal-guard / 飞书台账）">刷新</button>' +
			'<button class="pd-btn" data-action="settings" title="打开 ProgressDeck 设置">设置</button>' +
			'</div>' +
			'</header>' +
			'<div class="pd-banner-slot"></div>' +
			'<main class="pd-layout">' +
			'<aside class="pd-side pd-assist"></aside>' +
			'<aside class="pd-side pd-domains">' +
			'<div class="pd-classify-slot"></div>' +
			'<div class="pd-side-title">域 <b class="pd-domain-count"></b></div>' +
			'<div class="pd-domain-hint"></div>' +
			'<nav class="pd-tree-slot" aria-label="域树"></nav>' +
			'</aside>' +
			'<section class="pd-content"></section>' +
			'<aside class="pd-side pd-context"></aside>' +
			'</main>' +
			'<footer class="pd-checkline"></footer>';
		this.registerDomEvent(this.rootEl, 'click', this.onClick);
		this.registerDomEvent(this.rootEl, 'input', this.onInput);
		this.registerDomEvent(this.rootEl, 'compositionend', this.onCompositionEnd as EventListener);
		this.registerDomEvent(this.rootEl, 'change', this.onChange);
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

	/** 插件每读完一轮数据、或设置变了，就调这里。 */
	apply(snapshot: Snapshot | null): void {
		this.rebuildGlobal(snapshot);
		this.render();
	}

	/** 用插件快照重建视图的 compute 缓存（apply 广播与 render 自愈共用，0.7.9）。 */
	private rebuildGlobal(snapshot: Snapshot | null): void {
		const s = this.host.settings;
		this.global = snapshot
			? compute(snapshot.works, {
					today: new Date(),
					rootTags: s.rootTags,
					domainPaths: snapshot.domainPaths,
					sessions: snapshot.sessions,
					feishuSessions: snapshot.feishuSessions,
					remindAt: s.remindAt,
					hardCap: s.hardCap,
					staleDays: s.staleDays,
				})
			: null;
		this.globalBuiltAt = snapshot?.builtAt ?? 0;
	}

	/**
	 * 重画主区。keepScroll 保持滚动位置；keepSearch 是搜索时留住的输入框，
	 * 换回原来那个元素，光标和正在输的内容就不会被打断。
	 */
	private render(keepScroll = false, keepSearch?: HTMLInputElement): void {
		const root = this.rootEl;
		const content = root.querySelector('.pd-content') as HTMLElement;
		const top = content.scrollTop;
		// 自愈（0.7.9）：新建视图错过 apply 广播、或快照已更新而缓存落后时，直接从 host 快照重建
		const snap = this.host.snapshot;
		if (snap && this.globalBuiltAt !== snap.builtAt) this.rebuildGlobal(snap);
		const g = this.global;
		if (!g) {
			content.innerHTML = '<div class="pd-empty"><b>正在读取…</b>库比较大时会慢一两秒。</div>';
			return;
		}
		const scoped = compute(this.scopedWorks(g), g.opts);
		// 按助手分类时，域树用「该助手子集」的树（不受域筛选影响，与按域模式的树同级）；其余口径随域筛选
		const treeSrc = this.ui.classify === 'assistant' && this.ui.assistant ? compute(this.assistantWorks(g), g.opts) : g;
		// 顶部计数与状态页签跟随域筛选（选域后显示该域的数字）；语境/横幅/底部校验保持全库口径
		this.text('.pd-brand-stats', T.brandStatsHtml(scoped));
		this.html('.pd-tabs', T.tabsHtml(scoped, this.ui));
		this.text('.pd-domain-count', T.domainCountHtml(g));
		this.html('.pd-domain-hint', T.domainHintHtml(g));
		this.html('.pd-tree-slot', T.treeHtml(treeSrc, this.ui));
		this.html('.pd-classify-slot', T.classifySwitchHtml(this.ui));
		this.html('.pd-assist', this.ui.classify === 'assistant' ? T.assistantBarHtml(g, this.ui) : '');
		this.html('.pd-context', T.contextHtml(g));
		this.html('.pd-banner-slot', T.bannerHtml(g));
		this.html('.pd-checkline', T.checklineHtml(g));
		const keepFocus = !!keepSearch && keepSearch.ownerDocument.activeElement === keepSearch;
		content.innerHTML = T.contentHtml(g, scoped, this.ui, this.foldedGroups, this.sortMode, this.tfolded);
		root.classList.toggle('pd-ctx-open', this.ctxOpen);
		root.classList.toggle('pd-dom-open', this.domOpen);
		root.classList.toggle('pd-asm', this.ui.classify === 'assistant');
		if (keepSearch) {
			content.querySelector('.pd-search')?.replaceWith(keepSearch);
			// 换出去的那一下焦点会丢，换回来后补上
			if (keepFocus) keepSearch.focus({ preventScroll: true });
		}
		if (keepScroll) content.scrollTop = top;
	}

	/** 当前主区列表的工作集合（0.8.0）：按助手分类时先按所选助手过滤（并集口径），再叠域筛选。 */
	private scopedWorks(g: Computed): Work[] {
		const base = this.ui.classify === 'assistant' && this.ui.assistant ? this.assistantWorks(g) : g.works;
		return base.filter(w => inDomain(w, this.ui.domain));
	}

	/** 所选助手的工作集合（0.8.0）：NO_ASSISTANT = 无会话组。 */
	private assistantWorks(g: Computed): Work[] {
		if (this.ui.assistant === NO_ASSISTANT) return g.noneAssistant;
		return g.byAssistant.get(this.ui.assistant ?? '') ?? g.works;
	}

	private text(selector: string, value: string): void {
		(this.rootEl.querySelector(selector) as HTMLElement).textContent = value;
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

	private openNote(path: string): void {
		// 已在某页签打开 → 直接跳到那个页签，不再新开（0.7.4）；
		// 未打开 → 分屏打开（0.7.7 Damien 定：默认分屏，工作台不被替换）；找不到文件才退回普通新页签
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
			case 'tab':
				// 回工作列表首页：同时退出关注子列表（0.8.1 修 0.8.0 漏清 focus——关注视图下点这个页签没反应）
				this.go({ view: 'dashboard', status: null, work: null, focus: null });
				break;
			case 'status':
				this.go({ view: 'status', status: hit.dataset.status ?? null, work: null });
				break;
			case 'open':
				if (!path) break;
				if (ev.ctrlKey || ev.metaKey || ev.shiftKey) this.openNote(path);
				else this.go({ view: 'work', work: path, status: null });
				break;
			case 'note':
				ev.stopPropagation();
				if (path) this.openNote(path);
				break;
			case 'makework':
				if (!path) break;
				void this.host.makeWorkFromChild(path, hit.dataset.parent ?? '');
				break;
			case 'tfold': {
				const f = hit.dataset.fold;
				if (!f) break;
				if (this.tfolded.has(f)) this.tfolded.delete(f);
				else this.tfolded.add(f);
				this.render(true);
				break;
			}
			case 'newkid':
				if (!path) break;
				new NewChildWorkModal(this.app, this.host.snapshot?.works.find(x => x.path === path)?.title ?? '', name =>
					void this.host.createChildWork(path, name),
				).open();
				break;
			case 'back':
				this.back();
				break;
			case 'node': {
				// 详情页不随域筛选变化：在详情页上点域 = 退回工作列表看这个域，只换筛选的话主区毫无反应
				const domain = path ?? 'ALL';
				if (this.domOpen) this.domOpen = false; // 浮层里选完就收起
				// 未归域页面默认按名称排序（0.7.9 Damien 定）：切进未归域时「按域」自动换成「按名称」，下拉所见即所得
				if (domain === 'NONE' && this.sortMode === 'default') this.sortMode = 'name';
				if (this.ui.view === 'work') this.go({ view: 'dashboard', status: null, work: null, domain, q: '' });
				else {
					this.ui.domain = domain;
					this.ui.q = '';
					this.render();
				}
				break;
			}
			case 'toggle-ctx':
				this.ctxOpen = !this.ctxOpen;
				this.render();
				break;
			case 'toggle-dom':
				this.domOpen = !this.domOpen;
				this.render();
				break;
			case 'caret': {
				const p = hit.dataset.path;
				if (!p) break;
				const collapsed = this.ui.collapsed.includes(p)
					? this.ui.collapsed.filter(x => x !== p)
					: [...this.ui.collapsed, p];
				this.ui.collapsed = collapsed;
				this.render(true);
				break;
			}
			case 'clear-filter':
				this.ui.domain = 'ALL';
				this.render();
				break;
			case 'clear-search':
				this.ui.q = '';
				this.render();
				break;
			case 'clear-review':
				ev.stopPropagation();
				if (path) void this.host.patchWork(path, { review: null });
				break;
			case 'refresh':
				ev.stopPropagation();
				void this.host.refreshNow();
				break;
			case 'classify': {
				// 左栏分类方式切换（0.8.0）：按域 = 现状；按助手 = 首次进入自动选第一个助手（Damien 定）
				const cls = hit.dataset.classify === 'assistant' ? 'assistant' : 'domain';
				if (cls === 'assistant' && !this.ui.assistant) {
					const first = this.global?.byAssistant.keys().next().value as string | undefined;
					this.go({ classify: 'assistant', assistant: first ?? NO_ASSISTANT, work: null, ...(this.ui.view === 'work' ? { view: 'dashboard', status: null } : {}) });
				} else {
					this.go({ classify: cls, work: null, ...(this.ui.view === 'work' ? { view: 'dashboard', status: null } : {}) });
				}
				break;
			}
			case 'assistant': {
				// 助手标签点击（0.8.0）：切助手 → 域树换成该助手下的域；详情页上点助手 = 退回工作列表
				const a = hit.dataset.assistant ?? NO_ASSISTANT;
				if (this.domOpen) this.domOpen = false; // 浮层里选完就收起
				if (this.ui.view === 'work') this.go({ classify: 'assistant', assistant: a, view: 'dashboard', status: null, work: null });
				else {
					this.ui.assistant = a;
					this.render();
				}
				break;
			}
			case 'focus':
				// 提醒线点击（0.8.0 B 案）：主区切到对应关注子列表
				this.go({ focus: (hit.dataset.focus as 'due' | 'stale' | 'gap' | undefined) ?? null, view: 'dashboard', status: null, work: null });
				break;
			case 'clear-focus':
				this.go({ focus: null });
				break;
			case 'gfold': {
				const name = hit.dataset.fold;
				if (!name) break;
				if (this.foldedGroups.has(name)) this.foldedGroups.delete(name);
				else this.foldedGroups.add(name);
				this.render(true);
				break;
			}
			case 'settings':
				this.host.openSettings();
				break;
		}
	};

	private onInput = (ev: Event): void => {
		// 输入法还在组词时不重画，否则拼音还没上屏就被打断；
		// 上屏的最终文本随 compositionend 送达（macOS 输入法在 compositionend 后不再补发 input，
		// 只监听 input 会让中文与输入法上屏的英文全部丢失——0.8.2 修「只有数字能搜到」）
		if ((ev as InputEvent).isComposing) return;
		this.applySearch(ev);
	};

	private onCompositionEnd = (ev: Event): void => {
		this.applySearch(ev);
	};

	private applySearch(ev: Event): void {
		const input = ev.target as HTMLInputElement;
		if (!input.hasClass('pd-search') || !this.global) return;
		this.ui.q = input.value.trim();
		this.render(true, input);
	}

	/** 详情页的下拉与输入框：值一改就写回文档属性。 */
	private onChange = (ev: Event): void => {
		const el = ev.target as HTMLElement & { value: string };
		if (el.hasClass('pd-sort')) {
			this.sortMode = el.value as 'default' | 'name' | 'priority';
			this.render(true);
			return;
		}
		const path = el.dataset?.path;
		if (!path) return;
		if (el.hasClass('pd-edit-status')) {
			void this.host.patchWork(path, { status: el.value as StatusName });
		} else if (el.hasClass('pd-edit-pri')) {
			void this.host.patchWork(path, { priority: el.value as PriorityName });
		} else if (el.hasClass('pd-edit-domain')) {
			const sel = el as unknown as HTMLSelectElement;
			if (sel.value === '__pdnew__') {
				// 占位选项：回退显示值，弹「新建子域」窗口
				const prev = sel.dataset.prev ?? '';
				sel.value = prev;
				if (!prev) return;
				new NewSubDomainModal(this.app, prev, null, name => void this.host.createSubDomain(prev, name, [path])).open();
				return;
			}
			sel.dataset.prev = sel.value;
			void this.host.patchWork(path, { domain: sel.value || null });
		} else if (el.hasClass('pd-edit-parent')) {
			const sel = el as unknown as HTMLSelectElement;
			const v = sel.value;
			const title = v ? this.host.snapshot?.works.find(x => x.path === v)?.title : null;
			void this.host.patchWork(path, { parent: v && title ? `[[${title}]]` : null });
		} else if (el.hasClass('pd-next-input')) {
			void this.host.patchWork(path, { next: el.value.trim() });
		} else if (el.hasClass('pd-review-input')) {
			void this.host.patchWork(path, { review: el.value || null });
		}
	};

	/** 域树拖放归域：拖工作行 → 落到域节点。「全部工作」不接受投放；「未归域」= 清空归属。 */
	private onDragStart = (ev: DragEvent): void => {
		const hit = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[draggable][data-path]');
		if (!hit || !ev.dataTransfer) return;
		ev.dataTransfer.setData('text/pd-path', hit.dataset.path!);
		ev.dataTransfer.effectAllowed = 'move';
	};

	private onDragOver = (ev: DragEvent): void => {
		const node = (ev.target as HTMLElement | null)?.closest<HTMLElement>('.pd-tnode[data-action="node"]');
		if (!node || node.dataset.path === 'ALL' || !ev.dataTransfer?.types.includes('text/pd-path')) return;
		ev.preventDefault();
		ev.dataTransfer.dropEffect = 'move';
		if (this.dropHover !== node) {
			this.dropHover?.removeClass('pd-drop-hover');
			node.addClass('pd-drop-hover');
			this.dropHover = node;
		}
	};

	private onDragLeave = (ev: DragEvent): void => {
		const node = (ev.target as HTMLElement | null)?.closest<HTMLElement>('.pd-tnode[data-action="node"]');
		if (node?.hasClass('pd-drop-hover') && !node.contains(ev.relatedTarget as Node)) {
			node.removeClass('pd-drop-hover');
			if (this.dropHover === node) this.dropHover = null;
		}
	};

	private onDrop = (ev: DragEvent): void => {
		const node = (ev.target as HTMLElement | null)?.closest<HTMLElement>('.pd-tnode[data-action="node"]');
		if (!node) return;
		ev.preventDefault();
		node.removeClass('pd-drop-hover');
		this.dropHover = null;
		const path = ev.dataTransfer?.getData('text/pd-path');
		if (!path || node.dataset.path === 'ALL') return;
		void this.host.patchWork(path, { domain: node.dataset.path === 'NONE' ? null : node.dataset.path! });
	};

	/** 域树节点右键：重命名（批量改写该分支下文档的 domain 前缀）。 */
	private onContextMenu = (ev: MouseEvent): void => {
		const node = (ev.target as HTMLElement | null)?.closest<HTMLElement>('.pd-tnode[data-action="node"]');
		if (!node) return;
		const path = node.dataset.path;
		if (!path || path === 'ALL' || path === 'NONE') return;
		ev.preventDefault();
		const label = node.querySelector('.pd-tname')?.textContent ?? path;
		const menu = new Menu();
		menu.addItem(item =>
			item
				.setTitle(`重命名「${label}」`)
				.setIcon('pencil')
				.onClick(() => {
					new RenameModal(this.app, path, leaf => void this.host.renameDomain(path, leaf)).open();
				}),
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
					new NewSubDomainModal(this.app, path, candidates, (name, paths) =>
						void this.host.createSubDomain(path, name, paths),
					).open();
				}),
		);
		menu.showAtMouseEvent(ev);
	};

	private onKeydown = (ev: KeyboardEvent): void => {
		const target = ev.target as HTMLElement;
		if (ev.key === 'Escape' && !(target instanceof HTMLInputElement)) {
			if (this.ctxOpen || this.domOpen) {
				this.ctxOpen = false;
				this.domOpen = false;
				this.render();
				return;
			}
			if (this.ui.view !== 'dashboard') this.back();
			else if (this.ui.focus) this.go({ focus: null }); // 关注子列表先退回工作列表
			return;
		}
		// 用键盘操作 role=button 的行
		if ((ev.key === 'Enter' || ev.key === ' ') && target?.dataset?.action && target.getAttribute('role') === 'button') {
			ev.preventDefault();
			target.click();
		}
	};
}

/** 新建子域弹窗：输入子域名；candidates 为可勾选移入的工作（null = 只输名字，由调用方写回某一篇）。 */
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
			this.contentEl.createEl('p', {
				cls: 'pd-rename-hint',
				text: '勾选要移入这个子域的工作；不选也能建，分支会在有工作挂入后显示：',
			});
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

/** 重命名域的输入弹窗：输入新名字（可含 /，表示同时挂到更深一层）。 */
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
