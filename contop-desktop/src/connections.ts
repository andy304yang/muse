import { invoke } from "@tauri-apps/api/core";
import { setupCustomConnections } from "./custom-connections";
import { targetPath, type ExecutionTarget } from "./cloud-tasks";

type Service = { id: string; name: string; skill: string; state: string; message: string; browser_mode?: string; checked_at: number | null; qr_id: string | null; qr_expires_at: number | null };
const labels: Record<string, string> = { pending_verification: "待验证", not_checked: "尚未检查", checking: "正在检查", connected: "已检测到登录", waiting_scan: "等待手机扫码", needs_user: "需要你处理", unknown: "状态未确认", error: "检查失败" };

export function setupConnections(navigate: (page: string) => void) {
  const services = document.getElementById("connection-services")!;
  const error = document.getElementById("connection-error")!;
  let fetching = false;
  let signature = "";
  let busy = false;
  let attempt: {text: string; request_id: string; target: ExecutionTarget} | null = null;
  let generation = 0;
  const expiryTimers = new Set<ReturnType<typeof setTimeout>>();

  async function run(text: string, target: ExecutionTarget = "cloud") {
    if (busy) return;
    busy = true;
    error.textContent = "";
    navigate(target === "cloud" ? "cloud" : "chat");
    const submissionEvent = target === "cloud" ? "jerry-cloud-chat-submission" : "jerry-chat-submission";
    document.dispatchEvent(new CustomEvent(submissionEvent, { detail: { pending: true, text } }));
    if (!attempt || attempt.text !== text || attempt.target !== target) attempt = { text, request_id: crypto.randomUUID(), target };
    try {
      const result = await invoke<{ok: boolean; error?: string}>("proxy_post", { path: targetPath("/api/local-chat/send", target), body: {text: attempt.text, request_id: attempt.request_id} });
      if (!result.ok) throw new Error(result.error || "任务未启动。");
      attempt = null;
    } catch (e) { error.textContent = String(e); document.getElementById(target === "cloud" ? "cloud-chat-error" : "chat-error")!.textContent = String(e); }
    finally { busy = false; document.dispatchEvent(new CustomEvent(submissionEvent, { detail: { pending: false, text } })); }
  }

  function button(label: string, text: string, environment: ExecutionTarget) {
    const b = document.createElement("button");
    b.textContent = label;
    b.onclick = () => void run(text, environment);
    return b;
  }

  function mcpButton(label: string, action: string, service: Service, environment: ExecutionTarget) {
    const b = document.createElement("button");
    b.textContent = label;
    b.disabled = service.state === "checking";
    b.onclick = async () => {
      b.disabled = true;
      error.textContent = "";
      try {
        const result = await invoke<{ status: string; message: string }>("proxy_post", { path: targetPath(`/api/connections/xiaohongshu/mcp/${action}`, environment), body: {} });
        if (result.status === "error") error.textContent = result.message;
      } catch { error.textContent = "未收到小红书 MCP 结果，请稍后检查登录状态。"; }
      finally { b.disabled = false; await refresh(); }
    };
    return b;
  }

  async function showQR(service: Service, target: HTMLElement, version: number, environment: ExecutionTarget) {
    const expires = service.qr_expires_at;
    if (!service.qr_id || !expires || expires * 1000 <= Date.now()) return;
    try {
      const result = await invoke<{image: string | null}>("proxy_get", { path: targetPath(`/api/connections/${encodeURIComponent(service.id)}/qr/${encodeURIComponent(service.qr_id)}`, environment) });
      if (version !== generation || !target.isConnected || !result.image?.startsWith("data:image/png;base64,") || expires * 1000 <= Date.now()) return;
      const img = document.createElement("img");
      img.alt = `${service.name} 官方网页登录二维码，请使用实体手机扫描`;
      img.width = 180; img.height = 180; img.src = result.image;
      target.append(img);
      const timer = setTimeout(() => {
        img.removeAttribute("src"); img.remove();
        target.textContent = "二维码已隐藏，请重新检查或刷新。";
        expiryTimers.delete(timer);
      }, expires * 1000 - Date.now());
      expiryTimers.add(timer);
    } catch { target.textContent = "二维码不可用，请重新检查。"; }
  }

  function render(service: Service, environment: ExecutionTarget) {
    const row = document.createElement("article"); row.className = "connection-platform";
    const content = document.createElement("div");
    const title = document.createElement("h2"); title.textContent = environment === "local" ? "本地电脑" : "云电脑";
    const state = document.createElement("p"); state.className = "connection-state";
    state.textContent = labels[service.state] || "状态未确认";
    const description = document.createElement("p"); description.textContent = service.message;
    const timestamp = document.createElement("p"); timestamp.className = "connection-note";
    timestamp.textContent = service.checked_at ? `上次检查 ${new Date(service.checked_at * 1000).toLocaleString()} · ${service.state === "pending_verification" ? "当前状态待重新验证" : "状态以本次检查为准"}` : `Skill：${service.skill}`;
    const actions = document.createElement("div"); actions.className = "connection-actions";
    const prefix = `请使用 ${service.skill} Skill `;
    if (service.browser_mode === "xiaohongshu_mcp") {
      actions.append(mcpButton("MCP 扫码登录", "open", service, environment), mcpButton("检查登录", "check", service, environment));
      if (service.state !== "connected") actions.append(mcpButton("刷新二维码", "refresh", service, environment));
    } else {
    actions.append(button("连接 / 打开官网", `${prefix}连接${service.name}，调用连接工具 action=open，打开所选电脑上的可见浏览器，需要登录时让我在对应桌面完成。`, environment));
    actions.append(button("检查登录", `${prefix}检查${service.name}是否登录，调用 action=check，不读取邮件或其他账号内容。`, environment));
    if (service.browser_mode !== "current_chrome" && service.state !== "connected") actions.append(button("刷新二维码", `${prefix}刷新官网登录二维码，调用 action=refresh，等待我用实体手机扫码。`, environment));
    }
    content.append(title, state, description, timestamp, actions);
    const qr = document.createElement("div"); qr.className = "connection-qr";
    row.append(content, qr);
    queueMicrotask(() => void showQR(service, qr, generation, environment));
    return row;
  }

  async function refresh() {
    if (fetching) return;
    fetching = true;
    const targets: ExecutionTarget[] = ["local", "cloud"];
    try {
      const results = await Promise.allSettled(targets.map(target => invoke<{services: Service[]}>("proxy_get", {path: targetPath("/api/connections", target)})));
      const snapshots = results.map(result => result.status === "fulfilled" ? result.value.services : null);
      const next = JSON.stringify(snapshots);
      if (next === signature) return;
      generation++;
      for (const timer of expiryTimers) clearTimeout(timer);
      expiryTimers.clear();
      const catalog = new Map<string, Service>();
      for (const snapshot of snapshots) for (const service of snapshot ?? []) catalog.set(service.id, service);
      const cards = [...catalog.values()].map(service => {
        const card = document.createElement("article"); card.className = "connection-service-group";
        const title = document.createElement("h2"); title.textContent = service.name;
        const platforms = document.createElement("div"); platforms.className = "connection-platforms";
        targets.forEach((target, index) => {
          const found = snapshots[index]?.find(item => item.id === service.id);
          if (found) platforms.append(render(found, target));
          else {
            const unavailable = document.createElement("div"); unavailable.className = "connection-platform";
            const name = document.createElement("h3"); name.textContent = target === "local" ? "本地电脑" : "云电脑";
            const message = document.createElement("p"); message.textContent = snapshots[index] ? "此电脑暂未提供该服务" : "连接暂不可用，登录状态未确认";
            unavailable.append(name, message); platforms.append(unavailable);
          }
        });
        card.append(title, platforms); return card;
      });
      if (cards.length) services.replaceChildren(...cards);
      else services.textContent = "本地和云端服务暂不可用，登录状态未确认。";
      signature = next;
    } finally { fetching = false; }
  }

  document.getElementById("connection-mirror-open")!.onclick = () => void run("使用 iphone-mirroring-helper Skill 打开 iPhone 镜像，只确认窗口，不解锁或登录手机，不使用扫码相机。", "local");
  document.getElementById("connection-mirror-clean-photos")!.onclick = () => void run("帮我通过 iPhone 镜像清理相册。先使用 iphone-mirroring-helper Skill 打开镜像并确认手机已连接，再打开照片 App，查看重复照片、模糊照片和可能不再需要的截图，整理候选清单与清理建议。先向我展示具体候选照片和删除范围，得到明确确认后再删除或合并；不要自行清空最近删除。遇到需解锁、认证或无法操作时说明实际情况并等待我处理，不要声称已完成未执行的清理。", "local");
  document.addEventListener("jerry-run-skill", (event) => void run((event as CustomEvent<string>).detail));
  void refresh();
  setupCustomConnections(run);
  const poll = setInterval(() => void refresh(), 3000);
  window.addEventListener("beforeunload", () => { clearInterval(poll); for (const timer of expiryTimers) clearTimeout(timer); });
}
