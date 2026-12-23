// 把构建产物装进某个 Obsidian 库：node scripts/install.mjs <库路径> [--config .obsidian]
// 库路径也可以用环境变量 OBSIDIAN_VAULT 指定。先执行 npm run build。
import { copyFile, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const configFlag = args.indexOf('--config');
const configArg = configFlag >= 0 ? args.splice(configFlag, 2)[1] : null;
const vault = args[0] || process.env.OBSIDIAN_VAULT;
if (!vault) {
	console.error('用法：node scripts/install.mjs <Obsidian 库路径> [--config <配置目录>]（库路径也可以用环境变量 OBSIDIAN_VAULT）');
	process.exit(1);
}

/** 文件或目录的修改时间；不存在时为 0。 */
const mtime = p => stat(p).then(s => s.mtimeMs, () => 0);

/**
 * 这个库实际在用的配置目录。多数库只有 .obsidian/；有的库把配置按设备分开放（.iMac/、.mini/…），
 * .obsidian/ 只是给新设备用的模板，装到那里不会被加载。
 * workspace.json 只由本机的 Obsidian 写，所以它最近被写过的那个目录就是本机在用的。
 */
async function findConfigDir(vaultDir) {
	if (configArg) return { name: configArg, note: '' };
	const candidates = [{ name: '.obsidian', stamp: await mtime(join(vaultDir, '.obsidian', 'workspace.json')) }];
	for (const entry of await readdir(vaultDir)) {
		if (!entry.startsWith('.') || entry === '.obsidian') continue;
		if (!(await mtime(join(vaultDir, entry, 'plugins')))) continue;
		candidates.push({ name: entry, stamp: await mtime(join(vaultDir, entry, 'workspace.json')) });
	}
	candidates.sort((a, b) => b.stamp - a.stamp || a.name.localeCompare(b.name));
	const name = candidates[0].stamp ? candidates[0].name : '.obsidian';
	return { name, note: name === '.obsidian' ? '' : `这个库按设备分开放配置，按最近使用的是「${name}」；要装到别的目录用 --config 指定` };
}

const root = resolve(import.meta.dirname, '..');
// main.js 是构建产物、不入库：合并 / 切分支后必须在当前仓库根重新 npm run build，否则装进去的是旧包
let newestSrc = await mtime(join(root, 'main.ts'));
for (const f of await readdir(join(root, 'src'))) {
	if (f.endsWith('.ts')) newestSrc = Math.max(newestSrc, await mtime(join(root, 'src', f)));
}
if ((await mtime(join(root, 'main.js'))) < newestSrc) {
	console.error('main.js 比源码旧：先在仓库根执行 npm run build，再装库');
	process.exit(1);
}

const vaultDir = resolve(vault);
if (!(await mtime(join(vaultDir, '.obsidian')))) {
	console.error(`「${vaultDir}」不是 Obsidian 库：里面没有 .obsidian 目录`);
	process.exit(1);
}

const { name: configDir, note } = await findConfigDir(vaultDir);
if (note) console.log(note);
if (!(await mtime(join(vaultDir, configDir)))) {
	console.error(`配置目录「${configDir}」在库里不存在`);
	process.exit(1);
}

const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
const target = join(vaultDir, configDir, 'plugins', manifest.id);
await mkdir(target, { recursive: true });
for (const file of ['main.js', 'manifest.json', 'styles.css']) {
	await copyFile(join(root, file), join(target, file));
}
console.log(`已安装 ${manifest.name} ${manifest.version} → ${target}`);
