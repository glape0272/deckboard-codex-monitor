'use strict';

const deckboardKit = require('deckboard-kit');
const { readLatestCodexUsage } = require('./lib/codex-usage-reader');

const { Extension, log } = deckboardKit;
const INPUT_METHOD = deckboardKit.INPUT_METHOD || {};
const PLATFORMS = deckboardKit.PLATFORMS || {};

const INPUT_TEXT = INPUT_METHOD.INPUT_TEXT || 'input:text';
const WINDOWS = PLATFORMS.WINDOWS || 'WINDOWS';
const DEFAULT_POLL_INTERVAL_SECONDS = 60;
const MINIMUM_POLL_INTERVAL_SECONDS = 15;
const MAXIMUM_POLL_INTERVAL_SECONDS = 3600;

/** Convert arbitrary configuration input to a safe polling interval. */
function parsePollInterval(value) {
	const parsed = Number(value);
	if (!Number.isFinite(parsed)) return DEFAULT_POLL_INTERVAL_SECONDS;
	return Math.min(
		MAXIMUM_POLL_INTERVAL_SECONDS,
		Math.max(MINIMUM_POLL_INTERVAL_SECONDS, parsed)
	);
}

/** Keep percentages suitable for Deckboard graph values. */
function normalizePercentage(value) {
	const parsed = Number(value);
	if (!Number.isFinite(parsed)) return null;
	return Math.min(100, Math.max(0, parsed));
}

/** Format a Codex window size without assuming which limit is primary. */
function formatWindow(windowMinutes) {
	const minutes = Number(windowMinutes);
	if (!Number.isFinite(minutes) || minutes <= 0) return 'Usage';
	if (minutes % 10080 === 0) return `${minutes / 10080}w`;
	if (minutes % 1440 === 0) return `${minutes / 1440}d`;
	if (minutes % 60 === 0) return `${minutes / 60}h`;
	return `${minutes}m`;
}

/** Render a reset timestamp in the machine's local timezone. */
function formatResetTime(unixSeconds) {
	const timestamp = Number(unixSeconds);
	if (!Number.isFinite(timestamp) || timestamp <= 0) return 'reset time unavailable';
	return `resets ${new Date(timestamp * 1000).toLocaleString()}`;
}

/** Convert one Codex window into a Deckboard graph value. */
function createLimitValue(limit, fallbackTitle) {
	if (!limit || typeof limit !== 'object') {
		return {
			value: '0',
			title: fallbackTitle,
			description: 'Not reported by the latest Codex session',
			suffix: '%',
		};
	}

	const usedPercent = normalizePercentage(limit.used_percent);
	if (usedPercent === null) {
		return {
			value: '0',
			title: fallbackTitle,
			description: 'Usage percentage unavailable',
			suffix: '%',
		};
	}

	const remainingPercent = Math.max(0, 100 - usedPercent);
	return {
		value: usedPercent.toFixed(1),
		title: `${formatWindow(limit.window_minutes)} Used`,
		description: `${remainingPercent.toFixed(1)}% left · ${formatResetTime(
			limit.resets_at
		)}`,
		suffix: '%',
	};
}

/** Format unknown errors without exposing session contents. */
function getErrorMessage(error) {
	return error && typeof error === 'object' && 'message' in error
		? String(error.message)
		: String(error);
}

class CodexMonitor extends Extension {
	constructor(props = {}) {
		super(props);
		this.setValue =
			typeof props.setValue === 'function' ? props.setValue : () => {};
		this.name = 'Codex Monitor';
		this.platforms = [WINDOWS];
		this.pollTimer = null;
		this.pollInProgress = false;
		this.lastLogState = '';

		this.configs = {
			codexHome: {
				type: INPUT_TEXT,
				name: 'Codex data directory',
				descriptions:
					'Optional. Leave empty to use CODEX_HOME or the current user .codex directory.',
				value: '',
			},
			pollIntervalSeconds: {
				type: INPUT_TEXT,
				name: 'Polling interval (seconds)',
				descriptions: 'Allowed range: 15 to 3600 seconds.',
				value: String(DEFAULT_POLL_INTERVAL_SECONDS),
			},
		};

		this.inputs = [
			{
				label: 'Codex Primary Limit',
				value: 'codex-primary-limit',
				icon: 'gauge-high',
				mode: 'graph',
				fontIcon: 'fas',
				color: '#10A37F',
				input: [],
				display: { type: 'graph', defaultTitle: 'Codex Limit' },
			},
			{
				label: 'Codex Secondary Limit',
				value: 'codex-secondary-limit',
				icon: 'hourglass-half',
				mode: 'graph',
				fontIcon: 'fas',
				color: '#7C5CFC',
				input: [],
				display: { type: 'graph', defaultTitle: 'Codex Limit' },
			},
		];
	}

	/** Start polling when Deckboard initializes the extension. */
	initExtension() {
		this.restartPolling();
	}

	/** Apply changed settings without requiring Deckboard to restart. */
	update() {
		this.restartPolling();
	}

	/** Read a Deckboard configuration value with a stable fallback. */
	getConfigValue(key, fallback = '') {
		const config = this.configs && this.configs[key];
		if (!config || config.value === undefined || config.value === null) {
			return fallback;
		}
		return String(config.value);
	}

	/** Restart monitoring with the latest extension settings. */
	restartPolling() {
		if (this.pollTimer) clearInterval(this.pollTimer);
		this.pollTimer = null;

		const seconds = parsePollInterval(
			this.getConfigValue(
				'pollIntervalSeconds',
				String(DEFAULT_POLL_INTERVAL_SECONDS)
			)
		);
		this.pollOnce();
		this.pollTimer = setInterval(() => this.pollOnce(), seconds * 1000);
	}

	/** Read the newest local snapshot and publish both available windows. */
	async pollOnce() {
		if (this.pollInProgress) return;
		this.pollInProgress = true;

		try {
			const snapshot = await readLatestCodexUsage({
				codexHome: this.getConfigValue('codexHome'),
			});
			const limits = snapshot.rateLimits;
			this.setValue({
				'codex-primary-limit': createLimitValue(limits.primary, 'Primary Limit'),
				'codex-secondary-limit': createLimitValue(
					limits.secondary,
					'Secondary Limit'
				),
			});

			const state = JSON.stringify({
				primary: limits.primary && limits.primary.used_percent,
				secondary: limits.secondary && limits.secondary.used_percent,
				plan: limits.plan_type,
			});
			if (state !== this.lastLogState) {
				log.info(`[Codex Monitor] Usage updated for ${limits.plan_type || 'unknown plan'}`);
				this.lastLogState = state;
			}
		} catch (error) {
			const message = getErrorMessage(error);
			this.setValue({
				'codex-primary-limit': {
					value: '0',
					title: 'Codex Unavailable',
					description: message,
					suffix: '%',
				},
				'codex-secondary-limit': {
					value: '0',
					title: 'Codex Unavailable',
					description: 'Open a Codex session, then refresh',
					suffix: '%',
				},
			});

			const state = `error:${message}`;
			if (state !== this.lastLogState) {
				log.error(`[Codex Monitor] ${message}`);
				this.lastLogState = state;
			}
		} finally {
			this.pollInProgress = false;
		}
	}

	/** Pressing either display button requests an immediate refresh. */
	execute(action) {
		if (
			action === 'codex-primary-limit' ||
			action === 'codex-secondary-limit'
		) {
			this.pollOnce();
		}
	}
}

module.exports = (props) => new CodexMonitor(props);
