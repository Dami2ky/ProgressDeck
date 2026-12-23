/**
 * 设置页：域根清单、提醒线、上限、静默阈值。
 * 域根可以手填，也可以从「库里常用的顶层标签」里点选。
 */
import { App, PluginSettingTab, Setting } from 'obsidian';
import type ProgressDeckPlugin from '../main';
import { DEFAULT_SHARED_ASSISTANTS } from './model';
import { normalizeRootTags, topLevelTags } from './vaultReader';

export class ProgressDeckSettingTab extends PluginSettingTab {
	private rootsEl!: HTMLElement;
	private suggestEl!: HTMLElement;
	private rootsInput!: HTMLTextAreaElement;

	constructor(app: App, private plugin: ProgressDeckPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass('pd-settings');
		containerEl.createEl('h2', { text: 'ProgressDeck' });

		const s = this.plugin.settings;
		const save = async () => {
			await this.plugin.saveSettings();
			this.plugin.scheduleRefresh(0);
		};

		new Setting(containerEl)
			.setName('域根清单')
			.setDesc('保持 6～8 个，逗号分隔。根下的层级由各工作文档的 domain 字段值长出来（如 domain: PKM/信息流）；不填 domain = 未归域。')
			.addTextArea(text => {
				this.rootsInput = text.inputEl;
				text.setPlaceholder('例如：AIagent, Obsidian, PKM').setValue(s.rootTags.join(', '));
				text.onChange(async value => {
					s.rootTags = normalizeRootTags(value);
					await save();
					this.redraw();
				});
			});

		this.rootsEl = containerEl.createDiv();
		this.suggestEl = containerEl.createDiv();

		new Setting(containerEl)
			.setName('域根提醒线')
			.setDesc('域根超过这个数，控制台就提示「考虑合并，或调整方向」')
			.addText(text => {
				text.inputEl.type = 'number';
				text.setValue(String(s.remindAt));
				text.onChange(async value => {
					s.remindAt = Math.max(0, Math.floor(Number(value) || 0));
					await this.plugin.saveSettings();
					this.redraw();
					this.plugin.rerender();
				});
			});

		new Setting(containerEl)
			.setName('域根上限')
			.setDesc('域根超过这个数，控制台高亮提示先合并再加')
			.addText(text => {
				text.inputEl.type = 'number';
				text.setValue(String(s.hardCap));
				text.onChange(async value => {
					s.hardCap = Math.max(1, Math.floor(Number(value) || 1));
					await this.plugin.saveSettings();
					this.redraw();
					this.plugin.rerender();
				});
			});

		new Setting(containerEl)
			.setName('静默阈值（天）')
			.setDesc('进行中的工作连续这么多天没有动静，进入静默预警')
			.addText(text => {
				text.inputEl.type = 'number';
				text.setValue(String(s.staleDays));
				text.onChange(async value => {
					s.staleDays = Math.max(1, Math.floor(Number(value) || 1));
					await this.plugin.saveSettings();
					this.plugin.rerender();
				});
			});

		containerEl.createEl('h3', { text: '飞书台账（P3 会话增强，只读）' });
		new Setting(containerEl)
			.setName('lark-cli 路径')
			.setDesc('绝对路径；留空 = 不接飞书台账，工作台其余功能不受影响')
			.addText(text => {
				text.setValue(s.larkCliPath);
				text.onChange(async value => {
					s.larkCliPath = value.trim();
					await save();
				});
			});
		new Setting(containerEl)
			.setName('base token')
			.setDesc('「会话登记」表所在多维表格的 base_token')
			.addText(text => {
				text.setValue(s.feishuBaseToken);
				text.onChange(async value => {
					s.feishuBaseToken = value.trim();
					await save();
				});
			});
		new Setting(containerEl)
			.setName('table id')
			.setDesc('「会话登记」表的 table id（tbl 开头）')
			.addText(text => {
				text.setValue(s.feishuTableId);
				text.onChange(async value => {
					s.feishuTableId = value.trim();
					await save();
				});
			});
		new Setting(containerEl)
			.setName('profile')
			.setDesc('lark-cli 的 --profile 身份参数；留空 = 不带')
			.addText(text => {
				text.setValue(s.larkProfile);
				text.onChange(async value => {
					s.larkProfile = value.trim();
					await save();
				});
			});
		new Setting(containerEl)
			.setName('共享多端助手')
			.setDesc(
				'这些助手在多台设备上是同一份数据（如 豆包工作），按「助手」合并为一个智能体；其余助手按「助手 × 设备」拆成独立实例（如 Hermes 分 MBP14 / ECS 两个）。逗号分隔，默认：豆包工作',
			)
			.addText(text => {
				text.setPlaceholder('豆包工作')
					.setValue((s.sharedAssistants ?? DEFAULT_SHARED_ASSISTANTS).join(', '));
				text.onChange(async value => {
					s.sharedAssistants = value
						.split(/[,，、\s]+/)
						.map(x => x.trim())
						.filter(Boolean);
					await save();
				});
			});

		containerEl.createEl('p', {
			cls: 'pd-set-foot',
			text: '工作 = 属性里 status 为「计划 / 进行 / 在用 / 搁置 / 完成」之一的文档；domain = 域路径（斜杠分级，不填 = 未归域）；可选属性：priority（高 / 中 / 低）、next（下一步）、review（下次回顾）、parent（挂到哪篇主选题下）。',
		});

		this.redraw();
	}

	private redraw(): void {
		this.drawRoots();
		this.drawSuggestions();
	}

	private drawRoots(): void {
		const s = this.plugin.settings;
		const el = this.rootsEl;
		el.empty();
		const n = s.rootTags.length;
		const level = n > s.hardCap ? 'over' : n > s.remindAt ? 'warn' : 'ok';
		const hint =
			level === 'over'
				? `超过上限 ${s.hardCap}：先合并再加`
				: level === 'warn'
					? `已超 ${s.remindAt}：考虑合并，或调整方向`
					: `提醒线 ${s.remindAt} / 上限 ${s.hardCap}`;
		el.createDiv({ cls: `pd-set-roots pd-set-roots-${level}`, text: `域 ${n} · ${hint}` });
		if (!n) return;
		const chips = el.createDiv({ cls: 'pd-set-chips' });
		for (const tag of s.rootTags) {
			const chip = chips.createEl('button', { cls: 'pd-set-chip', text: `${tag} ×`, title: `移除 ${tag}` });
			chip.addEventListener('click', async () => {
				s.rootTags = s.rootTags.filter(t => t !== tag);
				this.syncInput();
				await this.plugin.saveSettings();
				this.plugin.scheduleRefresh(0);
				this.redraw();
			});
		}
	}

	private drawSuggestions(): void {
		const s = this.plugin.settings;
		const el = this.suggestEl;
		el.empty();
		const chosen = new Set(s.rootTags.map(t => t.toLowerCase()));
		const tags = topLevelTags(this.plugin.tagCounts()).filter(t => !chosen.has(t.name.toLowerCase()));
		el.createDiv({ cls: 'pd-set-suggest-title', text: '库里常用的顶层标签（点一下加为域根）' });
		const chips = el.createDiv({ cls: 'pd-set-chips' });
		for (const t of tags.slice(0, 30)) {
			const chip = chips.createEl('button', { cls: 'pd-set-suggest', text: `${t.name} · ${t.count}` });
			chip.addEventListener('click', async () => {
				s.rootTags = [...s.rootTags, t.name];
				this.syncInput();
				await this.plugin.saveSettings();
				this.plugin.scheduleRefresh(0);
				this.redraw();
			});
		}
	}

	private syncInput(): void {
		this.rootsInput.value = this.plugin.settings.rootTags.join(', ');
	}
}
