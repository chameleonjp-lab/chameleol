import { getLanguage, t } from '../i18n/i18n.js';
import { formatTime, HOLD_MS, isTimeAttackCentiseconds, TIME_ATTACK_BUILDING_COUNT, timeAttackBuildingCount } from '../rules/time-attack/v1/index.js';
import { GAME_URL, xShareForm } from './share.js';
import { h } from './dom.js';
import { sharePreparedResult } from './share-card.js';
import { createFallbackPortrait } from '../presentation/result-fallback-portrait.js';
import { rtext } from '../presentation/result-card-text.js';

const HASHTAG = '#カメレオる';

export function isTimeAttackClear(result) {
  const total = timeAttackBuildingCount(result?.rulesVersion);
  const minClearMs = total * HOLD_MS;
  return Boolean(
    total &&
    (result?.reason ?? result?.endReason) === 'cleared' &&
    result.clearedCount === total &&
    (result.elapsedMs == null || result.elapsedMs >= minClearMs) &&
    isTimeAttackCentiseconds(result.elapsedCs) &&
    result.elapsedCs >= minClearMs / 10,
  );
}

function shareLines(result, lang) {
  if (!isTimeAttackClear(result)) return null;
  const time = formatTime(result.elapsedCs, lang, { share: true });
  return [
    timeAttackBuildingCount(result.rulesVersion) === TIME_ATTACK_BUILDING_COUNT
      ? `${t('ta.mode', null, lang)} (${t('ta.homeNote', null, lang)})`
      : t('ta.mode', null, lang),
    t('ta.shareRecord', { time }, lang),
    HASHTAG,
  ];
}

export function buildTimeAttackShareText(result, lang = getLanguage()) {
  const lines = shareLines(result, lang);
  return lines ? [...lines, GAME_URL].join('\n') : null;
}

export function createTimeAttackShare(result, lang = getLanguage(), model = null) {
  if (model) return createTimeAttackImageShare(model, lang);
  const lines = shareLines(result, lang);
  return lines ? xShareForm(lines.join('\n'), 'ta-share', { lang }).el : null;
}

const W = 1200;
const H = 630;
const FONT = 'system-ui, sans-serif';
const TEXT_FALLBACK_MS = 1200;
const TEXT_SHARE_LABELS = {
  ja: '画像なしでXに投稿', en: 'Post to X without the image',
  es: 'Publicar en X sin imagen', 'pt-BR': 'Publicar no X sem imagem',
  'zh-Hans': '在 X 上发布，不附图片', 'zh-Hant': '在 X 上發佈，不附圖片',
  fr: 'Publier sur X sans image', de: 'Ohne Bild auf X posten',
  ko: '이미지 없이 X에 게시', ru: 'Опубликовать в X без изображения',
  it: 'Pubblica su X senza immagine', id: 'Posting ke X tanpa gambar',
  tr: 'X’te görselsiz paylaş', vi: 'Đăng lên X không kèm ảnh',
  th: 'โพสต์บน X โดยไม่แนบภาพ',
};

export async function drawTimeAttackShare(canvas, model, lang, portraitFactory = createFallbackPortrait) {
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('Canvas unavailable');
  ctx.direction = ['ar', 'fa', 'he', 'ur'].includes(lang.split('-')[0]) ? 'rtl' : 'ltr';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#102a43');
  bg.addColorStop(1, '#102b2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#92ffb0';
  ctx.strokeRect(26, 26, W - 52, H - 52);
  function line(value, y, size, color, weight = 700, max = 1040, x = W / 2) {
    if (!value) return;
    ctx.fillStyle = color;
    do { ctx.font = weight + ' ' + size + 'px ' + FONT; }
    while (ctx.measureText(value).width > max && --size >= 21);
    ctx.fillText(value, x, y, max);
  }
  line(t('app.title', null, lang), 62, 27, '#adf6ff');
  line(model.mode, 109, 45, '#ecfaff', 850);
  line(model.label, 159, 32, '#c6e6f1');
  line(model.title, 208, 36, '#f4dd8a', 850);
  line(model.time, model.title ? 289 : 260, 86, '#fff', 900);
  line(model.best, 361, 31, '#c6e6f1');
  line(model.badge, 403, 31, '#92ffb0', 850);

  if (model.tricky.length) {
    line(model.trickyHeading, 448, 28, '#d9f5ff');
    const center = i => W / 2 + (i - (model.tricky.length - 1) / 2) * 240;
    await Promise.all(model.tricky.map(async (item, i) => {
      const x = center(i);
      let portrait;
      try {
        portrait = await portraitFactory({hero: {status: 'wall', hsv: item.hsv, outlineBuilding: item.building}});
        const src = portrait.image;
        const sw = src.naturalWidth || src.width;
        const sh = src.naturalHeight || src.height;
        if (!sw || !sh) throw Error('Portrait unavailable');
        const scale = Math.min(185 / sw, 93 / sh);
        ctx.drawImage(src, x - sw * scale / 2, 465, sw * scale, sh * scale);
      } catch {
        ctx.fillStyle = item.color;
        ctx.beginPath();
        ctx.arc(x, 509, 25, 0, Math.PI * 2);
        ctx.fill();
      } finally { portrait?.dispose?.(); }
      line(item.time, 573, 28, '#ecfaff', 700, 200, x);
    }));
  }
}
function createTimeAttackImageShare(model, lang) {
  const tx = key => rtext(key, undefined, lang) ?? t(key, null, lang);
  const labels = [model.mode, model.label, model.title, model.time, model.best, model.badge, HASHTAG].filter(Boolean);
  const text = labels.join('\n');
  const fallback = xShareForm(text, 'ta-share-intent', {lang}).el;
  const wrapper = h('div', {class: 'ta-image-share'});
  const announce = h('p', {class: 'note', role: 'status'});
  const save = h('button', {type:'button', class:'btn', 'data-testid':'ta-share-save', disabled:true}, tx('card.save'));
  const primary = h('button', {type:'button', class:'btn btn-x', 'data-testid':'ta-share', disabled:true}, t('share.button', null, lang));
  const textButton = fallback.querySelector('button');
  const alternatives = h('div', {}, [save, fallback]);
  alternatives.hidden = true;
  wrapper.append(primary, announce, alternatives);
  const revision = 1; // This element represents a single result+locale; app repaint replaces it.
  let prepared, busy = false;
  function showTextComposer() {
    textButton.textContent = TEXT_SHARE_LABELS[lang] ?? TEXT_SHARE_LABELS.en;
    alternatives.hidden = false;
  }
  function showAlternatives(key) {
    showTextComposer();
    announce.textContent = tx(key);
  }
  primary.addEventListener('click', async () => {
    if (!prepared || busy || !wrapper.isConnected) return;
    busy = true;
    primary.disabled = true;
    try {
      const outcome = await sharePreparedResult({prepared,currentRevision:revision,text,url:GAME_URL});
      if (!wrapper.isConnected) return;
      if (outcome === 'failed' || outcome === 'unavailable') showAlternatives('card.shareUnavailable');
      else announce.textContent = '';
    } finally {
      busy = false;
      if (wrapper.isConnected) primary.disabled = false;
    }
  });
  save.addEventListener('click', () => {
    if (!prepared || !wrapper.isConnected) return;
    const url = URL.createObjectURL(prepared.file);
    const link = h('a', {href:url, download:prepared.file.name});
    wrapper.append(link);
    try { link.click(); }
    finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 45_000); }
  });
  const canvas = document.createElement('canvas');
  announce.textContent = tx('card.preparing');
  save.hidden = true;
  // Keep text sharing available if a font or portrait stalls, without cancelling the PNG.
  const textFallbackTimer = setTimeout(() => {
    if (wrapper.isConnected && !prepared) showTextComposer();
  }, TEXT_FALLBACK_MS);
  Promise.resolve(document.fonts?.ready).then(() => drawTimeAttackShare(canvas, model, lang))
    .then(() => new Promise(resolve => canvas.toBlob(resolve, 'image/png')))
    .then(blob => {
      if (!wrapper.isConnected) return;
      if (!blob?.size || blob.type !== 'image/png') throw Error('PNG unavailable');
      prepared = {file:new File([blob], 'chameleol-time-attack.png', {type:'image/png'}), revision};
      primary.disabled = false;
      save.disabled = false;
      save.hidden = false;
      announce.textContent = '';
    }).catch(() => {
      if (wrapper.isConnected) showAlternatives('card.failed');
    }).finally(() => {
      clearTimeout(textFallbackTimer);
      canvas.width = canvas.height = 0;
    });
  return wrapper;
}
