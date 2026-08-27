'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const SESSION_DIRECTORY = 'sessions';
const SESSION_FILE_PATTERN = /\.jsonl$/i;
const DEFAULT_TAIL_BYTES = 2 * 1024 * 1024;
const DEFAULT_HEAD_BYTES = 512 * 1024;
const DEFAULT_FILE_LIMIT = 120;
const MAX_USER_SESSION_CANDIDATES = 5;
const sessionMetadataCache = new Map();

/** Resolve the Codex data directory without accessing authentication files. */
function resolveCodexHome(configuredPath = '') {
	const candidate = String(configuredPath).trim();
	if (candidate) return path.resolve(candidate);
	if (process.env.CODEX_HOME) return path.resolve(process.env.CODEX_HOME);
	return path.join(os.homedir(), '.codex');
}

/** Recursively collect Codex JSONL session files. */
async function collectSessionFiles(directory) {
	const entries = await fs.promises.readdir(directory, { withFileTypes: true });
	const nestedFiles = await Promise.all(
		entries.map(async (entry) => {
			const entryPath = path.join(directory, entry.name);
			if (entry.isDirectory()) return collectSessionFiles(entryPath);
			if (!entry.isFile() || !SESSION_FILE_PATTERN.test(entry.name)) return [];

			return [{ path: entryPath }];
		})
	);

	return nestedFiles.reduce((allFiles, files) => allFiles.concat(files), []);
}

/** Read a fixed section of a file without loading a complete session into memory. */
async function readFileSection(filePath, start, length) {
	const handle = await fs.promises.open(filePath, 'r');
	try {
		const buffer = Buffer.alloc(length);
		const result = await handle.read(buffer, 0, length, start);
		return buffer.subarray(0, result.bytesRead).toString('utf8');
	} finally {
		await handle.close();
	}
}

/** Read the first portion containing session metadata. */
async function readFileHead(filePath, maximumBytes) {
	const stats = await fs.promises.stat(filePath);
	return readFileSection(filePath, 0, Math.min(stats.size, maximumBytes));
}

/** Read the newest portion containing status events. */
async function readFileTail(filePath, maximumBytes) {
	const stats = await fs.promises.stat(filePath);
	const length = Math.min(stats.size, maximumBytes);
	return readFileSection(filePath, stats.size - length, length);
}

/** Parse a JSONL line while safely ignoring a partial tail line. */
function parseJsonLine(line) {
	try {
		return JSON.parse(line);
	} catch (error) {
		return null;
	}
}

/** Extract non-sensitive metadata from the first session event. */
function parseSessionMetadata(contents) {
	const firstLine = contents.split(/\r?\n/, 1)[0];
	const event = parseJsonLine(firstLine);
	if (!event || event.type !== 'session_meta' || !event.payload) return null;

	const payload = event.payload;
	return {
		id: payload.id || payload.session_id || '',
		startedAt: payload.timestamp || event.timestamp || '',
		cwd: payload.cwd || '',
		originator: payload.originator || '',
		cliVersion: payload.cli_version || '',
		modelProvider: payload.model_provider || '',
		source: payload.source,
		threadSource: payload.thread_source || '',
		parentThreadId: payload.parent_thread_id || '',
	};
}

/** Cache immutable session metadata to keep short polling intervals inexpensive. */
async function readSessionMetadata(filePath, headBytes) {
	if (sessionMetadataCache.has(filePath)) {
		return sessionMetadataCache.get(filePath);
	}

	let metadata;
	try {
		metadata = parseSessionMetadata(await readFileHead(filePath, headBytes));
	} catch (error) {
		return null;
	}
	if (metadata) sessionMetadataCache.set(filePath, metadata);
	return metadata;
}

/** Exclude guardian and delegated sessions from the user-facing session display. */
function isUserSession(metadata) {
	if (!metadata) return false;
	if (metadata.threadSource === 'subagent') return false;
	if (
		metadata.source &&
		typeof metadata.source === 'object' &&
		metadata.source.subagent
	) {
		return false;
	}
	return true;
}

/** Extract the newest global rate-limit snapshot from a JSONL tail. */
function parseLatestRateLimits(contents) {
	const lines = contents.split(/\r?\n/);
	let fallback = null;
	for (let index = lines.length - 1; index >= 0; index -= 1) {
		const line = lines[index].trim();
		if (!line || !line.includes('"rate_limits"')) continue;

		const event = parseJsonLine(line);
		const rateLimits = event && event.payload && event.payload.rate_limits;
		if (!rateLimits || typeof rateLimits !== 'object') continue;

		const snapshot = {
			capturedAt: event.timestamp || '',
			rateLimits,
		};
		if (rateLimits.limit_id === 'codex') return snapshot;
		if (!fallback && (rateLimits.primary || rateLimits.secondary)) {
			fallback = snapshot;
		}
	}

	return fallback;
}

/** Reduce session events to safe operational metrics without retaining messages. */
function parseSessionStatus(contents, metadata = {}) {
	const status = {
		metadata,
		context: null,
		tokens: null,
		latestTaskStarted: null,
		latestTaskCompleted: null,
		lastActivityAt: metadata.startedAt || '',
	};

	for (const rawLine of contents.split(/\r?\n/)) {
		const event = parseJsonLine(rawLine);
		if (!event || !event.payload) continue;

		if (event.timestamp) status.lastActivityAt = event.timestamp;

		if (event.type === 'turn_context') {
			const payload = event.payload;
			status.context = {
				model: payload.model || '',
				effort: payload.effort || '',
				cwd: payload.cwd || metadata.cwd || '',
				approvalPolicy: payload.approval_policy || '',
				sandboxType:
					payload.sandbox_policy && payload.sandbox_policy.type
						? payload.sandbox_policy.type
						: '',
			};
			continue;
		}

		if (event.type !== 'event_msg') continue;

		if (event.payload.type === 'token_count' && event.payload.info) {
			const info = event.payload.info;
			status.tokens = {
				total: info.total_token_usage || null,
				last: info.last_token_usage || null,
				contextWindow: Number(info.model_context_window) || 0,
				capturedAt: event.timestamp || '',
			};
		} else if (event.payload.type === 'task_started') {
			status.latestTaskStarted = {
				turnId: event.payload.turn_id || '',
				startedAt: Number(event.payload.started_at) || 0,
				timestamp: event.timestamp || '',
			};
		} else if (event.payload.type === 'task_complete') {
			status.latestTaskCompleted = {
				turnId: event.payload.turn_id || '',
				completedAt: Number(event.payload.completed_at) || 0,
				durationMs: Number(event.payload.duration_ms) || 0,
				timestamp: event.timestamp || '',
			};
		}
	}

	const started = status.latestTaskStarted;
	const completed = status.latestTaskCompleted;
	const startedTimestamp = started
		? started.startedAt * 1000 || Date.parse(started.timestamp) || 0
		: 0;
	const completedTimestamp = completed
		? completed.completedAt * 1000 || Date.parse(completed.timestamp) || 0
		: 0;
	status.taskRunning = Boolean(
		started && (!completed || startedTimestamp > completedTimestamp)
	);

	if (status.taskRunning && startedTimestamp > 0) {
		status.taskDurationMs = Math.max(0, Date.now() - startedTimestamp);
	} else {
		status.taskDurationMs = completed ? completed.durationMs : 0;
	}

	return status;
}

/** Prefer session filenames because open JSONL files may have a buffered mtime. */
function sortBySessionStart(files) {
	return [...files].sort((left, right) =>
		path.basename(right.path).localeCompare(path.basename(left.path))
	);
}

/** Find the latest rate limits, including snapshots emitted by helper sessions. */
async function findLatestRateLimits(files, tailBytes) {
	for (const file of sortBySessionStart(files)) {
		let snapshot;
		try {
			snapshot = parseLatestRateLimits(
				await readFileTail(file.path, tailBytes)
			);
		} catch (error) {
			continue;
		}
		if (snapshot) return { ...snapshot, sourceFile: file.path };
	}
	return null;
}

/** Follow nested helper sessions back to their top-level user session. */
async function resolveParentUserSession(metadata, files, headBytes) {
	const visited = new Set();
	let currentMetadata = metadata;

	while (
		currentMetadata &&
		currentMetadata.parentThreadId &&
		!visited.has(currentMetadata.parentThreadId)
	) {
		visited.add(currentMetadata.parentThreadId);
		const parentFile = files.find((candidate) =>
			path.basename(candidate.path).includes(currentMetadata.parentThreadId)
		);
		if (!parentFile) return null;

		const parentMetadata = await readSessionMetadata(parentFile.path, headBytes);
		if (!parentMetadata) return null;
		if (isUserSession(parentMetadata)) {
			return { file: parentFile, metadata: parentMetadata };
		}
		currentMetadata = parentMetadata;
	}

	return null;
}

/** Find the latest top-level user session and reduce its operational status. */
async function findLatestUserSession(files, headBytes, tailBytes, fileLimit) {
	const sortedFiles = sortBySessionStart(files);
	const candidateFiles = sortedFiles.slice(0, fileLimit);
	const sessionCandidates = new Map();

	for (const file of candidateFiles) {
		const metadata = await readSessionMetadata(file.path, headBytes);
		let userSession = null;

		// Desktop helper sessions identify their top-level parent explicitly.
		if (metadata && metadata.parentThreadId) {
			userSession = await resolveParentUserSession(
				metadata,
				sortedFiles,
				headBytes
			);
		}

		if (!userSession && isUserSession(metadata)) {
			userSession = { file, metadata };
		}
		if (!userSession || sessionCandidates.has(userSession.file.path)) continue;

		try {
			const status = parseSessionStatus(
				await readFileTail(userSession.file.path, tailBytes),
				userSession.metadata
			);
			sessionCandidates.set(userSession.file.path, {
				...status,
				sourceFile: userSession.file.path,
			});
		} catch (error) {
			continue;
		}

		if (sessionCandidates.size >= MAX_USER_SESSION_CANDIDATES) break;
	}

	return (
		[...sessionCandidates.values()].sort(
			(left, right) =>
				(Date.parse(right.lastActivityAt) || 0) -
				(Date.parse(left.lastActivityAt) || 0)
		)[0] || null
	);
}

/** Read the latest safe Codex usage and session status from local history. */
async function readLatestCodexStatus(options = {}) {
	const codexHome = resolveCodexHome(options.codexHome);
	const sessionsDirectory = path.join(codexHome, SESSION_DIRECTORY);
	const fileLimit = Math.max(1, Number(options.fileLimit) || DEFAULT_FILE_LIMIT);
	const headBytes = Math.max(4096, Number(options.headBytes) || DEFAULT_HEAD_BYTES);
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

	const recentFiles = sortBySessionStart(sessionFiles).slice(0, fileLimit);
	const [limits, session] = await Promise.all([
		findLatestRateLimits(recentFiles, tailBytes),
		findLatestUserSession(sessionFiles, headBytes, tailBytes, fileLimit),
	]);

	if (!limits && !session) {
		throw new Error('No Codex status snapshot was found in recent sessions');
	}

	return {
		codexHome,
		capturedAt: limits ? limits.capturedAt : session.lastActivityAt,
		rateLimits: limits ? limits.rateLimits : null,
		rateLimitSourceFile: limits ? limits.sourceFile : '',
		session,
	};
}

/** Preserve the original API for consumers that only need rate limits. */
async function readLatestCodexUsage(options = {}) {
	const status = await readLatestCodexStatus(options);
	if (!status.rateLimits) {
		throw new Error('No Codex rate-limit snapshot was found in recent sessions');
	}
	return {
		codexHome: status.codexHome,
		sourceFile: status.rateLimitSourceFile,
		capturedAt: status.capturedAt,
		rateLimits: status.rateLimits,
	};
}

module.exports = {
	isUserSession,
	parseLatestRateLimits,
	parseSessionMetadata,
	parseSessionStatus,
	readLatestCodexStatus,
	readLatestCodexUsage,
	resolveCodexHome,
};
