// 把 tests/*.test.ts 打包成可直接运行的 CommonJS，再用 Node 自带的测试器执行。
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const out = await mkdtemp(join(tmpdir(), 'progressdeck-tests-'));
try {
	const names = (await readdir(join(root, 'tests'))).filter(f => f.endsWith('.test.ts'));
	await build({
		entryPoints: names.map(f => join(root, 'tests', f)),
		outdir: out,
		outExtension: { '.js': '.cjs' },
		bundle: true,
		platform: 'node',
		format: 'cjs',
		target: 'node20',
		logLevel: 'error',
	});
	const built = (await readdir(out)).filter(f => f.endsWith('.cjs')).map(f => join(out, f));
	const run = spawnSync(process.execPath, ['--test', ...built], { stdio: 'inherit' });
	process.exit(run.status ?? 1);
} finally {
	await rm(out, { recursive: true, force: true });
}
