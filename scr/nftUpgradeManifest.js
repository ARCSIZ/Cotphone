const fs = require('fs');
const path = require('path');
const { pool } = require('./db/pool');

// Источник правды по атрибутам апгрейда (Модель/Узор/Фон) и их шансам выпадения.
// ВАЖНО: файл лежит внутри backend-etap3/data/, а НЕ в frontend/assets/ — на Railway
// (и похожих хостингах) фронтенд и бэкенд деплоятся как два отдельных сервиса с
// разными файловыми системами, поэтому бэкенд физически не видит папку frontend/.
// Фронтенду манифест отдаётся через GET /api/wallet/nft/upgrade-manifest (см. routes/wallet.js),
// а не читается напрямую с диска — так он остаётся один источник правды в обоих местах.
const MANIFEST_PATH = path.join(__dirname, '..', 'data', 'nft-upgrade-manifest.json');

let manifest = { models: [], backgrounds: [], patterns: [] };

function loadManifestFromDisk() {
  try {
    const raw = fs.readFileSync(MANIFEST_PATH, 'utf8');
    manifest = JSON.parse(raw);
  } catch (e) {
    console.error('[nftUpgradeManifest] failed to read manifest file:', e.message);
    manifest = { models: [], backgrounds: [], patterns: [] };
  }
  return manifest;
}

/** Заливает справочники в БД (upsert по slug), чтобы они были видны и напрямую через SQL. */
async function syncManifestToDb() {
  const m = manifest;
  for (const model of m.models) {
    await pool.query(
      `INSERT INTO nft_upgrade_models (slug, name, rarity_percent)
       VALUES ($1, $2, $3)
       ON CONFLICT (slug) DO UPDATE SET name = $2, rarity_percent = $3`,
      [model.slug, model.name, model.rarityPercent]
    );
  }
  for (const bg of m.backgrounds) {
    await pool.query(
      `INSERT INTO nft_upgrade_backgrounds (slug, name, color1, color2, rarity_percent)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (slug) DO UPDATE SET name = $2, color1 = $3, color2 = $4, rarity_percent = $5`,
      [bg.slug, bg.name, bg.color1, bg.color2, bg.rarityPercent]
    );
  }
  for (const p of m.patterns) {
    await pool.query(
      `INSERT INTO nft_upgrade_patterns (slug, name, rarity_percent)
       VALUES ($1, $2, $3)
       ON CONFLICT (slug) DO UPDATE SET name = $2, rarity_percent = $3`,
      [p.slug, p.name, p.rarityPercent]
    );
  }
  console.log(`[nftUpgradeManifest] synced ${m.models.length} models, ${m.backgrounds.length} backgrounds, ${m.patterns.length} patterns`);
}

async function initNftUpgradeManifest() {
  loadManifestFromDisk();
  await syncManifestToDb();
}

/** Взвешенный случайный выбор одного элемента массива по полю rarityPercent. */
function weightedPick(items) {
  const total = items.reduce((sum, it) => sum + Number(it.rarityPercent || 0), 0);
  if (total <= 0) return items[Math.floor(Math.random() * items.length)];
  let r = Math.random() * total;
  for (const it of items) {
    r -= Number(it.rarityPercent || 0);
    if (r <= 0) return it;
  }
  return items[items.length - 1];
}

/** Разыгрывает полный набор атрибутов апгрейда: { model, background, pattern }. */
function rollUpgradeAttributes() {
  if (!manifest.models.length || !manifest.backgrounds.length || !manifest.patterns.length) {
    loadManifestFromDisk();
  }
  return {
    model: weightedPick(manifest.models),
    background: weightedPick(manifest.backgrounds),
    pattern: weightedPick(manifest.patterns),
  };
}

function getManifest() {
  return manifest;
}

module.exports = { initNftUpgradeManifest, rollUpgradeAttributes, getManifest };
