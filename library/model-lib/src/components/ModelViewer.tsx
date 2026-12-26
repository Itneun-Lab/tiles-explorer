import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { PLYLoader } from "three/examples/jsm/loaders/PLYLoader.js";
import { fetchFileBytes } from "../../../file-domain/fileBytes";

export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";

export interface ModelViewerProps {
  /** Absolute path to a .glb/.gltf/.stl/.obj/.ply file. */
  initialFile?: string;
  theme?: Theme;
  showTitleBar?: boolean;
  viewerMode?: boolean;
  active?: boolean;
}

// ---- Geometry stats helper --------------------------------------------------

interface ModelStats {
  vertices: number;
  triangles: number;
}

function collectStats(root: THREE.Object3D): ModelStats {
  let vertices = 0;
  let triangles = 0;
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      const geo = obj.geometry;
      const pos = geo.attributes["position"];
      if (pos) vertices += pos.count;
      if (geo.index) {
        triangles += geo.index.count / 3;
      } else if (pos) {
        triangles += pos.count / 3;
      }
    }
  });
  return { vertices: Math.round(vertices), triangles: Math.round(triangles) };
}

// ---- Auto-fit helper --------------------------------------------------------

/** Centers the model at the world origin and positions the camera so it fills
 *  roughly 80 % of the viewport. */
function autoFit(root: THREE.Object3D, camera: THREE.PerspectiveCamera, controls: OrbitControls): void {
  const box = new THREE.Box3().setFromObject(root);
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());

  // Move model so its center is at world origin.
  root.position.sub(center);

  const maxDim = Math.max(size.x, size.y, size.z);
  if (maxDim === 0) return;

  const fovRad = (camera.fov * Math.PI) / 180;
  const distance = (maxDim / 2 / Math.tan(fovRad / 2)) * 1.5;

  camera.position.set(distance * 0.6, distance * 0.4, distance);
  camera.near = distance * 0.001;
  camera.far = distance * 100;
  camera.updateProjectionMatrix();

  controls.target.set(0, 0, 0);
  controls.update();
}

// ---- Default material for geometry-only loaders (STL/OBJ/PLY) --------------

function applyDefaultMaterial(root: THREE.Object3D): void {
  const mat = new THREE.MeshStandardMaterial({
    color: 0x8baac2,
    roughness: 0.6,
    metalness: 0.2,
    side: THREE.DoubleSide,
  });
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.material = mat;
    }
  });
}

// ---- Dispose helpers --------------------------------------------------------

function disposeMaterial(mat: THREE.Material | THREE.Material[]): void {
  const mats = Array.isArray(mat) ? mat : [mat];
  for (const m of mats) {
    if ("map" in m && m.map instanceof THREE.Texture) m.map.dispose();
    if ("normalMap" in m && m.normalMap instanceof THREE.Texture) m.normalMap.dispose();
    if ("roughnessMap" in m && m.roughnessMap instanceof THREE.Texture) m.roughnessMap.dispose();
    if ("metalnessMap" in m && m.metalnessMap instanceof THREE.Texture) m.metalnessMap.dispose();
    if ("emissiveMap" in m && m.emissiveMap instanceof THREE.Texture) m.emissiveMap.dispose();
    m.dispose();
  }
}

function disposeObject(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
      disposeMaterial(obj.material as THREE.Material | THREE.Material[]);
    }
  });
}

// ---- Component ---------------------------------------------------------------

export default function ModelViewer({
  initialFile,
  theme: themeProp,
  showTitleBar = true,
  viewerMode = false,
  active = true,
}: ModelViewerProps) {
  const theme: Theme = themeProp ?? "dark";

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<ModelStats | null>(null);
  const [wireframe, setWireframe] = useState(false);
  const [autoRotate, setAutoRotate] = useState(false);

  // DOM container where the three.js canvas lives.
  const containerRef = useRef<HTMLDivElement>(null);

  // Stable refs for three.js objects so we can clean them up across effects.
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const modelRootRef = useRef<THREE.Object3D | null>(null);
  const rafRef = useRef<number | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  // Remember initial camera pose for reset.
  const initialCamPosRef = useRef<THREE.Vector3>(new THREE.Vector3());
  const animateRef = useRef<(() => void) | null>(null);

  // ---- Scene initialisation (runs once per container mount) ----------------
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const w = container.clientWidth || 400;
    const h = container.clientHeight || 300;

    // Renderer
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(w, h);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    // Scene
    const scene = new THREE.Scene();
    sceneRef.current = scene;

    // Camera
    const camera = new THREE.PerspectiveCamera(45, w / h, 0.01, 10000);
    camera.position.set(5, 3, 8);
    cameraRef.current = camera;

    // Lights
    const ambient = new THREE.AmbientLight(0xffffff, 0.6);
    scene.add(ambient);
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.2);
    dirLight.position.set(5, 10, 7);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.set(1024, 1024);
    scene.add(dirLight);
    const fillLight = new THREE.DirectionalLight(0xaabbcc, 0.4);
    fillLight.position.set(-5, -3, -5);
    scene.add(fillLight);

    // Grid
    const grid = new THREE.GridHelper(20, 20, 0x444444, 0x333333);
    grid.position.y = 0;
    scene.add(grid);

    // Controls
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controlsRef.current = controls;

    // Render loop
    function animate() {
      rafRef.current = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    }
    animateRef.current = animate;

    // ResizeObserver
    const ro = new ResizeObserver(() => {
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      if (cw === 0 || ch === 0) return;
      renderer.setSize(cw, ch);
      camera.aspect = cw / ch;
      camera.updateProjectionMatrix();
    });
    ro.observe(container);
    resizeObserverRef.current = ro;

    return () => {
      // Stop render loop
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      // Disconnect resize observer
      ro.disconnect();
      resizeObserverRef.current = null;
      // Dispose model
      if (modelRootRef.current) {
        disposeObject(modelRootRef.current);
        scene.remove(modelRootRef.current);
        modelRootRef.current = null;
      }
      // Dispose scene lights / grid (non-model objects)
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          disposeMaterial(obj.material as THREE.Material | THREE.Material[]);
        }
      });
      controls.dispose();
      renderer.dispose();
      // Remove canvas from DOM
      if (renderer.domElement.parentNode) {
        renderer.domElement.parentNode.removeChild(renderer.domElement);
      }
      rendererRef.current = null;
      animateRef.current = null;
      sceneRef.current = null;
      cameraRef.current = null;
      controlsRef.current = null;
    };
  }, []); // intentionally runs once — model loading is separate

  useEffect(() => {
    if (active) {
      const el = containerRef.current;
      const renderer = rendererRef.current;
      const camera = cameraRef.current;
      if (el && renderer && camera && el.clientWidth && el.clientHeight) {
        renderer.setSize(el.clientWidth, el.clientHeight);
        camera.aspect = el.clientWidth / el.clientHeight;
        camera.updateProjectionMatrix();
      }
      animateRef.current?.();
    }
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [active]);

  // ---- Model loading (runs when initialFile changes) -----------------------
  useEffect(() => {
    if (!initialFile) return;

    const scene = sceneRef.current;
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!scene || !camera || !controls) return;

    // Narrow to non-null for use inside closures below.
    const sceneNN: THREE.Scene = scene;
    const cameraNN: THREE.PerspectiveCamera = camera;
    const controlsNN: OrbitControls = controls;

    // Remove / dispose previous model
    if (modelRootRef.current) {
      disposeObject(modelRootRef.current);
      sceneNN.remove(modelRootRef.current);
      modelRootRef.current = null;
    }

    setLoading(true);
    setError(null);
    setStats(null);

    let cancelled = false;
    const url = convertFileSrc(initialFile);
    const ext = initialFile.split(".").pop()?.toLowerCase() ?? "";

    function onLoaded(root: THREE.Object3D) {
      if (cancelled) {
        disposeObject(root);
        return;
      }
      sceneNN.add(root);
      modelRootRef.current = root;

      autoFit(root, cameraNN, controlsNN);
      initialCamPosRef.current = cameraNN.position.clone();

      // Apply wireframe based on current toggle state (captured via closure won't
      // reflect future toggles — wireframe toggle below handles that separately).
      setStats(collectStats(root));
      setLoading(false);
    }

    function onError(err: unknown) {
      if (cancelled) return;
      setError(`모델 로드 실패: ${err instanceof Error ? err.message : String(err)}`);
      setLoading(false);
    }

    const meshRoot = (geometry: THREE.BufferGeometry) => {
      const mesh = new THREE.Mesh(geometry);
      applyDefaultMaterial(mesh);
      const root = new THREE.Group();
      root.add(mesh);
      return root;
    };
    if (["glb", "gltf", "stl", "obj", "ply"].includes(ext)) {
      // The bytes are read in ranges and handed to each loader's parse(): loader.load() fetched the
      // model as one asset:// response, and a large one kept the app's window thread busy.
      fetchFileBytes(url)
        .then((buffer) => {
          if (cancelled) return;
          if (ext === "glb" || ext === "gltf") {
            // A .gltf names its .bin and textures relative to its own folder.
            const folder = initialFile.slice(0, Math.max(initialFile.lastIndexOf("\\"), initialFile.lastIndexOf("/")) + 1);
            new GLTFLoader().parse(buffer, convertFileSrc(folder), (gltf) => onLoaded(gltf.scene), onError);
          } else if (ext === "stl") {
            onLoaded(meshRoot(new STLLoader().parse(buffer)));
          } else if (ext === "obj") {
            const obj = new OBJLoader().parse(new TextDecoder().decode(buffer));
            applyDefaultMaterial(obj);
            onLoaded(obj);
          } else {
            const geometry = new PLYLoader().parse(buffer);
            geometry.computeVertexNormals();
            onLoaded(meshRoot(geometry));
          }
        })
        .catch(onError);
    } else {
      setError(`지원하지 않는 형식: .${ext} (지원: glb, gltf, stl, obj, ply)`);
      setLoading(false);
    }

    return () => {
      cancelled = true;
    };
  }, [initialFile]);

  // ---- Wireframe toggle (independent of load) ------------------------------
  useEffect(() => {
    const root = modelRootRef.current;
    if (!root) return;
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m instanceof THREE.Material) {
            (m as THREE.MeshStandardMaterial).wireframe = wireframe;
          }
        }
      }
    });
  }, [wireframe]);

  // ---- Auto-rotate via controls --------------------------------------------
  useEffect(() => {
    if (controlsRef.current) {
      controlsRef.current.autoRotate = autoRotate;
      controlsRef.current.autoRotateSpeed = 1.5;
    }
  }, [autoRotate]);

  function handleResetView() {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;
    camera.position.copy(initialCamPosRef.current);
    controls.target.set(0, 0, 0);
    controls.update();
  }

  const filename = initialFile?.split(/[\\/]/).pop();

  function fmtNum(n: number): string {
    return n.toLocaleString("ko-KR");
  }

  return (
    <div className={`mv-root${viewerMode ? " mv-viewer-mode" : ""}`} data-theme={theme}>
      {showTitleBar && (
        <div className="mv-titlebar">
          <span className="mv-titlebar-label">3D {filename && `· ${filename}`}</span>
          {stats && (
            <span className="mv-titlebar-stats">
              {fmtNum(stats.vertices)}V · {fmtNum(stats.triangles)}T
            </span>
          )}
        </div>
      )}
      <div className="mv-toolbar">
        <button className="mv-btn" onClick={handleResetView} title="뷰 초기화">
          ⊙
        </button>
        <button
          className={`mv-btn${wireframe ? " mv-btn-active" : ""}`}
          onClick={() => setWireframe((w) => !w)}
          title="와이어프레임 토글"
        >
          ⬡
        </button>
        <button
          className={`mv-btn${autoRotate ? " mv-btn-active" : ""}`}
          onClick={() => setAutoRotate((r) => !r)}
          title="자동 회전 토글"
        >
          ↻
        </button>
        {!showTitleBar && stats && (
          <span className="mv-toolbar-stats">
            {fmtNum(stats.vertices)}V · {fmtNum(stats.triangles)}T
          </span>
        )}
      </div>
      <div className="mv-canvas-wrap" ref={containerRef}>
        {loading && (
          <div className="mv-overlay">
            <span className="mv-spinner" />
            <span className="mv-overlay-text">모델 로딩 중…</span>
          </div>
        )}
        {error && (
          <div className="mv-overlay mv-error">
            <span className="mv-error-icon">⚠</span>
            <span className="mv-overlay-text">{error}</span>
          </div>
        )}
        {!initialFile && !loading && !error && (
          <div className="mv-overlay">
            <span className="mv-overlay-text mv-placeholder">파일을 선택하세요</span>
          </div>
        )}
      </div>
    </div>
  );
}
