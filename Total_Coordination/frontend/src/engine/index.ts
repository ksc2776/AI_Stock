export { SceneCanvas, type ExtendedSceneCanvasProps } from './SceneCanvas';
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
export * as PhotoTextureMapper from './PhotoTextureMapper';
export {
  DEFAULT_PHOTO_ADJUSTMENTS,
  buildFrontFacePhotoCanvas,
  buildHeadBackTexture,
  createProceduralSkinMaps,
  isSafeHttpsGlbUrl,
  isSafePhotoUrl,
  loadPhotoImage,
  type MultiViewPhotoInput,
  type PhotoProjectionAdjustments,
  type PhotoViewAngle,
  type ProceduralSkinMaps,
} from './PhotoTextureMapper';
export * as MaterialCustomizer from './MaterialCustomizer';
export {
  applyHeadBackTexture,
  applyPartMaterial,
  applyRealisticEyeMaterials,
  applyRealisticSkinMaterial,
  applySkinTone,
  collectMaterialTextures,
  disposeObject3D,
  ensureClonedMaterial,
  isFaceMesh,
  type PartMaterialOptions,
  type RealisticSkinMaps,
  type DisposeObject3DOptions,
} from './MaterialCustomizer';
