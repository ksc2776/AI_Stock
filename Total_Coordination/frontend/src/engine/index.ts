export { SceneCanvas } from './SceneCanvas';
export { AvatarRig, type AvatarRigProps } from './AvatarRig';
export * as MorphBinder from './MorphBinder';
export {
  betasToMorphWeights,
  clampMorphWeights,
  interpolateMorphWeights,
  applyMorphWeightsToObject,
} from './MorphBinder';
export { MakeupCompositor } from './MakeupCompositor';
export * as MaterialCustomizer from './MaterialCustomizer';
export {
  applyPartMaterial,
  applySkinTone,
  disposeObject3D,
  ensureClonedMaterial,
  isFaceMesh,
  type PartMaterialOptions,
  type DisposeObject3DOptions,
} from './MaterialCustomizer';
