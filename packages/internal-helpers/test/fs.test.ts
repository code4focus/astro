import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import nodePath from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
	copyFilesToFolder,
	emptyDir,
	getFilesFromFolder,
	removeDir,
	writeJson,
} from '../dist/fs.js';

/** Build a `file://` URL pointing at a directory (trailing separator preserved). */
function dirUrl(path: string): URL {
	return pathToFileURL(path.endsWith(nodePath.sep) ? path : path + nodePath.sep);
}

describe('writeJson', () => {
	let tmp: string;
	beforeEach(async () => {
		tmp = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'astro-fs-writejson-'));
	});
	afterEach(async () => {
		await fs.rm(tmp, { recursive: true, force: true });
	});

	it('writes data as JSON with tab indentation and utf-8 encoding', async () => {
		const target = nodePath.join(tmp, 'out.json');
		await writeJson(target, { hello: 'world', n: 1 });
		const raw = await fs.readFile(target, 'utf-8');
		assert.equal(raw, '{\n\t"hello": "world",\n\t"n": 1\n}');
		assert.deepEqual(JSON.parse(raw), { hello: 'world', n: 1 });
	});

	it('writes arrays', async () => {
		const target = nodePath.join(tmp, 'arr.json');
		await writeJson(target, [1, 'two', { three: 3 }]);
		const raw = await fs.readFile(target, 'utf-8');
		assert.deepEqual(JSON.parse(raw), [1, 'two', { three: 3 }]);
	});

	it('overwrites an existing file', async () => {
		const target = nodePath.join(tmp, 'overwrite.json');
		await writeJson(target, { v: 1 });
		await writeJson(target, { v: 2 });
		assert.deepEqual(JSON.parse(await fs.readFile(target, 'utf-8')), { v: 2 });
	});
});

describe('removeDir', () => {
	it('recursively removes a directory tree', async () => {
		const dir = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'astro-fs-remove-'));
		const nested = nodePath.join(dir, 'a', 'b', 'c');
		await fs.mkdir(nested, { recursive: true });
		await fs.writeFile(nodePath.join(nested, 'leaf.txt'), 'hi');
		await fs.writeFile(nodePath.join(dir, 'top.txt'), 'top');

		await removeDir(dir);

		assert.equal(existsSync(dir), false);
	});

	it('does not throw when the directory does not exist (force)', async () => {
		const ghost = nodePath.join(os.tmpdir(), `astro-fs-ghost-${Date.now()}-${Math.random()}`);
		await assert.doesNotReject(() => removeDir(ghost));
	});
});

describe('emptyDir', () => {
	it('creates the directory if it does not exist', async () => {
		const dir = nodePath.join(os.tmpdir(), `astro-fs-empty-create-${Date.now()}-${Math.random()}`);
		try {
			await emptyDir(dir);
			assert.equal(existsSync(dir), true);
			assert.deepEqual(await fs.readdir(dir), []);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	it('removes existing contents and leaves the directory empty', async () => {
		const dir = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'astro-fs-empty-'));
		try {
			await fs.writeFile(nodePath.join(dir, 'a.txt'), '1');
			await fs.mkdir(nodePath.join(dir, 'sub'));
			await fs.writeFile(nodePath.join(dir, 'sub', 'b.txt'), '2');

			await emptyDir(dir);

			assert.equal(existsSync(dir), true);
			assert.deepEqual(await fs.readdir(dir), []);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});

describe('getFilesFromFolder', () => {
	let root: string;
	beforeEach(async () => {
		root = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'astro-fs-list-'));
	});
	afterEach(async () => {
		await fs.rm(root, { recursive: true, force: true });
	});

	it('returns an empty array for an empty directory', async () => {
		const files = await getFilesFromFolder(dirUrl(root));
		assert.deepEqual(files, []);
	});

	it('returns a URL for each file in a flat directory', async () => {
		await fs.writeFile(nodePath.join(root, 'a.txt'), 'a');
		await fs.writeFile(nodePath.join(root, 'b.txt'), 'b');

		const files = await getFilesFromFolder(dirUrl(root));
		const names = files.map((u) => nodePath.basename(fileURLToPath(u))).sort();

		assert.deepEqual(names, ['a.txt', 'b.txt']);
		for (const url of files) {
			assert.ok(url instanceof URL, 'expected URL instance');
			assert.equal(url.protocol, 'file:');
		}
	});

	it('recurses into nested subdirectories', async () => {
		await fs.writeFile(nodePath.join(root, 'top.txt'), 'top');
		await fs.mkdir(nodePath.join(root, 'sub', 'deep'), { recursive: true });
		await fs.writeFile(nodePath.join(root, 'sub', 'mid.txt'), 'mid');
		await fs.writeFile(nodePath.join(root, 'sub', 'deep', 'leaf.txt'), 'leaf');

		const files = await getFilesFromFolder(dirUrl(root));
		const rels = files
			.map((u) => nodePath.relative(root, fileURLToPath(u)).split(nodePath.sep).join('/'))
			.sort();

		assert.deepEqual(rels, ['sub/deep/leaf.txt', 'sub/mid.txt', 'top.txt']);
	});
});

describe('copyFilesToFolder', () => {
	let src: string;
	let out: string;
	beforeEach(async () => {
		// Canonicalize via realpath so macOS `/var` → `/private/var` resolution does
		// not trick `copyFilesToFolder` into the symlink branch (where it would
		// create relative symlinks instead of copying files).
		src = await fs.realpath(await fs.mkdtemp(nodePath.join(os.tmpdir(), 'astro-fs-copy-src-')));
		out = await fs.realpath(await fs.mkdtemp(nodePath.join(os.tmpdir(), 'astro-fs-copy-out-')));
	});
	afterEach(async () => {
		await fs.rm(src, { recursive: true, force: true });
		await fs.rm(out, { recursive: true, force: true });
	});

	it('copies files preserving the common-ancestor folder structure', async () => {
		await fs.mkdir(nodePath.join(src, 'pkg', 'sub'), { recursive: true });
		const a = nodePath.join(src, 'pkg', 'a.txt');
		const b = nodePath.join(src, 'pkg', 'sub', 'b.txt');
		await fs.writeFile(a, 'A');
		await fs.writeFile(b, 'B');

		const ancestor = await copyFilesToFolder([pathToFileURL(a), pathToFileURL(b)], dirUrl(out));

		assert.equal(ancestor, nodePath.join(src, 'pkg'));
		assert.equal(await fs.readFile(nodePath.join(out, 'a.txt'), 'utf-8'), 'A');
		assert.equal(await fs.readFile(nodePath.join(out, 'sub', 'b.txt'), 'utf-8'), 'B');
	});

	it('returns the parent dir as the ancestor for a single file', async () => {
		const only = nodePath.join(src, 'only.txt');
		await fs.writeFile(only, 'O');

		const ancestor = await copyFilesToFolder([pathToFileURL(only)], dirUrl(out));

		assert.equal(ancestor, src);
		assert.equal(await fs.readFile(nodePath.join(out, 'only.txt'), 'utf-8'), 'O');
	});

	it('skips files in the exclude list', async () => {
		await fs.mkdir(nodePath.join(src, 'pkg'), { recursive: true });
		const keep = nodePath.join(src, 'pkg', 'keep.txt');
		const drop = nodePath.join(src, 'pkg', 'drop.txt');
		await fs.writeFile(keep, 'KEEP');
		await fs.writeFile(drop, 'DROP');

		await copyFilesToFolder([pathToFileURL(keep), pathToFileURL(drop)], dirUrl(out), [
			pathToFileURL(drop),
		]);

		assert.equal(await fs.readFile(nodePath.join(out, 'keep.txt'), 'utf-8'), 'KEEP');
		assert.equal(existsSync(nodePath.join(out, 'drop.txt')), false);
	});

	it('throws when the file list is empty', async () => {
		await assert.rejects(() => copyFilesToFolder([], dirUrl(out)), /No files found to copy/);
	});
});
