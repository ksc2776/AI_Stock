export { SceneCanvas } from './SceneCanvas';
export { AvatarRig, type AvatarRigProps } from './AvatarRig';
export * as AssetCache from './AssetCache';
export {
  MAX_CACHE_ENTRIES,
  loadCachedGlbInstance,
  clearAssetCache,
  getAssetCacheStats,
  type GlbLoaderLike,
  type AssetCacheStats,
} from './AssetCache';
export * as MorphBinder from './MorphBinder';
export {
  HEIGHT_MORPH_SPAN,
  SLOT_ANCHOR_HEIGHT_M,
  betasToMorphWeights,
  clampMorphWeights,
  interpolateMorphWeights,
  applyMorphWeightsToObject,
  computeSlotAnchorOffsetY,
  applySlotAnchorTransform,
  type AttachmentSlot,
} from './MorphBinder';
export { MakeupCompositor } from './MakeupCompositor';
export * as MaterialCustomizer from './MaterialCustomizer';
export {
  applyPartMaterial,
  applySkinTone,
  collectMaterialTextures,
  disposeObject3D,
  ensureClonedMaterial,
  isFaceMesh,
  type PartMaterialOptions,
  type DisposeObject3DOptions,
} from './MaterialCustomizer';
