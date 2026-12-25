import { ThreeEvent, useThree } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";
import { type Texture, Vector3 } from "three";
import { pointToLatLon } from "@/lib/geo";
import {
  globeTextureKey,
  type GlobeTextureSource,
  retainGlobeTexture,
} from "@/lib/globeTextures";

type OverlayTexture = { id: string; source: GlobeTextureSource };

type EarthProps = {
  imageryVisible: boolean;
  previewSource: GlobeTextureSource;
  fullSource: GlobeTextureSource;
  displayGain?: number;
  overlayTextures?: OverlayTexture[];
  overlayOpacity?: number;
  onSelect: (lat: number, lon: number) => void;
  onReady?: (key: string) => void;
  onError?: (key: string) => void;
  onOverlayReady?: (id: string, key: string) => void;
};

type SelectHandlers = {
  onSelect: (lat: number, lon: number) => void;
};

// Returns null until the texture for this exact source has loaded.
function useGlobeTexture(
  source: GlobeTextureSource,
  enabled: boolean,
  onError?: (key: string) => void,
) {
  const gl = useThree((state) => state.gl);
  const [loaded, setLoaded] = useState<{ texture: Texture; key: string } | null>(null);
  const sourceRef = useRef(source);
  const key = globeTextureKey(source);
  sourceRef.current = source;

  useEffect(() => {
    if (!enabled) {
      setLoaded(null);
      return;
    }

    let cancelled = false;
    const { promise, release } = retainGlobeTexture(sourceRef.current, {
      maxSize: gl.capabilities.maxTextureSize,
      anisotropy: gl.capabilities.getMaxAnisotropy(),
    });

    promise
      .then((texture) => {
        if (!cancelled) setLoaded({ texture, key });
      })
      .catch(() => {
        if (!cancelled) onError?.(key);
      });

    return () => {
      cancelled = true;
      release();
    };
  }, [enabled, gl, key, onError]);

  return enabled && loaded?.key === key ? loaded.texture : null;
}

function useGlobeClickHandlers({ onSelect }: SelectHandlers) {
  const selectedPointRef = useRef(new Vector3());

  function selectEventPoint(event: ThreeEvent<MouseEvent>) {
    event.stopPropagation();
    const point = selectedPointRef.current.copy(event.point).normalize();
    const { lat, lon } = pointToLatLon(point);
    onSelect(lat, lon);
  }

  function handleClick(event: ThreeEvent<MouseEvent>) {
    if (!event.nativeEvent.shiftKey) return;
    selectEventPoint(event);
  }

  function handleContextMenu(event: ThreeEvent<MouseEvent>) {
    event.nativeEvent.preventDefault();
    selectEventPoint(event);
  }

  return { handleClick, handleContextMenu };
}

function OverlaySphere({
  texture,
  opacity,
  renderOrder,
}: {
  texture: Texture;
  opacity: number;
  renderOrder: number;
}) {
  return (
    <mesh renderOrder={renderOrder}>
      <sphereGeometry args={[1.001, 128, 128]} />
      <meshBasicMaterial map={texture} transparent opacity={opacity} depthWrite={false} />
    </mesh>
  );
}

function OverlayLayer({
  id,
  source,
  opacity,
  renderOrder,
  onReady,
}: {
  id: string;
  source: GlobeTextureSource;
  opacity: number;
  renderOrder: number;
  onReady?: (id: string, key: string) => void;
}) {
  const texture = useGlobeTexture(source, true);
  const key = globeTextureKey(source);

  useEffect(() => {
    if (texture) onReady?.(id, key);
  }, [id, key, onReady, texture]);

  return texture ? (
    <OverlaySphere texture={texture} opacity={opacity} renderOrder={renderOrder} />
  ) : null;
}

function PlaceholderEarth({ onSelect }: SelectHandlers) {
  const { handleClick, handleContextMenu } = useGlobeClickHandlers({ onSelect });

  return (
    <mesh onClick={handleClick} onContextMenu={handleContextMenu} castShadow receiveShadow>
      <sphereGeometry args={[1, 96, 96]} />
      <meshStandardMaterial
        color="#1c2a32"
        emissive="#071115"
        emissiveIntensity={0.35}
        roughness={0.95}
        metalness={0}
      />
    </mesh>
  );
}

export function Earth({
  imageryVisible,
  previewSource,
  fullSource,
  displayGain = 1,
  overlayTextures,
  overlayOpacity = 0.75,
  onSelect,
  onReady,
  onError,
  onOverlayReady,
}: EarthProps) {
  const fullKey = globeTextureKey(fullSource);
  const [readyFullKey, setReadyFullKey] = useState<string | null>(null);
  // The preview is dropped once the full texture has replaced it.
  const previewTexture = useGlobeTexture(previewSource, readyFullKey !== fullKey, onError);
  const [previewSeenFor, setPreviewSeenFor] = useState<string | null>(null);
  // Starts after the preview, so the first image isn't competing for bandwidth.
  const fullTexture = useGlobeTexture(
    fullSource,
    imageryVisible && previewSeenFor === fullKey,
  );
  const texture = fullTexture ?? previewTexture;
  const activeKey = fullTexture ? fullKey : globeTextureKey(previewSource);
  const { handleClick, handleContextMenu } = useGlobeClickHandlers({ onSelect });

  useEffect(() => {
    if (previewTexture) setPreviewSeenFor(fullKey);
  }, [fullKey, previewTexture]);

  useEffect(() => {
    setReadyFullKey(fullTexture ? fullKey : null);
  }, [fullKey, fullTexture]);

  useEffect(() => {
    if (texture) onReady?.(activeKey);
  }, [activeKey, onReady, texture]);

  return (
    <group>
      {texture || !imageryVisible ? (
        <mesh onClick={handleClick} onContextMenu={handleContextMenu}>
          <sphereGeometry args={[1, 128, 128]} />
          {imageryVisible ? (
            <meshBasicMaterial
              key="imagery"
              map={texture}
              color={[displayGain, displayGain, displayGain]}
            />
          ) : (
            <meshBasicMaterial key="hidden-imagery" colorWrite={false} depthWrite />
          )}
        </mesh>
      ) : (
        <PlaceholderEarth onSelect={onSelect} />
      )}
      {overlayTextures?.map((overlay, index) => (
        <OverlayLayer
          key={overlay.id}
          id={overlay.id}
          source={overlay.source}
          opacity={overlayOpacity}
          renderOrder={index + 1}
          onReady={onOverlayReady}
        />
      ))}
    </group>
  );
}
