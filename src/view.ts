/**
 * ProgressDeck 主视图（0.9.0 信息架构）：
 * 聚焦工作 / 主题域 / 智能体 三页签 + 统一的口径开关 + 工作详情页。
 * 只负责界面状态和事件；所有数字由 model 派生，所有 HTML 由 templates 生成。
 */
import { App, ItemView, Menu, Modal, TFile, WorkspaceLeaf } from 'obsidian';
import { assistantNames, Computed, compute, PriorityName, runChecks, Settings, Snapshot, StatusName } from './model';
import { initialUi, UiState } from './templates';
import * as T from './templates';

export interface ViewHost {
	settings: Settings;
	snapshot: Snapshot | null;
	scheduleRefresh(): void;
	openSettings(): void;
	patchWork(
		path: string,
		patch: Partial<{
			status: StatusName;
			priority: PriorityName | null;
			next: string;
			review: string | null;
			domain: string | null;
			parent: string | null;
		}>,
	): Promise<void>;
	renameDomain(oldPath: string, newLeaf: string): Promise<void>;
	createSubDomain(parentPath: string, name: string, workPaths: readonly string[]): Promise<void>;
	createChildWork(parentPath: string, title: string): Promise<void>;
	makeWorkFromChild(childPath: string, parentPath: string): Promise<void>;
	toggleChecklist(path: string, index: number): Promise<void>;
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
			'<main class="pd-content"></main>' +
			'</div>' +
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
		// 智能体页保证有选中项
		if (this.ui.tab === 'assistant' && !this.ui.assistant) {
			this.ui.assistant = assistantNames(g.works, g.feishuSessions ?? [], this.ui.showClosed)[0] ?? null;
		}
		this.html('.pd-tabs', T.tabsHtml(this.ui));
		const side = T.sideHtml(g, this.ui);
		this.html('.pd-side-slot', side);
		root.classList.toggle('pd-noside', !side);
		content.innerHTML = T.contentHtml(g, this.ui);
		this.html('.pd-checkline', this.checklineHtml(g));
		if (keepScroll) content.scrollTop = top;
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
				const first =
					tab === 'assistant' && g
						? assistantNames(g.works, g.feishuSessions ?? [], this.ui.showClosed)[0] ?? null
						: this.ui.assistant;
				this.go({ tab, work: null, assistant: first });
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
			case 'back':
				this.back();
				break;
			case 'assistant':
				this.ui.assistant = hit.dataset.assistant ?? null;
				this.render(true);
				break;
			case 'node': {
				if (!path) break;
				this.ui.domain = path;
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
		else if (ds.edit === 'review') void this.host.patchWork(p, { review: el.value || null });
	};

	private onKeydown = (ev: KeyboardEvent): void => {
		if (ev.key === 'Escape' && !(ev.target instanceof HTMLInputElement) && !(ev.target instanceof HTMLSelectElement)) {
			if (this.ui.work) this.back();
		}
	};

	/* ---------- 域树拖放归域（沿用 0.7 交互） ---------- */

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
		const target = node.dataset.path ?? '';
		if (!path || target === 'ALL') return;
		void this.host.patchWork(path, { domain: target === '__unfiled__' ? null : target });
	};

	/** 域节点右键：重命名 / 新建子域。 */
	private onContextMenu = (ev: MouseEvent): void => {
		const node = (ev.target as HTMLElement | null)?.closest<HTMLElement>('.pd-tnode[data-action="node"]');
		if (!node) return;
		const path = node.dataset.path;
		if (!path || path === 'ALL' || path === '__unfiled__') return;
		ev.preventDefault();
		const label = node.querySelector('.pd-tname')?.textContent ?? path;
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
