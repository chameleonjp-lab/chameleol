import { getLanguage, t, formatNumber } from '../i18n/i18n.js';
import { centiseconds, formatTime, TIME_ATTACK_BUILDING_COUNT, timeAttackBuildingCount, titleForTime } from '../rules/time-attack/v1/index.js';
import { hsvToHex, isValidHsv } from '../rules/v1/color.js';
import { createFallbackPortrait } from '../presentation/result-fallback-portrait.js';
import { h, isolatedText } from './dom.js';
import { createTimeAttackShare, isTimeAttackClear } from './time-attack-share.js';

export const TIME_ATTACK_RANKING_URL =
  (globalThis.location?.origin === "https://chameleonjp.com" ? 'https://chameleonjp.com/chameleonjp_lab/ranking.html?game=chameleol&tab=time-attack' : 'https://chameleonjp-lab.github.io/chameleonjp_lab/ranking.html?game=chameleol&tab=time-attack');

const TA_RANK_LIMIT = 30;

function validateTop30(page) {
  if (page?.course !== 'all' || !Number.isSafeInteger(page.version) || page.version < 0 ||
      !Array.isArray(page.rows) || page.rows.length > TA_RANK_LIMIT) throw Error('invalid_time_attack_ranking');
  for (const [i, row] of page.rows.entries()) {
    const prior = page.rows[i - 1];
    if (!row || row.position !== i + 1 || !Number.isSafeInteger(row.rank) || row.rank < 1 ||
        row.rank > row.position || typeof row.name !== 'string' || !row.name.trim() || row.family !== 'all' ||
        !Number.isSafeInteger(row.elapsedCs) || row.elapsedCs <= 0 ||
        (prior && prior.elapsedCs > row.elapsedCs) ||
        row.rank !== (prior?.elapsedCs === row.elapsedCs ? prior.rank : row.position))
      throw Error('invalid_time_attack_ranking_row');
  }
  return page.rows;
}

export function createTimeAttackTop30({ api, isCurrent, onChange, canAccept = false }) {
  let state = { status: 'idle', rows: [] };
  let requestVersion = 0;
  let refreshedAfterAcceptance = false;
  function show(status, rows = []) {
    state = { status, rows };
    onChange();
  }

  async function read() {
    if (!api.configured) { show('unavailable'); return; }
    const ownVersion = ++requestVersion;
    const isLatest = () => isCurrent() && ownVersion === requestVersion;
    show('loading');
    try {
      const rows = validateTop30(await api.get('time-attack-ranking', { course: 'all', limit: TA_RANK_LIMIT }));
      if (isLatest()) show(rows.length ? 'ready' : 'empty', rows);
    } catch {
      if (isLatest()) show('error');
    }
  }

  return {
    get state() { return state; },
    async load({ retry = false } = {}) {
      if (!isCurrent() || (retry ? state.status !== 'error' : state.status !== 'idle')) return;
      await read();
    },
    async observeAcceptance(official) {
      if (!isCurrent() || !canAccept || official !== true || refreshedAfterAcceptance) return;
      refreshedAfterAcceptance = true;
      await read();
    },
  };
}

export function renderTimeAttackTop30(ranking, lang = getLanguage()) {
  const { status, rows } = ranking.state;
  const label = t('ranking.title', null, lang);
  const statusKey = {
    idle: 'ranking.loading', loading: 'ranking.loading', empty: 'ranking.empty',
    error: 'ranking.error', unavailable: 'ranking.notConfigured',
  }[status];
  const statusText = statusKey ? t(statusKey, null, lang) : '';
  return h('section', { class: 'ranking ranking-result', 'aria-label': label, 'data-testid': 'ta-top30' }, [
    h('h2', {}, label),
    h('p', { role: 'status', 'data-testid': 'ta-top30-status' }, statusText),
    status === 'ready' && h('ol', { class: 'rank-list', tabindex: 0, 'aria-label': label },
      rows.map(row => h('li', { class: 'rank-row', 'data-rank': row.rank }, [
        h('span', { class: 'rank-no' }, t('ranking.rankNo', { n: formatNumber(row.rank, {}, lang) }, lang)),
        h('span', { class: 'rank-name' }, isolatedText(row.name)),
        h('span', { class: 'rank-avg' }, formatTime(row.elapsedCs, lang)),
      ]))),
    status === 'error' && h('button', { class: 'btn btn-small', type: 'button',
      'data-testid': 'ta-top30-retry', onClick: () => ranking.load({ retry: true }),
    }, t('common.retry', null, lang)),
  ]);
}

const STATUS_KEYS = Object.freeze({
  local_only: 'result.status.unranked',
  not_received: 'result.status.pending',
  uploading: 'result.status.sending',
  verifying: 'result.status.verifying',
  official: 'ta.status.official',
  no_rank: 'ta.status.noRank',
  pending_review: 'result.status.pendingReview',
  rejected: 'ta.status.rejected',
  under_review: 'result.status.underReview',
  too_large: 'ta.status.tooLarge',
  retryable_failed: 'result.status.retryable',
  permanent_failed: 'ta.status.noRank',
  storage_failed: 'ta.storageFailed',
});

function readTrickyColors(colors) {
  return !Array.isArray(colors) ? [] : colors.slice(0, 3).filter(item => item && isValidHsv(item.hsv) &&
    Number.isSafeInteger(item.elapsedMs) && item.elapsedMs > 0 && Number.isInteger(item.building));
}

function renderTrickyColors(items, lang) {
  if (!items.length) return null;
  const chameleons = items.map(({ hsv, elapsedMs, building }) => {
    const portrait = h('div', { class: 'ta-tricky-portrait', 'aria-hidden': 'true' },
      h('span', { class: 'ta-tricky-swatch' }));
    createFallbackPortrait({ hero: { status: 'wall', hsv, outlineBuilding: building } })
      .then(({ image, dispose }) => {
        if (portrait.isConnected) portrait.replaceChildren(image);
        else dispose();
      }).catch(() => {});
    const time = formatTime(centiseconds(elapsedMs), lang);
    const card = h('figure', { class: 'ta-tricky-color' }, [
      portrait, h('figcaption', {}, time),
    ]);
    card.style.setProperty('--ta-target-color', hsvToHex(hsv));
    return card;
  });
  return h('section', { class: 'ta-tricky-colors', 'data-testid': 'ta-tricky-colors' }, [
    h('h2', {}, t('ta.trickyColors', null, lang)), h('div', { class: 'ta-tricky-row' }, chameleons),
  ]);
}

export function createTimeAttackResult({
  result,
  bestElapsedCs = null,
  newBest = false,
  status = 'local_only',
  onRetry,
  onHome,
  onReview,
  onResend,
  reviewRequested = false,
  ranking = null,
  lang = getLanguage(),
}) {
  const translate = (key, params) => t(key, params, lang);
  const cleared = isTimeAttackClear(result);
  const total = timeAttackBuildingCount(result.rulesVersion);
  const time = formatTime(result.elapsedCs, lang);
  const title = cleared ? translate(titleForTime(result.elapsedCs, result.rulesVersion) ?? 'ta.cleared', { total }) : null;
  const label = cleared ? translate('ta.clearTime', { total })
    : translate('ta.quitSummary', { count: formatNumber(result.clearedCount, {}, lang), total });
  const best = bestElapsedCs == null ? null : translate('ta.best', { time: formatTime(bestElapsedCs, lang) });
  const badge = cleared && newBest ? translate('ta.newBest') : null;
  const colors = readTrickyColors(result.trickyColors);
  const statusKey = status === 'official' && total !== TIME_ATTACK_BUILDING_COUNT ? 'ta.status.archived'
    : Object.hasOwn(STATUS_KEYS, status) ? STATUS_KEYS[status] : STATUS_KEYS.not_received;
  const action = (key, onClick, testid, className = 'btn') =>
    h('button', { type: 'button', class: className, onClick, 'data-testid': testid }, translate(key));

  return h('main', { class: 'screen result time-attack-result', 'data-testid': 'ta-result' }, [
    h('h1', { class: 'result-title' }, translate('ta.mode')),
    h('div', { class: 'time-attack-result-main' }, [
      h('p', { class: 'time-attack-result-label' }, label),
      title && h('p', { class: 'time-attack-result-title', 'data-testid': 'ta-result-title' }, title),
      h('p', { class: 'time-attack-result-time', 'data-testid': 'ta-result-time' }, time),
      renderTrickyColors(colors, lang),
    ]),
    best && h('p', { class: 'note' }, best),
    badge && h('p', { class: 'time-attack-result-new-best' }, badge),
    h('p', { class: 'note', role: 'status', 'data-testid': 'ta-result-status' }, translate(statusKey)),
    status === 'retryable_failed' && onResend && action('ta.retry', onResend, 'ta-resend'),
    status === 'rejected' && !reviewRequested && onReview && action('records.requestReview', onReview, 'ta-request-review'),
    h('div', { class: 'result-actions' }, [
      action('ta.again', onRetry, 'ta-again', 'btn btn-primary'),
      h('a', { class: 'btn', href: TIME_ATTACK_RANKING_URL, 'data-testid': 'ta-ranking' }, translate('ranking.title')),
      createTimeAttackShare(result, lang, {
        mode: translate('ta.mode'), title, label, time, best, badge,
        trickyHeading: translate('ta.trickyColors'),
        tricky: colors.map(item => ({
          ...item, color: hsvToHex(item.hsv), time: formatTime(centiseconds(item.elapsedMs), lang),
        })),
      }),
      action('ta.homeAction', onHome, 'ta-home'),
    ]),
    ranking && renderTimeAttackTop30(ranking, lang),
  ]);
}
