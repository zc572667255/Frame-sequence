import { Box3, Vector3 } from "three";
import { clampNum, createCanvas, el, nextPaint } from "../core/util.js";
import { openModal } from "../ui/modal.js";
import { modelExtension } from "./formats.js";
import { disposeModel, loadModel } from "./load.js";
import { DIRECTIONS, ModelStudio, frameCount } from "./studio.js";

const MAX_FRAMES = 300;
const MAX_BYTES = 160 * 1024 * 1024;
const STILL = "still";
const TURNTABLE = "turntable";

const field = (label, control) => el("label", { class: "f-field" }, el("span", { class: "f-label" }, label), control);
const number = (min, max, value, step = 1) => el("input", { type: "number", class: "mono", min, max, value, step });
const option = (value, label) => el("option", { value }, label);
const percent = (done, count) => done + " / " + count;

export function modelImportDialog(file, files, save) {
  const controller = new AbortController();
  const signal = controller.signal;
  const preview = createCanvas(256, 256);
  preview.setAttribute("aria-label", "3D 模型预览");
  const timeline = el("input", { type: "range", min: 0, max: 0, value: 0, "aria-label": "选择预览帧", disabled: true });
  const play = el("button", { type: "button", class: "btn small", disabled: true }, "播放");
  const readout = el("span", { class: "mono model3d-readout" });
  const status = el("p", { class: "f-hint model3d-status", role: "status" }, "正在读取模型…");
  const issues = el("p", { class: "f-hint model3d-error", role: "alert", hidden: true });
  const settings = el("fieldset", { class: "model3d-settings", disabled: true, "aria-label": "生成设置" });
  const action = el("select", null);
  const upAxis = el("select", null, option("y", "Y 向上"), option("z", "Z 向上"));
  const width = number(16, 1024, 256);
  const height = number(16, 1024, 256);
  const fps = number(1, 60, 30);
  const elevation = number(-60, 75, 0);
  const facing = number(-180, 180, 0);
  const seconds = number(0.25, 10, 2, 0.25);
  const localMotion = el("input", { type: "checkbox", checked: true });
  const motionField = el("label", { class: "f-check", hidden: true }, localMotion, "原地播放（移除水平位移）");
  const durationField = field("转台时长（秒）", seconds);
  const meshes = el("details", { class: "model3d-meshes", hidden: true }, el("summary", null, "网格可见性"));
  const directions = el("div", { class: "model3d-directions", role: "group", "aria-label": "视角预设" });
  let direction = DIRECTIONS[1];
  let studio;
  let clips = [];
  let bounds;
  let count = 1;
  let rate = 30;
  let fitId = 0;
  let playing = 0;
  let busy = false;
  let captured = null;

  for (const preset of DIRECTIONS) {
    directions.append(el("button", {
      type: "button", class: "btn small", "aria-pressed": String(preset === direction),
      onclick: (event) => {
        direction = preset;
        for (const button of directions.children) button.setAttribute("aria-pressed", String(button === event.currentTarget));
        updatePreview();
      },
    }, preset.label));
  }
  settings.append(
    el("div", { class: "model3d-source", title: file.name }, file.name),
    field("动作", action),
    el("div", { class: "f-label model3d-direction-label" }, "视角预设"),
    directions,
    el("div", { class: "f-pair" }, field("俯角（°）", elevation), field("正面偏移（°）", facing), field("模型竖轴", upAxis)),
    el("div", { class: "f-pair" }, field("宽（px）", width), field("高（px）", height), field("帧率（fps）", fps)),
    durationField, motionField, meshes,
  );
  const dialog = openModal("从 3D 模型生成序列帧", {
    onClose: () => {
      controller.abort();
      stopPlayback();
      studio?.dispose();
    },
    buttons: [
      { label: "取消", action: () => {} },
      { label: "生成动画", primary: true, action: generate },
    ],
  });
  dialog.root.classList.add("model3d-modal");
  dialog.body.append(
    el("div", { class: "model3d-layout" },
      el("section", { class: "model3d-preview", "aria-label": "预览" },
        el("div", { class: "sheet-preview-wrap model3d-stage" }, preview),
        el("div", { class: "model3d-controls" }, play, timeline, readout)),
      settings),
    status, issues,
  );
  const generateButton = dialog.root.querySelector(".modal-foot .primary");
  generateButton.disabled = true;
  durationField.hidden = true;

  function values() {
    return {
      width: Math.round(clampNum(width.value, 16, 1024, 256)),
      height: Math.round(clampNum(height.value, 16, 1024, 256)),
      yaw: direction.yaw + clampNum(facing.value, -180, 180, 0),
      elevation: clampNum(elevation.value, -60, 75, 0),
    };
  }

  function showError(message) {
    issues.textContent = message;
    issues.hidden = !message;
  }

  function refreshControls() {
    const ready = !busy && !!bounds;
    let limit = "";
    const size = values();
    if (count > MAX_FRAMES) limit = "最多一次生成 " + MAX_FRAMES + " 帧，请降低帧率。";
    else if (count * size.width * size.height * 4 > MAX_BYTES) limit = "输出图片占用过大，请降低尺寸或帧率。";
    generateButton.disabled = !ready || !!limit;
    generateButton.textContent = count === 1 ? "生成单帧" : "生成 " + count + " 帧";
    play.disabled = timeline.disabled = !ready || count < 2;
    if (ready) {
      status.textContent = count + " 帧 · " + size.width + " × " + size.height + (count > 1 ? " · " + rate + " FPS" : "") + " · 透明背景";
      if (limit) showError(limit);
    }
  }

  function draw(index, canvas, output, turntable) {
    studio.seek(turntable ? 0 : index / rate);
    const yaw = output.yaw + (turntable ? index * 360 / count : 0);
    const image = studio.render(bounds, canvas.width, canvas.height, yaw, output.elevation, turntable);
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0);
  }

  function paint(index = +timeline.value) {
    const output = values();
    const scale = Math.min(1, 360 / Math.max(output.width, output.height));
    const w = Math.max(1, Math.round(output.width * scale));
    const h = Math.max(1, Math.round(output.height * scale));
    if (preview.width !== w || preview.height !== h) {
      preview.width = w; preview.height = h;
    }
    draw(index, preview, output, action.value === TURNTABLE);
    readout.textContent = percent(index + 1, count);
  }

  function updatePreview(index) {
    if (!bounds || busy) return;
    showError("");
    refreshControls();
    try {
      paint(index);
    } catch (error) {
      stopPlayback();
      showError(error.message);
      generateButton.disabled = play.disabled = timeline.disabled = true;
    }
  }

  function stopPlayback() {
    if (playing) cancelAnimationFrame(playing);
    playing = 0;
    play.textContent = "播放";
  }

  play.addEventListener("click", () => {
    if (playing) { stopPlayback(); return; }
    const start = performance.now();
    const first = +timeline.value;
    play.textContent = "暂停";
    function advance(now) {
      playing = requestAnimationFrame(advance);
      const index = (first + Math.floor((now - start) * rate / 1000)) % count;
      if (+timeline.value !== index) {
        timeline.value = index;
        updatePreview(index);
      }
    }
    playing = requestAnimationFrame(advance);
  });
  timeline.addEventListener("input", () => {
    stopPlayback();
    updatePreview();
  });
  for (const input of [width, height, facing, elevation]) {
    input.addEventListener("change", () => {
      const output = values();
      width.value = output.width;
      height.value = output.height;
      elevation.value = output.elevation;
      facing.value = clampNum(facing.value, -180, 180, 0);
      updatePreview();
    });
  }
  for (const input of [action, fps, seconds, upAxis, localMotion]) input.addEventListener("change", reframe);

  async function reframe() {
    const id = ++fitId;
    stopPlayback();
    bounds = null;
    captured = null;
    showError("");
    rate = Math.round(clampNum(fps.value, 1, 60, 30));
    fps.value = rate;
    seconds.value = clampNum(seconds.value, 0.25, 10, 2);
    const clip = clips[action.value];
    const turntable = action.value === TURNTABLE;
    count = frameCount(clip?.duration ?? (turntable ? +seconds.value : 0), rate);
    durationField.hidden = !turntable;
    fps.disabled = !clip && !turntable;
    timeline.value = 0;
    timeline.max = count - 1;
    refreshControls();
    if (count > MAX_FRAMES) {
      showError("最多一次生成 " + MAX_FRAMES + " 帧，请降低帧率。");
      status.textContent = count + " 帧";
      return;
    }
    const result = new Box3();
    const samples = clip ? count : 1;
    let lastPaint = performance.now();
    status.textContent = "正在计算取景…";
    try {
      studio.configure(clip, upAxis.value, localMotion.checked);
      motionField.hidden = !studio.motion;
      for (let i = 0; i < samples; i++) {
        if (signal.aborted || id !== fitId) return;
        studio.seek(i / rate);
        studio.measure(result);
        if (performance.now() - lastPaint > 24) {
          status.textContent = "正在计算取景 " + percent(i + 1, samples) + "…";
          await nextPaint();
          lastPaint = performance.now();
        }
      }
      if (signal.aborted || id !== fitId) return;
      if (result.isEmpty() || ![...result.min, ...result.max].every(Number.isFinite)) {
        throw new Error("没有可渲染的可见几何体。");
      }
      if (turntable) {
        const center = result.getCenter(new Vector3());
        const size = result.getSize(new Vector3());
        const radius = Math.hypot(size.x, size.z) / 2;
        result.min.set(center.x - radius, result.min.y, center.z - radius);
        result.max.set(center.x + radius, result.max.y, center.z + radius);
      }
      bounds = result;
      updatePreview(0);
    } catch (error) {
      status.textContent = "";
      showError(error.message);
    }
  }

  async function generate() {
    if (busy || !bounds || generateButton.disabled) return false;
    busy = true;
    stopPlayback();
    settings.disabled = true;
    showError("");
    refreshControls();
    const output = values();
    const turntable = action.value === TURNTABLE;
    const label = file.name.replace(/\.[^.]+$/, "") + " · " + direction.label;
    const title = clips[action.value] && clips.length > 1 ? label + " · " + clips[action.value].name : label;
    const key = JSON.stringify([action.value, upAxis.value, localMotion.checked, rate, count, output]);
    try {
      if (captured?.key !== key) {
        captured = null;
        const frames = [];
        for (let i = 0; i < count; i++) {
          signal.throwIfAborted();
          status.textContent = "正在渲染 " + percent(i + 1, count) + "…";
          const canvas = createCanvas(output.width, output.height);
          draw(i, canvas, output, turntable);
          frames.push({ canvas, duration: null, name: title + " #" + (i + 1) });
          if (i % 4 === 0 && i + 1 < count) await nextPaint();
        }
        captured = { key, frames };
      }
      signal.throwIfAborted();
      status.textContent = "正在保存到项目…";
      await save(captured.frames, { name: title, fps: rate, anchor: "1,2", keepDurations: false }, signal);
      captured = null;
      return true;
    } catch (error) {
      if (!signal.aborted) {
        settings.disabled = false;
        busy = false;
        refreshControls();
        showError(error.message);
      }
      return false;
    }
  }

  loadModel(file, files).then((result) => {
    if (signal.aborted) { disposeModel(result.model); return; }
    studio = new ModelStudio(result.model);
    if (!studio.content.length) throw new Error("这个模型没有可用的网格。");
    clips = result.clips;
    for (const [i, clip] of clips.entries()) action.append(option(String(i), (clip.name || "动作 " + (i + 1)) + " · " + clip.duration.toFixed(2) + " 秒"));
    action.append(option(STILL, "静态单帧"), option(TURNTABLE, "360° 转台"));
    action.value = clips.length ? "0" : STILL;
    upAxis.value = result.upAxis;
    settings.disabled = false;
    if (result.missing.length) {
      const names = result.missing.slice(0, 5).join("、");
      settings.prepend(el("p", { class: "f-hint" }, "未找到配套素材 " + names + (result.missing.length > 5 ? " 等" : "") + "。可取消后和模型一起导入。"));
    } else if (modelExtension(file.name) === ".fbx" && studio.meshes.length &&
      !studio.meshes.some((mesh) => [mesh.material].flat().some((material) => material?.map?.image))) {
      settings.prepend(el("p", { class: "f-hint" }, "未读到颜色贴图。预览使用模型自带的颜色。"));
    }
    if (studio.meshes.length > 1) {
      meshes.hidden = false;
      for (const [i, mesh] of studio.meshes.entries()) {
        const visible = el("input", { type: "checkbox", checked: mesh.visible });
        visible.addEventListener("change", () => {
          mesh.visible = visible.checked;
          reframe();
        });
        meshes.append(el("label", { class: "f-check" }, visible, mesh.name || "网格 " + (i + 1)));
      }
    }
    reframe();
  }).catch((error) => {
    if (signal.aborted) return;
    status.textContent = "";
    showError("读取模型失败：" + error.message);
  });
}
