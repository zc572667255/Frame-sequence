import { LoadingManager, Mesh, MeshStandardMaterial } from "three";
import { modelExtension } from "./formats.js";

const BASE = "https://local-model.invalid/";
const WHITE_PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGP4DwQACfsD/fteaysAAAAASUVORK5CYII=";
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|avif|tiff?|tga|svg)$/i;

function fileName(ref) {
  const path = ref.replace(/^https:\/\/local-model\.invalid\//, "").replace(/[?#].*$/, "");
  const name = path.split(/[\\/]/).pop();
  try { return decodeURIComponent(name); }
  catch { return name; }
}

export async function loadModel(file, files) {
  const manager = new LoadingManager();
  const resources = new Map(files.filter((item) => item !== file).map((item) => [item.name.toLowerCase(), item]));
  const urls = new Map();
  const embedded = new Set();
  const missing = new Set();
  const extension = modelExtension(file.name);
  let active = false;
  let loaded;
  const texturesReady = new Promise((resolve) => { loaded = resolve; });
  manager.onStart = () => { active = true; };
  manager.onLoad = loaded;
  manager.onError = (url) => {
    if (!/^(data|blob):/.test(url)) missing.add(fileName(url));
  };
  manager.setURLModifier((url) => {
    if (url.startsWith("data:")) return url;
    if (url.startsWith("blob:")) {
      embedded.add(url);
      return url;
    }
    const name = fileName(url);
    const resource = resources.get(name.toLowerCase());
    if (resource) {
      if (!urls.has(resource)) urls.set(resource, URL.createObjectURL(resource));
      return urls.get(resource);
    }
    if (extension === ".fbx" || extension === ".obj" || IMAGE_EXT.test(name)) {
      missing.add(name || "贴图");
      return WHITE_PIXEL;
    }
    throw new Error("缺少配套文件「" + name + "」，请与模型一起选择。");
  });

  let model;
  let clips = [];
  let draco;
  try {
    switch (extension) {
      case ".fbx": {
        const { FBXLoader } = await import("../../vendor/three/examples/jsm/loaders/FBXLoader.js");
        const loader = new FBXLoader(manager);
        loader.trimAnimationClips = true;
        model = loader.parse(await file.arrayBuffer(), BASE);
        clips = model.animations;
        break;
      }
      case ".glb":
      case ".gltf": {
        const [{ GLTFLoader }, { DRACOLoader }, { MeshoptDecoder }] = await Promise.all([
          import("../../vendor/three/examples/jsm/loaders/GLTFLoader.js"),
          import("../../vendor/three/examples/jsm/loaders/DRACOLoader.js"),
          import("../../vendor/three/examples/jsm/libs/meshopt_decoder.module.js"),
        ]);
        draco = new DRACOLoader().setDecoderPath(new URL("../../vendor/three/examples/jsm/libs/draco/gltf/", import.meta.url).href);
        const loader = new GLTFLoader(manager).setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);
        const gltf = await loader.parseAsync(await file.arrayBuffer(), BASE);
        model = gltf.scene;
        clips = gltf.animations;
        break;
      }
      case ".obj": {
        const { OBJLoader } = await import("../../vendor/three/examples/jsm/loaders/OBJLoader.js");
        const loader = new OBJLoader(manager);
        const source = await file.text();
        const references = [...source.matchAll(/^\s*mtllib[ \t]+(.+?)\s*$/gm)].map((match) => fileName(match[1]));
        const materials = references.map((name) => {
          const library = resources.get(name.toLowerCase());
          if (!library) missing.add(name);
          return library;
        }).filter(Boolean);
        if (!references.length) {
          const library = [...resources.values()].find((item) => modelExtension(item.name) === ".mtl");
          if (library) materials.push(library);
        }
        if (materials.length) {
          const { MTLLoader } = await import("../../vendor/three/examples/jsm/loaders/MTLLoader.js");
          const materialLoader = new MTLLoader(manager);
          const info = {};
          for (const library of materials) Object.assign(info, materialLoader.parse(await library.text(), BASE).materialsInfo);
          const materialCreator = materialLoader.parse("", BASE);
          materialCreator.setMaterials(info);
          loader.setMaterials(materialCreator);
        }
        model = loader.parse(source);
        break;
      }
      case ".stl": {
        const { STLLoader } = await import("../../vendor/three/examples/jsm/loaders/STLLoader.js");
        const geometry = new STLLoader().parse(await file.arrayBuffer());
        const alpha = geometry.alpha ?? 1;
        model = new Mesh(geometry, new MeshStandardMaterial({
          color: geometry.hasColors ? 0xffffff : 0xaabbd2,
          vertexColors: !!geometry.hasColors,
          roughness: 0.72,
          opacity: alpha,
          transparent: alpha < 1,
        }));
        break;
      }
      default: throw new Error("无法识别这个 3D 模型格式。");
    }
    if (active) await texturesReady;
  } catch (error) {
    if (model) disposeModel(model);
    throw error;
  } finally {
    draco?.dispose();
    for (const url of [...urls.values(), ...embedded]) URL.revokeObjectURL(url);
  }
  if (!model) throw new Error("模型没有可用的场景。");
  return {
    model,
    clips: clips.filter((clip) => Number.isFinite(clip.duration) && clip.duration > 0 && clip.tracks.length),
    missing: [...missing],
    upAxis: extension === ".stl" ? "z" : "y",
  };
}

export function disposeModel(model) {
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  const skeletons = new Set();
  const images = new Set();
  model.traverse((node) => {
    if (node.geometry) geometries.add(node.geometry);
    if (node.material) for (const material of [node.material].flat()) materials.add(material);
    if (node.skeleton) skeletons.add(node.skeleton);
  });
  for (const material of materials) {
    for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
    material.dispose();
  }
  for (const texture of textures) {
    if (texture.image?.close) images.add(texture.image);
    texture.dispose();
  }
  for (const image of images) image.close();
  for (const geometry of geometries) geometry.dispose();
  for (const skeleton of skeletons) skeleton.dispose();
}
