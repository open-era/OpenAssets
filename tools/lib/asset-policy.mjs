// SPDX-License-Identifier: MIT
/**
 * Canonical OpenAssets asset-type policy registry (zero external dependencies, pure Node ESM).
 *
 * Fail-closed contract: every file format entering the OpenAssets catalog or ingestion pipeline
 * MUST declare its complete policy here (category, visual/preview/thumb/high-res/modelFacts
 * requirements, sitemap & image-sitemap eligibility, alpha support, and allowed asset types).
 * Any undeclared format is rejected fail-closed by `assertFormatPolicy` and `validateAssetPolicy`.
 */

/** Canonical ingestion & validation pipeline version. Bump whenever validation or derivative contracts change. */
export const PIPELINE_VERSION = '2027-01-01.1';

/** Valid OpenAssets raster image `type` values. */
const IMAGE_TYPES = Object.freeze(['background', 'sprite', 'portrait', 'icon', 'texture', 'ui']);
/** Valid OpenAssets 3D model `type` values. */
const MODEL_TYPES = Object.freeze(['model']);
/** Valid OpenAssets HDRI `type` values. */
const HDRI_TYPES = Object.freeze(['background', 'texture']);
/** Valid OpenAssets 3D LUT `type` values. */
const LUT_TYPES = Object.freeze(['texture']);
/** Valid OpenAssets audio `type` values. */
const AUDIO_TYPES = Object.freeze(['sound', 'music']);

export const REQUIRED_POLICY_FIELDS = Object.freeze([
  'format',
  'category',
  'visual',
  'requiresPreview',
  'requiresThumb',
  'requiresHighResPreview',
  'requiresModelFacts',
  'previewKind',
  'previewExt',
  'supportsAlpha',
  'sitemapEligible',
  'imageSitemapEligible',
  'allowedTypes',
]);

export class AssetPolicyError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AssetPolicyError';
    this.code = code;
    this.details = details;
  }
}

function definePolicy(entry) {
  for (const field of REQUIRED_POLICY_FIELDS) {
    if (!Object.hasOwn(entry, field)) {
      throw new AssetPolicyError(
        'INCOMPLETE_FORMAT_POLICY',
        `Format policy for "${String(entry?.format)}" is missing required field "${field}"`,
        { format: entry?.format ?? null, field },
      );
    }
  }
  return Object.freeze({
    canonicalFormat: entry.format,
    catalogSupported: true,
    ...entry,
    allowedTypes: Object.freeze([...entry.allowedTypes]),
  });
}

/**
 * Frozen canonical policy map for every recognized asset format.
 * `catalogSupported: true` marks canonical formats enabled in `catalog/<pack>.json` and the offline CLI;
 * non-canonical extension aliases (`jpeg` -> `jpg`) and web-only formats (`gif`) still declare full policy
 * so validators and site builders share one authoritative table.
 */
export const ASSET_FORMAT_POLICY = Object.freeze({
  png: definePolicy({
    format: 'png',
    canonicalFormat: 'png',
    catalogSupported: true,
    category: 'image',
    visual: true,
    requiresPreview: true,
    requiresThumb: true,
    requiresHighResPreview: true,
    requiresModelFacts: false,
    previewKind: 'image',
    previewExt: 'webp',
    supportsAlpha: true,
    sitemapEligible: true,
    imageSitemapEligible: true,
    allowedTypes: IMAGE_TYPES,
  }),
  webp: definePolicy({
    format: 'webp',
    canonicalFormat: 'webp',
    catalogSupported: true,
    category: 'image',
    visual: true,
    requiresPreview: true,
    requiresThumb: true,
    requiresHighResPreview: true,
    requiresModelFacts: false,
    previewKind: 'image',
    previewExt: 'webp',
    supportsAlpha: true,
    sitemapEligible: true,
    imageSitemapEligible: true,
    allowedTypes: IMAGE_TYPES,
  }),
  jpg: definePolicy({
    format: 'jpg',
    canonicalFormat: 'jpg',
    catalogSupported: true,
    category: 'image',
    visual: true,
    requiresPreview: true,
    requiresThumb: true,
    requiresHighResPreview: true,
    requiresModelFacts: false,
    previewKind: 'image',
    previewExt: 'webp',
    supportsAlpha: false,
    sitemapEligible: true,
    imageSitemapEligible: true,
    allowedTypes: IMAGE_TYPES,
  }),
  jpeg: definePolicy({
    format: 'jpeg',
    canonicalFormat: 'jpg',
    catalogSupported: false,
    category: 'image',
    visual: true,
    requiresPreview: true,
    requiresThumb: true,
    requiresHighResPreview: true,
    requiresModelFacts: false,
    previewKind: 'image',
    previewExt: 'webp',
    supportsAlpha: false,
    sitemapEligible: true,
    imageSitemapEligible: true,
    allowedTypes: IMAGE_TYPES,
  }),
  gif: definePolicy({
    format: 'gif',
    canonicalFormat: 'gif',
    catalogSupported: false,
    category: 'image',
    visual: true,
    requiresPreview: true,
    requiresThumb: true,
    requiresHighResPreview: true,
    requiresModelFacts: false,
    previewKind: 'image',
    previewExt: 'webp',
    supportsAlpha: true,
    sitemapEligible: true,
    imageSitemapEligible: true,
    allowedTypes: IMAGE_TYPES,
  }),
  glb: definePolicy({
    format: 'glb',
    canonicalFormat: 'glb',
    catalogSupported: true,
    category: 'model',
    visual: true,
    requiresPreview: true,
    requiresThumb: true,
    requiresHighResPreview: true,
    requiresModelFacts: true,
    previewKind: 'model-render',
    previewExt: 'webp',
    supportsAlpha: true,
    sitemapEligible: true,
    imageSitemapEligible: true,
    allowedTypes: MODEL_TYPES,
  }),
  hdr: definePolicy({
    format: 'hdr',
    canonicalFormat: 'hdr',
    catalogSupported: true,
    category: 'hdri',
    visual: true,
    requiresPreview: true,
    requiresThumb: true,
    requiresHighResPreview: true,
    requiresModelFacts: false,
    previewKind: 'hdri-tonemap',
    previewExt: 'webp',
    supportsAlpha: false,
    sitemapEligible: true,
    imageSitemapEligible: true,
    allowedTypes: HDRI_TYPES,
  }),
  cube: definePolicy({
    format: 'cube',
    canonicalFormat: 'cube',
    catalogSupported: true,
    category: 'lut',
    visual: true,
    requiresPreview: true,
    requiresThumb: true,
    requiresHighResPreview: true,
    requiresModelFacts: false,
    previewKind: 'lut-compare',
    previewExt: 'webp',
    supportsAlpha: false,
    sitemapEligible: true,
    imageSitemapEligible: true,
    allowedTypes: LUT_TYPES,
  }),
  wav: definePolicy({
    format: 'wav',
    canonicalFormat: 'wav',
    catalogSupported: true,
    category: 'audio',
    visual: false,
    requiresPreview: false,
    requiresThumb: false,
    requiresHighResPreview: false,
    requiresModelFacts: false,
    previewKind: null,
    previewExt: null,
    supportsAlpha: false,
    sitemapEligible: true,
    imageSitemapEligible: false,
    allowedTypes: AUDIO_TYPES,
  }),
  mp3: definePolicy({
    format: 'mp3',
    canonicalFormat: 'mp3',
    catalogSupported: true,
    category: 'audio',
    visual: false,
    requiresPreview: false,
    requiresThumb: false,
    requiresHighResPreview: false,
    requiresModelFacts: false,
    previewKind: null,
    previewExt: null,
    supportsAlpha: false,
    sitemapEligible: true,
    imageSitemapEligible: false,
    allowedTypes: AUDIO_TYPES,
  }),
  ogg: definePolicy({
    format: 'ogg',
    canonicalFormat: 'ogg',
    catalogSupported: true,
    category: 'audio',
    visual: false,
    requiresPreview: false,
    requiresThumb: false,
    requiresHighResPreview: false,
    requiresModelFacts: false,
    previewKind: null,
    previewExt: null,
    supportsAlpha: false,
    sitemapEligible: true,
    imageSitemapEligible: false,
    allowedTypes: AUDIO_TYPES,
  }),
});

/** Every format with a declared policy entry (including aliases and web-policy formats). */
export const ALL_POLICY_FORMATS = new Set(Object.keys(ASSET_FORMAT_POLICY));

/** Canonical OpenAssets catalog formats derived strictly from ASSET_FORMAT_POLICY. */
export const SUPPORTED_FORMATS = new Set(
  Object.values(ASSET_FORMAT_POLICY)
    .filter(policy => policy.catalogSupported)
    .map(policy => policy.format),
);

/** Canonical raster image formats derived strictly from ASSET_FORMAT_POLICY. */
export const IMAGE_FORMATS = new Set(
  Object.values(ASSET_FORMAT_POLICY)
    .filter(policy => policy.catalogSupported && policy.category === 'image')
    .map(policy => policy.format),
);

/** All visual formats (raster images, 3D models, HDRIs, 3D LUTs) derived strictly from ASSET_FORMAT_POLICY. */
export const VISUAL_FORMATS = new Set(
  Object.values(ASSET_FORMAT_POLICY)
    .filter(policy => policy.visual)
    .map(policy => policy.format),
);

/** Strict format pattern derived from SUPPORTED_FORMATS. */
export const SUPPORTED_FORMAT_RE = new RegExp(`^(${[...SUPPORTED_FORMATS].join('|')})$`);

/** Normalize a raw format extension string without guessing unknown formats. */
export function normalizeFormatKey(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase().replace(/^\./, '');
}

/** Returns true when `format` is a canonical catalog-supported OpenAssets format. */
export function isSupportedFormat(format) {
  return typeof format === 'string' && SUPPORTED_FORMATS.has(format);
}

/** Look up the frozen policy for `format`, or return `null` if undeclared. */
export function getFormatPolicy(format) {
  const key = normalizeFormatKey(format);
  if (!key || !Object.hasOwn(ASSET_FORMAT_POLICY, key)) return null;
  return ASSET_FORMAT_POLICY[key];
}

/**
 * Fail-closed policy lookup.
 * Throws `AssetPolicyError('UNDECLARED_FORMAT')` for any format without a complete entry in `ASSET_FORMAT_POLICY`,
 * and `AssetPolicyError('UNSUPPORTED_CATALOG_FORMAT')` when `requireCatalogSupported` is set for non-catalog formats.
 */
export function assertFormatPolicy(format, { requireCatalogSupported = false } = {}) {
  const key = normalizeFormatKey(format);
  const policy = getFormatPolicy(key);
  if (!policy) {
    throw new AssetPolicyError(
      'UNDECLARED_FORMAT',
      `Undeclared asset format "${String(format)}": every format must declare its full policy in ASSET_FORMAT_POLICY before entering the pipeline`,
      { format: format ?? null },
    );
  }
  for (const field of REQUIRED_POLICY_FIELDS) {
    if (!Object.hasOwn(policy, field)) {
      throw new AssetPolicyError(
        'INCOMPLETE_FORMAT_POLICY',
        `Format policy for "${policy.format}" is missing required field "${field}"`,
        { format: policy.format, field },
      );
    }
  }
  if (requireCatalogSupported && !policy.catalogSupported) {
    throw new AssetPolicyError(
      'UNSUPPORTED_CATALOG_FORMAT',
      `Format "${policy.format}" is not enabled for catalog storage (canonical format: "${policy.canonicalFormat}")`,
      { format: policy.format, canonicalFormat: policy.canonicalFormat },
    );
  }
  return policy;
}

/**
 * Validate an asset object against its declared format policy.
 * Always fails closed on undeclared formats and forbids `preview: null` on visual formats requiring previews.
 */
export function validateAssetPolicy(asset, opts = {}) {
  const errors = [];
  const label = asset?.id || asset?.assetId || 'asset';
  if (!asset || typeof asset !== 'object' || Array.isArray(asset)) {
    return { ok: false, policy: null, errors: ['Asset must be a non-null object'] };
  }

  let policy = null;
  try {
    policy = assertFormatPolicy(asset.format, {
      requireCatalogSupported: Boolean(opts.requireCatalogSupported),
    });
  } catch (err) {
    return { ok: false, policy: null, errors: [err.message] };
  }

  if (opts.checkAllowedTypes !== false && asset.type !== undefined && asset.type !== null) {
    if (!policy.allowedTypes.includes(asset.type)) {
      errors.push(
        `Asset type "${asset.type}" is not allowed for format "${policy.format}" on ${label} (allowed: ${policy.allowedTypes.join(', ')})`,
      );
    }
  }

  if (opts.checkAlpha !== false && asset.alpha === true && !policy.supportsAlpha) {
    errors.push(`Format "${policy.format}" does not support alpha transparency on ${label}`);
  }

  if (opts.checkModelFacts !== false && policy.requiresModelFacts) {
    if (!asset.modelFacts || typeof asset.modelFacts !== 'object' || Array.isArray(asset.modelFacts)) {
      errors.push(`Missing required modelFacts for format "${policy.format}" on ${label}`);
    }
  }

  if (policy.requiresPreview) {
    if (asset.preview === null) {
      errors.push(`Explicit preview: null is forbidden for visual format "${policy.format}" on ${label}`);
    } else if (asset.preview !== undefined && (typeof asset.preview !== 'string' || !asset.preview.trim())) {
      errors.push(`Invalid preview value for visual format "${policy.format}" on ${label}`);
    } else if (opts.requirePreviews) {
      const hasPreviewUrl = typeof asset.preview === 'string' && asset.preview.trim().length > 0;
      const hasVerifiedReceipt = Boolean(opts.hasVerifiedPreviewReceipt);
      if (!hasPreviewUrl && !hasVerifiedReceipt) {
        errors.push(`Missing required preview (${policy.previewKind}) for visual format "${policy.format}" on ${label}`);
      }
    }
  }

  return { ok: errors.length === 0, policy, errors };
}
