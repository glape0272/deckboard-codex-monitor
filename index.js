'use strict';

const path = require('path');
const deckboardKit = require('deckboard-kit');
const { readLatestCodexStatus } = require('./lib/codex-usage-reader');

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

/** Format a Codex window length compactly. */
function formatWindow(windowMinutes) {
	const minutes = Number(windowMinutes);
	if (!Number.isFinite(minutes) || minutes <= 0) return 'Limit';
	if (minutes % 10080 === 0) return `${minutes / 10080}w`;
	if (minutes % 1440 === 0) return `${minutes / 1440}d`;
	if (minutes % 60 === 0) return `${minutes / 60}h`;
	return `${minutes}m`;
}

/** Render a reset timestamp in the Deckboard host's local timezone. */
function formatResetDateTime(unixSeconds) {
	const timestamp = Number(unixSeconds);
	if (!Number.isFinite(timestamp) || timestamp <= 0) return 'No reset time';
	const resetAt = new Date(timestamp * 1000);
	const month = resetAt.getMonth() + 1;
	const day = resetAt.getDate();
	const hour = String(resetAt.getHours()).padStart(2, '0');
	const minute = String(resetAt.getMinutes()).padStart(2, '0');
	return `${month}/${day} ${hour}:${minute}`;
}

/** Humanize internal plan identifiers without inventing plan details. */
function formatPlanName(planType) {
	const value = String(planType || '').trim();
	if (!value) return 'Codex';
	const knownPlans = {
		prolite: 'Pro Lite',
		plus: 'Plus',
		business: 'Business',
		enterprise: 'Enterprise',
		edu: 'Edu',
	};
	if (knownPlans[value.toLowerCase()]) return knownPlans[value.toLowerCase()];
	return value
		.split(/[-_\s]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(' ');
}

/** Shorten model identifiers for a small Deckboard title. */
function formatModelName(model) {
	const value = String(model || '').trim();
	if (!value) return 'Codex';
	return value
		.replace(/^gpt-/i, 'GPT ')
		.replace(/^codex-/i, 'Codex ')
		.replace(/-/g, ' ');
}

/** Produce a model label short enough for a single Deckboard detail row. */
function formatCompactModelName(model) {
	const value = String(model || '').trim();
	const match = value.match(/^gpt-([0-9.]+)-(.+)$/i);
	if (match) {
		const family = match[2]
			.split('-')
			.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
			.join(' ');
		return `${match[1]} ${family}`;
	}
	return truncateLabel(formatModelName(value), 12);
}

/** Format token quantities for a compact description. */
function formatTokenCount(value) {
	const count = Number(value);
	if (!Number.isFinite(count) || count < 0) return '0';
	if (count >= 1000000) return `${(count / 1000000).toFixed(1)}M`;
	if (count >= 1000) return `${(count / 1000).toFixed(0)}k`;
	return String(Math.round(count));
}

/** Keep dynamic button labels inside Deckboard's narrow text area. */
function truncateLabel(value, maximumLength = 20) {
	const text = String(value || '');
	if (text.length <= maximumLength) return text;
	return `${text.slice(0, maximumLength - 1)}…`;
}

/** Convert one Codex window into a remaining-capacity graph. */
function createLimitValue(
	limit,
	fallbackTitle,
	planName,
	warning = ''
) {
	if (!limit || typeof limit !== 'object') {
		return {
			value: '0',
			title: fallbackTitle,
			description: truncateLabel(`${planName} | Not reported`, 20),
			suffix: '%',
		};
	}

	const usedPercent = normalizePercentage(limit.used_percent);
	if (usedPercent === null) {
		return {
			value: '0',
			title: fallbackTitle,
			description: truncateLabel(`${planName} | No usage`, 20),
			suffix: '%',
		};
	}

	const remainingPercent = Math.max(0, 100 - usedPercent);
	return {
		value: remainingPercent.toFixed(0),
		title: warning || `${formatWindow(limit.window_minutes)} Left`,
		description: truncateLabel([
			`Used ${usedPercent.toFixed(0)}%`,
			formatResetDateTime(limit.resets_at),
		]
			.filter(Boolean)
			.join(' | '), 20),
		suffix: '%',
	};
}

/** Sort reported windows from shortest to longest for consistent button placement. */
function getLimitWindows(rateLimits) {
	if (!rateLimits) return [];
	return [rateLimits.primary, rateLimits.secondary]
		.filter((limit) => limit && typeof limit === 'object')
		.sort(
			(left, right) =>
				(Number(left.window_minutes) || Number.MAX_SAFE_INTEGER) -
				(Number(right.window_minutes) || Number.MAX_SAFE_INTEGER)
		);
}

/** Build the current-session context remaining display. */
function createContextValue(session) {
	const tokens = session && session.tokens;
	const lastTokens = tokens && tokens.last;
	const contextWindow = tokens && tokens.contextWindow;
	const usedTokens = lastTokens && Number(lastTokens.total_tokens);
	const usedPercent =
		usedTokens && contextWindow
			? normalizePercentage((usedTokens / contextWindow) * 100)
			: null;
	const model = formatModelName(
		session && session.context && session.context.model
	);

	if (usedPercent === null) {
		return {
			value: '0',
			title: 'Context Unavailable',
			description: model,
			suffix: '%',
		};
	}

	return {
		value: (100 - usedPercent).toFixed(0),
		title: 'Context Left',
		description: truncateLabel(
			`${formatCompactModelName(
				session && session.context && session.context.model
			)} | ${formatTokenCount(usedTokens)}/${formatTokenCount(contextWindow)}`,
			20
		),
		suffix: '%',
	};
}

/** Build a running or last-turn duration display. */
function createTaskValue(session) {
	if (!session) {
		return {
			value: '0',
			title: 'No Session',
			description: 'Open a Codex session',
			suffix: 'm',
		};
	}

	const durationMinutes = Math.max(0, session.taskDurationMs / 60000);
	const context = session.context || {};
	const project = truncateLabel(
		path.basename(context.cwd || session.metadata.cwd || '') || 'Codex',
		8
	);
	const detail = truncateLabel(
		[formatCompactModelName(context.model), project].filter(Boolean).join(' | '),
		20
	);
	const durationValue =
		durationMinutes < 10
			? durationMinutes.toFixed(1)
			: durationMinutes.toFixed(0);

	return {
		value: durationValue,
		title: session.taskRunning ? 'Running' : 'Ready',
		description: detail,
		suffix: 'm',
	};
}

/** Build the account-plan and additional-credit display. */
function createAccountValue(rateLimits) {
	if (!rateLimits) {
		return {
			value: '0',
			title: 'Plan Unavailable',
			description: 'No account snapshot',
			suffix: '',
		};
	}

	const credits = rateLimits.credits || {};
	const balance = Number(credits.balance);
	const numericBalance = Number.isFinite(balance) ? balance : 0;
	const formattedBalance = Number.isInteger(numericBalance)
		? String(numericBalance)
		: numericBalance.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
	let description = 'No extra credits';
	if (credits.unlimited) description = 'Credits unlimited';
	else if (credits.has_credits) {
		description = `${formattedBalance} credits left`;
	}
	if (rateLimits.spend_control_reached) description = 'Spend control reached';
	else if (rateLimits.rate_limit_reached_type) {
		description = `Limit reached: ${rateLimits.rate_limit_reached_type}`;
	}

	return {
		value: formattedBalance,
		title: formatPlanName(rateLimits.plan_type),
		description: truncateLabel(description, 20),
		suffix: ' cr',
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
		this.displaySignatures = {};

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
				label: 'Limit Window 1',
				value: 'codex-primary-limit',
				icon: 'battery-half',
				mode: 'graph',
				fontIcon: 'fas',
				color: '#10A37F',
				input: [],
				display: { type: 'graph', defaultTitle: 'Codex Limit' },
			},
			{
				label: 'Limit Window 2',
				value: 'codex-secondary-limit',
				icon: 'hourglass-half',
				mode: 'graph',
				fontIcon: 'fas',
				color: '#7C5CFC',
				input: [],
				display: { type: 'graph', defaultTitle: 'Codex Limit' },
			},
			{
				label: 'Context Remaining',
				value: 'codex-context-remaining',
				icon: 'memory',
				mode: 'graph',
				fontIcon: 'fas',
				color: '#3498DB',
				input: [],
				display: { type: 'graph', defaultTitle: 'Context' },
			},
			{
				label: 'Task Status',
				value: 'codex-task-status',
				icon: 'stopwatch',
				mode: 'graph',
				fontIcon: 'fas',
				color: '#F39C12',
				input: [],
				display: { type: 'graph', defaultTitle: 'Task' },
			},
			{
				label: 'Plan and Credits',
				value: 'codex-plan-credits',
				icon: 'coins',
				mode: 'graph',
				fontIcon: 'fas',
				color: '#34495E',
				input: [],
				display: { type: 'graph', defaultTitle: 'Codex Plan' },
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

	/**
	 * Refresh changed labels on Deckboard Desktop before publishing to all clients.
	 *
	 * Desktop 3.2 keeps the first title, description, and suffix for an existing
	 * custom-value key, while mobile clients accept the newest object. Replacing
	 * only keys whose label signature changed makes both renderers converge
	 * without clearing graph history during value-only updates.
	 */
	publishValues(values) {
		const resetValues = {};
		let needsLabelReset = false;

		Object.keys(values).forEach((key) => {
			const item = values[key] || {};
			const signature = JSON.stringify({
				title: item.title || '',
				description: item.description || '',
				suffix: item.suffix || '',
			});
			if (
				this.displaySignatures[key] &&
				this.displaySignatures[key] !== signature
			) {
				resetValues[key] = '';
				needsLabelReset = true;
			}
			this.displaySignatures[key] = signature;
		});

		if (needsLabelReset) this.setValue(resetValues);
		this.setValue(values);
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

	/** Read the newest local snapshot and publish all safe Codex metrics. */
	async pollOnce() {
		if (this.pollInProgress) return;
		this.pollInProgress = true;

		try {
			const status = await readLatestCodexStatus({
				codexHome: this.getConfigValue('codexHome'),
			});
			const rateLimits = status.rateLimits;
			const windows = getLimitWindows(rateLimits);
			const planName = formatPlanName(rateLimits && rateLimits.plan_type);
			const limitWarning =
				rateLimits && rateLimits.rate_limit_reached_type
					? 'LIMIT REACHED'
					: '';

			this.publishValues({
				'codex-primary-limit': createLimitValue(
					windows[0],
					'Limit Unavailable',
					planName,
					limitWarning
				),
				'codex-secondary-limit': createLimitValue(
					windows[1],
					'Second Window',
					planName,
					limitWarning
				),
				'codex-context-remaining': createContextValue(status.session),
				'codex-task-status': createTaskValue(status.session),
				'codex-plan-credits': createAccountValue(rateLimits),
			});

			const state = JSON.stringify({
				windows: windows.map((window) => window.used_percent),
				plan: rateLimits && rateLimits.plan_type,
				model:
					status.session &&
					status.session.context &&
					status.session.context.model,
				running: status.session && status.session.taskRunning,
			});
			if (state !== this.lastLogState) {
				log.info(`[Codex Monitor] Status updated for ${planName}`);
				this.lastLogState = state;
			}
		} catch (error) {
			const message = getErrorMessage(error);
			const createUnavailable = () => ({
				value: '0',
				title: 'Codex Unavailable',
				description: 'Check Deckboard logs',
				suffix: '',
			});
			this.publishValues({
				'codex-primary-limit': createUnavailable(),
				'codex-secondary-limit': createUnavailable(),
				'codex-context-remaining': createUnavailable(),
				'codex-task-status': createUnavailable(),
				'codex-plan-credits': createUnavailable(),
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

	/** Pressing any display button requests an immediate refresh. */
	execute(action) {
		const refreshActions = new Set([
			'codex-primary-limit',
			'codex-secondary-limit',
			'codex-context-remaining',
			'codex-task-status',
			'codex-plan-credits',
		]);
		if (refreshActions.has(action)) this.pollOnce();
	}
}

module.exports = (props) => new CodexMonitor(props);
