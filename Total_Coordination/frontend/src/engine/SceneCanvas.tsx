import {
  Component,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { ContactShadows, OrbitControls } from '@react-three/drei';
import type {
  CameraPreset,
  SceneCanvasProps,
} from '@contracts/catalog_types';
import type { MultiViewPhotoInput } from './PhotoTextureMapper';
import { AvatarRig } from './AvatarRig';

export interface ExtendedSceneCanvasProps extends SceneCanvasProps {
  photoTextures?: MultiViewPhotoInput | null;
  livingMotionEnabled?: boolean;
  customAvatarGlbUrl?: string | null;
}

interface CameraPresetConfig {
  position: readonly [number, number, number];
  target: readonly [number, number, number];
}

const CAMERA_PRESETS: Record<CameraPreset, CameraPresetConfig> = {
  full: {
    position: [0, 1.05, 3.15],
    target: [0, 0.88, 0],
  },
  upper: {
    position: [0, 1.32, 1.62],
    target: [0, 1.24, 0],
  },
  face: {
    position: [0, 1.56, 0.82],
    target: [0, 1.54, 0],
  },
};

interface CameraControllerProps {
  cameraPreset: CameraPreset;
}

function CameraController({ cameraPreset }: CameraControllerProps) {
  const { camera } = useThree();
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null);
  const desiredPositionRef = useRef(
    new THREE.Vector3(...CAMERA_PRESETS[cameraPreset].position),
  );
  const desiredTargetRef = useRef(
    new THREE.Vector3(...CAMERA_PRESETS[cameraPreset].target),
  );
  const isTransitioningRef = useRef(false);
  const initializedRef = useRef(false);

  useEffect(() => {
    const preset = CAMERA_PRESETS[cameraPreset];
    desiredPositionRef.current.set(
      preset.position[0],
      preset.position[1],
      preset.position[2],
    );
    desiredTargetRef.current.set(
      preset.target[0],
      preset.target[1],
      preset.target[2],
    );

    if (!initializedRef.current) {
      initializedRef.current = true;
      camera.position.copy(desiredPositionRef.current);
      if (controlsRef.current) {
        controlsRef.current.target.copy(desiredTargetRef.current);
        controlsRef.current.update();
      }
      isTransitioningRef.current = false;
      return;
    }

    isTransitioningRef.current = true;
  }, [cameraPreset, camera]);

  const handleUserInteractionStart = useCallback(() => {
    // 사용자가 직접 드래그/줌 시작 시 프리셋 자동 보간을 즉시 중단해 간섭을 최소화한다.
    isTransitioningRef.current = false;
  }, []);

  useFrame((_state, delta) => {
    if (!isTransitioningRef.current) {
      return;
    }
    const controls = controlsRef.current;
    if (!controls) {
      return;
    }

    const clampedDelta = Math.min(Math.max(delta, 0), 0.1);
    const alpha = 1 - Math.exp(-6.5 * clampedDelta);

    camera.position.lerp(desiredPositionRef.current, alpha);
    controls.target.lerp(desiredTargetRef.current, alpha);
    controls.update();

    const posDistance = camera.position.distanceTo(desiredPositionRef.current);
    const targetDistance = controls.target.distanceTo(desiredTargetRef.current);
    if (posDistance < 0.004 && targetDistance < 0.004) {
      camera.position.copy(desiredPositionRef.current);
      controls.target.copy(desiredTargetRef.current);
      controls.update();
      isTransitioningRef.current = false;
    }
  });

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={0.08}
      enablePan={false}
      minDistance={0.5}
      maxDistance={5.5}
      minPolarAngle={Math.PI * 0.12}
      maxPolarAngle={Math.PI * 0.52}
      onStart={handleUserInteractionStart}
    />
  );
}

/**
 * 절차적 스튜디오 IBL 환경맵(PMREMGenerator + RoomEnvironment).
 * 언마운트 시 RenderTarget/RoomEnvironment/PMREMGenerator를 안전하게 dispose한다.
 */
function StudioEnvironment() {
  const { gl, scene } = useThree();

  useEffect(() => {
    let pmremGenerator: THREE.PMREMGenerator | null = null;
    let roomEnv: RoomEnvironment | null = null;
    let envRenderTarget: THREE.WebGLRenderTarget | null = null;
    const previousEnvironment = scene.environment;
    const previousIntensity = scene.environmentIntensity;

    try {
      pmremGenerator = new THREE.PMREMGenerator(gl);
      pmremGenerator.compileEquirectangularShader();
      roomEnv = new RoomEnvironment();
      envRenderTarget = pmremGenerator.fromScene(roomEnv, 0.04);
      scene.environment = envRenderTarget.texture;
      scene.environmentIntensity = 0.72;
    } catch {
      // headless/제한된 WebGL 환경에서는 기본 조명으로 안전 폴백
    }

    return () => {
      scene.environment = previousEnvironment;
      scene.environmentIntensity = previousIntensity;
      envRenderTarget?.dispose();
      roomEnv?.dispose();
      pmremGenerator?.dispose();
    };
  }, [gl, scene]);

  return null;
}

function StudioLightingAndStage() {
  return (
    <>
      <color attach="background" args={['#0e1118']} />
      <fog attach="fog" args={['#0e1118', 6.5, 14]} />

      <StudioEnvironment />

      {/* 시네마틱 스튜디오 3점 조명 (Warm Key + Soft Warm/Cool Fill + Crisp Rim) + Hemisphere */}
      <hemisphereLight args={['#f8fafc', '#2a2420', 0.55]} />

      <directionalLight
        position={[3.0, 5.0, 4.2]}
        intensity={1.85}
        color="#fff4e4"
        castShadow
        shadow-mapSize-width={2048}
        shadow-mapSize-height={2048}
        shadow-camera-near={0.5}
        shadow-camera-far={15}
        shadow-camera-left={-2.2}
        shadow-camera-right={2.2}
        shadow-camera-top={2.6}
        shadow-camera-bottom={-0.5}
        shadow-bias={-0.0004}
      />

      <directionalLight
        position={[-3.4, 2.5, 2.6]}
        intensity={0.78}
        color="#f5e6d8"
      />

      <directionalLight
        position={[0.0, 3.6, -3.6]}
        intensity={1.15}
        color="#dbeafe"
      />

      {/* 스튜디오 페데스탈 바닥 (그림자 수신) */}
      <group position={[0, 0, 0]} name="studio_pedestal">
        <mesh position={[0, -0.04, 0]} receiveShadow>
          <cylinderGeometry args={[1.08, 1.16, 0.08, 64]} />
          <meshStandardMaterial
            color="#1a1f2c"
            roughness={0.68}
            metalness={0.18}
          />
        </mesh>
        <mesh position={[0, -0.001, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[1.04, 1.08, 64]} />
          <meshStandardMaterial
            color="#475569"
            roughness={0.35}
            metalness={0.6}
          />
        </mesh>
      </group>

      <ContactShadows
        position={[0, 0.002, 0]}
        opacity={0.48}
        scale={3.6}
        blur={2.1}
        far={2.4}
        resolution={512}
        color="#05070c"
      />
    </>
  );
}

interface SceneErrorBoundaryProps {
  children: ReactNode;
  onError?: (message: string | null) => void;
}

interface SceneErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

class SceneErrorBoundary extends Component<
  SceneErrorBoundaryProps,
  SceneErrorBoundaryState
> {
  public override state: SceneErrorBoundaryState = {
    hasError: false,
    errorMessage: null,
  };

  public static getDerivedStateFromError(error: Error): SceneErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'WebGL 3D 렌더링 중 오류가 발생했습니다.',
    };
  }

  public override componentDidCatch(error: Error): void {
    this.props.onError?.(
      error.message || 'WebGL 3D 렌더링 중 오류가 발생했습니다.',
    );
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, errorMessage: null });
    this.props.onError?.(null);
  };

  public override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[#0e1118] p-6 text-center text-slate-200"
        >
          <p className="text-sm font-semibold text-rose-300">
            3D 뷰포트를 표시할 수 없습니다
          </p>
          <p className="max-w-md text-xs text-slate-400">
            {this.state.errorMessage ??
              '브라우저 WebGL 컨텍스트를 초기화하는 중 문제가 발생했습니다.'}
          </p>
          <button
            type="button"
            onClick={this.handleRetry}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-100 transition hover:bg-slate-700"
          >
            뷰포트 다시 시도
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

export function SceneCanvas({
  avatar,
  outfit,
  catalog,
  cameraPreset,
  baseAvatarUrl,
  photoTextures,
  livingMotionEnabled = true,
  customAvatarGlbUrl,
  onLoadingChange,
  onError,
}: ExtendedSceneCanvasProps) {
  const [contextLost, setContextLost] = useState(false);
  const canvasElementRef = useRef<HTMLCanvasElement | null>(null);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const handleContextLost = useCallback((event: Event) => {
    event.preventDefault();
    setContextLost(true);
    onErrorRef.current?.('WebGL 컨텍스트가 손실되었습니다. 잠시 후 다시 시도해 주세요.');
  }, []);

  const handleContextRestored = useCallback(() => {
    setContextLost(false);
    onErrorRef.current?.(null);
  }, []);

  useEffect(() => {
    return () => {
      const domElement = canvasElementRef.current;
      if (domElement) {
        domElement.removeEventListener('webglcontextlost', handleContextLost);
        domElement.removeEventListener(
          'webglcontextrestored',
          handleContextRestored,
        );
        canvasElementRef.current = null;
      }
    };
  }, [handleContextLost, handleContextRestored]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#0e1118]">
      <SceneErrorBoundary onError={onError}>
        <Canvas
          shadows
          dpr={[1, 2]}
          camera={{
            position: [...CAMERA_PRESETS[cameraPreset].position],
            fov: 38,
            near: 0.05,
            far: 40,
          }}
          gl={{
            antialias: true,
            toneMapping: THREE.ACESFilmicToneMapping,
            toneMappingExposure: 1.02,
          }}
          onCreated={({ gl }) => {
            const domElement = gl.domElement;
            if (canvasElementRef.current !== domElement) {
              if (canvasElementRef.current) {
                canvasElementRef.current.removeEventListener(
                  'webglcontextlost',
                  handleContextLost,
                );
                canvasElementRef.current.removeEventListener(
                  'webglcontextrestored',
                  handleContextRestored,
                );
              }
              canvasElementRef.current = domElement;
              domElement.addEventListener(
                'webglcontextlost',
                handleContextLost,
              );
              domElement.addEventListener(
                'webglcontextrestored',
                handleContextRestored,
              );
            }
          }}
        >
          <StudioLightingAndStage />
          <CameraController cameraPreset={cameraPreset} />
          <AvatarRig
            avatar={avatar}
            outfit={outfit}
            catalog={catalog}
            baseAvatarUrl={baseAvatarUrl}
            photoTextures={photoTextures}
            livingMotionEnabled={livingMotionEnabled}
            customAvatarGlbUrl={customAvatarGlbUrl}
            onLoadingChange={onLoadingChange}
            onError={onError}
          />
        </Canvas>
      </SceneErrorBoundary>

      {contextLost ? (
        <div
          role="status"
          className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/80 text-xs font-medium text-amber-200"
        >
          WebGL 컨텍스트 복구를 기다리는 중입니다...
        </div>
      ) : null}
    </div>
  );
}

export default SceneCanvas;
