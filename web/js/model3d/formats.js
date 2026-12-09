const MODEL_EXTENSIONS = [".glb", ".gltf", ".fbx", ".obj", ".stl"];

export const MODEL_FILE_ACCEPT = [...MODEL_EXTENSIONS, ".mtl", ".bin", "image/*"].join(",");

export function modelExtension(name) {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot).toLowerCase();
}

export function isModelFile(file) {
  return MODEL_EXTENSIONS.includes(modelExtension(file.name));
}
