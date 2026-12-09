import {
  AnimationMixer, Box3, DirectionalLight, Group, HemisphereLight, MathUtils,
  OrthographicCamera, PropertyBinding, Scene, Vector3, WebGLRenderer,
} from "three";
import { disposeModel } from "./load.js";

export const DIRECTIONS = [
  { id: "front", label: "正面", yaw: 0 },
  { id: "front-left", label: "左前 3/4", yaw: 45 },
  { id: "left", label: "左侧", yaw: 90 },
  { id: "back-left", label: "左后 3/4", yaw: 135 },
  { id: "back", label: "背面", yaw: 180 },
  { id: "back-right", label: "右后 3/4", yaw: -135 },
  { id: "right", label: "右侧", yaw: -90 },
  { id: "front-right", label: "右前 3/4", yaw: -45 },
];

export function frameCount(duration, fps) {
  // The end of a loop is the start again. Allow for FBX float rounding.
  return Math.max(1, Math.ceil(duration * fps - 0.0001));
}

function motionNode(model, clip) {
  if (!clip) return null;
  const tracks = clip.tracks.map((track) => PropertyBinding.parseTrackName(track.name))
    .filter((track) => track.propertyName === "position");
  const animated = tracks.map((track) => PropertyBinding.findNode(model, track.nodeName)).filter(Boolean);
  return animated.find((node) => /hips$|pelvis$/i.test(node.name))
    || animated.find((node) => node === model || /^(root|rootmotion|motion|armature)$/i.test(node.name))
    || null;
}

export class ModelStudio {
  constructor(model) {
    this.model = model;
    this.scene = new Scene();
    this.offset = new Group();
    this.orientation = new Group();
    this.orientation.add(model);
    this.offset.add(this.orientation);
    this.keyLight = new DirectionalLight(0xfff5eb, 2.2);
    this.scene.add(this.offset, new HemisphereLight(0xf3f7ff, 0xb9bbc0, 1.8), this.keyLight, this.keyLight.target);
    this.camera = new OrthographicCamera();
    this.mixer = new AnimationMixer(model);
    this.rootStart = new Vector3();
    this.rootPosition = new Vector3();
    this.meshes = [];
    this.content = [];
    model.traverse((node) => {
      if (!node.geometry?.getAttribute("position")?.count) return;
      this.content.push(node);
      if (node.isMesh) this.meshes.push(node);
      if (node.isSkinnedMesh || node.morphTargetInfluences?.length) node.frustumCulled = false;
    });
  }

  configure(clip, upAxis, inPlace) {
    this.offset.position.set(0, 0, 0);
    this.orientation.rotation.x = upAxis === "z" ? -Math.PI / 2 : 0;
    this.mixer.stopAllAction();
    if (clip) this.mixer.clipAction(clip).reset().play();
    this.mixer.setTime(0);
    this.offset.updateMatrixWorld(true);
    this.motion = motionNode(this.model, clip);
    this.inPlace = inPlace && !!this.motion;
    if (this.motion) this.motion.getWorldPosition(this.rootStart);
  }

  seek(time) {
    this.offset.position.set(0, 0, 0);
    this.mixer.setTime(time);
    this.offset.updateMatrixWorld(true);
    if (this.inPlace) {
      this.motion.getWorldPosition(this.rootPosition);
      this.offset.position.set(this.rootStart.x - this.rootPosition.x, 0, this.rootStart.z - this.rootPosition.z);
      this.offset.updateMatrixWorld(true);
    }
  }

  measure(target) {
    const localBounds = new Box3();
    const vertex = new Vector3();
    this.model.traverseVisible((node) => {
      const geometry = node.geometry;
      const position = geometry?.getAttribute("position");
      if (!position?.count) return;
      if (node.isSkinnedMesh || node.morphTargetInfluences?.length) {
        localBounds.makeEmpty();
        for (let i = 0; i < position.count; i++) {
          localBounds.expandByPoint(node.getVertexPosition(i, vertex));
        }
      } else {
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        localBounds.copy(geometry.boundingBox);
      }
      target.union(localBounds.applyMatrix4(node.matrixWorld));
    });
  }

  render(bounds, width, height, yaw, elevation, turntable) {
    if (!this.renderer) {
      try {
        this.renderer = new WebGLRenderer({ alpha: true, antialias: true });
        this.renderer.setClearColor(0, 0);
      } catch {
        throw new Error("当前浏览器无法启用 WebGL 2，无法预览或生成模型图片。");
      }
    }
    const renderer = this.renderer;
    if (renderer.getContext().isContextLost()) throw new Error("3D 渲染已中断，请重新打开导入窗口。");
    if (renderer.domElement.width !== width || renderer.domElement.height !== height) renderer.setSize(width, height, false);

    const camera = this.camera;
    const center = bounds.getCenter(new Vector3());
    const length = Math.max(bounds.getSize(new Vector3()).length(), 1e-10);
    const azimuth = MathUtils.degToRad(yaw);
    const pitch = MathUtils.degToRad(elevation);
    const direction = new Vector3(Math.sin(azimuth) * Math.cos(pitch), Math.sin(pitch), Math.cos(azimuth) * Math.cos(pitch));
    camera.position.copy(center).addScaledVector(direction, length * 2);
    camera.lookAt(center);
    camera.updateMatrixWorld(true);
    const right = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const up = new Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    // A round footprint keeps the camera scale constant throughout a turntable.
    const half = bounds.getSize(new Vector3()).multiplyScalar(0.5);
    const extent = (axis) => {
      const horizontal = turntable ? half.x * Math.hypot(axis.x, axis.z) : half.x * Math.abs(axis.x) + half.z * Math.abs(axis.z);
      return horizontal + half.y * Math.abs(axis.y);
    };
    const aspect = width / height;
    const halfHeight = Math.max(extent(up), extent(right) / aspect, length * 0.002) * 1.12;
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    camera.right = halfHeight * aspect;
    camera.left = -camera.right;
    camera.near = length * 0.01;
    camera.far = length * 4;
    camera.updateProjectionMatrix();
    this.keyLight.position.copy(camera.position).addScaledVector(up, length).addScaledVector(right, -length * 0.6);
    this.keyLight.target.position.copy(center);
    renderer.render(this.scene, camera);
    return renderer.domElement;
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.model);
    disposeModel(this.model);
    this.renderer?.dispose();
    this.renderer?.forceContextLoss();
  }
}
