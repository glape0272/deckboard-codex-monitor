'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const SESSION_DIRECTORY = 'sessions';
const SESSION_FILE_PATTERN = /\.jsonl$/i;
const DEFAULT_TAIL_BYTES = 1024 * 1024;
const DEFAULT_FILE_LIMIT = 20;

/**
 * Resolve the Codex data directory without requiring access tokens or network calls.
 *
 * @param {string} configuredPath
 * @returns {string}
 */
function resolveCodexHome(configuredPath = '') {
	const candidate = String(configuredPath).trim();
	if (candidate) return path.resolve(candidate);
	if (process.env.CODEX_HOME) return path.resolve(process.env.CODEX_HOME);
	return path.join(os.homedir(), '.codex');
}

/**
 * Recursively collect recent session files while tolerating missing directories.
 *
 * @param {string} directory
 * @returns {Promise<Array<{ path: string, modifiedAt: number }>>}
 */
async function collectSessionFiles(directory) {
	const entries = await fs.promises.readdir(directory, { withFileTypes: true });
	const nestedFiles = await Promise.all(
		entries.map(async (entry) => {
			const entryPath = path.join(directory, entry.name);
			if (entry.isDirectory()) return collectSessionFiles(entryPath);
			if (!entry.isFile() || !SESSION_FILE_PATTERN.test(entry.name)) return [];

			const stats = await fs.promises.stat(entryPath);
			return [{ path: entryPath, modifiedAt: stats.mtimeMs }];
		})
	);

	return nestedFiles.reduce((allFiles, files) => allFiles.concat(files), []);
}

/**
 * Read only the end of a JSONL file because rate-limit events are emitted repeatedly.
 *
 * @param {string} filePath
 * @param {number} maximumBytes
 * @returns {Promise<string>}
 */
async function readFileTail(filePath, maximumBytes) {
	const handle = await fs.promises.open(filePath, 'r');
	try {
		const stats = await handle.stat();
		const length = Math.min(stats.size, maximumBytes);
		const buffer = Buffer.alloc(length);
		await handle.read(buffer, 0, length, stats.size - length);
		return buffer.toString('utf8');
	} finally {
		await handle.close();
	}
}

/**
 * Extract the newest supported rate-limit snapshot from a session file tail.
 *
 * @param {string} contents
 * @returns {{ capturedAt: string, rateLimits: object } | null}
 */
function parseLatestRateLimits(contents) {
	const lines = contents.split(/\r?\n/);
	for (let index = lines.length - 1; index >= 0; index -= 1) {
		const line = lines[index].trim();
		if (!line || !line.includes('"rate_limits"')) continue;

		try {
			const event = JSON.parse(line);
			const rateLimits = event && event.payload && event.payload.rate_limits;
			if (!rateLimits || typeof rateLimits !== 'object') continue;

			return {
				capturedAt: event.timestamp || '',
				rateLimits,
			};
		} catch (error) {
			// A partial first line is expected when reading only the tail of a large file.
		}
	}

	return null;
}

/**
 * Read the latest Codex rate-limit snapshot from local session history.
 *
 * This is intentionally read-only and never opens auth.json or other credential files.
 *
 * @param {{ codexHome?: string, fileLimit?: number, tailBytes?: number }} options
 * @returns {Promise<{ codexHome: string, sourceFile: string, capturedAt: string, rateLimits: object }>}
 */
async function readLatestCodexUsage(options = {}) {
	const codexHome = resolveCodexHome(options.codexHome);
	const sessionsDirectory = path.join(codexHome, SESSION_DIRECTORY);
	const fileLimit = Math.max(1, Number(options.fileLimit) || DEFAULT_FILE_LIMIT);
	const tailBytes = Math.max(4096, Number(options.tailBytes) || DEFAULT_TAIL_BYTES);

	let sessionFiles;
	try {
		sessionFiles = await collectSessionFiles(sessionsDirectory);
	} catch (error) {
		if (error && error.code === 'ENOENT') {
			throw new Error(`Codex sessions directory not found: ${sessionsDirectory}`);
		}
		throw error;
	}

	const recentFiles = sessionFiles
		.sort((left, right) => right.modifiedAt - left.modifiedAt)
		.slice(0, fileLimit);

	for (const sessionFile of recentFiles) {
		const contents = await readFileTail(sessionFile.path, tailBytes);
		const snapshot = parseLatestRateLimits(contents);
		if (snapshot) {
			return {
				codexHome,
				sourceFile: sessionFile.path,
				...snapshot,
			};
		}
	}

	throw new Error('No Codex rate-limit snapshot was found in recent sessions');
}

module.exports = {
	parseLatestRateLimits,
	readLatestCodexUsage,
	resolveCodexHome,
};
