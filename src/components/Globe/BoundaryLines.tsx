import { useEffect, useMemo, useState } from "react";
import { BufferAttribute, BufferGeometry } from "three";
import { loadBoundaries } from "@/lib/boundaries";
import { latLonToVector } from "@/lib/geo";

const COUNTRY_RADIUS = 1.006;
const ADMIN_1_RADIUS = 1.008;

function buildGeometry(vertices: Float32Array) {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(vertices, 3));
  geometry.computeBoundingSphere();
  return geometry;
}

function buildGraticuleGeometry() {
  const vertices: number[] = [];
  const radius = 1.002;

  for (let lon = -180; lon <= 180; lon += 15) {
    for (let lat = -75; lat < 75; lat += 3) {
      const a = latLonToVector(lat, lon, radius);
      const b = latLonToVector(lat + 3, lon, radius);
      vertices.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
  }

  for (let lat = -75; lat <= 75; lat += 15) {
    for (let lon = -180; lon < 180; lon += 3) {
      const a = latLonToVector(lat, lon, radius);
      const b = latLonToVector(lat, lon + 3, radius);
      vertices.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
  }

  return buildGeometry(new Float32Array(vertices));
}

export function BoundaryLines() {
  const [countryGeometry, setCountryGeometry] = useState<BufferGeometry | null>(null);
  const [admin1Geometry, setAdmin1Geometry] = useState<BufferGeometry | null>(null);
  const graticuleGeometry = useMemo(buildGraticuleGeometry, []);

  useEffect(() => {
    let cancelled = false;

    loadBoundaries(COUNTRY_RADIUS, ADMIN_1_RADIUS)
      .then(({ countries, admin1 }) => {
        if (!cancelled) {
          setCountryGeometry(buildGeometry(countries));
          setAdmin1Geometry(buildGeometry(admin1));
        }
      })
      .catch(() => {
        // The globe still works without borders.
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => () => graticuleGeometry.dispose(), [graticuleGeometry]);
  useEffect(() => () => countryGeometry?.dispose(), [countryGeometry]);
  useEffect(() => () => admin1Geometry?.dispose(), [admin1Geometry]);

  return (
    <group>
      <lineSegments geometry={graticuleGeometry}>
        <lineBasicMaterial color="#ffffff" transparent opacity={0.16} depthTest />
      </lineSegments>
      {admin1Geometry && (
        <lineSegments geometry={admin1Geometry}>
          <lineBasicMaterial color="#ffffff" transparent opacity={0.38} depthTest />
        </lineSegments>
      )}
      {countryGeometry && (
        <lineSegments geometry={countryGeometry}>
          <lineBasicMaterial color="#ffffff" transparent opacity={0.9} depthTest />
        </lineSegments>
      )}
    </group>
  );
}
